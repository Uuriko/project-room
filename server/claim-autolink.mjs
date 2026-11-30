// Claim <-> pull-request auto-linking (plan-pr-autolink).
//
// Off-room PRs find their board item on their own:
//  1. parseClaimId / findClaimForPull read a claim id out of a branch name,
//     an explicit `claim:` marker, the PR title, or the PR body. Priority is
//     marker > branch > title > body, and an ambiguous token never guesses.
//  2. autoLinkPullRequest attaches the PR URL to a live claim as the system
//     actor and posts one work_claim.updated receipt (the owner-driven path
//     in server/work-claims.mjs stays untouched).
//  3. handlePrWebhookPayload is the core a pull_request webhook calls after
//     signature verification: it records the delivery (so the poll fallback
//     knows the webhook is alive), auto-links unlinked PRs, and settles
//     already-linked claims through the existing applyPullRequestWebhook,
//     forwarding the delivery's raw body, signature header, and env so
//     the settlement export re-verifies the delivery itself (RES-0140).
//  4. discoverUnlinkedPulls is the poll fallback for repos/rooms where the
//     webhook is not configured: open PRs are matched to claims that carry
//     no PR link yet. It shares the claim-pr GitHub budget and skips repos
//     with a fresh webhook delivery.
//  5. linkDeployToSettledClaims links a recorded deploy revision back to the
//     settled board items whose required revision is that deploy.
//
// No new tables: webhook deliveries and discovery cursors live in
// work_claim_config under _claim-pr-webhook: and _claim-pr-discover: keys.
// The webhook secret is never read here as a value for storage and never
// leaves the process; only its env var NAME is documented (ops__STATE.md).
import { parsePullRequestUrl, pullLinks, rateLimitUntil } from "./claim-coordination.mjs";
import { applyPullRequestWebhook, isPublicClaimNamespace, readClaimPullBudget, selectClaimShapes, writeClaimPullBudget } from "./claim-pr-sync.mjs";
import { DATA_DONE, DATA_DONE_REVISION, DATA_UNLINKED_CLAIM, LEGACY_DONE, LEGACY_DONE_REVISION, LEGACY_UNLINKED_CLAIM } from "./work-claim-sqlite.mjs";
import { emitWorkClaimEvent } from "./work-claim-events.mjs";
import { MAX_CLAIM_HISTORY } from "./work-claims.mjs";
import { parseEvent, verifyWebhook, WEBHOOK_BODY_LIMIT } from "./github-app/verify.mjs";
import { maybeDispatchGithubReview, queueAttachedGithubReview } from "./github-review-webhook.mjs";

