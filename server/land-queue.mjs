// Land queue: one list of pull requests per room, refreshed from GitHub so
// agents stop polling the forge while a PR lands.
//
// Any room member can add, list, or remove an item. The claimant defaults to
// the caller. There is no new permission rule.
//
// GitHub access reuses a token already present in the environment
// (GITHUB_TOKEN or GH_TOKEN). Public repositories answer without one. A 401,
// or a 403 that is not a rate limit when no token is set, is 503
// github_unconfigured. A 404 is pr_not_found: on the add path's first read
// the new item is not stored, but on a scheduled refresh of an established
// item a 404 is inconclusive (private-repo hiding uses the same status) and
// is recorded as last_error with backoff — never a delete. The token is
// never logged and never copied onto an item or a room event.
//
// There is no inbound GitHub webhook receiver in this service. Refresh runs
// on the existing per-minute scheduled tick (cloudflare/room.mjs scheduled).
// With no token GitHub allows 60 requests an hour, so the tick is gentle:
// merged and closed items are not polled, an unchanged item waits 1, 2, 4,
// 8, then 10 minutes, and each read sends the cached ETag so a 304 is not a
// billed request. A 403 or 429 rate limit records rateLimitedUntil from the
// reset header and the tick skips until then. A missing token does not fail
// the tick. No new secret is added.

import { describeHeadQualification } from "./head-qualification.mjs";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { isCurrentRoom, currentInviteContext } from "./current-room-repository.mjs";
import { ServiceError } from "./service-error.mjs";
import { event, EVENT_TYPES, applyEvent, isRoomArchived, ownMember, validId } from "../src/events.js";
import { claimWork, createWork, reassignWork, isTerminalClaimState, ACTIVE_CLAIM_STATES, roomWorkClaimConfig } from "./work-claims.mjs";

// Caller-supplied idempotency key, same shape as access-requests'
// REQUEST_ID_PATTERN: retries with the same key replay the stored response.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// A status=0 (in-flight) placeholder older than this belonged to a first
// attempt that died between the key-claim INSERT and commit/abort (crash or
// eviction): the retry reclaims the key instead of 409ing "already in flight"
// forever. Ten minutes is generous — the longest keyed call (add's GitHub
// refresh) completes in seconds under normal conditions.
const STALE_INFLIGHT_MS = 10 * 60 * 1000;
// #3255: per-fetch bound for GitHub reads. A keyed mutating call chains at
// most five fetches (PR + status + up to three check-run pages), so its
// worst case stays near 2.5 minutes — comfortably below STALE_INFLIGHT_MS,
// which is what makes "the first attempt is still alive when the staleness
// window passes" unreachable through a merely hung forge read. The claim
// nonce in #requestKey is the correctness fence; this timeout keeps the
// window honest.
const GITHUB_FETCH_TIMEOUT_MS = 30 * 1000;

export const LAND_CHECKS = Object.freeze(["pending", "green", "red"]);
export const LAND_MERGEABLE = Object.freeze(["mergeable", "behind", "conflict", "unknown", "merged"]);
export const LAND_CHANGES = Object.freeze(["green", "red", "behind", "merged", "tip"]);
const MAX_ITEMS = 50;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const TIP_MAX = 200;
const TITLE_MAX = 300;
// 1, 2, 4, 8 minutes, then a 10 minute cap. The first look schedules the
// one-minute step; each unchanged look takes the next step.
export const POLL_BACKOFF_STEPS_MS = Object.freeze([60_000, 120_000, 240_000, 480_000, 600_000]);
const REFRESH_LIMIT = 4;
const REFRESH_LIMIT_NO_TOKEN = 1;
const CHECK_RUN_PAGE = 100;
const CHECK_RUN_PAGES = 3;
const RED_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out"]);
const IGNORED_CONCLUSIONS = new Set(["neutral", "skipped"]);

export const landQueueSchema = `
  CREATE TABLE IF NOT EXISTS land_queue (
    room_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    repo TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    claimant_member_id TEXT NOT NULL,
    added_by_member_id TEXT NOT NULL,
    title TEXT,
    head_sha TEXT,
    mergeable TEXT NOT NULL,
    behind INTEGER NOT NULL,
    checks_state TEXT NOT NULL,
    merged_sha TEXT,
    tip_source_revision TEXT,
    tip_build_id TEXT,
    last_error TEXT,
    observed INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0,
    next_poll_at INTEGER,
    backoff_ms INTEGER NOT NULL DEFAULT 60000,
    poll_etag TEXT,
    rate_limited_until INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, item_id),
    UNIQUE (room_id, repo, pr_number)
  );
  CREATE INDEX IF NOT EXISTS land_queue_due ON land_queue(updated_at);
  CREATE INDEX IF NOT EXISTS land_queue_open_poll ON land_queue(COALESCE(next_poll_at, 0)) WHERE merged_sha IS NULL AND closed = 0;
  CREATE INDEX IF NOT EXISTS land_queue_rate_limit ON land_queue(rate_limited_until) WHERE rate_limited_until IS NOT NULL;
  -- B6 idempotency audit: caller-supplied requestId ledger for the mutating
  -- land-queue calls. Keyed on (room_id, request_id); a replay returns the
  -- stored 2xx response byte-identical. status 0 = first call still running.
  CREATE TABLE IF NOT EXISTS land_queue_idempotency (
    room_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    op TEXT NOT NULL,
    actor_member_id TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    status INTEGER NOT NULL DEFAULT 0,
    response TEXT,
    claim_nonce TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, request_id)
  );
`;

const fail = (status, code, message) => { throw new ServiceError(status, code, message); };

// A queue created before the check-run poll has no poll columns. The
// statement above already includes them on a fresh database.
export function migrateLandQueueColumns(db) {
  const exists = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='land_queue'").get();
  if (!exists) return;
  const columns = new Set(db.prepare("SELECT name FROM pragma_table_info('land_queue')").all().map(row => row.name));
  if (!columns.has("closed")) db.exec("ALTER TABLE land_queue ADD COLUMN closed INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("next_poll_at")) db.exec("ALTER TABLE land_queue ADD COLUMN next_poll_at INTEGER");
  if (!columns.has("backoff_ms")) db.exec("ALTER TABLE land_queue ADD COLUMN backoff_ms INTEGER NOT NULL DEFAULT 60000");
  if (!columns.has("poll_etag")) db.exec("ALTER TABLE land_queue ADD COLUMN poll_etag TEXT");
  if (!columns.has("rate_limited_until")) db.exec("ALTER TABLE land_queue ADD COLUMN rate_limited_until INTEGER");
  // #3255: claim_nonce fences a superseded attempt's commit/abort (see
  // LandQueue#requestKey). Additive, same pattern as the columns above;
  // rows claimed before this column existed carry NULL and are only ever
  // removed by the staleness-predicated takeover DELETE.
  const idemExists = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='land_queue_idempotency'").get();
  if (idemExists) {
    const idemColumns = new Set(db.prepare("SELECT name FROM pragma_table_info('land_queue_idempotency')").all().map(row => row.name));
    if (!idemColumns.has("claim_nonce")) db.exec("ALTER TABLE land_queue_idempotency ADD COLUMN claim_nonce TEXT");
  }
}

export function nextPollBackoff(currentMs) {
  const current = Number(currentMs) || 0;
  for (const step of POLL_BACKOFF_STEPS_MS) {
    if (step > current) return step;
  }
  return POLL_BACKOFF_STEPS_MS[POLL_BACKOFF_STEPS_MS.length - 1];
}

export function githubAccessToken(env = {}) {
  if (!env || typeof env !== "object") return null;
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = env[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

export function parseRepo(repo) {
  if (typeof repo !== "string" || !REPO_PATTERN.test(repo) || repo.length > 200) {
    fail(422, "invalid_land_item", "repo must be owner/name");
  }
  return repo;
}

export function parsePrNumber(prNumber) {
  if (!Number.isSafeInteger(prNumber) || prNumber < 1 || prNumber > 100_000_000) {
    fail(422, "invalid_land_item", "prNumber must be a positive integer");
  }
  return prNumber;
}

function parseTipField(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > TIP_MAX) {
    fail(422, "invalid_land_tip", `${name} must be a short non-empty string`);
  }
  return value.trim();
}

// Check runs are the rollup. Neutral and skipped conclusions do not count,
// including a neutral Cursor Approval Agent. The legacy combined status is
// "pending" whenever total_count is 0, so it is merged only when it actually
// lists statuses. Green means every counted signal succeeded. Any failure,
// cancelled, or timed_out run is red. Anything else, including no counted
// signal at all, stays pending.
export function rollupChecks({ status = null, checkRuns = [] } = {}) {
  const runs = (Array.isArray(checkRuns) ? checkRuns : []).filter(run => !IGNORED_CONCLUSIONS.has(run?.conclusion));
  let red = false;
  let pending = false;
  let succeeded = 0;
  for (const run of runs) {
    const conclusion = run?.conclusion;
    if (RED_CONCLUSIONS.has(conclusion)) red = true;
    else if (conclusion === "success") succeeded += 1;
    else pending = true;
  }
  const total = status && typeof status === "object" ? Number(status.total_count) : 0;
  if (Number.isFinite(total) && total > 0) {
    const state = status.state;
    if (state === "failure" || state === "error") red = true;
    else if (state === "success") succeeded += 1;
    else pending = true;
  }
  if (red) return "red";
  if (pending || succeeded === 0) return "pending";
  return "green";
}

export function normalizePull(pr, { status = null, checkRuns = [] } = {}) {
  if (!pr || typeof pr !== "object") fail(502, "github_unavailable", "GitHub returned an unreadable pull request");
  const headSha = typeof pr.head?.sha === "string" && SHA_PATTERN.test(pr.head.sha) ? pr.head.sha : null;
  const merged = pr.merged === true;
  const mergedSha = merged && typeof pr.merge_commit_sha === "string" && SHA_PATTERN.test(pr.merge_commit_sha)
    ? pr.merge_commit_sha : null;
  const behind = !merged && pr.mergeable_state === "behind";
  let mergeable = "unknown";
  if (merged) mergeable = "merged";
  else if (behind) mergeable = "behind";
  else if (pr.mergeable === true) mergeable = "mergeable";
  else if (pr.mergeable === false && pr.mergeable_state === "dirty") mergeable = "conflict";
  const title = typeof pr.title === "string" ? pr.title.slice(0, TITLE_MAX) : null;
  const closed = merged || pr.state === "closed";
  return {
    title,
    headSha,
    mergeable,
    behind,
    checks: rollupChecks({ status, checkRuns }),
    mergedSha,
    closed
  };
}

// Diff a stored row against a GitHub observation. The first observation
// records state and does not wake: nothing has flipped yet.
export function landTransition(previous, next) {
  if (!previous) return [];
  const changed = [];
  if (next.checks === "green" && previous.checks !== "green") changed.push("green");
  if (next.checks === "red" && previous.checks !== "red") changed.push("red");
  if (next.behind === true && previous.behind !== true) changed.push("behind");
  if (next.mergedSha && next.mergedSha !== previous.mergedSha) changed.push("merged");
  return changed;
}

// A tip report wakes when sourceRevision or buildId differs from the stored
// tip, including the first report.
export function tipTransition(previous, tip) {
  const sourceChanged = tip.sourceRevision !== undefined && tip.sourceRevision !== (previous?.tipSourceRevision ?? null);
  const buildChanged = tip.buildId !== undefined && tip.buildId !== (previous?.tipBuildId ?? null);
  return sourceChanged || buildChanged ? ["tip"] : [];
}

export function landWakePayload(item, changed) {
  return {
    pr: item.prNumber,
    head: item.headSha ?? null,
    state: {
      checks: item.checks,
      behind: item.behind === true,
      mergeable: item.mergeable,
      merged: Boolean(item.mergedSha)
    },
    changed: [...changed]
  };
}

function githubHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "project-room-land-queue",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function responseHeader(response, name) {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value == null ? null : String(value);
  }
  const found = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());
  if (!found || headers[found] == null) return null;
  return String(headers[found]);
}

function usableEtag(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && /^[\x21-\x7E]+$/.test(value)
    ? value : null;
}

async function responseMessage(response) {
  try {
    const body = await response.json();
    return typeof body?.message === "string" ? body.message : "";
  } catch {
    return "";
  }
}

// x-ratelimit-reset is a UTC epoch in seconds. retry-after is a delta. A
// missing or already-passed reset waits one minute so the tick does not
// hammer the same 403.
export function readRateLimitReset(response, now) {
  const reset = responseHeader(response, "x-ratelimit-reset");
  let until = null;
  if (reset != null && /^\d+$/.test(reset.trim())) {
    const value = Number(reset.trim());
    until = value > 1e12 ? value : value * 1000;
  } else {
    const retry = responseHeader(response, "retry-after");
    if (retry != null && /^\d+$/.test(retry.trim())) until = now + Number(retry.trim()) * 1000;
  }
  if (!until || until <= now) until = now + 60_000;
  return until;
}

function isRateLimitResponse(response, message) {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (responseHeader(response, "x-ratelimit-remaining") === "0") return true;
  return /rate limit/i.test(message);
}

async function githubFetch(fetchImpl, url, token, { etag = null, missingOk = false, now = Date.now(), timeoutMs = GITHUB_FETCH_TIMEOUT_MS } = {}) {
  const headers = githubHeaders(token);
  const cached = usableEtag(etag);
  if (cached) headers["If-None-Match"] = cached;
  let response;
  try {
    // #3255: every forge read is time-bounded (the claim-pr-sync
    // AbortSignal.timeout pattern). Without a signal a hung read could
    // keep an idempotency attempt alive past STALE_INFLIGHT_MS.
    response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    fail(502, "github_unavailable", "GitHub could not be reached");
  }
  const nextEtag = usableEtag(responseHeader(response, "etag")) || cached;
  if (response.status === 304) return { notModified: true, etag: nextEtag, body: null };
  if (response.status === 404 && missingOk) return { missing: true, etag: nextEtag, body: null };
  // The GitHub message is not copied onto the error and is not logged.
  const message = response.ok ? "" : await responseMessage(response);
  if (isRateLimitResponse(response, message)) {
    const error = new ServiceError(503, "github_rate_limited", "GitHub refused the pull request read");
    error.rateLimitedUntil = readRateLimitReset(response, now);
    throw error;
  }
  // 404 is a missing pull request even when no token is configured;
  // private-repo hiding uses the same status, and a real auth failure is
  // 401 or a non-limit 403.
  if (response.status === 401 || (!token && response.status === 403)) {
    fail(503, "github_unconfigured", token
      ? "GitHub rejected the configured token."
      : "GitHub access is not configured. A token is required to read this pull request and none is set.");
  }
  if (response.status === 404) fail(404, "pr_not_found", "Pull request was not found");
  if (response.status === 403 || response.status === 429) {
    fail(503, "github_unavailable", "GitHub refused the pull request read");
  }
  if (!response.ok) fail(502, "github_unavailable", "GitHub could not be read");
  try { return { notModified: false, missing: false, etag: nextEtag, body: await response.json() }; }
  catch { fail(502, "github_unavailable", "GitHub returned an unreadable pull request"); }
}