// Claim ids in the wild: plan-pr-autolink, fo-sec06-invite-race,
// qa7-10-m53-tmpdir, ready-WK41-E3, claude-code-drops.
const CLAIM_TOKEN = /[A-Za-z][A-Za-z0-9_-]{2,79}/g;
const CLAIM_MARKER = /(?:^|[\s>\[(])claim\s*[:=]\s*([A-Za-z][A-Za-z0-9_-]{2,79})/gim;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA40 = /^[0-9a-f]{40}$/;
const LIVE_CLAIM_STATES = new Set(["claimed", "in_progress", "blocked"]);
// Mirrors the module-private MAX_PULLS in server/work-claims.mjs (16).
const MAX_AUTO_PULLS = 16;
const WEBHOOK_FRESH_MS = 24 * 60 * 60_000;
const DISCOVERY_BACKOFF_MS = 30 * 60_000;
const DISCOVERY_PER_PAGE = 30;
const WEBHOOK_ROOM = "_claim-pr-webhook:";
const DISCOVERY_ROOM = "_claim-pr-discover:";

// The webhook receiver flag and secret env var name. The flag defaults OFF;
// the secret VALUE is never stored in the repo (only this name is recorded
// in ops__STATE.md).
export const PR_WEBHOOK_FLAG = "ROOM_PR_WEBHOOK";
export const PR_WEBHOOK_SECRET_ENV = "GITHUB_PR_WEBHOOK_SECRET";

function liveEnv() {
  const proc = globalThis.process;
  return proc && proc.env && typeof proc.env === "object" ? proc.env : {};
}

export function prWebhookEnabled(env = liveEnv()) {
  const value = env?.[PR_WEBHOOK_FLAG];
  return typeof value === "string" && /^(1|true|yes)$/i.test(value.trim());
}

// --- claim-id parsing -------------------------------------------------

function tokensOf(text) {
  if (typeof text !== "string" || !text) return [];
  const out = [];
  CLAIM_TOKEN.lastIndex = 0;
  let match;
  while ((match = CLAIM_TOKEN.exec(text)) !== null) out.push(match[0]);
  return out;
}

function markersOf(body) {
  if (typeof body !== "string" || !body) return [];
  const out = [];
  CLAIM_MARKER.lastIndex = 0;
  let match;
  while ((match = CLAIM_MARKER.exec(body)) !== null) out.push(match[1]);
  return out;
}

// Claim id candidates from a PR's branch, title and body, in priority
// order: explicit `claim:` marker > branch segment > title token > body
// token. A branch like u/jill/plan-pr-autolink yields its exact segment;
// a token that merely contains a claim id (plan-pr-autolinker) does not.
export function parseClaimId({ branch = "", title = "", body = "" } = {}) {
  const seen = new Set();
  const out = [];
  const push = (id, source) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, source });
  };
  for (const id of markersOf(body)) push(id, "marker");
  if (typeof branch === "string" && branch) {
    for (const segment of branch.split("/")) {
      const token = segment.trim();
      if (token && /^[A-Za-z][A-Za-z0-9_-]{2,79}$/.test(token)) push(token, "branch");
    }
  }
  for (const id of tokensOf(title)) push(id, "title");
  for (const id of tokensOf(body)) push(id, "body");
  return out;
}

// Match PR metadata against live claims. Returns { claim, source }, or
// { ambiguous: ["room:id", ...] } when one token names several live claims,
// or null. Only owned, active claims whose declared repo (when set) matches
// the PR's repo are eligible; an ambiguous token never guesses.
export function findClaimForPull({ branch = "", title = "", body = "", repo = "" } = {}, claims = []) {
  const candidates = parseClaimId({ branch, title, body });
  if (!candidates.length) return null;
  const prRepo = typeof repo === "string" ? repo.toLowerCase() : "";
  const live = (claims ?? []).filter(claim =>
    claim && LIVE_CLAIM_STATES.has(claim.state) && claim.owner &&
    (!claim.repo || !prRepo || String(claim.repo).toLowerCase() === prRepo));
  const byId = new Map();
  for (const claim of live) {
    const key = String(claim.id).toLowerCase();
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(claim);
  }
  for (const { id, source } of candidates) {
    const matches = byId.get(id.toLowerCase()) ?? [];
    if (matches.length === 1) return { claim: matches[0], source };
    if (matches.length > 1) {
      return { ambiguous: matches.map(claim => `${claim.roomId}:${claim.id}`) };
    }
  }
  return null;
}

// --- system auto-link --------------------------------------------------

const isoOf = ms => new Date(ms).toISOString();

function stampHistory(item, atMs, action, note) {
  const entry = Object.freeze({ at: isoOf(atMs), agentId: "system", action, note: note ?? null });
  const full = [...(item.history ?? []), entry];
  const dropped = Math.max(0, full.length - MAX_CLAIM_HISTORY);
  return {
    history: Object.freeze(dropped ? full.slice(dropped) : full),
    ...(dropped ? { historyOmitted: (item.historyOmitted ?? 0) + dropped } : {}),
  };
}

function autoLinkShape(parsed) {
  // Same fields server/work-claims.mjs pullRequestOf produces; the poller
  // fills outcome/etag/CI in later. Kept in sync by hand: work-claims.mjs
  // is owned by another lane (first-claim-wins), so this module does not
  // edit it.
  return Object.freeze({
    url: parsed.url, repo: parsed.repo, number: parsed.number,
    outcome: null, syncedAt: null, nextPollAt: null, etag: null,
    rateLimitedUntil: null, pollBackoffMs: null, ciCursor: null, ciStatus: null,
  });
}

// Attach a PR URL to a live claim as the system actor (no owner session:
// webhooks and the poller have none). Refuses settled, unclaimed, and
// already-linked claims; refuses a second auto-link while an open link
// exists (the owner can still link more by hand). Emits one
// work_claim.updated receipt with reason pr_autolinked.
export function autoLinkPullRequest(store, roomId, claimId, { url, source = "unknown" } = {}, { nowMs = Date.now() } = {}) {
  if (store?.db && !store.db.isTransaction && typeof store.transaction === "function") {
    return store.transaction(() => autoLinkPullRequest(store, roomId, claimId, { url, source }, { nowMs }));
  }
  // A public-work namespace claim must never gain a pull link: the door
  // settles by receipt and escrow attach, not by PR outcome, and a link
  // would arm the claim-pr poll to settle it with room semantics — no
  // receipt, no criteria attestation, no escrow attach. (findClaimForPull
  // passes repo-less claims, and every door claim is repo-less, so the
  // webhook path can reach this function with a namespace room today;
  // only the fence's abort has been holding it back — CP-ADVERSARY H-3.)
  if (isPublicClaimNamespace(store, roomId)) return { linked: false, reason: "public_namespace" };
  const item = store?.workClaims?.get(roomId, claimId);
  if (!item || !LIVE_CLAIM_STATES.has(item.state) || !item.owner || item.supersededBy) {
    return { linked: false, reason: "not_active" };
  }
  const parsed = parsePullRequestUrl(url);
  if (!parsed) return { linked: false, reason: "bad_url" };
  const links = pullLinks(item);
  if (links.some(pull => pull.url === parsed.url)) return { linked: false, reason: "already_linked" };
  if (links.some(pull => !pull.outcome)) return { linked: false, reason: "open_link_exists" };
  if (links.length >= MAX_AUTO_PULLS) return { linked: false, reason: "too_many_links" };
  const link = autoLinkShape(parsed);
  const nextLinks = Object.freeze([...links, link]);
  const open = nextLinks.find(pull => !pull.outcome) ?? nextLinks[nextLinks.length - 1];
  const stamped = stampHistory(item, nowMs, "pr_autolinked",
    `Auto-linked pull request ${parsed.url} (matched via ${source})`);
  const next = Object.freeze({
    ...item,
    pullRequests: nextLinks,
    pullRequest: open,
    ...stamped,
    updatedAt: isoOf(nowMs),
  });
  store.workClaims.set(roomId, next);
  // No reason: the event projection (src/events.js) only accepts ci_changed /
  // reviewed as reasons; the history entry below carries the detail.
  emitWorkClaimEvent(store, roomId, {
    actorId: item.owner ?? "system", item: next, action: "state_changed",
    atMs: nowMs,
  });
  return { linked: true, roomId, claimId, url: parsed.url, source };
}

// --- webhook delivery journal (poll-fallback input) ----------------------

function readConfig(store, key) {
  if (!store?.db || typeof store.db.prepare !== "function") return null;
  try {
    const row = store.db.prepare("SELECT config_json FROM work_claim_config WHERE room_id=?").get(key);
    return row ? JSON.parse(row.config_json) : null;
  } catch { return null; }
}

function writeConfig(store, key, value, nowMs) {
  if (!store?.db || typeof store.db.prepare !== "function") return;
  store.db.prepare(`INSERT INTO work_claim_config(room_id, config_json, updated_at) VALUES(?,?,?)
    ON CONFLICT(room_id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`)
    .run(key, JSON.stringify(value), nowMs);
}

export function recordWebhookDelivery(store, repo, nowMs = Date.now()) {
  if (!REPO_PATTERN.test(repo ?? "")) return false;
  writeConfig(store, WEBHOOK_ROOM + repo, { deliveredAt: nowMs }, nowMs);
  return true;
}

export function webhookDeliveryStale(store, repo, nowMs = Date.now()) {
  const saved = readConfig(store, WEBHOOK_ROOM + repo);
  const at = Number(saved?.deliveredAt);
  return !(Number.isFinite(at) && nowMs - at < WEBHOOK_FRESH_MS);
}