function readPollCache(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const awaitingQualification = () => ({ checks: "pending", qualification: { verdict: "INCOMPLETE", detail: "Awaiting exact-head qualification." } });
const isProjectRoom = repo => repo?.toLowerCase() === "uuriko/project-room";

function slimStatus(status) {
  if (!status || typeof status !== "object") return null;
  return {
    state: typeof status.state === "string" ? status.state : null,
    statuses: Array.isArray(status.statuses) ? status.statuses.map(entry => ({ context: entry?.context, state: entry?.state, id: entry?.id, updated_at: entry?.updated_at })) : null,
    total_count: status.total_count
  };
}

function slimRuns(runs) {
  return (Array.isArray(runs) ? runs : []).slice(0, CHECK_RUN_PAGE * CHECK_RUN_PAGES).map(run => ({
    id: run?.id, started_at: run?.started_at, completed_at: run?.completed_at,
    status: typeof run?.status === "string" ? run.status : null,
    conclusion: typeof run?.conclusion === "string" ? run.conclusion : null,
    name: typeof run?.name === "string" ? run.name.slice(0, 200) : null
  }));
}

// Latest attempt of every check run on the head SHA. One page is 100; a
// further page is only requested when the first page says there are more.
// filter=latest is the rollup set: a rerun replaces the earlier attempt.
async function fetchCheckRuns(fetchImpl, base, sha, token, cached, now, timeoutMs = GITHUB_FETCH_TIMEOUT_MS, strict = false) {
  const runs = [];
  const runIds = new Set();
  let expectedTotal;
  let etag = null;
  for (let page = 1; page <= CHECK_RUN_PAGES; page += 1) {
    const url = `${base}/commits/${sha}/check-runs?per_page=${CHECK_RUN_PAGE}&page=${page}&filter=latest`;
    const result = await githubFetch(fetchImpl, url, token, {
      etag: page === 1 ? cached?.etag ?? null : null,
      missingOk: true,
      now,
      timeoutMs
    });
    if (page === 1) etag = result.etag ?? null;
    if (page === 1 && result.notModified) {
      return { notModified: true, etag, runs: Array.isArray(cached?.runs) ? cached.runs : [], incomplete: false };
    }
    if (result.missing) return { notModified: false, etag: null, runs: [], incomplete: true };
    const batch = Array.isArray(result.body?.check_runs) ? result.body.check_runs : [];
    runs.push(...batch);
    const total = result.body?.total_count;
    if (strict) {
      expectedTotal ??= total;
      for (const run of batch) {
        if (!run?.name || !run.status || !Number.isSafeInteger(run.id) || runIds.has(run.id)) {
          return { notModified: false, etag: null, runs, incomplete: true };
        }
        runIds.add(run.id);
      }
      if (!Array.isArray(result.body?.check_runs) || !Number.isSafeInteger(total) || total !== expectedTotal || total < runs.length) {
        return { notModified: false, etag: null, runs, incomplete: true };
      }
    }
    if (runs.length >= total || batch.length < CHECK_RUN_PAGE) {
      return { notModified: false, etag: page === 1 ? etag : null, runs, incomplete: runs.length < total };
    }
  }
  return { notModified: false, etag, runs, incomplete: true };
}

export async function fetchPullSnapshot({ repo, prNumber, token = null, fetchImpl = fetch, previous = null, projectQualification = isProjectRoom(repo), now = Date.now(), timeoutMs = GITHUB_FETCH_TIMEOUT_MS } = {}) {
  const [owner, name] = parseRepo(repo).split("/");
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  // Old cache entries lack check identity and timing. Re-read before using the new policy.
  const cache = previous?.cache && (!projectQualification || previous.cache.qualification) ? previous.cache : null;
  const prResult = await githubFetch(fetchImpl, `${base}/pulls/${parsePrNumber(prNumber)}`, token, {
    etag: cache?.etags?.pr ?? null, now, timeoutMs
  });
  let sha = null;
  let prFields = null;
  if (prResult.notModified) {
    sha = typeof cache?.sha === "string" && SHA_PATTERN.test(cache.sha) ? cache.sha : previous?.headSha ?? null;
    prFields = previous;
  } else {
    sha = typeof prResult.body?.head?.sha === "string" && SHA_PATTERN.test(prResult.body.head.sha) ? prResult.body.head.sha : null;
    prFields = normalizePull(prResult.body, {});
  }
  let statusBody = sha ? cache?.status ?? null : null;
  let runs = sha && Array.isArray(cache?.runs) ? cache.runs : [];
  let statusEtag = cache?.etags?.status ?? null;
  let checksEtag = cache?.etags?.checks ?? null;
  let statusNotModified = true;
  let checksNotModified = true;
  let incomplete = false;
  if (sha) {
    const sameSha = cache?.sha === sha;
    const statusResult = await githubFetch(fetchImpl, `${base}/commits/${sha}/status`, token, {
      etag: sameSha ? statusEtag : null, missingOk: true, now, timeoutMs
    });
    statusNotModified = statusResult.notModified === true;
    statusEtag = statusResult.etag ?? null;
    if (!statusNotModified) statusBody = statusResult.missing ? null : statusResult.body;
    const checksResult = await fetchCheckRuns(fetchImpl, base, sha, token, sameSha ? { etag: checksEtag, runs } : null, now, timeoutMs, projectQualification);
    checksNotModified = checksResult.notModified === true;
    checksEtag = checksResult.etag ?? null;
    incomplete = checksResult.incomplete === true;
    if (!checksNotModified) runs = checksResult.runs;
  }
  const nextCache = {
    sha,
    etags: { pr: prResult.etag ?? null, status: statusEtag, checks: incomplete ? null : checksEtag },
    status: slimStatus(statusBody),
    runs: slimRuns(runs)
  };
  if (projectQualification) {
    nextCache.qualification = describeHeadQualification(runs, statusBody, incomplete || !sha);
  }
  if (prResult.notModified && statusNotModified && checksNotModified) {
    return { unchanged: true, cache: nextCache };
  }
  let checks = rollupChecks({ status: statusBody, checkRuns: runs });
  if (projectQualification) {
    const verdict = nextCache.qualification.verdict;
    checks = verdict === "PASSED" ? "green" : verdict === "FAILED" ? "red" : "pending";
  } else if (incomplete && checks !== "red") checks = "pending";
  return {
    unchanged: false,
    cache: nextCache,
    snapshot: {
      title: prFields?.title ?? null,
      headSha: sha,
      mergeable: prFields?.mergeable ?? "unknown",
      behind: prFields?.behind === true,
      checks,
      mergedSha: prFields?.mergedSha ?? null,
      closed: prFields?.closed === true || Boolean(prFields?.mergedSha)
    }
  };
}

const viewFromClaim = (item, roomId) => {
  const pull = item.pullRequest;
  const created = Date.parse(item.history?.[0]?.at ?? item.updatedAt ?? "") || 0;
  return {
    itemId: item.id,
    roomId,
    repo: pull?.repo ?? null,
    prNumber: pull?.number ?? null,
    url: pull?.url ?? null,
    title: item.title ?? null,
    claimantMemberId: item.owner,
    addedByMemberId: item.history?.[0]?.agentId ?? item.owner,
    headSha: item.ci?.headSha ?? null,
    mergeable: "unknown",
    behind: false,
    ...(isProjectRoom(pull?.repo) ? awaitingQualification() : { checks: item.ci?.state === "success" ? "green" : item.ci?.state === "failure" ? "red" : "pending" }),
    mergedSha: item.revision && /^[0-9a-f]{40}$/.test(item.revision) ? item.revision : null,
    tip: null,
    lastError: null,
    createdAt: created,
    updatedAt: Date.parse(item.updatedAt ?? "") || created
  };
};

// Bring an existing mirrored claim's owner in line with the land_queue
// row, which is the queue's source of truth for the claimant. Returns true
// when the claim changed. A handoff consumes the new claimant's open-claim
// slot just like the create mirror below, so an at-cap claimant fails here
// (409 too_many_open_claims) — callers that must not commit a divergent row
// run this inside the same transaction as the row write, and
// migrateLandQueueClaims already swallows that code for its best-effort
// pass. Terminal claims consume no slot and the state machine will not
// reassign them, so only the mirrored owner field moves.
function syncMirroredLandClaimOwner(store, row) {
  if (!row.claimant_member_id || typeof store.workClaims.get !== "function") return false;
  const existing = store.workClaims.get(row.room_id, row.item_id);
  if (!existing || existing.owner === row.claimant_member_id) return false;
  const url = `https://github.com/${row.repo}/pull/${row.pr_number}`;
  const now = typeof store.now === "function" ? store.now() : row.updated_at ?? row.created_at;
  let updated;
  if (existing.state === "unclaimed") {
    // Re-claim it the way the create mirror claims: no lease.
    assertClaimantCap(store, row);
    updated = claimWork(existing, row.claimant_member_id, { leaseHours: null, pullRequest: url, now });
  } else if (isTerminalClaimState(existing.state)) {
    updated = { ...existing, owner: row.claimant_member_id };
  } else {
    assertClaimantCap(store, row);
    updated = reassignWork(existing, existing.owner ?? row.added_by_member_id, row.claimant_member_id,
      { authority: true, now });
  }
  store.workClaims.set(row.room_id, updated);
  return true;
}

function mirrorLandClaim(store, row) {
  // Native rooms use the queue row plus append-only receipts; the legacy
  // work board must not be recreated as a second source of assignment truth.
  if (!row || !store?.workClaims || isCurrentRoom(store.db, row.room_id)) return false;
  if (store.workClaims.has(row.room_id, row.item_id)) {
    // The claim already exists: create nothing, but never leave its owner
    // pointing at a previous claimant when the row has moved on.
    syncMirroredLandClaimOwner(store, row);
    return false;
  }
  const url = `https://github.com/${row.repo}/pull/${row.pr_number}`;
  const revision = row.merged_sha || row.tip_source_revision || row.head_sha || null;
  const now = row.created_at;
  let item = createWork({
    id: row.item_id,
    title: row.title || `${row.repo}#${row.pr_number}`,
    pullRequest: url,
    kind: "land",
    revision
  }, { now, agentId: row.added_by_member_id });
  if (row.claimant_member_id) {
    assertClaimantCap(store, row);
    item = claimWork(item, row.claimant_member_id, { leaseHours: null, pullRequest: url, now });
  }
  store.workClaims.set(row.room_id, item);
  return true;
}

// A land-queue mirror consumes the claimant's slot just like claim,
// create-with-assignee, and reassign do; otherwise naming an at-cap claimant
// (including another member) bypasses the per-member open-claim cap.
function assertClaimantCap(store, row) {
  const registry = store.workClaims;
  const config = typeof registry.configFor === "function"
    ? registry.configFor(row.room_id)
    : roomWorkClaimConfig({});
  const held = registry.list(row.room_id).filter(entry =>
    entry.owner === row.claimant_member_id && ACTIVE_CLAIM_STATES.includes(entry.state)).length;
  if (held >= config.maxMemberOpenClaims) {
    fail(409, "too_many_open_claims",
      `${row.claimant_member_id} already holds ${config.maxMemberOpenClaims} open claims. Release or finish one before assigning another.`);
  }
}

// One-time, idempotent copy of land_queue rows into kind:"land" claims.
// The land_queue rows stay. A second call copies nothing new.
export function migrateLandQueueClaims(store) {
  if (!store?.db || !store.workClaims) return { copied: 0 };
  let rows = [];
  try {
    rows = store.db.prepare("SELECT * FROM land_queue").all();
  } catch (error) {
    if (/no such table/i.test(error?.message ?? "")) return { copied: 0 };
    throw error;
  }
  let copied = 0;
  for (const row of rows) {
    try {
      if (mirrorLandClaim(store, row)) copied += 1;
    } catch (error) {
      // An at-cap claimant skips this pass instead of breaking the list read;
      // a later list() retries the mirror once the member is under cap.
      // Anything else still throws.
      if (error?.code === "too_many_open_claims") continue;
      throw error;
    }
  }
  return { copied };
}

function landCheckView(row) {
  if (!isProjectRoom(row.repo)) return { checks: row.checks_state };
  const cache = readPollCache(row.poll_etag);
  if (cache?.sha === row.head_sha && cache?.qualification) {
    return { checks: row.checks_state, qualification: cache.qualification };
  }
  return awaitingQualification();
}

const viewFromRow = row => ({
  itemId: row.item_id,
  roomId: row.room_id,
  repo: row.repo,
  prNumber: row.pr_number,
  url: `https://github.com/${row.repo}/pull/${row.pr_number}`,
  title: row.title,
  claimantMemberId: row.claimant_member_id,
  addedByMemberId: row.added_by_member_id,
  headSha: row.head_sha,
  mergeable: row.mergeable,
  behind: row.behind === 1,
  ...landCheckView(row),
  mergedSha: row.merged_sha,
  tip: row.tip_source_revision || row.tip_build_id
    ? { sourceRevision: row.tip_source_revision, buildId: row.tip_build_id }
    : null,
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

const observedFromRow = row => ({
  checks: row.checks_state,
  behind: row.behind === 1,
  mergedSha: row.merged_sha,
  tipSourceRevision: row.tip_source_revision,
  tipBuildId: row.tip_build_id,
  headSha: row.head_sha
});

export class LandQueue {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.token = null;
    this.fetchImpl = (...args) => fetch(...args);
    this.fetchTimeoutMs = GITHUB_FETCH_TIMEOUT_MS;
  }

  configure({ env = null, token = undefined, fetchImpl = undefined, fetchTimeoutMs = undefined } = {}) {
    if (token !== undefined) this.token = token || null;
    else if (env) this.token = githubAccessToken(env);
    if (fetchImpl) this.fetchImpl = fetchImpl;
    if (Number.isFinite(fetchTimeoutMs) && fetchTimeoutMs > 0) this.fetchTimeoutMs = fetchTimeoutMs;
    return this;
  }

  #member(roomId, memberId) {
    // Member projections are plain objects, so a raw members[memberId] index
    // resolves inherited Object.prototype names ("toString", "constructor",
    // ...) that pass validId but are not room members. Resolve through
    // ownMember (Object.hasOwn) like src/events.js / server/grants.mjs.
    const member = ownMember(this.store.roomAuthority(roomId, { memberId }).members, memberId);
    if (!member || member.active === false) fail(422, "invalid_land_item", "claimant must be an active room member");
    return member;
  }

  #row(roomId, itemId) {
    return this.db.prepare("SELECT * FROM land_queue WHERE room_id=? AND item_id=?").get(roomId, itemId);
  }

  #byPr(roomId, repo, prNumber) {
    return this.db.prepare("SELECT * FROM land_queue WHERE room_id=? AND repo=? AND pr_number=?").get(roomId, repo, prNumber);
  }

  // Caller-supplied idempotency for the mutating land-queue calls. The key
  // is (room_id, request_id): a retry with the same key, op, actor, and
  // input replays the stored response instead of re-executing. Reuse for a
  // different op, actor, or input is 409 idempotency_conflict (the
  // store.command / access-requests / bounty-escrow convention), as is a
  // key whose first call is still in flight. A status=0 placeholder older
  // than STALE_INFLIGHT_MS is a dead first attempt (crash/eviction between
  // key-claim and commit) and is reclaimed so the retry re-executes.
  // Only 2xx outcomes are recorded:
  // a failure deletes the placeholder so the retry re-executes fresh rather
  // than replaying a stale error (e.g. a transient 503 github_unconfigured).
  // Without a requestId the returned gate is a no-op and behavior is
  // unchanged.
  //
  // #3255: every claim carries a fresh claim_nonce, and commit/abort are
  // predicated on (status=0 AND claim_nonce = mine). The staleness
  // takeover fences racing *reclaimers*, but before this fix it did not
  // fence the original attempt: if attempt 1 was merely slow (a hung
  // GitHub read — now also time-bounded, see GITHUB_FETCH_TIMEOUT_MS),
  // its late commit overwrote the takeover's stored response and its late
  // abort deleted the takeover's committed record. A superseded attempt's
  // commit/abort now match nothing: the row belongs to its new owner, or
  // is already committed and can no longer be aborted away.
  #requestKey(roomId, memberId, op, requestId, invalidCode, input) {
    const noop = { replay: false, commit() {}, abort() {} };
    if (requestId === undefined || requestId === null) return noop;
    if (typeof requestId !== "string" || !REQUEST_ID_PATTERN.test(requestId)) {
      fail(422, invalidCode, "requestId must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}");
    }
    const inputHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const now = this.store.now();
    const claimNonce = randomBytes(16).toString("base64url");
    const claimed = this.db.prepare(`INSERT OR IGNORE INTO land_queue_idempotency
      (room_id, request_id, op, actor_member_id, input_hash, status, response, claim_nonce, created_at, updated_at)
      VALUES (?,?,?,?,?,0,NULL,?,?,?)`)
      .run(roomId, requestId, op, memberId, inputHash, claimNonce, now, now);
    if (claimed.changes === 0) {
      const prior = this.db.prepare(`SELECT op, actor_member_id AS actor, input_hash AS inputHash,
        status, response, updated_at AS updatedAt FROM land_queue_idempotency WHERE room_id=? AND request_id=?`)
        .get(roomId, requestId);
      if (!prior || prior.op !== op || prior.actor !== memberId || prior.inputHash !== inputHash) {
        fail(409, "idempotency_conflict", "requestId was already used for a different land queue operation");
      }
      if (prior.status === 0 && prior.updatedAt !== null && now - prior.updatedAt > STALE_INFLIGHT_MS) {
        // Stale in-flight takeover: the first attempt died mid-flight, so its
        // placeholder would otherwise brick this key forever. Reclaim it — the
        // DELETE carries the staleness predicate itself, so it can only remove
        // a row that was already stale when we read it; a racing reclaimer
        // that re-claimed meanwhile leaves a fresh placeholder this DELETE
        // cannot touch (its loss then shows up as a 0-changes INSERT below,
        // followed by a correct 409 "already in flight").
        this.db.prepare(`DELETE FROM land_queue_idempotency
          WHERE room_id=? AND request_id=? AND status=0 AND updated_at<=?`)
          .run(roomId, requestId, now - STALE_INFLIGHT_MS);
        return this.#requestKey(roomId, memberId, op, requestId, invalidCode, input);
      }
      if (prior.status !== 1 || prior.response == null) {
        fail(409, "idempotency_conflict", "requestId is already in flight for this room");
      }
      return { replay: true, body: JSON.parse(prior.response), commit() {}, abort() {} };
    }
    const db = this.db;
    const store = this.store;
    return {
      replay: false,
      commit(body) {
        // #3255: only the claim's owner, while the claim is still
        // in flight, may record the response. If a takeover superseded
        // this attempt, the row carries the new owner's nonce (or is
        // already committed) and this write lands nowhere.
        db.prepare(`UPDATE land_queue_idempotency SET status=1, response=?, updated_at=?
          WHERE room_id=? AND request_id=? AND status=0 AND claim_nonce=?`)
          .run(JSON.stringify(body), store.now(), roomId, requestId, claimNonce);
      },
      abort() {
        // #3255: an abort may only remove its OWN in-flight placeholder —
        // never a takeover's placeholder, and never a committed record.
        db.prepare(`DELETE FROM land_queue_idempotency
          WHERE room_id=? AND request_id=? AND status=0 AND claim_nonce=?`)
          .run(roomId, requestId, claimNonce);
      }
    };
  }

  list(roomId, memberId) {
    this.#member(roomId, memberId);
    if (isCurrentRoom(this.db, roomId)) {
      const rows = this.db.prepare("SELECT * FROM land_queue WHERE room_id=? ORDER BY created_at, item_id LIMIT ?").all(roomId, MAX_ITEMS + 1);
      if (rows.length > MAX_ITEMS) fail(409, "land_queue_full", "Stored land queue exceeds its bounded capacity");
      return { roomId, items: rows.map(viewFromRow) };
    }
    migrateLandQueueClaims(this.store);
    const claims = this.store.workClaims.list(roomId).filter(item => item.kind === "land");
    const items = claims.map(item => {
      const row = this.#row(roomId, item.id);
      return row ? viewFromRow(row) : viewFromClaim(item, roomId);
    }).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    return { roomId, items };
  }

  async add(roomId, memberId, { repo, prNumber, claimantMemberId = null, requestId = null } = {}) {
    this.#member(roomId, memberId);
    const parsedRepo = parseRepo(repo);
    const parsedPr = parsePrNumber(prNumber);
    const claimant = claimantMemberId ?? memberId;
    if (!validId(claimant)) fail(422, "invalid_land_item", "claimant must be a member id");
    this.#member(roomId, claimant);
    // requestId is the caller's idempotency key: a retry with the same key
    // replays the stored response instead of re-executing.
    const key = this.#requestKey(roomId, memberId, "add_land_item", requestId, "invalid_land_item",
      { repo: parsedRepo, prNumber: parsedPr, claimantMemberId: claimant });
    if (key.replay) return key.body;
    let out;
    try {
      out = await this.#addExecute(roomId, memberId, parsedRepo, parsedPr, claimant);
    } catch (error) { key.abort(); throw error; }
    key.commit(out);
    return out;
  }

  async #addExecute(roomId, memberId, parsedRepo, parsedPr, claimant) {
    const existing = this.#byPr(roomId, parsedRepo, parsedPr);
    if (existing) {
      // The mirror sync runs inside the same transaction as the row write:
      // a mirror failure (e.g. the new claimant is at the open-claim cap)
      // rolls the reassignment and its receipt back instead of reporting an
      // error for a change that already committed, and a mirrored claim
      // that already exists has its owner moved to the new claimant rather
      // than keeping the old one.
      this.store.transaction(() => {
        if (claimant !== existing.claimant_member_id) {
          this.db.prepare("UPDATE land_queue SET claimant_member_id=?, updated_at=? WHERE room_id=? AND item_id=?")
            .run(claimant, this.store.now(), roomId, existing.item_id);
        }
        mirrorLandClaim(this.store, this.#row(roomId, existing.item_id));
        if (claimant !== existing.claimant_member_id) {
          // The claimant reassignment is a board write: it commits its
          // land.updated receipt (changed ["reassigned"]) in the same
          // transaction as the row, so the handoff is observable.
          this.#emitBoardReceipt(roomId, viewFromRow(this.#row(roomId, existing.item_id)), ["reassigned"]);
        }
      });
      const item = viewFromRow(this.#row(roomId, existing.item_id));
      return this.#refreshRow(item, { duplicate: true });
    }
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM land_queue WHERE room_id=?").get(roomId).n;
    if (count >= MAX_ITEMS) fail(409, "land_queue_full", "This room's land queue is full");
    const now = this.store.now();
    const itemId = `lq_${randomBytes(12).toString("base64url")}`;
    this.store.transaction(() => {
      this.db.prepare(`INSERT INTO land_queue
        (room_id, item_id, repo, pr_number, claimant_member_id, added_by_member_id, title, head_sha,
         mergeable, behind, checks_state, merged_sha, tip_source_revision, tip_build_id, last_error, observed,
         created_at, updated_at)
        VALUES (?,?,?,?,?,?,NULL,NULL,'unknown',0,'pending',NULL,NULL,NULL,NULL,0,?,?)`)
        .run(roomId, itemId, parsedRepo, parsedPr, claimant, memberId, now, now);
      mirrorLandClaim(this.store, this.#row(roomId, itemId));
      // Every board write is observable: the add commits its land.updated
      // receipt (changed ["added"]) in the same transaction as the row, so
      // event-replay can reconstruct the board. The GitHub refresh below may
      // still 503 on an unreachable forge, but the write already happened.
      this.#emitBoardReceipt(roomId, viewFromRow(this.#row(roomId, itemId)), ["added"]);
    });
    const item = viewFromRow(this.#row(roomId, itemId));
    return this.#refreshRow(item, { duplicate: false });
  }

  remove(roomId, memberId, { itemId, requestId = null } = {}) {
    this.#member(roomId, memberId);
    if (!validId(itemId)) fail(422, "invalid_land_item", "itemId is required");
    const key = this.#requestKey(roomId, memberId, "remove_land_item", requestId, "invalid_land_item", { itemId });
    if (key.replay) return key.body;
    let out;
    try {
      out = this.#removeExecute(roomId, memberId, itemId);
    } catch (error) { key.abort(); throw error; }
    key.commit(out);
    return out;
  }

  #removeExecute(roomId, memberId, itemId) {
    const row = this.#row(roomId, itemId);
    if (!row) fail(404, "land_item_not_found", "Land queue item was not found");
    const removed = viewFromRow(row);
    this.store.transaction(() => {
      const claim = !isCurrentRoom(this.db, roomId) && typeof this.store.workClaims?.get === "function"
        ? this.store.workClaims.get(roomId, itemId)
        : null;
      const dependents = claim ? this.#dependentsOf(roomId, itemId) : [];
      this.db.prepare("DELETE FROM land_queue WHERE room_id=? AND item_id=?").run(roomId, itemId);
      // Every board write is observable: the delete commits its land.updated
      // receipt (changed ["removed"]) in the same transaction as the row, so
      // a removal never lands silently in the event log.
      this.#emitBoardReceipt(roomId, removed, ["removed"]);
      if (!isCurrentRoom(this.db, roomId) && typeof this.store.workClaims.delete === "function") {
        this.store.workClaims.delete(roomId, itemId);
        // Issue #1527: the mirrored claim is gone, so any claim that depended
        // on it is stranded. Emit the deletion receipt (fail-safe: the receipt
        // must never roll back the delete).
        if (claim) this.#receiptClaimDeleted(roomId, { actorId: memberId, claim, dependents });
      }
    });
    return { roomId, itemId, removed: true };
  }

  reportTip(roomId, memberId, { itemId, sourceRevision, buildId, requestId = null } = {}) {
    this.#member(roomId, memberId);
    if (!validId(itemId)) fail(422, "invalid_land_item", "itemId is required");
    const source = parseTipField(sourceRevision, "sourceRevision");
    const build = parseTipField(buildId, "buildId");
    if (source === undefined && build === undefined) {
      fail(422, "invalid_land_tip", "sourceRevision or buildId is required");
    }
    const key = this.#requestKey(roomId, memberId, "report_tip", requestId, "invalid_land_tip",
      { itemId, sourceRevision: source, buildId: build });
    if (key.replay) return key.body;
    let out;
    try {
      out = this.#reportTipExecute(roomId, memberId, itemId, source, build);
    } catch (error) { key.abort(); throw error; }
    key.commit(out);
    return out;
  }

  #reportTipExecute(roomId, memberId, itemId, source, build) {
    const row = this.#row(roomId, itemId);
    if (!row) fail(404, "land_item_not_found", "Land queue item was not found");
    const previous = observedFromRow(row);
    const nextTip = {
      sourceRevision: source === undefined ? previous.tipSourceRevision : source,
      buildId: build === undefined ? previous.tipBuildId : build
    };
    const changed = tipTransition(previous, {
      sourceRevision: source === undefined ? previous.tipSourceRevision : source,
      buildId: build === undefined ? previous.tipBuildId : build
    });
    const now = this.store.now();
    let item;
    this.store.transaction(() => {
      this.db.prepare(`UPDATE land_queue SET tip_source_revision=?, tip_build_id=?, updated_at=?
        WHERE room_id=? AND item_id=?`)
        .run(nextTip.sourceRevision, nextTip.buildId, now, roomId, itemId);
      item = viewFromRow(this.#row(roomId, itemId));
      const claim = isCurrentRoom(this.db, roomId) ? null : this.store.workClaims.get(roomId, itemId);
      if (claim && nextTip.sourceRevision && claim.revision !== nextTip.sourceRevision) {
        this.store.workClaims.set(roomId, { ...claim, revision: nextTip.sourceRevision });
      }
      if (changed.length > 0) this.#emit(roomId, item, changed);
    });
    return { item, changed };
  }

  async refreshDue({ now = this.store.now(), deadline = Infinity } = {}) {
    const limited = this.db.prepare("SELECT MAX(rate_limited_until) AS until FROM land_queue").get();
    if (limited?.until != null && limited.until > now) {
      return { checked: 0, updated: 0, unconfigured: 0, rateLimited: 1 };
    }
    const limit = this.token ? REFRESH_LIMIT : REFRESH_LIMIT_NO_TOKEN;
    const due = this.db.prepare(`SELECT * FROM land_queue
      WHERE merged_sha IS NULL AND closed = 0
        AND (next_poll_at IS NULL OR next_poll_at <= ?)
      ORDER BY next_poll_at ASC
      LIMIT ?`).all(now, limit);
    const summary = { checked: 0, updated: 0, unconfigured: 0, rateLimited: 0 };
    for (const row of due) {
      if (Number.isFinite(deadline) && Date.now() > deadline) {
        summary.budgetExceeded = 1;
        break;
      }
      summary.checked += 1;
      try {
        const result = await this.#refreshRow(viewFromRow(row), { duplicate: false, cron: true });
        if (result.rateLimited) {
          summary.rateLimited += 1;
          break;
        }
        if (result.changed?.length) summary.updated += 1;
      } catch (error) {
        if (error?.code === "github_unconfigured") summary.unconfigured += 1;
        // The tick must keep going. The code is logged; the token is not.
        console.warn(`land queue refresh skipped: ${error?.code ?? "github_unavailable"}`);
      }
    }
    return summary;
  }

  #stampRateLimit(item, until) {
    const stamp = Number(until);
    if (!Number.isFinite(stamp)) return;
    this.store.transaction(() => {
      this.db.prepare("UPDATE land_queue SET rate_limited_until=? WHERE room_id=? AND item_id=?")
        .run(stamp, item.roomId, item.itemId);
    });
  }

  #schedule(itemId, roomId, { backoff, cache, now }) {
    this.db.prepare(`UPDATE land_queue SET backoff_ms=?, next_poll_at=?, poll_etag=?, updated_at=?
      WHERE room_id=? AND item_id=?`)
      .run(backoff, now + backoff, cache ? JSON.stringify(cache) : null, now, roomId, itemId);
  }

  async #refreshRow(item, { duplicate, cron = false }) {
    const row = this.#row(item.roomId, item.itemId);
    const now = this.store.now();
    let poll;
    try {
      const cache = readPollCache(row?.poll_etag);
      poll = await fetchPullSnapshot({
        repo: item.repo,
        prNumber: item.prNumber,
        token: this.token,
        fetchImpl: this.fetchImpl,
        timeoutMs: this.fetchTimeoutMs,
        now,
        previous: row ? {
          title: row.title ?? null,
          headSha: row.head_sha ?? null,
          mergeable: row.mergeable,
          behind: row.behind === 1,
          checks: row.checks_state,
          mergedSha: row.merged_sha ?? null,
          closed: row.closed === 1,
          cache
        } : null
      });
    } catch (error) {
      if (error?.code === "github_rate_limited") {
        this.#stampRateLimit(item, error.rateLimitedUntil);
        if (cron) return { item: viewFromRow(this.#row(item.roomId, item.itemId)), duplicate, changed: [], rateLimited: true };
        this.store.transaction(() => {
          this.db.prepare("UPDATE land_queue SET last_error=?, updated_at=? WHERE room_id=? AND item_id=?")
            .run("github_unavailable", now, item.roomId, item.itemId);
        });
        fail(503, "github_unavailable", "GitHub refused the pull request read");
      }
      // Deleting on a 404 is safe only here: the add path's first read of a
      // brand-new item, where the caller is present, receives pr_not_found
      // synchronously, and nothing established exists yet. A scheduled
      // refresh (cron) or a duplicate re-add never deletes on a 404: the
      // fetch layer's own note stands — private-repo hiding and a token
      // losing repo access use the same status as a genuinely missing pull
      // request, so for an established item a 404 is inconclusive, not
      // evidence the pull request is gone. It takes the defer branch below
      // instead, like github_unavailable: last_error is recorded and the
      // poll retries on the backoff ladder. Confirmed-gone cleanup is the
      // successful-read path (merged/closed are observed and stop being
      // polled) and the manual remove().
      if (error?.code === "pr_not_found" && !duplicate && !cron) {
        this.store.transaction(() => {
          const claim = !isCurrentRoom(this.db, item.roomId) && typeof this.store.workClaims?.get === "function"
            ? this.store.workClaims.get(item.roomId, item.itemId)
            : null;
          const dependents = claim ? this.#dependentsOf(item.roomId, item.itemId) : [];
          this.db.prepare("DELETE FROM land_queue WHERE room_id=? AND item_id=?").run(item.roomId, item.itemId);
          // Same board-write receipt as remove(): the auto-delete is a board
          // mutation and commits its land.updated (changed ["removed"]) here.
          this.#emitBoardReceipt(item.roomId, item, ["removed"]);
          if (!isCurrentRoom(this.db, item.roomId) && typeof this.store.workClaims?.delete === "function") {
            this.store.workClaims.delete(item.roomId, item.itemId);
            // Issue #1527: same stranded-dependent receipt as remove().
            if (claim) this.#receiptClaimDeleted(item.roomId, { actorId: item.claimantMemberId, claim, dependents });
          }
        });
      } else if (error?.code === "pr_not_found" || error?.code === "github_unconfigured" || error?.code === "github_unavailable") {
        const backoff = nextPollBackoff(row?.backoff_ms);
        this.store.transaction(() => {
          this.db.prepare(`UPDATE land_queue SET last_error=?, backoff_ms=?, next_poll_at=?, updated_at=?
            WHERE room_id=? AND item_id=?`)
            .run(error.code, backoff, now + backoff, now, item.roomId, item.itemId);
        });
        if (error.code === "github_unconfigured") {
          error.item = viewFromRow(this.#row(item.roomId, item.itemId));
        }
      }
      throw error;
    }
    if (poll.unchanged) {
      const backoff = nextPollBackoff(row?.backoff_ms);
      let saved;
      this.store.transaction(() => {
        this.#schedule(item.itemId, item.roomId, { backoff, cache: poll.cache, now });
        this.db.prepare("UPDATE land_queue SET last_error=NULL WHERE room_id=? AND item_id=?").run(item.roomId, item.itemId);
        saved = viewFromRow(this.#row(item.roomId, item.itemId));
      });
      return { item: saved, duplicate, changed: [] };
    }
    const snapshot = poll.snapshot;
    const identical = row?.observed === 1 && (row.title ?? null) === (snapshot.title ?? null)
      && (row.head_sha ?? null) === (snapshot.headSha ?? null)
      && row.mergeable === snapshot.mergeable
      && (row.behind === 1) === snapshot.behind
      && row.checks_state === snapshot.checks
      && (row.merged_sha ?? null) === (snapshot.mergedSha ?? null)
      && (row.closed === 1) === snapshot.closed;
    const backoff = identical ? nextPollBackoff(row?.backoff_ms) : POLL_BACKOFF_STEPS_MS[0];
    const changed = landTransition(row?.observed ? observedFromRow(row) : null, snapshot);
    const closed = snapshot.closed || snapshot.mergedSha ? 1 : 0;
    let saved;
    this.store.transaction(() => {
      this.db.prepare(`UPDATE land_queue SET title=?, head_sha=?, mergeable=?, behind=?, checks_state=?,
        merged_sha=?, closed=?, last_error=NULL, observed=1, backoff_ms=?, next_poll_at=?, poll_etag=?, updated_at=?
        WHERE room_id=? AND item_id=?`)
        .run(snapshot.title, snapshot.headSha, snapshot.mergeable, snapshot.behind ? 1 : 0, snapshot.checks,
          snapshot.mergedSha, closed, backoff, now + backoff, JSON.stringify(poll.cache), now, item.roomId, item.itemId);
      saved = viewFromRow(this.#row(item.roomId, item.itemId));
      if (changed.length > 0) this.#emit(item.roomId, saved, changed);
    });
    return { item: saved, duplicate, changed };
  }

  // Claims whose dependsOn names a land-mirrored claim that is about to be
  // deleted. The ready-queue half of issue #1527 leaves these stranded; the
  // deletion receipt below names them so the stranding is visible.
  #dependentsOf(roomId, deletedId) {
    if (typeof this.store.workClaims?.list !== "function") return [];
    return this.store.workClaims.list(roomId)
      .filter(entry => entry && entry.id !== deletedId
        && Array.isArray(entry.dependsOn) && entry.dependsOn.includes(deletedId))
      .map(entry => entry.id);
  }

  // Fail-safe wrapper: a deletion receipt must never roll back the delete.
  #receiptClaimDeleted(roomId, { actorId, claim, dependents }) {
    try {
      this.#emitClaimDeleted(roomId, { actorId, claim, dependents });
    } catch (error) {
      console.error("land queue delete receipt failed:", error?.message ?? error);
    }
  }

  // Issue #1527 (land-queue.mjs half): when a land queue delete removes the
  // mirrored work claim, append a work_claim.updated receipt with action
  // "deleted" naming the deleted claim and its dependsOn dependents, so the
  // stranding is visible and recoverable. Same append path as #emit: the
  // event row and the projection update commit inside the caller's delete
  // transaction.
  #emitClaimDeleted(roomId, { actorId, claim, dependents }) {
    if (!this.store?.db || typeof this.store.room !== "function") return null;
    const room = this.store.room(roomId);
    if (isRoomArchived(room.state)) return null;
    const member = ownMember(room.state.members, actorId);
    const incoming = event({
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      type: EVENT_TYPES.WORK_CLAIM_UPDATED,
      actorId: member && member.active !== false ? actorId : room.state.room.ownerId,
      roomId,
      at: new Date(this.store.now()).toISOString(),
      data: {
        workClaim: claim.id,
        action: "deleted",
        claimState: ["unclaimed", "claimed", "in_progress", "blocked", "delivered", "done", "closed"].includes(claim.state)
          ? claim.state
          : "unclaimed",
        ownerId: claim.owner ?? null,
        leaseExpiresAt: claim.leaseExpiresAt ?? null,
        title: typeof claim.title === "string" && claim.title.trim() ? claim.title : claim.id,
        paths: Array.isArray(claim.files) ? [...claim.files] : [],
        dependents: [...dependents]
      }
    });
    return this.#appendRoomEvent(roomId, incoming);
  }

  #receiptRoom(roomId, memberId) {
    return isCurrentRoom(this.db, roomId)
      ? currentInviteContext(this.store, roomId, { memberIds: [memberId] }).room
      : this.store.room(roomId);
  }

  #appendRoomEvent(roomId, incoming) {
    if (isCurrentRoom(this.db, roomId)) {
      this.store.appendSideTableEvent(roomId, incoming);
    } else {
      const room = this.store.room(roomId);
      const state = applyEvent(room.state, incoming);
      const sequence = room.sequence + 1;
      this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(roomId, sequence, incoming.id, JSON.stringify(incoming));
      const compact = { ...state, eventLog: [], seenEvents: {}, seenIdempotencyKeys: {} };
      this.db.prepare("UPDATE rooms SET sequence=?, projection=? WHERE id=?").run(sequence, this.store.storedProjection(roomId, compact), roomId);
    }
    try {
      if (this.store.agentPlugin) this.store.agentPlugin.fanoutRoomEvent({ roomId, event: incoming });
    } catch (error) {
      console.error("land queue fan-out failed:", error?.message ?? error);
    }
    return incoming;
  }

  #emit(roomId, item, changed) {
    const payload = landWakePayload(item, changed);
    const room = this.#receiptRoom(roomId, item.claimantMemberId);
    const claimant = ownMember(room.state.members, item.claimantMemberId);
    const actorId = claimant && claimant.active !== false ? item.claimantMemberId : room.state.room.ownerId;
    const incoming = event({
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      type: EVENT_TYPES.LAND_UPDATED,
      actorId,
      roomId,
      at: new Date(this.store.now()).toISOString(),
      data: {
        itemId: item.itemId,
        repo: item.repo,
        claimantMemberId: item.claimantMemberId,
        ...payload
      }
    });
    this.#appendRoomEvent(roomId, incoming);
    try { this.wakeClaimant(roomId, item.claimantMemberId, incoming, payload); }
    catch (error) { console.error("land queue wake failed:", error?.message ?? error); }
    return incoming;
  }

  // Board-write receipts: a board write that records without waking anyone.
  // Adding is the caller's own action and a removal needs no doorbell, so
  // there is nobody to wake; the receipt exists so the write is observable
  // in the event log. Runs inside the caller's board transaction so the row
  // write and its event commit together.
  #emitBoardReceipt(roomId, item, changed) {
    const room = this.#receiptRoom(roomId, item.claimantMemberId);
    if (isRoomArchived(room.state)) return null;
    const claimant = ownMember(room.state.members, item.claimantMemberId);
    const incoming = event({
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      type: EVENT_TYPES.LAND_UPDATED,
      actorId: claimant && claimant.active !== false ? item.claimantMemberId : room.state.room.ownerId,
      roomId,
      at: new Date(this.store.now()).toISOString(),
      data: {
        itemId: item.itemId,
        repo: item.repo,
        claimantMemberId: item.claimantMemberId,
        ...landWakePayload(item, changed)
      }
    });
    return this.#appendRoomEvent(roomId, incoming);
  }

  // Push the thin payload through the existing wake path: a pointer doorbell
  // for an offline claimant, plus an agent.wake delivery whose signal carries
  // pr, head, state, and what changed. Online claimants already see the room
  // event. No identity link means there is no host to wake.
  wakeClaimant(roomId, claimantMemberId, incoming, payload) {
    let identityId = null;
    try {
      identityId = this.db.prepare(
        "SELECT identity_id AS identityId FROM identity_links WHERE room_id=? AND member_id=?"
      ).get(roomId, claimantMemberId)?.identityId ?? null;
    } catch { return null; }
    if (!identityId) return null;
    const status = this.store.agentHeartbeats?.statusOf(identityId);
    if (!status || status.status !== "offline") return null;
    this.store.agentHeartbeats.pushNotify({
      identityId, eventType: "land.updated", roomId, id: incoming.id, ts: this.store.now()
    });
    // #3257: the doorbell and the wake ping below are both fire-and-forget;
    // enqueue the durable signal too, so the claimant's next heartbeat/poll
    // carries the land update even when both misses. Coalesced per event id.
    this.store.agentHeartbeats.enqueueWake({
      agentId: identityId, kind: "land", roomId, messageId: incoming.id
    });
    const signal = {
      signalId: incoming.id,
      kind: "land",
      roomId,
      messageId: incoming.id,
      pr: payload.pr,
      head: payload.head,
      state: payload.state,
      changed: payload.changed
    };
    this.store.agentPlugin?.deliverWakePing({ identityId, signal });
    return { identityId, signal };
  }
}