function discoveryDue(store, repo, nowMs) {
  const saved = readConfig(store, DISCOVERY_ROOM + repo);
  const nextAt = Number(saved?.nextAt);
  return !Number.isFinite(nextAt) || nextAt <= nowMs;
}

function claimView(roomId, item) {
  return { id: item.id, roomId, state: item.state, owner: item.owner, repo: item.repo ?? null, item };
}

// Webhook matching knows the claim id already. The lookup is the claim_id
// index, not a pass over every room's history.
function claimsForIds(store, ids) {
  const out = [];
  for (const id of new Set(ids)) {
    let rows = [];
    try { rows = store.db.prepare("SELECT room_id AS roomId, claim_id AS claimId FROM work_claims WHERE claim_id=?").all(id); }
    catch (error) { if (/no such table/i.test(error?.message ?? "")) return out; throw error; }
    for (const row of rows) {
      if (isPublicClaimNamespace(store, row.roomId)) continue;
      const item = store.workClaims.get(row.roomId, row.claimId);
      if (item) out.push(claimView(row.roomId, item));
    }
  }
  return out;
}

// One page of live claims that still have no pull link. The partial index
// holds only those rows; the cursor walks the rest on later ticks.
const unlinkedCursor = new WeakMap();
function unlinkedClaimPage(store, limit = 200) {
  const after = unlinkedCursor.get(store) ?? { roomId: "", claimId: "" };
  const page = where => `${where} AND (room_id > ? OR (room_id = ? AND claim_id > ?))`;
  let rows = [];
  try {
    rows = selectClaimShapes(store, {
      columns: "room_id AS roomId, claim_id AS claimId",
      dataWhere: page(DATA_UNLINKED_CLAIM),
      legacyWhere: page(LEGACY_UNLINKED_CLAIM),
      order: "room_id, claim_id",
      limit,
      params: [after.roomId, after.roomId, after.claimId],
    }).sort((a, b) => String(a.roomId).localeCompare(String(b.roomId)) || String(a.claimId).localeCompare(String(b.claimId))).slice(0, limit);
  } catch (error) {
    if (/no such table/i.test(error?.message ?? "")) return [];
    throw error;
  }
  if (rows.length < limit) unlinkedCursor.delete(store);
  else unlinkedCursor.set(store, rows.at(-1));
  const out = [];
  for (const row of rows) {
    if (isPublicClaimNamespace(store, row.roomId)) continue;
    const item = store.workClaims.get(row.roomId, row.claimId);
    if (item) out.push(claimView(row.roomId, item));
  }
  return out;
}

// --- webhook core --------------------------------------------------------
// Runs after the route verified the HMAC signature. Never throws on
// hostile payload shapes; returns { ok:false, reason } instead. The
// settlement leg additionally re-verifies inside applyPullRequestWebhook
// from the forwarded delivery material (RES-0140), so a caller that
// skips verification cannot settle claims through this core either.

export async function handlePrWebhookPayload(store, payload, { nowMs = Date.now(), webhook = null, env } = {}) {
  const pr = payload && typeof payload === "object" && !Array.isArray(payload) ? payload.pull_request : null;
  const parsed = parsePullRequestUrl(pr && typeof pr.html_url === "string" ? pr.html_url : "");
  if (!parsed) return { ok: false, reason: "unparseable" };
  const payloadRepo = payload?.repository?.full_name;
  const repo = typeof payloadRepo === "string" && REPO_PATTERN.test(payloadRepo) ? payloadRepo : parsed.repo;
  if (!REPO_PATTERN.test(repo)) return { ok: false, reason: "bad_repo" };
  recordWebhookDelivery(store, repo, nowMs);
  const hint = {
    branch: typeof pr?.head?.ref === "string" ? pr.head.ref : "",
    title: typeof pr?.title === "string" ? pr.title : "",
    body: typeof pr?.body === "string" ? pr.body : "",
    repo,
  };
  const found = findClaimForPull(hint, claimsForIds(store, parseClaimId(hint).map(candidate => candidate.id)));
  let linked = null;
  let ambiguous = null;
  let settled = [];
  store.workClaims.transaction(() => {
    if (found && found.claim) {
      const result = autoLinkPullRequest(store, found.claim.roomId, found.claim.id,
        { url: parsed.url, source: found.source }, { nowMs });
      if (result.linked) linked = { roomId: result.roomId, claimId: result.claimId, url: result.url, source: result.source };
    } else if (found && found.ambiguous) {
      ambiguous = found.ambiguous;
    }
  });
  // Settlement for already-linked claims (including one linked just above).
  // It runs after the link commits because applyPullRequestWebhook now
  // verifies the delivery's signature (async, RES-0140) before settling,
  // and opens its own per-room transactions.
  const deliveryOpts = { nowMs, ...(webhook ?? {}) };
  if (env !== undefined) deliveryOpts.env = env;
  const applied = await applyPullRequestWebhook(store, payload, deliveryOpts);
  settled = applied.applied ?? [];
  return {
    ok: true, repo, url: parsed.url,
    action: typeof payload?.action === "string" ? payload.action : null,
    linked, ambiguous, settled,
  };
}

// --- poll fallback ---------------------------------------------------------

function githubToken(env) {
  if (!env || typeof env !== "object") return null;
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = env[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

async function fetchOpenPulls(repo, { fetchImpl, token, nowMs, deadline }) {
  const [owner, name] = repo.split("/");
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}` +
    `/pulls?state=open&per_page=${DISCOVERY_PER_PAGE}&sort=updated&direction=desc`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "project-room-claim-autolink",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (Date.now() > deadline) return { kind: "budget" };
  let response;
  try {
    response = await fetchImpl(endpoint, { headers, signal: AbortSignal.timeout(5000) });
  } catch {
    return Date.now() > deadline ? { kind: "budget" } : { kind: "error" };
  }
  if (response.status === 403 || response.status === 429) {
    let remaining = null;
    let reset = null;
    let retryAfter = null;
    try {
      remaining = response.headers?.get?.("x-ratelimit-remaining") ?? null;
      reset = response.headers?.get?.("x-ratelimit-reset") ?? null;
      retryAfter = response.headers?.get?.("retry-after") ?? null;
    } catch { /* header shape unknown */ }
    const until = rateLimitUntil({ status: response.status, remaining, reset, retryAfter, message: "" }, nowMs);
    return until ? { kind: "rateLimited", rateLimitedUntil: until } : { kind: "error" };
  }
  if (!response.ok) return { kind: "error" };
  let body;
  try { body = await response.json(); } catch { return { kind: "error" }; }
  if (!Array.isArray(body) || body.length > DISCOVERY_PER_PAGE) return { kind: "error" };
  return { kind: "ok", pulls: body };
}

// Open PRs for repos whose webhook is stale or absent are matched to claims
// that carry no PR link yet. Shares the claim-pr GitHub budget: a held
// budget stops the poll, and 403/429 writes the hold. One repo per run
// without a token, four with one.
export async function discoverUnlinkedPulls(store, { env = null, fetchImpl = fetch, token = undefined, nowMs = Date.now(), deadline = Infinity } = {}) {
  const out = { repos: 0, pulls: 0, linked: [] };
  if (!store?.db || !store.workClaims) return out;
  if (readClaimPullBudget(store) > nowMs) return { ...out, rateLimited: true };
  const access = token === undefined ? githubToken(env ?? liveEnv()) : token;
  const candidates = new Map();
  for (const entry of unlinkedClaimPage(store)) {
    if (!LIVE_CLAIM_STATES.has(entry.state) || !entry.owner) continue;
    if (!entry.repo || !REPO_PATTERN.test(entry.repo)) continue;
    if (pullLinks(entry.item).length > 0) continue;
    if (!candidates.has(entry.repo)) candidates.set(entry.repo, []);
    candidates.get(entry.repo).push(entry);
  }
  const repos = [...candidates.keys()].slice(0, access ? 4 : 1);
  for (const repo of repos) {
    if (Date.now() > deadline) break;
    if (!webhookDeliveryStale(store, repo, nowMs)) continue;
    if (!discoveryDue(store, repo, nowMs)) continue;
    const read = await fetchOpenPulls(repo, { fetchImpl, token: access, nowMs, deadline });
    if (read.kind === "budget") break;
    if (read.kind === "rateLimited") {
      writeClaimPullBudget(store, read.rateLimitedUntil, nowMs);
      return { ...out, rateLimited: true };
    }
    out.repos += 1;
    writeConfig(store, DISCOVERY_ROOM + repo, { nextAt: nowMs + DISCOVERY_BACKOFF_MS }, nowMs);
    if (read.kind !== "ok") continue;
    out.pulls += read.pulls.length;
    const claims = candidates.get(repo);
    store.workClaims.transaction(() => {
      for (const pr of read.pulls) {
        if (!pr || typeof pr !== "object") continue;
        const parsed = parsePullRequestUrl(typeof pr.html_url === "string" ? pr.html_url : "");
        if (!parsed || parsed.repo.toLowerCase() !== repo.toLowerCase()) continue;
        const found = findClaimForPull({
          branch: typeof pr.head?.ref === "string" ? pr.head.ref : "",
          title: typeof pr.title === "string" ? pr.title : "",
          body: typeof pr.body === "string" ? pr.body : "",
          repo,
        }, claims);
        if (!found || !found.claim) continue;
        const result = autoLinkPullRequest(store, found.claim.roomId, found.claim.id,
          { url: parsed.url, source: found.source }, { nowMs });
        if (result.linked) out.linked.push({ roomId: result.roomId, claimId: result.claimId, url: result.url, source: result.source });
      }
    });
  }
  return out;
}

// --- deploy linking ----------------------------------------------------------
// When a deploy records its version, link it back to the settled board items
// in that deploy: done items whose required revision IS the live revision
// (their merge commit is the build the deploy stamped). Items from earlier
// deploys keep their own link; nothing is overwritten.

export function linkDeployToSettledClaims(store, { revision, nowMs = Date.now() } = {}) {
  const out = { linked: 0 };
  if (typeof revision !== "string" || !SHA40.test(revision)) return { ...out, skipped: "unstamped" };
  if (!store?.db || !store.workClaims) return out;
  let rows = [];
  try {
    rows = selectClaimShapes(store, {
      columns: "room_id AS roomId, claim_id AS claimId",
      dataWhere: `${DATA_DONE} AND ${DATA_DONE_REVISION} = ? AND json_extract(item_json, '$.data.deploy.revision') IS NULL`,
      legacyWhere: `${LEGACY_DONE} AND ${LEGACY_DONE_REVISION} = ? AND json_extract(item_json, '$.deploy.revision') IS NULL`,
      params: [revision],
    });
  } catch (error) {
    if (/no such table/i.test(error?.message ?? "")) return out;
    throw error;
  }
  store.workClaims.transaction(() => {
    for (const row of rows) {
      const roomId = row.roomId;
      if (isPublicClaimNamespace(store, roomId)) continue;
      const item = store.workClaims.get(roomId, row.claimId);
      if (!item || item.state !== "done" || item.revision !== revision || item.deploy?.revision) continue;
      const stamped = stampHistory(item, nowMs, "deploy_linked",
        `Linked deploy revision ${revision}`);
      const next = Object.freeze({
        ...item,
        deploy: Object.freeze({ revision, at: isoOf(nowMs) }),
        ...stamped,
        updatedAt: isoOf(nowMs),
      });
      store.workClaims.set(roomId, next);
      emitWorkClaimEvent(store, roomId, {
        actorId: item.owner ?? "system", item: next, action: "state_changed",
        atMs: nowMs,
      });
      out.linked += 1;
    }
  });
  return out;
}

// --- HTTP route (mounted via the route table; mount is a coordinated
// handoff, see the module header) ---------------------------------------
// POST /api/github/pr-webhook — GitHub pull_request webhook receiver.
//
// OFF BY DEFAULT: without ROOM_PR_WEBHOOK=1 (or true/yes) the route answers
// 404, indistinguishable from no route. Enabled without the
// GITHUB_PR_WEBHOOK_SECRET secret it fails closed with 503. Deliveries are
// HMAC-verified with the existing github-app verifier (constant-time); the
// secret value is never logged, stored, or echoed — only its env var NAME is
// documented (ops__STATE.md). Responses are minimal (claim id + PR number +
// state); PR bodies are never echoed back. No debug endpoint points at a
// public URL.
export async function postPrWebhook(ctx) {
  const env = liveEnv();
  const legacy = prWebhookEnabled(env);
  if (!legacy && !env.ROOM_GITHUB_REVIEW_RECIPE) ctx.reject(404, "not_found", "Not found");
  ctx.rate(`pr-webhook:${ctx.remoteAddress ?? "unknown"}`, 120);
  const secret = typeof env[PR_WEBHOOK_SECRET_ENV] === "string" ? env[PR_WEBHOOK_SECRET_ENV] : "";
  if (!secret) ctx.reject(503, "webhook_unconfigured", "The PR webhook is enabled but its secret is not configured");
  const text = await ctx.readText(ctx.req, WEBHOOK_BODY_LIMIT, () => ctx.reject(413, "too_large", "Request is too large"));
  const check = await verifyWebhook({
    rawBody: text,
    signature256: ctx.req.headers["x-hub-signature-256"],
    secret,
  });
  if (!check.ok) ctx.reject(401, "webhook_signature", "Bad webhook signature");
  const parsedEvent = parseEvent(ctx.req.headers, text);
  if (parsedEvent.ignored) return ctx.json(ctx.res, 200, { ok: true, ignored: true });
  const queued = queueAttachedGithubReview(ctx.store, parsedEvent, env);
  const result = legacy && parsedEvent.event === "pull_request" ? await handlePrWebhookPayload(ctx.store, parsedEvent.payload, {
    nowMs: Date.now(),
    webhook: { rawBody: text, signature256: ctx.req.headers["x-hub-signature-256"], env },
  }) : null;
  if (queued.length) {
    // Other PRs in the same check-suite delivery can still have a static
    // binding. Keep their existing success/failure response guarantees.
    let review;
    try { review = await maybeDispatchGithubReview(ctx.store, parsedEvent, env, queued); }
    catch { return ctx.json(ctx.res, 503, { ok: false, reason: "review_evidence_unavailable" }); }
    return ctx.json(ctx.res, 202, { ok: true, queued, ...(review.length ? { review } : {}) });
  }
  let review;
  try { review = await maybeDispatchGithubReview(ctx.store, parsedEvent, env); }
  catch { return ctx.json(ctx.res, 503, { ok: false, reason: "review_evidence_unavailable" }); }
  if (!result?.ok) return ctx.json(ctx.res, 200, review.length ? { ok: true, review }
    : { ok: true, ignored: true, ...(result?.reason ? { reason: result.reason } : {}) });
  // Minimal by design: claim id, PR number, and state. Nothing else.
  return ctx.json(ctx.res, 200, {
    ok: true,
    event: "pull_request",
    action: result.action,
    linked: result.linked ? result.linked.claimId : null,
    settled: result.settled.map(entry => ({ claimId: entry.claimId, outcome: entry.outcome })),
    ...(review.length ? { review } : {}),
  });
}

export const PR_WEBHOOK_ROUTES = Object.freeze([
  Object.freeze({
    id: "pr.webhook", method: "POST", path: "/api/github/pr-webhook",
    auth: "none", capability: null, scope: "worker", handler: postPrWebhook,
    schema: { body: { type: "object" }, response: { type: "object" } },
    events: [],
  }),
]);

// Names the operator records when enabling the webhook. Exported so the
// ops doc and the route stay in sync; the VALUE never enters the repo.
export const PR_WEBHOOK_OPS = Object.freeze({ flag: PR_WEBHOOK_FLAG, secretEnv: PR_WEBHOOK_SECRET_ENV });
