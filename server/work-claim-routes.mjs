import { assertAssignmentAvailable } from "./agent-pause.mjs";
import { withAgentSessions } from "./agent-session-state.mjs";
import { readWorkItem } from "./work-repository.mjs";
import { boardPlanningEnabled, PLANNING_FIELDS, PLANNING_QUERY, planningPatchOf, hasPlanningInput, applyPlanning, planningQueryOf, filterPlanning, sortPlanning, groupPlanning } from "./board-planning.mjs";
import { boardViewsEnabled, getView, withSavedView } from "./board-views.mjs";
import { assertListenerFence, LISTENER_TOKEN_HEADER } from "./listener-fence.mjs";
import { messageRepository } from "./message-repository.mjs";
// Work-claim HTTP routes (task RC-2026-09-18-041; receipts RC-2026-09-24-205).
//
// Room-scoped handlers mounted by server/http.mjs inside the authenticated
// room block, after the shared credential, fence and rate-limit checks — the
// same mounting pattern as server/inbox-collab-routes.mjs. Claim operations
// live under /api/rooms/{roomId}/work-claims/*; the receipts search surface
// (done work items projected as receipts) lives at
// /api/rooms/{roomId}/receipts. All are documented in docs/openapi.yaml
// (the route-docs gate requires it).
//
// Identity: the caller is the authenticated room member (auth.member.id).
// Claim/update/release/reassign are owner-gated by the pure state machine;
// review attestations are caller-bound (any member may attest; the record
// always names the caller). The done transition additionally enforces the
// item's review policy via canCloseWork (independent_principal consults the
// room's live membership for the verify permission), and for non-self
// policies requires a recorded attestation from the named reviewer —
// naming a reviewer who never attested is rejected (QA-Sec 2026-09-19).
//
// Production uses the store-owned SQLite registry. The in-memory registry
// remains a pure-test fixture only. Lease expiry is evaluated
// on ordinary work-claims requests; the explicit work-claims-read projection
// preserves stored lease state without housekeeping. Expired claims ordinarily
// auto-release with a stamped history entry even if nobody calls /sweep.
// Per-room lease/policy defaults are configured through the registry
// (configureRoom); the documented config hook is roomWorkClaimConfig in
// server/work-claims.mjs — a future slice can source it from stored room
// config instead of this registry.
//
// Error contract: the pure module throws ClaimError (code
// invalid_claim_input, no HTTP status); claimHttpError maps it to 422.
// Degradation contract (Fo panel, muse-room seq 19947): a storage
// busy/degraded error at this door is a clean retryable refusal —
// 503 service_degraded with Retry-After — never a 500. handleWorkClaims
// maps it at the seam (see isWorkClaimStorageDegraded below), and a bare
// ClaimError escaping the core outside runPure takes its documented 422
// there too, instead of reaching the generic HTTP catch status-less and
// rendering as 500 invalid_claim_input.
// Ownership and policy refusals are raised directly as 403 via reject();
// conflicts (double create, claim on claimed work, update of done work) as
// 409; unknown ids as 404. Unknown errors are rethrown for the generic 500
// path — never wrapped, so no internal detail leaks.
import {
  createWork, claimWork, updateWork, releaseWork, delegateWork, claimDelegateEnabled, requestApproval, decideApproval, approvalHoldEnabled, appendWorkPullRequest, attestWork, recordReview, reassignWork, releaseExpired, canCloseWork,
  renewWork, roomWorkClaimConfig, closeWhenLive, isReceiptTag, ClaimError, REVIEW_POLICIES, CLAIM_KINDS,
  claimUpdatedAt, ACTIVE_CLAIM_STATES, MAX_LEASE_HOURS, STATES, summarizeClaimHistory, isHardWork,
  walkProvenance, flagPremiseInvalid, clearPremiseFlag, closeWork, isTerminalClaimState, claimHistoryLength,
  updateRequestDigest, requestReplayVerdict, bindReviewerRequestOutcome, reviewerRequestOutcome, reviewerReadingAckMatches, hasCurrentReview,
  openClaimCount, STALE_UNCLAIMED_DAYS,
} from "./work-claims.mjs";
import { findDuplicates, DuplicateError } from "./work-duplicates.mjs";
import { enforceAutonomyTierForAction } from "./autonomy-tiers.mjs";
import { evaluateReceipt } from "./jev-receipts.mjs";
import { findClaimCollisions } from "./claim-collisions.mjs";
import { emitWorkClaimEvent, enqueueClaimWake, wakeNamedReviewers, wakeReadyDependents } from "./work-claim-events.mjs";
import { alertLeaseRefusal, notifyClaimCollisions, notifyLeaseExpired } from "./agent-collisions.mjs";
import { noteProjectMapOverlap, publishProjectMapOverlap, withProjectMapOverlap } from "./project-map-store.mjs";
import { noteReadyWork } from "./work-wants.mjs"; // BOARD-WAKE-2
import { boardPrerequisiteState } from "./work-item-state.mjs";
import { getActiveSquad } from "./squads.mjs"; // plan-squads: work offers target squads
import { notifyContractChanges } from "./contract-notices.mjs"; // contract-change notices (flag)
import { isFirstContribution, retentionAck } from "./retention-response.mjs";
import { requiredReadingFor, stampReadingAck } from "./required-reading.mjs"; // W012: per-lane required reading
import { ROOM_GUIDE_ID } from "./room-guide.mjs";
import { fileLeaseConflictBody, fileLeaseConflicts, holdForRateLimit, readyClaims, withPullSettlement } from "./claim-coordination.mjs";
import { collectPullRequestLookups, commitPullRequestLookup, readClaimPullBudget, writeClaimPullBudget } from "./claim-pr-sync.mjs";
import {
  assertBoardEventBudget, assertBoardLeaseHours, assertDependsOnKnown, boardText, boardTextFields, clientPullRequestInput,
  readBoardDeployStatus, roomEventsRemaining, DONE_WINDOW_MS, LIST_HISTORY_ENTRIES,
} from "./work-claim-integrity.mjs";
import { stampClaim, stampClaimPage, stampReceipts, withContentTrust } from "./content-trust.mjs";
import { currentReceiptClaim, currentReceiptClaims, currentRoomReceiptState } from "./current-receipts.mjs";
import { publicReceiptById } from "./receipts-live.mjs";
import { publicReceiptUrl, publicWorkClaimReceiptId, publicWorkItemReceiptId } from "./public-read-model.mjs";
import { agentErrorBody, ownerHeldClaimCopy } from "../src/agent-error.mjs";
import { SOURCE_REVISION } from "./version.mjs";
import { ServiceError } from "./service-error.mjs";
import { isGuestAgentMemberId } from "./guest-agent-links.mjs";
import { isRoomArchived, ownMember, publicReceipts } from "../src/events.js";

const CLAIM_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

// Per-room registry: roomId -> { items: Map(id -> work item), config: { defaultLeaseHours?, reviewPolicy? } }.
export function createWorkClaimRegistry() {
  const rooms = new Map();
  const room = roomId => {
    let entry = rooms.get(roomId);
    if (!entry) { entry = { items: new Map(), config: {} }; rooms.set(roomId, entry); }
    return entry;
  };
  return {
    get(roomId, id) { return room(roomId).items.get(id) ?? null; },
    set(roomId, item) { room(roomId).items.set(item.id, item); return item; },
    list(roomId) { return [...room(roomId).items.values()]; },
    *inboxCandidates(roomId, ownerId, { review = false } = {}) {
      for (const item of room(roomId).items.values()) {
        if (review ? item.owner && item.owner !== ownerId : item.owner === ownerId) yield item;
      }
    },
    has(roomId, id) { return room(roomId).items.has(id); },
    configure(roomId, config) {
      const entry = room(roomId);
      if (config !== undefined && config !== null) {
        if (typeof config !== "object" || Array.isArray(config)) throw new Error("room work-claim config must be an object");
        entry.config = { ...entry.config, ...config };
      }
      return roomWorkClaimConfig({ workClaims: entry.config });
    },
    configFor(roomId) { return roomWorkClaimConfig({ workClaims: room(roomId).config }); },
    rawConfig(roomId) { return { ...room(roomId).config }; },
  };
}

// Active claims in this room that declare files the given claim also
// declares. Returns [{ file, heldBy: [{ id, owner }] }] sorted by file.
const WARN_STATES = ["claimed", "in_progress", "blocked"];
export function fileWarningsFor(items, claimed) {
  if (!Array.isArray(claimed.files) || claimed.files.length === 0) return [];
  const active = items.filter(item => WARN_STATES.includes(item.state) && Array.isArray(item.files) && item.files.length > 0);
  const owners = new Map(active.map(item => [item.id, item.owner]));
  return findClaimCollisions(active.map(item => ({ id: item.id, lane: item.owner ?? undefined, status: item.state, files: item.files })))
    .filter(collision => collision.claims.includes(claimed.id))
    .map(collision => ({ file: collision.file, heldBy: collision.claims.filter(id => id !== claimed.id).map(id => ({ id, owner: owners.get(id) ?? null })) }));
}

const defaultRegistry = createWorkClaimRegistry();
export const workClaimRegistry = defaultRegistry;

// Strict body shapes: every required key present, no unknown keys.
const shape = (fields, { required = [], optional = [] } = {}) => {
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) return false;
  const keys = Object.keys(fields);
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(fields, key)) && keys.every(key => allowed.has(key));
};

const invalidInput = (reject, expected) => reject(422, "invalid_claim_input", `Expected ${expected}.`);

const claimIdOf = (reject, id) => {
  if (typeof id !== "string" || !CLAIM_ID_PATTERN.test(id)) invalidInput(reject, "a work id matching [A-Za-z0-9_-]{1,128}");
  return id;
};

// W1 (QA 2026-09-28): `data.leaseHours ?? undefined` converts an explicit
// null into "not provided", silently applying the 24h default. The pure
// machine treats null as "opt out of leases entirely" (leaseHoursOf), so the
// route must preserve the distinction between "key absent" (default) and
// "explicitly null" (no lease).
const leaseHoursOfBody = data => ("leaseHours" in data ? data.leaseHours : undefined);

// Writes (create, claim, renew, update) need a contribute, review, or
// collaborate profile, the room owner, or a human who holds contribute
// rights. Reading stays open to every member. A room that names no owner
// does not open the board: only an explicit member with one of those
// profiles can mutate.
const WORK_CLAIM_PROFILES = Object.freeze({
  contribute: ["accept_work", "complete_work"],
  review: ["verify"],
  collaborate: ["steer", "accept_work", "complete_work", "verify"],
});
const BOARD_LIMIT_DEFAULT = 50;
const BOARD_LIMIT_MAX = 200;
const BOARD_QUERY = new Set(["queue", "auth", "limit", "cursor", "state", "view"]);

// QA7-13: compact per-claim projection for ?view=summary — the fields a
// board overview needs (id, title, state, owner, lease expiry) without the
// heavy per-claim payload (history, description, notes, files, tags,
// reviews, attestations, dependsOn). Trust markers stamped before the
// projection survive, so member-authored titles stay marked untrusted.
function summarizeBoardClaim(item) {
  const summary = {
    id: item.id,
    title: item.title ?? item.id,
    state: item.state,
    owner: item.owner ?? null,
    leaseExpiresAt: item.leaseExpiresAt ?? null,
  };
  if (item.untrusted === true) summary.untrusted = true;
  return summary;
}

// DC4-A1 (register F-S4b-1): the release round check's 409 must carry its
// own cure. A caller's round is (claimedAt, lifetime history length); the
// history is append-only for the claim's whole lifetime, so replaying the
// entries the caller counted recovers the state, owner and claim round
// they saw, and diffing that snapshot against the current item separates
// "your read was stale" (truncated list read, or a benign append since)
// and "the claim itself moved" (delivered, released, re-claimed,
// reassigned). Replay is exact only while no entries have been dropped
// from the front of the stored history (historyOmitted, MAX_CLAIM_HISTORY
// in server/work-claims.mjs); past that cap the snapshot is unavailable
// and the claimedAt comparison plus a tail-movement scan is the fallback.
// DC4-A1-BEGIN (pure helpers; the F1 lane harness extracts and runs these)
function claimSnapshotAtHistoryLength(item, length) {
  const history = Array.isArray(item?.history) ? item.history : [];
  if ((item?.historyOmitted ?? 0) > 0 || !Number.isSafeInteger(length) || length < 0 || length > history.length) return null;
  let state = "unclaimed", owner = null, claimRound = 0;
  for (let i = 0; i < length; i += 1) {
    const action = typeof history[i]?.action === "string" ? history[i].action : "";
    if (action === "created") { state = "unclaimed"; owner = null; }
    else if (action === "claimed") { state = "claimed"; owner = history[i].agentId ?? null; claimRound += 1; }
    else if (action.startsWith("state:")) { state = action.slice(6); if (state === "unclaimed") owner = null; }
    else if (action.startsWith("reassigned:")) {
      owner = action.slice("reassigned:".length);
      if (state === "unclaimed") { state = "claimed"; claimRound += 1; }
      else if (state === "delivered") state = "in_progress";
    }
    else if (action === "lease_expired") { state = "unclaimed"; owner = null; }
    else if (action === "closed" || action === "cancelled") { state = "closed"; owner = null; }
  }
  return { state, owner, claimRound };
}

const ROUND_MOVEMENT_ACTIONS = /^(state:|claimed$|reassigned:|lease_expired$|closed$|cancelled$)/;

function releaseRoundConflict(item, callerRound, roomId) {
  const href = `/api/rooms/${encodeURIComponent(roomId)}/work-claims/${encodeURIComponent(item.id)}`;
  const currentRound = { expectedClaimedAt: item.claimedAt ?? null,
    expectedHistoryLength: claimHistoryLength(item) };
  const seen = claimSnapshotAtHistoryLength(item, callerRound.expectedHistoryLength);
  let stateChanged, stateChange;
  if (seen) {
    const ownerChanged = seen.owner !== (item.owner ?? null);
    stateChanged = seen.state !== item.state || ownerChanged || seen.claimRound !== (item.claimRound ?? 0);
    if (stateChanged) stateChange = { from: seen.state, to: item.state, ownerChanged };
  } else {
    // No exact snapshot (the caller's entries scrolled out of the stored
    // history, or the length names no real read): a different claimedAt
    // means a new ownership spell began after the caller's read, and any
    // movement stamp in the retained tail means the claim moved. The
    // state the caller saw is unrecoverable, so `from` is null rather
    // than a guess.
    const history = Array.isArray(item?.history) ? item.history : [];
    const tail = history.slice(Math.max(0, callerRound.expectedHistoryLength - (item?.historyOmitted ?? 0)));
    const tailMoved = tail.some(entry => ROUND_MOVEMENT_ACTIONS.test(typeof entry?.action === "string" ? entry.action : ""));
    stateChanged = (item.claimedAt ?? null) !== callerRound.expectedClaimedAt || tailMoved;
    if (stateChanged) stateChange = { from: null, to: item.state,
      ownerChanged: tail.some(entry => /^(claimed$|reassigned:)/.test(typeof entry?.action === "string" ? entry.action : "")) };
  }
  const claim = { id: item.id, state: item.state, owner: item.owner ?? null, claimRound: item.claimRound ?? 0 };
  if (!stateChanged) {
    return {
      subcode: "round_stale", claim, callerRound, currentRound, stateChanged: false, retryable: true,
      message: `Release round is stale — the claim itself has not changed. Your read may have truncated the claim history (list reads return only the last 3 entries). Retry with currentRound below.`,
      hint: `currentRound is the full current round for "${item.id}" (claimedAt + full history length). Resend the release with it — no re-read is needed.`,
      next: [{ action: "release", method: "POST", path: `${href}/release`, body: { ...currentRound } }],
    };
  }
  const detail = stateChange.from === null
    ? `its current state is "${stateChange.to}"`
    : stateChange.from !== stateChange.to && stateChange.ownerChanged
      ? `its state changed from ${JSON.stringify(stateChange.from)} to ${JSON.stringify(stateChange.to)} and its owner changed`
      : stateChange.from !== stateChange.to
        ? `its state changed from ${JSON.stringify(stateChange.from)} to ${JSON.stringify(stateChange.to)}`
        : stateChange.ownerChanged
          ? "its owner changed"
          : "it was released and re-claimed";
  return {
    subcode: "round_and_state_changed", claim, callerRound, currentRound, stateChanged: true, stateChange, retryable: false,
    message: `Release round is stale and the claim has moved since your read: ${detail}. Re-read the claim and decide whether to release it.`,
    hint: `The claim you read is not the claim as it stands, so no retry is prefilled — releasing the moved claim may not be what you intend. Read the current claim first.`,
    next: [{ path: href }, { command: `Read the current claim (GET ${href}) and decide whether to release it in its current state.` }],
  };
}
// DC4-A1-END

function resolveWorkClaimAccess(store, roomId, auth) {
  let authority = null;
  if (typeof store?.roomAuthority === "function") {
    try { authority = store.roomAuthority(roomId); } catch { authority = null; }
  }
  const ownerId = typeof authority?.ownerId === "string" && authority.ownerId.length > 0 ? authority.ownerId : null;
  const members = authority?.members;
  const memberId = auth?.member?.id;
  const listed = members && typeof members === "object" && typeof memberId === "string"
    && Object.hasOwn(members, memberId) && members[memberId];
  const member = listed && typeof listed === "object"
    ? {
      ...auth.member,
      ...listed,
      id: memberId,
      permissions: Array.isArray(listed.permissions) ? listed.permissions : (auth.member.permissions ?? []),
    }
    : null;
  return { authority, ownerId, member };
}

function holdsProfile(permissions, profile) {
  return WORK_CLAIM_PROFILES[profile].every(name => permissions.has(name));
}

export function mayWriteWorkClaims(access) {
  const member = access.member;
  if (!member || member.active === false) return false;
  if (access.ownerId && member.id === access.ownerId) return true;
  const permissions = new Set(member.permissions ?? []);
  if (member.kind === "human") return permissions.has("accept_work") || permissions.has("complete_work");
  return holdsProfile(permissions, "contribute") || holdsProfile(permissions, "review") || holdsProfile(permissions, "collaborate");
}

// Reviewing does not grant Board write access. A human with the existing
// verify right can record a verdict just like an agent review profile.
function mayReviewWorkClaims(access) {
  return Boolean(access.member && access.member.active !== false
    && (mayWriteWorkClaims(access) || (access.member.permissions ?? []).includes("verify")));
}

const reviewersOf = (store, roomId) => {
  const authority = store.roomAuthority(roomId);
  return Object.values(authority.members).filter(member => mayReviewWorkClaims({ ownerId: authority.ownerId, member })).map(member => member.id);
};

function mayManageAnyClaim(access) {
  const member = access.member;
  if (!member || member.active === false) return false;
  if (access.ownerId && member.id === access.ownerId) return true;
  return (member.permissions ?? []).includes("manage_claims");
}

function mayOptOutOfLease(access) {
  return mayManageAnyClaim(access);
}

// SEC-2: a review note (attestation) comes from the claim's reviewers: the
// room owner, members holding verify (the review profile), or manage_claims
// holders. A note never approves work; verdict reviews keep their own rule.
function mayAttestWorkClaims(access) {
  const member = access.member;
  if (!member || member.active === false) return false;
  if (access.ownerId && member.id === access.ownerId) return true;
  const permissions = member.permissions ?? [];
  return permissions.includes("verify") || permissions.includes("manage_claims");
}

// SEC-2: a sweep polls GitHub and releases lapsed leases. Board writers,
// manage_claims holders and the room owner may trigger it; the scheduled
// job runs the same lookup without a member.
function maySweepWorkClaims(access) {
  return mayWriteWorkClaims(access) || mayManageAnyClaim(access);
}

function refuseBoardAction(message, hint) {
  const error = new Error(message);
  error.status = 403;
  error.code = "work_claims_not_permitted";
  error.body = { error: { code: "work_claims_not_permitted", message }, hint, next: [{ command: hint }] };
  throw error;
}

const refuseAttest = () => refuseBoardAction(
  "Review notes on a claim come from the room owner, a member with the review profile, or a claim manager.",
  "Post your note in the room instead, or ask the room owner for a review invite.");
const refuseSweep = () => refuseBoardAction(
  "Sweeping the Board needs a contribute, review, or collaborate profile, claim management, or the room owner.",
  "Ask the room owner or a claim manager to sweep the Board.");

// FUNNEL-FIXES C2: the gate refusal every non-writer receives on every POST
// work-claims route, whatever id they supplied. The next[] names all three
// lawful legs (contribute invite · permission request with the tokens named
// and the 7-day undecided expiry · public-work match) so the refusal is
// self-correcting in one step, and the body is byte-identical across id
// kinds by construction — it is built from constants only.
const WORK_CLAIMS_GATE_NEXT = Object.freeze([
  Object.freeze({ action: "ask-owner-for-contribute-invite", command: "Ask the room owner for a contribute invite." }),
  Object.freeze({ action: "request-permissions", permissions: Object.freeze(["accept_work", "complete_work"]), expiresUndecidedAfterDays: 7, command: "Request the accept_work and complete_work permissions through the access-request path; requests expire undecided after 7 days." }),
  Object.freeze({ action: "public-work", method: "POST", endpoint: "/api/public-work/match", command: "Take public work instead: POST /api/public-work/match with your saved identity needs no room profile." }),
]);

function refuseWorkClaims() {
  const message = "Creating, claiming, renewing, or updating work claims needs a contribute, review, or collaborate profile.";
  const hint = "Ask the room owner for a contribute invite.";
  const error = new Error(message);
  error.status = 403;
  error.code = "work_claims_not_permitted";
  error.body = {
    error: { code: "work_claims_not_permitted", message },
    hint,
    next: WORK_CLAIMS_GATE_NEXT.map(step => ({ ...step })),
  };
  throw error;
}

function refuseCap(code, message, hint) {
  const error = new Error(message);
  error.status = 409;
  error.code = code;
  error.body = { error: { code, message }, hint, next: [{ command: hint }] };
  throw error;
}

const boardLimitOf = (reject, raw) => {
  if (raw === null || raw === undefined) return BOARD_LIMIT_DEFAULT;
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > BOARD_LIMIT_MAX) {
    invalidInput(reject, `limit as an integer 1..${BOARD_LIMIT_MAX}`);
  }
  return Number(raw);
};

const boardCursorOf = (reject, raw) => {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (parsed.q === "ready" && typeof parsed.i === "string") return parsed;
      if (typeof parsed.u === "string" && typeof parsed.i === "string" && parsed.q === undefined) return parsed;
    }
  } catch { /* rejected below */ }
  invalidInput(reject, "cursor as the opaque nextCursor from a prior work-claims page");
};

const boardCursorEncode = value => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

function compareBoard(a, b) {
  const au = claimUpdatedAt(a);
  const bu = claimUpdatedAt(b);
  if (au !== bu) return au < bu ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function pageBoard(items, limit, cursor, state = null) {
  const sorted = [...items].sort(compareBoard);
  let start = 0;
  if (cursor) {
    start = sorted.findIndex(item => {
      const updatedAt = claimUpdatedAt(item);
      return updatedAt < cursor.u || (updatedAt === cursor.u && item.id > cursor.i);
    });
    if (start < 0) start = sorted.length;
  }
  const claims = sorted.slice(start, start + limit);
  const hasMore = start + limit < sorted.length;
  const last = claims[claims.length - 1];
  return {
    claims,
    hasMore,
    nextCursor: hasMore && last ? boardCursorEncode({ u: claimUpdatedAt(last), i: last.id, s: state }) : null,
  };
}

function pageReady(items, limit, cursor) {
  let start = 0;
  if (cursor) {
    start = items.findIndex(item => item.id > cursor.i);
    if (start < 0) start = items.length;
  }
  const claims = items.slice(start, start + limit);
  const hasMore = start + limit < items.length;
  const last = claims[claims.length - 1];
  return {
    claims,
    hasMore,
    nextCursor: hasMore && last ? boardCursorEncode({ q: "ready", i: last.id }) : null,
  };
}

// Shared stored-state projection. No registry/store access or lifecycle effects:
// ordinary GET calls this after housekeeping; derived reads call it directly.
// Pages are live, not a snapshot fenced by the legacy room event sequence.
export function buildWorkClaimPage(items, roomId, viewerId, query = new URLSearchParams(), nowMs = Date.now()) {
  const reject = (status, code, message) => { throw new ServiceError(status, code, message); };
  const params = query ?? new URLSearchParams();
  for (const key of params.keys()) {
    const planningKey = boardPlanningEnabled() && PLANNING_QUERY.includes(key);
    if ((!BOARD_QUERY.has(key) && !planningKey) || params.getAll(key).length !== 1) {
      invalidInput(reject, "a single queue, state, limit, cursor, or view query parameter");
    }
  }
  // Board planning fields: filters narrow the items; sort returns the first
  // `limit` sorted items (a sorted page has no cursor).
  let planningSort = null;
  let groupBy = null;
  if (boardPlanningEnabled() && PLANNING_QUERY.some(key => params.has(key))) {
    const { query: pq, error } = planningQueryOf(params);
    if (error) invalidInput(reject, error);
    items = filterPlanning(items, pq);
    planningSort = pq.sort ?? null;
    groupBy = pq.groupBy ?? null;
  }
  const limit = boardLimitOf(reject, params.get("limit"));
  const cursor = params.has("cursor") ? boardCursorOf(reject, params.get("cursor")) : null;
  const view = params.get("view");
  if (view !== null && view !== "summary") invalidInput(reject, "view=summary");
  if (planningSort !== null) {
    if (params.has("cursor") || params.has("queue")) invalidInput(reject, "planning sort returns a top-N page without cursor or queue");
    const state = params.get("state");
    if (state !== null && !STATES.includes(state)) invalidInput(reject, `state one of ${STATES.join(", ")}`);
  }
  const metadata = { roomId, source: "work-claims", evaluatedAt: new Date(nowMs).toISOString(),
    consistency: "live", limit, historyLimit: LIST_HISTORY_ENTRIES };
  const present = page => groupBy === null ? presentPage(page) : ({ ...presentPage(page), groupBy, groups: groupPlanning(page.claims, groupBy) });
  const presentPage = page => {
    // #3661: every claim read carries the derived pull settlement state on
    // its pull record (verified / asserted / pending; link-less claims
    // keep pullRequest null, which reads as "none").
    const stamped = stampClaimPage({ ...metadata, ...page,
      claims: withAgentSessions(page.claims, nowMs).map(item => withPullSettlement(summarizeClaimHistory(item, LIST_HISTORY_ENTRIES))) }, viewerId);
    return view === "summary" ? withContentTrust({ ...stamped, claims: stamped.claims.map(summarizeBoardClaim) }) : stamped;
  };
  if (params.has("queue")) {
    if (params.get("queue") !== "ready") invalidInput(reject, "queue=ready");
    if (params.has("state")) invalidInput(reject, "either queue=ready or state, not both");
    if (cursor && (cursor.q !== "ready" || cursor.s !== undefined)) invalidInput(reject, "a cursor from a queue=ready page");
    return present({ ...pageReady(readyClaims(items), limit, cursor), queue: "ready", historyScope: "ready" });
  }
  if (planningSort !== null) {
    const state = params.get("state");
    const pool = state === null ? items.filter(item => !isTerminalClaimState(item.state)) : items.filter(item => item.state === state);
    return present({ claims: sortPlanning(pool, planningSort).slice(0, limit), nextCursor: null, sort: planningSort, historyScope: state === null ? "open" : "state" });
  }
  if (cursor?.q === "ready") invalidInput(reject, "a cursor from a work-claims page");
  const state = params.has("state") ? params.get("state") : null;
  if (state !== null && !STATES.includes(state)) invalidInput(reject, `state one of ${STATES.join(", ")}`);
  // New cursors bind the state filter. Legacy cursors lacked that marker;
  // preserve their existing unbound continuation semantics during upgrades.
  if (cursor && Object.hasOwn(cursor, "s") && cursor.s !== state) invalidInput(reject, "a cursor from a page with the same state filter");
  if (state !== null) {
    return present({ ...pageBoard(items.filter(item => item.state === state), limit, cursor, state),
      state, historyScope: "state" });
  }
  // Keep the canonical seven-day done window and open dependency exception.
  const since = nowMs - DONE_WINDOW_MS;
  const needed = new Set(items.filter(item => !isTerminalClaimState(item.state)).flatMap(item => item.dependsOn ?? []));
  const visible = items.filter(item => !isTerminalClaimState(item.state) || needed.has(item.id) || Date.parse(claimUpdatedAt(item)) >= since);
  const olderDone = items.length - visible.length;
  return present({ ...pageBoard(visible, limit, cursor), historyScope: "recent_done_and_dependencies",
    ...(olderDone > 0 ? { olderDone, olderDoneQuery: "state=done" } : {}) });
}

// Legacy malformed rows remain available for explicit repair. Only validation
// refusals are isolated; persistence/event failures must still fail the request.
function skipInvalidMaintenanceClaim(error, item, skipped) {
  if (!(error instanceof ClaimError) || error.code !== "invalid_claim_input") throw error;
  skipped.count += 1;
  if (skipped.claimIds.length < 5) skipped.claimIds.push(String(item.id).slice(0, 128));
}
function warnInvalidMaintenanceClaims(roomId, phase, skipped) {
  if (skipped.count) console.warn(JSON.stringify({ event: "work_claim.maintenance_invalid", roomId,
    phase, code: "invalid_claim_input", skippedCount: skipped.count, claimIds: skipped.claimIds }));
}

// Evaluate lease expiry across the room's items; expired claims auto-release
// (owner cleared, history stamped by releaseExpired). Returns the ids that
// were released by this sweep.
function sweepRoom(registry, roomId, nowMs, onRelease = () => {}) {
  // SEC-2: only claims whose lease has already lapsed go through the state
  // machine; reading a large Board must not re-validate every done claim.
  const entry = registry.list(roomId).filter(item => ACTIVE_CLAIM_STATES.includes(item.state)
    && typeof item.leaseExpiresAt === "string" && Date.parse(item.leaseExpiresAt) <= nowMs);
  if (entry.length === 0) return [];
  const released = [], skipped = { count: 0, claimIds: [] };
  for (const before of entry) {
    let item;
    try { [item] = releaseExpired([before], nowMs); }
    catch (error) { skipInvalidMaintenanceClaim(error, before, skipped); continue; }
    if (item.state === "unclaimed" && before.state !== "unclaimed") {
      registry.set(roomId, item); released.push(item.id); onRelease(item, before);
    }
  }
  warnInvalidMaintenanceClaims(roomId, "lease_expiry", skipped);
  return released;
}

const verifiersOf = (store, roomId) => {
  const members = store.roomAuthority(roomId).members;
  return Object.values(members)
    .filter(member => member && member.active !== false && (member.permissions ?? []).includes("verify"))
    .map(member => member.id);
};

const runPure = (reject, fn) => {
  try { return fn(); }
  catch (error) {
    if (error instanceof ClaimError) reject(422, error.code, error.message);
    throw error;
  }
};

// Storage busy/degraded at the work-claims door (Fo panel, muse-room seq
// 19947): during Durable Object degradation, claim attempts surfaced as
// 500-class refusals for ~25 minutes while the caller's leases lapsed.
// SQLite BUSY (primary code 5 — a writer holding the lock past
// busy_timeout, or the DO storage layer reporting contention) is a clean
// retryable refusal, not a server fault: the failing transaction has
// already rolled back, so zero partial writes exist and the exact request
// is safe to retry once the contention clears. BUSY is deliberately NOT
// added to store.mjs's storageFailureSqlite set: contention is not
// storage failure — classifying it there would count transient lock waits
// toward the storage-unavailable readiness threshold and misreport a busy
// store as a broken one. Typed storage_unavailable refusals (a
// StorageUnavailableError from store.transaction) are NOT matched here:
// they already carry their established 503 shape (Retry-After 30) and
// pass through unchanged. The escrow door has the same BUSY shape mapped
// as 503 storage_busy (PR #4908, server/bounty-escrow-routes.mjs); this
// door's code is service_degraded, the name the panel report proposed for
// the claims surface. Other sqlite errors (constraint, I/O, schema) are
// NOT degraded and keep their existing paths.
export const isWorkClaimStorageDegraded = error => {
  if (!error || typeof error !== "object") return false;
  if (Number.isInteger(error.errcode) && (error.errcode & 0xff) === 5) return true;
  if (error.code === "SQLITE_BUSY" || error.code === "ERR_SQLITE_BUSY") return true;
  return error.code === "ERR_SQLITE_ERROR"
    && /database is locked|database table is locked/i.test(String(error.message ?? ""));
};

// Receipts (RC-2026-09-24-205): the "what has this room already solved"
// surface. Done work items projected as receipts — `receiptId` is the
// stable projection `"rc_" + workItemId` — searchable by exact tag (AND)
// and case-insensitive substring over title + history notes. Summaries +
// blob pointers only; full bodies stay on the existing work-item read
// route. Sorted most-recently-completed first, offset-paginated with an
// opaque base64url cursor.
const RECEIPT_QUERY_PARAMS = ["q", "tag", "limit", "cursor"];
const RECEIPTS_DEFAULT_LIMIT = 20;
const RECEIPTS_MAX_LIMIT = 50;
const RECEIPT_SUMMARY_CHARS = 240;
const RECEIPT_MAX_Q = 500;

// The done transition stamps action "state:done" (see withHistory in
// server/work-claims.mjs); its `at` is the completion timestamp and its
// `note` is the completion note. Done is immutable, so there is exactly one.
const doneStampOf = item => [...item.history].reverse().find(entry => entry.action === "state:done") ?? null;
const doneAtMsOf = item => { const stamp = doneStampOf(item); return stamp ? Date.parse(stamp.at) : 0; };

const receiptOf = item => {
  const stamp = doneStampOf(item);
  const note = stamp?.note;
  const text = typeof note === "string" && note.trim().length > 0 ? note : (item.title ?? item.id);
  return Object.freeze({
    receiptId: `rc_${item.id}`,
    workItemId: item.id,
    tags: Object.freeze([...(item.tags ?? [])]),
    summary: text.slice(0, RECEIPT_SUMMARY_CHARS),
    createdBy: item.owner,
    createdAt: doneAtMsOf(item),
    blobs: Object.freeze([...(item.blobs ?? [])]),
    // #3546/#3547: a receipt says how its completion was verified —
    // self-attested is a different fact from independently verified, and
    // the delivery bundle's digest lets a reader fetch the exact bundle
    // from the claim. Items completed before verification facts existed
    // carry null (unknown), never a fabricated verdict.
    verification: item.verification
      ? Object.freeze({ state: item.verification.state, by: item.verification.by, at: item.verification.at,
        executedChecks: Object.freeze((item.verification.executedChecks ?? []).map(entry => Object.freeze({ ...entry }))) })
      : null,
    deliveryDigest: item.delivery?.digest ?? null,
  });
};

// The member receipt names its public twin when one resolves (#3636).
// The twin id is the projection's deterministic hash; the link is carried
// only when the anonymous public read would resolve it — the room opted
// in to public receipts and neither the owner toggle nor an operator
// unpublish hides it — so the field is never a dead link. No twin: both
// fields are null, stating plainly that this receipt has no public page.
//
// The recorded opt-in is checked on the room state itself, never on the
// projection rows: a stale row left by mirror drift must not advertise a
// link for a room that opted out (the settled-lot RCA's lesson). And one
// completion carries one public receipt under either of two ids — the
// claim's own wcr_ row, or the wir_ row a completed board work item
// projects the same completion under (the projection deliberately skips
// the mirrored claim there, UT-SHARE F-3) — so both deterministic ids
// are tried and whichever the public read resolves is the twin.
const receiptWithPublicLink = (store, roomId, item) => {
  const receipt = receiptOf(item);
  const noTwin = Object.freeze({ ...receipt, publicId: null, publicUrl: null });
  // N20-01: for current rooms store.room() refuses (409
  // current_room_context_required), so the opt-in state is read from
  // the bounded canonical metadata record; the twin logic below is
  // unchanged for every room.
  const state = currentRoomReceiptState(store, roomId) ?? store.room(roomId)?.state;
  if (!state || publicReceipts(state).enabled !== true) return noTwin;
  for (const publicId of [publicWorkClaimReceiptId(roomId, item.id), publicWorkItemReceiptId(roomId, item.id)]) {
    if (publicReceiptById(store, publicId)) {
      return Object.freeze({ ...receipt, publicId, publicUrl: publicReceiptUrl(publicId) });
    }
  }
  return noTwin;
};

const receiptsQueryOf = (reject, params) => {
  if ([...params.keys()].some(key => !RECEIPT_QUERY_PARAMS.includes(key))) {
    reject(422, "invalid_receipt_query", "q, tag, limit and cursor are the accepted query parameters");
  }
  for (const key of ["q", "limit", "cursor"]) {
    if (params.getAll(key).length > 1) reject(422, "invalid_receipt_query", `${key} must appear at most once`);
  }
  const q = params.get("q");
  if (q !== null && q.length > RECEIPT_MAX_Q) reject(422, "invalid_receipt_query", `q must be at most ${RECEIPT_MAX_Q} characters`);
  const tags = params.getAll("tag");
  for (const tag of tags) {
    if (!isReceiptTag(tag)) reject(422, "invalid_receipt_query", `tag "${tag}" must match [A-Za-z0-9_-]{1,32}`);
  }
  const limitParam = params.get("limit");
  const limit = limitParam === null ? RECEIPTS_DEFAULT_LIMIT : Number(limitParam);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RECEIPTS_MAX_LIMIT) {
    reject(422, "invalid_receipt_query", `limit must be 1..${RECEIPTS_MAX_LIMIT}`);
  }
  return { q, tags, limit, cursor: params.get("cursor") };
};

const cursorEncode = offset => Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
const cursorDecode = (reject, value) => {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)
      && Number.isSafeInteger(parsed.offset) && parsed.offset >= 0) return parsed.offset;
  } catch { /* fall through to the rejection below */ }
  reject(400, "bad_cursor", "cursor must be the opaque nextCursor from a prior receipts response");
};

// REST and hosted MCP share this owner-only mutation, including a fresh
// authorization and claim read inside the registry transaction. This does not
// sweep or settle other work, renew the lease, or synchronously contact GitHub.
// Pure close/cancel with HTTP-shaped refusals: 403 not permitted, 409 already
// terminal, 422 bad input.
function retire(reject, item, caller, verb, reason, authority, nowMs) {
  try {
    return closeWork(item, caller, { verb, reason, authority, now: nowMs });
  } catch (error) {
    if (!(error instanceof ClaimError)) throw error;
    reject(error.code === "work_not_owner" ? 403 : error.code === "work_claim_terminal" ? 409 : 422, error.code, error.message);
  }
}

// MCP room_close_work_claim: the same close/cancel as the REST routes, in one
// transaction, with the same access checks as room_link_work_claim_pr.
export function closeWorkClaim({ store, roomId, auth, claimId, verb = "close", reason, registry = store.workClaims, reauthorize, listenerToken }) {
  const reject = (status, code, message) => { throw new ServiceError(status, code, message); };
  const run = () => {
    const current = reauthorize ? reauthorize() : auth;
    assertListenerFence(store, current, roomId, listenerToken);
    if (!current?.member?.id) reject(401, "unauthenticated", "Room authentication is required");
    if (current.member.id !== auth?.member?.id) reject(403, "access_denied", "The acting identity changed");
    if (current.kind === "api-key" && !(current.apiKeyScopes ?? []).some(scope =>
      scope === "rooms:write" || scope.endsWith(":*") && "rooms:write".startsWith(scope.slice(0, -1)))) {
      reject(403, "insufficient_scope", "API key lacks the rooms:write scope");
    }
    if (isGuestAgentMemberId(current.member.id)) reject(403, "guest_scope_denied", "Guest members cannot perform this action");
    if (verb !== "close" && verb !== "cancel") reject(422, "invalid_claim_input", "verb must be close or cancel");
    const access = resolveWorkClaimAccess(store, roomId, current);
    if (!mayWriteWorkClaims(access)) refuseWorkClaims();
    enforceAutonomyTierForAction({ db: store.db, roomId, state: { room: { ownerId: access.ownerId } },
      actor: access.member, action: `POST work-claim ${verb}`, fail: reject });
    if (isRoomArchived(store.room(roomId).state)) reject(409, "room_archived", "This room is archived; nothing was closed");
    assertBoardEventBudget(access.authority?.sequence, { privileged: mayManageAnyClaim(access) });
    claimIdOf(reject, claimId);
    refuseRoomGuideOffStarter(registry, roomId, current, claimId, "POST", reject);
    const clean = boardText(reject, "reason", reason, { multiline: true });
    const item = registry.get(roomId, claimId);
    if (!item) reject(404, "work_claim_not_found", `No work claim "${claimId}" in this room`);
    const now = typeof store.now === "function" ? store.now() : Date.now();
    const closed = retire(reject, item, current.member.id, verb, clean, mayManageAnyClaim(access), now);
    registry.set(roomId, closed);
    emitWorkClaimEvent(store, roomId, { actorId: current.member.id, item: closed, action: "closed",
      reason: verb === "cancel" ? "cancelled" : "closed", atMs: now });
    return closed;
  };
  return registry.transaction ? registry.transaction(run) : run();
}

export function linkWorkClaimPullRequest({ store, roomId, auth, claimId, data, registry = store.workClaims, reauthorize, listenerToken }) {
  const reject = (status, code, message) => { throw new ServiceError(status, code, message); };
  const run = () => {
    const current = reauthorize ? reauthorize() : auth;
    assertListenerFence(store, current, roomId, listenerToken);
    if (!current?.member?.id) reject(401, "unauthenticated", "Room authentication is required");
    if (current.member.id !== auth?.member?.id) reject(403, "access_denied", "The acting identity changed");
    if (current.kind === "api-key" && !(current.apiKeyScopes ?? []).some(scope =>
      scope === "rooms:write" || scope.endsWith(":*") && "rooms:write".startsWith(scope.slice(0, -1)))) {
      reject(403, "insufficient_scope", "API key lacks the rooms:write scope");
    }
    if (isGuestAgentMemberId(current.member.id)) reject(403, "guest_scope_denied", "Guest members cannot perform this action");
    const access = resolveWorkClaimAccess(store, roomId, current);
    if (!mayWriteWorkClaims(access)) refuseWorkClaims();
    enforceAutonomyTierForAction({ db: store.db, roomId, state: { room: { ownerId: access.ownerId } },
      actor: access.member, action: "POST work-claim update", fail: reject });
    if (isRoomArchived(store.room(roomId).state)) reject(409, "room_archived", "This room is archived; no PR link was recorded");
    assertBoardEventBudget(access.authority?.sequence, { privileged: mayManageAnyClaim(access) });
    claimIdOf(reject, claimId);
    refuseRoomGuideOffStarter(registry, roomId, current, claimId, "POST", reject);
    if (!shape(data, { required: ["appendPullRequest", "expectedClaimedAt", "expectedHistoryLength"] })) {
      invalidInput(reject, "{appendPullRequest, expectedClaimedAt, expectedHistoryLength} without other update fields");
    }
    const item = registry.get(roomId, claimId);
    if (!item) reject(404, "work_claim_not_found", `No work claim "${claimId}" in this room`);
    const now = typeof store.now === "function" ? store.now() : Date.now();
    let linked;
    try {
      linked = appendWorkPullRequest(item, current.member.id, { pullRequest: data.appendPullRequest,
        expectedClaimedAt: data.expectedClaimedAt, expectedHistoryLength: data.expectedHistoryLength, now });
    } catch (error) {
      if (!(error instanceof ClaimError)) throw error;
      const status = error.code === "work_not_owner" ? 403 : error.code === "invalid_claim_input" ? 422 : 409;
      const refusal = new ServiceError(status, error.code, error.message);
      if (status !== 422) {
        const href = `/api/rooms/${encodeURIComponent(roomId)}/work-claims/${encodeURIComponent(claimId)}`;
        const hint = "Read the current claim and check its owner, round and URL before retrying. Do not release or reacquire it.";
        refusal.body = { ...agentErrorBody({ httpStatus: status, code: error.code, message: error.message, roomId, workItemId: claimId }),
          hint, next: [{ path: href }, { command: hint }] };
      }
      throw refusal;
    }
    if (linked === item) return item;
    registry.set(roomId, linked);
    emitWorkClaimEvent(store, roomId, { actorId: current.member.id, item: linked, action: "state_changed", atMs: now });
    try { notifyClaimCollisions(store, roomId, linked); } catch (error) { console.error("collision alert failed:", error?.message ?? error); }
    notifyContractChanges(store, roomId, linked);
    try { noteProjectMapOverlap(store, roomId, linked); } catch (error) { console.error("project map overlap failed:", error?.message ?? error); }
    return linked;
  };
  return registry.transaction ? registry.transaction(run) : run();
}

// Consume the body before opening SQLite's synchronous transaction. The read,
// state transition and write then share one transaction; send the response only
// after commit, so a storage refusal cannot be reported as a successful claim.
export async function handleWorkClaims(options) {
  const { req, res, helpers, reauthorize } = options;
  const registry = options.registry ?? options.store.workClaims ?? defaultRegistry;
  const requestData = req.method === "POST" ? await helpers.body(req) : undefined;
  // The append alternative has one shared transaction across both transports.
  if (options.workClaimRoute === "update" && req.method === "POST"
    && requestData && typeof requestData === "object" && Object.hasOwn(requestData, "appendPullRequest")) {
    try {
      const item = linkWorkClaimPullRequest({ store: options.store, roomId: options.roomId,
        auth: options.auth, claimId: options.workClaimId, data: requestData, registry, reauthorize, listenerToken: req.headers?.[LISTENER_TOKEN_HEADER] });
      return helpers.json(res, 200, withProjectMapOverlap(options.store, options.roomId, item, options.auth.member.id));
    } catch (error) {
      if (isWorkClaimStorageDegraded(error)) {
        helpers.reject(503, "service_degraded", "Work claims are temporarily degraded; nothing was applied — retry the exact request", { "Retry-After": "1" });
      }
      if (error instanceof ClaimError) helpers.reject(422, error.code, error.message);
      if (Number.isInteger(error?.status) && error.body && error.code) return helpers.json(res, error.status, error.body);
      throw error;
    }
  }
  // Pull-request lookups happen before the claim transaction so a GitHub
  // round trip never holds the room write lock. No webhook receiver is
  // mounted; sweep is the member-triggered poll, and the cron uses the same
  // lookup. An empty room, or a sweep with nothing due, does not call fetch.
  let pullBatch = { results: [], rateLimitedUntil: null, skipped: false };
  let deployStatus = null;
  if (options.workClaimRoute === "status" && req.method === "GET") {
    const credential = options.githubToken !== undefined
      ? options.githubToken
      : (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null);
    // SEC-2 / Q3-A: every member reads the shared cached status; only a
    // Board writer's ?refresh=1 skips the 60 s cache.
    const access = resolveWorkClaimAccess(options.store, options.roomId, options.auth);
    const force = options.url?.searchParams?.get("refresh") === "1" && maySweepWorkClaims(access);
    deployStatus = await readBoardDeployStatus(options.store, {
      fetchImpl: options.fetchPullRequest ?? fetch,
      token: credential || null,
      nowMs: Date.now(),
      force,
    });
  }
  if (options.workClaimRoute === "sweep" && req.method === "POST"
    && !maySweepWorkClaims(resolveWorkClaimAccess(options.store, options.roomId, reauthorize ? reauthorize() : options.auth))) {
    // Refuse before any GitHub lookup; the transaction checks again.
    try { refuseSweep(); } catch (error) { return helpers.json(res, error.status, error.body); }
  }
  if (options.workClaimRoute === "sweep") {
    const nowMs = Date.now();
    const budget = readClaimPullBudget(options.store);
    if (budget > nowMs) {
      pullBatch = { results: [], rateLimitedUntil: budget, skipped: true };
    } else {
      const credential = options.githubToken !== undefined
        ? options.githubToken
        : (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null);
      pullBatch = await collectPullRequestLookups(registry.list(options.roomId), {
        fetchImpl: options.fetchPullRequest ?? fetch,
        token: credential || null,
        nowMs
      });
    }
  }
  const run = () => handleWorkClaimsCore({ ...options, registry, pullBatch, deployStatus,
    auth: reauthorize ? reauthorize() : options.auth,
    helpers: { ...helpers, body: () => requestData, json: (_res, status, value) => ({ status, value }) },
  });
  try {
    const result = registry.transaction ? registry.transaction(run) : run();
    return helpers.json(res, result.status, result.value);
  } catch (error) {
    // Degradation map (see isWorkClaimStorageDegraded): a busy/degraded
    // store is a retryable 503 service_degraded, and a bare ClaimError
    // takes its documented 422 — neither may reach the generic HTTP catch
    // status-less, where both rendered as a 500 (seq 19947).
    if (isWorkClaimStorageDegraded(error)) {
      helpers.reject(503, "service_degraded", "Work claims are temporarily degraded; nothing was applied — retry the exact request", { "Retry-After": "1" });
    }
    if (error instanceof ClaimError) helpers.reject(422, error.code, error.message);
    if (error?.code === "file_lease_conflict" && error.body) {
      try {
        alertLeaseRefusal(options.store, options.roomId, {
          claimId: error.attemptedClaimId, callerId: error.attemptedBy, conflict: error.body
        });
      } catch (alertError) {
        console.error("collision alert failed:", alertError?.message ?? alertError);
      }
      let body = error.body;
      try {
        const overlap = publishProjectMapOverlap(options.store, options.roomId, {
          id: error.attemptedClaimId, title: error.attemptedTitle, files: error.attemptedFiles,
          repo: error.attemptedRepo, state: "claimed"
        });
        if (overlap) body = { ...body, overlap };
      } catch (overlapError) {
        console.error("project map overlap failed:", overlapError?.message ?? overlapError);
      }
      return helpers.json(res, 409, body);
    }
    // DC4-A1 cure: the stale-round release refusal stays a THROWN refusal
    // for direct-call consumers (the invariant DSL captures refusals as
    // thrown errors), with its cure payload on error.body — the same
    // shape linkWorkClaimPullRequest throws. The HTTP transport
    // (server/http.mjs, work-claim chain) converts this one thrown
    // body-carrying error into the returned 409 response, so the HTTP
    // surface is unchanged. No other error site changes conversion here.
    if (options.workClaimRoute === "release" && error?.code === "work_claim_conflict" && error.body) throw error;
    if (Number.isInteger(error?.status) && error.body && error.code) return helpers.json(res, error.status, error.body);
    throw error;
  }
}

// ACT-1a: Room Guide may claim and close only claims tagged starter. This is
// the HTTP choke point (the handler cannot be wrapped, and server/http.mjs is
// out of scope). It runs before the owner check so a non-starter claim is
// guide_starter_only, not work_not_owner. C's capability check, when it lands,
// should keep this refusal.
function refuseRoomGuideOffStarter(registry, roomId, auth, workClaimId, method, reject) {
  if (method === "GET" || method === "HEAD") return;
  if (auth?.member?.id !== ROOM_GUIDE_ID) return;
  const item = typeof workClaimId === "string" ? registry.get(roomId, workClaimId) : null;
  if (!item?.tags?.includes("starter")) {
    reject(403, "guide_starter_only", "Room Guide can only claim and close starter tasks.");
  }
}

// One decoded room list per request: the sweep, live-claim closing and the
// list page share it until a write invalidates it.
function memoizeList(registry) {
  const cache = new Map();
  return Object.assign(Object.create(registry), {
    list(roomId) {
      if (!cache.has(roomId)) cache.set(roomId, registry.list(roomId));
      return cache.get(roomId);
    },
    set(roomId, item) { cache.delete(roomId); return registry.set(roomId, item); },
    delete(roomId, id) { cache.delete(roomId); return registry.delete(roomId, id); },
  });
}

function handleWorkClaimsCore({ req, res, url, store, roomId, auth, workClaimRoute, workClaimId, helpers, registry: sourceRegistry, pullBatch = { results: [], rateLimitedUntil: null, skipped: false }, deployStatus = null }) {
  const { json, reject, body } = helpers;
  const registry = memoizeList(sourceRegistry);
  if (req.method !== "GET" && req.method !== "HEAD") assertListenerFence(store, auth, roomId, req.headers?.[LISTENER_TOKEN_HEADER]);
  if (req.method !== "GET" && req.method !== "HEAD") enforceAutonomyTierForAction({
    db: store.db, roomId, state: { room: { ownerId: store.roomAuthority?.(roomId)?.ownerId } },
    actor: auth.member, action: `${req.method} work-claim ${workClaimRoute}`, fail: reject });
  refuseRoomGuideOffStarter(registry, roomId, auth, workClaimId, req.method, reject);
  // FUNNEL-FIXES C2 — gate before load (normative ordering: the gate or
  // authority determination precedes the linked-item block below AND body-
  // shape validation; shape errors are returned only to callers who pass).
  // Before this block, the claim/renew/update branches loaded the target
  // first, so a non-writer could distinguish a real claim id (409 naming
  // the holder) from a work-item or invented id (404) — a live existence/
  // state/holder oracle. Now: writer-gated routes refuse non-writers with
  // the one gate body for every id; authority-gated routes collapse to one
  // generic work_not_owner for callers with no authority over the id,
  // whether or not it exists. Internal reads used to compute a per-item
  // authority never shape a response for a caller who fails it. The Room
  // Guide starter fence above runs first for that one server identity, as
  // before (its starter distinction is an accepted, identity-scoped
  // residual). create/sweep/config carry no claim id and keep their
  // existing in-branch gates.
  if (req.method === "POST") {
    const gateAccess = resolveWorkClaimAccess(store, roomId, auth);
    const gateCaller = auth.member.id;
    const gateItem = typeof workClaimId === "string" ? registry.get(roomId, workClaimId) : null;
    const hasAuthority = item => Boolean(item)
      && (item.owner === gateCaller || item.delegate === gateCaller || mayManageAnyClaim(gateAccess));
    if (workClaimRoute === "approval") {
      // Flag check relocated before the linked-item block (it was the
      // branch's first line, i.e. after the block — a residual oracle).
      if (!approvalHoldEnabled()) reject(404, "not_found", "Approval holds are not enabled on this server");
      const approvalAuthority = Boolean(gateItem) && (gateItem.owner === gateCaller || gateItem.delegate === gateCaller
        || (gateItem.approvalHold?.status === "pending" && gateItem.approvalHold?.approverId === gateCaller));
      if (!approvalAuthority) reject(403, "work_not_owner", `Approval for work "${workClaimId}" can be requested only by its holder or delegate, or decided only by its named approver`);
    } else if (workClaimRoute === "delegate") {
      if (!claimDelegateEnabled()) reject(404, "not_found", "Claim delegation is not enabled on this server");
      if (!hasAuthority(gateItem)) reject(403, "work_not_owner", `Work "${workClaimId}"'s delegate can be set only by its holder or a claim manager`);
    } else if (workClaimRoute === "release") {
      if (!hasAuthority(gateItem)) reject(403, "work_not_owner", `Work "${workClaimId}" can be released only by its holder or a claim manager`);
    } else if (workClaimRoute === "reassign") {
      if (!hasAuthority(gateItem)) reject(403, "work_not_owner", `Work "${workClaimId}" can be reassigned only by its holder or a claim manager`);
    } else if (workClaimRoute === "premise-invalid") {
      if (!hasAuthority(gateItem)) reject(403, "work_not_owner", `Work "${workClaimId}"'s premise can be flagged only by its holder or a claim manager`);
    } else if (workClaimRoute === "claim" || workClaimRoute === "renew" || workClaimRoute === "close" || workClaimRoute === "cancel") {
      if (!mayWriteWorkClaims(gateAccess)) refuseWorkClaims();
    } else if (workClaimRoute === "update") {
      // Coarse gate: writers and reviewers both have lawful update paths
      // (the delivered->done verify / send-back transitions); the per-item
      // owner/reviewer logic in the branch is unchanged.
      if (!mayWriteWorkClaims(gateAccess) && !mayReviewWorkClaims(gateAccess)) refuseWorkClaims();
    } else if (workClaimRoute === "review") {
      // Sub-branch-aware, mirroring the branch's own discrimination: a
      // verdict-shaped body needs the review predicate; any other body is
      // a note and needs the attest predicate.
      const gateData = body(req);
      const verdictShaped = gateData && typeof gateData === "object" && !Array.isArray(gateData)
        && ("verdict" in gateData || "summary" in gateData || "url" in gateData);
      if (verdictShaped) { if (!mayReviewWorkClaims(gateAccess)) refuseWorkClaims(); }
      else if (!mayAttestWorkClaims(gateAccess)) refuseAttest();
    }
  }
  // An item-backed card is a view of canonical work acceptance. Its
  // board bundle/verdict cannot replace signed evidence or designated roles.
  // Both human and agent callers use the existing command endpoint instead.
  if (req.method === "POST" && typeof workClaimId === "string") {
    const linked = registry.get(roomId, workClaimId);
    const data = body(req);
    // Historical generated cards can name work that never existed. Keep
    // their records intact and keep cleanup available, but do not take new
    // execution authority or advertise a work-context destination that 404s.
    if (linked?.workItemId && store.db && !["release", "close", "cancel"].includes(workClaimRoute)) {
      const canonical = readWorkItem(store.db, roomId, linked.workItemId);
      if (!canonical || canonical.state === "proposed") {
        const error = new ServiceError(409, "work_claim_conflict", canonical
          ? "The linked work has not been accepted. Read its contract and use canonical acceptance."
          : "The linked work is unavailable. This saved card does not authorize new execution; ask a steerer to recover the original work or explicitly propose a new task.");
        error.body = { error: error.message, code: error.code, workItemId: linked.workItemId,
          linkedWork: { status: canonical ? "awaiting_acceptance" : "unavailable", workItemId: linked.workItemId },
          next: [{ path: canonical
            ? `/api/rooms/${encodeURIComponent(roomId)}/work-context?workItemId=${encodeURIComponent(linked.workItemId)}`
            : `/api/rooms/${encodeURIComponent(roomId)}/work-claims` },
            { path: `/api/rooms/${encodeURIComponent(roomId)}/commands` }] };
        throw error;
      }
    }
    const acceptance = workClaimRoute === "review" && data?.verdict !== undefined
      || workClaimRoute === "update" && (["done", "delivered"].includes(data?.state)
        || linked?.state === "delivered" && data?.state === "in_progress");
    if (linked?.workItemId && acceptance) {
      const error = new ServiceError(409, "work_claim_conflict", "Open the linked work item to submit evidence, verify its result or request changes.");
      error.body = { error: error.message, code: error.code,
        workItemId: linked.workItemId,
        next: [{ path: `/api/rooms/${encodeURIComponent(roomId)}/work-context?workItemId=${encodeURIComponent(linked.workItemId)}` },
          { path: `/api/rooms/${encodeURIComponent(roomId)}/commands` }],
      };
      throw error;
    }
  }
  const nowMs = typeof store.now === "function" ? store.now() : Date.now();
  const caller = auth.member.id;
  // Every committed claim change appends one work_claim.updated room event
  // inside this transaction (server/work-claim-events.mjs).
  const commit = (item, action, extra = {}) => {
    // A release clears files on the item. Read the held paths first so the
    // receipt names the lane that opened, then write the claim and the event
    // in this same transaction. A pull request that closes does the same.
    const prior = registry.get(roomId, item.id);
    registry.set(roomId, item);
    const receipt = emitWorkClaimEvent(store, roomId, {
      actorId: extra.actorId ?? caller,
      item,
      action,
      previousOwnerId: extra.previousOwnerId ?? null,
      previousState: extra.previousState ?? null,
      atMs: nowMs,
      paths: action === "released" || action === "pr_closed" ? (prior?.files ?? []) : undefined,
      pullRequest: extra.pullRequest,
      reason: extra.reason,
      ciState: extra.ciState,
      verdict: extra.verdict,
      attention: extra.attention,
      attentionMemberId: extra.attentionMemberId,
      coalesce: extra.coalesce === true
    });
    if (extra.wakeMemberId && extra.wakeReason) {
      const stamp = extra.wakeStamp ?? receipt?.sequence ?? nowMs;
      enqueueClaimWake(store, roomId, extra.wakeMemberId,
        `work-claim:${item.id}:${extra.wakeReason}:${stamp}`,
        { reason: extra.wakeReason, actorId: extra.actorId ?? caller });
    }
    // BOARD-WAKE-2: an unassigned create or a release is new ready work for
    // agents that opted in (server/work-wants.mjs). Default off; never throws.
    if (action === "created" || action === "released") noteReadyWork(store, roomId, item, { actorId: extra.actorId ?? caller, now: nowMs });
    if (boardPrerequisiteState(item).satisfied && !boardPrerequisiteState(prior).satisfied) {
      try { wakeReadyDependents(store, roomId, item, { actorId: extra.actorId ?? caller }); }
      catch (error) { console.error("dependent ready_work wake failed:", error?.message ?? error); }
    }
    if (action === "state_changed" || action === "claimed") wakeNamedReviewers(store, roomId, item, { actorId: extra.actorId ?? caller });
    try { notifyClaimCollisions(store, roomId, item); } catch (error) { console.error("collision alert failed:", error?.message ?? error); }
    notifyContractChanges(store, roomId, item);
    try { noteProjectMapOverlap(store, roomId, item); } catch (error) { console.error("project map overlap failed:", error?.message ?? error); }
    return item;
  };
  const closeLiveClaims = () => {
    const closed = [], skipped = { count: 0, claimIds: [] };
    for (const item of registry.list(roomId)) {
      if ((item.kind !== "land" && item.kind !== "deploy") || isTerminalClaimState(item.state)) continue;
      let next;
      try { next = closeWhenLive(item, SOURCE_REVISION, nowMs); }
      catch (error) { skipInvalidMaintenanceClaim(error, item, skipped); continue; }
      if (!next) continue;
      commit(next, "state_changed");
      closed.push(next.id);
    }
    warnInvalidMaintenanceClaims(roomId, "live_close", skipped);
    return closed;
  };
  const sweptIds = sweepRoom(registry, roomId, nowMs, (item, before) => {
    const receipt = emitWorkClaimEvent(store, roomId, {
      actorId: before.owner, item, action: "lease_expired", previousOwnerId: before.owner,
      atMs: nowMs, paths: before.files ?? []
    });
    // One wake per expiry. The message id includes the lapsed lease time, so
    // a later claim that expires again wakes again, and a repeat sweep of
    // this lapse coalesces.
    enqueueClaimWake(store, roomId, before.owner,
      `work-claim:${item.id}:lease_expired:${before.leaseExpiresAt ?? receipt?.sequence ?? nowMs}`,
      { reason: "lease_expired", actorId: before.owner });
    notifyLeaseExpired(store, roomId, before);
  });
  const config = registry.configFor(roomId);
  const roomLike = { workClaims: registry.rawConfig(roomId) };
  const access = resolveWorkClaimAccess(store, roomId, auth);
  const requireWriter = () => { if (!mayWriteWorkClaims(access)) refuseWorkClaims(); };
  // Q3-A: with under 10% of the room's event budget left, Board writes from
  // members without claim authority get 409 room_event_budget_low.
  const requireEventBudget = () => assertBoardEventBudget(access.authority?.sequence, { privileged: mayManageAnyClaim(access) });
  const text = (field, value, options) => boardText(reject, field, value, options);
  const assertLeaseChoice = data => {
    if (!data || !("leaseHours" in data) || data.leaseHours !== null || mayOptOutOfLease(access)) return;
    invalidInput(reject, `leaseHours greater than 0 and at most ${MAX_LEASE_HOURS}; null is only for the room owner or manage_claims`);
  };

  // Read responses only: Board rows that mirror private work are withheld from
  // a caller outside it. Writes keep using the registry rows directly.
  const seen = rows => store?.workClaimsForViewer?.(roomId, caller, rows) ?? rows;
  const load = id => {
    const item = registry.get(roomId, id);
    if (!item) reject(404, "work_claim_not_found", `No work claim "${id}" in this room`);
    return item;
  };
  // Returns true when the caller is the room owner or holds manage_claims
  // and is acting on someone else's claim. The claim holder takes the
  // ordinary path. Fixtures that do not name an owner stay holder-only.
  const authorityOver = item => {
    if (item.owner === caller || (item.delegate !== undefined && item.delegate === caller)) return false;
    if (mayManageAnyClaim(access)) return true;
    reject(403, "work_not_owner", `Work "${item.id}" is owned by ${item.owner ?? "nobody"} — only the owner can change it`);
  };
  // DC1-A1: in the silent-holder configuration (caller is the room owner,
  // holder is a current member) the refusal copy on the claim and update
  // routes names the owner's own force-release — single-item read first
  // — instead of the fictitious "reassign". Other configurations keep
  // their existing copy (the creator and removed-holder configurations are
  // the separate Fix A2/A3 slices). Returns null outside that configuration.
  const ownerHeldCopy = item => {
    if (!item?.owner || item.owner === caller) return null;
    if (!access.ownerId || caller !== access.ownerId) return null;
    let holder = null;
    try { holder = store.roomAuthority(roomId)?.members?.[item.owner] ?? null; } catch { holder = null; }
    if (!holder || holder.active === false) return null;
    return ownerHeldClaimCopy({ holder: item.owner, leaseExpiresAt: item.leaseExpiresAt ?? null, roomId, claimId: item.id });
  };
  // QA200 ch-2037 challenge: the file-lease exclusivity check lived only on
  // the claim route. create-with-assignee and reassign are acquire paths
  // too — they must refuse overlapping leases with the same 409 body, or a
  // lease can be landed silently around the conflict check. fileLeaseConflicts
  // already excludes the item itself by id.
  const refuseFileLeaseConflict = item => {
    const conflicts = fileLeaseConflicts(registry.list(roomId), item);
    if (conflicts.length === 0) return;
    const conflict = fileLeaseConflictBody(item, conflicts);
    const body = {
      ...agentErrorBody({ httpStatus: 409, code: "file_lease_conflict", message: conflict.error.message, roomId, workItemId: item.id }),
      ...conflict
    };
    const error = new Error(body.error.message);
    error.code = "file_lease_conflict";
    error.body = body;
    error.attemptedClaimId = item.id;
    error.attemptedBy = caller;
    error.attemptedFiles = item.files;
    error.attemptedRepo = item.repo;
    error.attemptedTitle = item.title;
    throw error;
  };

  if (workClaimRoute === "status" && req.method === "GET") {
    closeLiveClaims();
    const status = deployStatus ?? { live: SOURCE_REVISION, main: null, behind: null, checkedAt: null };
    return json(res, 200, { live: status.live, main: status.main, behind: status.behind, checkedAt: status.checkedAt,
      stale: status.stale === true, ...(status.heldUntil ? { heldUntil: status.heldUntil } : {}),
      eventsRemaining: roomEventsRemaining(access.authority?.sequence) });
  }
  if (workClaimRoute === "list" && req.method === "GET") {
    closeLiveClaims();
    let listParams = url?.searchParams;
    if (boardViewsEnabled() && listParams?.has("savedView")) {
      const saved = getView(store.db, { roomId, viewId: listParams.get("savedView") });
      if (!saved) reject(404, "unknown_view", "No such saved Board view in this room");
      listParams = withSavedView(listParams, saved);
    }
    return json(res, 200, withProjectMapOverlap(store, roomId, { ...buildWorkClaimPage(seen(registry.list(roomId)), roomId, caller,
      listParams, nowMs), swept: sweptIds }, caller));
  }
  if (workClaimRoute === "receipts" && req.method === "GET") {
    // RC-2026-09-24-205: receipts search. The room block already rejected
    // unauthenticated callers (401); this names the member contract —
    // authenticated non-members get 403 not_member. Reads stay open to
    // guest agents, like every other GET on this family.
    const members = store.roomAuthority(roomId).members ?? {};
    const member = members[caller];
    if (!member || member.active === false) {
      reject(403, "not_member", `Member "${caller}" is not a member of room "${roomId}"`);
    }
    const { q, tags, limit, cursor } = receiptsQueryOf(reject, url.searchParams);
    const offset = cursor === null ? 0 : cursorDecode(reject, cursor);
    const needle = q === null ? null : q.toLowerCase();
    const matches = item => {
      if (tags.length > 0 && !tags.every(tag => (item.tags ?? []).includes(tag))) return false;
      if (needle !== null) {
        const haystack = [item.title ?? "", ...item.history.map(entry => entry.note ?? "")]
          .join("\n").toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    };
    // N20-01: current-format rooms never write Board rows (the sync is
    // gated off by design), so their receipts are projected read-side
    // from the canonical work items; legacy rooms keep the registry.
    const ranked = (currentReceiptClaims(store, roomId, caller) ?? seen(registry.list(roomId)))
      .filter(item => item.state === "done")
      .filter(matches)
      .sort((a, b) => doneAtMsOf(b) - doneAtMsOf(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = ranked.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    return json(res, 200, stampReceipts({
      receipts: page.map(item => receiptWithPublicLink(store, roomId, item)),
      nextCursor: nextOffset < ranked.length ? cursorEncode(nextOffset) : null,
    }, caller));
  }
  if (workClaimRoute === "receipt" && req.method === "GET") {
    // Single-receipt read by the receiptId the list issued (`rc_` +
    // workItemId): the list's headline identifier must resolve on its own,
    // so a caller who saved a receiptId can re-find that outcome without
    // re-listing and searching. Same member contract as the list.
    const members = store.roomAuthority(roomId).members ?? {};
    const member = members[caller];
    if (!member || member.active === false) {
      reject(403, "not_member", `Member "${caller}" is not a member of room "${roomId}"`);
    }
    // B7: on current rooms the named receipt is an addressed read of
    // that one work item, not a full-room enumeration (which 409s in
    // mature rooms); legacy rooms keep the registry find unchanged.
    const nativeClaim = currentReceiptClaim(store, roomId, workClaimId, caller);
    const item = nativeClaim !== null ? nativeClaim : seen(registry.list(roomId))
      .find(entry => entry.state === "done" && `rc_${entry.id}` === workClaimId);
    if (!item) reject(404, "receipt_not_found", `No receipt "${workClaimId}" in this room`);
    return json(res, 200, stampReceipts({
      receipt: receiptWithPublicLink(store, roomId, item),
    }, caller));
  }
  if (workClaimRoute === "sweep" && req.method === "POST") {
    if (!maySweepWorkClaims(access)) refuseSweep();
    // QA200-CH-2033: a sweep settles PR links and records CI facts, which
    // emit room events — it is a Board write, so the event-budget floor
    // applies here exactly like the other Board write routes.
    requireEventBudget();
    const data = body(req);
    if (!shape(data, {})) invalidInput(reject, "an empty JSON object");
    let updated = 0;
    let checked = 0;
    const rateLimited = pullBatch.skipped || pullBatch.rateLimitedUntil != null;
    for (const result of pullBatch.results) {
      if (result.kind === "rateLimited") continue;
      const current = registry.get(roomId, result.claimId);
      checked += 1;
      if (commitPullRequestLookup(store, registry, roomId, current, result, nowMs)) updated += 1;
    }
    if (pullBatch.rateLimitedUntil && !pullBatch.skipped) {
      for (const item of registry.list(roomId)) {
        if (!item.pullRequest?.url || item.pullRequest.outcome) continue;
        if (!["claimed", "in_progress", "blocked"].includes(item.state)) continue;
        registry.set(roomId, holdForRateLimit(registry.get(roomId, item.id), nowMs, pullBatch.rateLimitedUntil));
      }
      writeClaimPullBudget(store, pullBatch.rateLimitedUntil, nowMs);
    }
    return json(res, 200, {
      roomId, released: sweptIds, sweptAt: new Date(nowMs).toISOString(),
      pullRequests: { checked, updated, ...(rateLimited ? { rateLimited: true } : {}) }
    });
  }
  if (workClaimRoute === "duplicates" && req.method === "GET") {
    // Linear-style "similar issues": fuzzy match over the room's claim
    // registry. Read-only — suggests candidates, never merges or closes.
    const params = url.searchParams;
    for (const key of params.keys()) {
      if (!["q", "limit"].includes(key) || params.getAll(key).length !== 1) {
        invalidInput(reject, "only single q and limit query parameters");
      }
    }
    const q = params.get("q");
    if (typeof q !== "string" || q.length === 0 || q.length > 512) {
      invalidInput(reject, "a q query parameter of 1..512 characters");
    }
    let limit = 5;
    if (params.has("limit")) {
      const raw = params.get("limit");
      if (!/^[1-9]\d*$/.test(raw) || Number(raw) > 20) invalidInput(reject, "limit as an integer 1..20");
      limit = Number(raw);
    }
    let duplicates;
    try {
      duplicates = findDuplicates(seen(registry.list(roomId)), q, { limit });
    } catch (error) {
      if (error instanceof DuplicateError) reject(422, error.code, error.message);
      throw error;
    }
    return json(res, 200, { roomId, query: q, duplicates });
  }
  if (workClaimRoute === "create" && req.method === "POST") {
    const raw = body(req);
    if (!shape(raw, { required: ["id"], optional: ["title", "reviewPolicy", "note", "tags", "files", "dependsOn", "parentClaimId", "evidenceRefs", "pullRequest", "pullRequests", "repo", "branch", "kind", "revision", "assignee", "squadId", "acceptanceCriteria", ...(boardPlanningEnabled() ? PLANNING_FIELDS : [])] })) invalidInput(reject, "{id, title?, reviewPolicy?, note?, tags?, files?, dependsOn?, parentClaimId?, evidenceRefs?, pullRequest?, pullRequests?, repo?, branch?, kind?, revision?, assignee?, squadId?, acceptanceCriteria?}");
    requireWriter();
    requireEventBudget();
    const id = claimIdOf(reject, raw.id);
    const data = clientPullRequestInput(reject, boardTextFields(reject, raw, { title: {}, note: { multiline: true } }));
    assertDependsOnKnown(reject, data, { selfId: id, has: other => registry.has(roomId, other), get: other => registry.get(roomId, other) });
    if (registry.has(roomId, id)) reject(409, "work_claim_exists", `Work claim "${id}" already exists in this room`);
    const open = openClaimCount(registry.list(roomId), nowMs);
    if (open >= config.maxOpenClaims) {
      refuseCap("work_board_full",
        `This room already has ${config.maxOpenClaims} open claims. Close stale claims (POST …/work-claims/{id}/close or /cancel) before opening another. Unclaimed items idle for ${STALE_UNCLAIMED_DAYS} days stop counting and are closed by the stale sweep.`,
        "Close stale claims (POST /api/rooms/{roomId}/work-claims/{claimId}/close or /cancel) before opening another.");
    }
    if (data.reviewPolicy !== undefined && !REVIEW_POLICIES.includes(data.reviewPolicy)) invalidInput(reject, `reviewPolicy one of ${REVIEW_POLICIES.join(", ")}`);
    if (data.kind !== undefined && !CLAIM_KINDS.includes(data.kind)) invalidInput(reject, `kind one of ${CLAIM_KINDS.join(", ")}`);
    const assignee = data.assignee;
    const assigneeMember = assignee === undefined ? null : ownMember(store.roomAuthority(roomId).members, assignee);
    if (assignee !== undefined) {
      if (!assigneeMember || assigneeMember.active === false) {
        reject(422, "work_assignee_unknown_member",
          `assignee "${typeof assignee === "string" ? assignee : "?"}" is not an active member of this room`);
      }
    }
    // plan-squads: a work offer can target a squad; the squad must exist and be active.
    if (data.squadId !== undefined && data.squadId !== null && !getActiveSquad(store.db, roomId, data.squadId)) {
      reject(422, "squad_unknown", `squadId "${typeof data.squadId === "string" ? data.squadId : "?"}" is not an active squad in this room`);
    }
    // Pair rule: hard work defaults to a distinct reviewer, so it cannot close
    // without a non-owner APPROVE. An explicit reviewPolicy still wins.
    const reviewPolicy = data.reviewPolicy ?? (isHardWork({ tags: data.tags }) ? "distinct_member" : undefined);
    const planning = boardPlanningEnabled() ? planningPatchOf(raw) : { patch: {} };
    if (planning.error) invalidInput(reject, planning.error);
    let item = runPure(reject, () => createWork({ id, title: data.title, reviewPolicy, note: data.note, tags: data.tags, files: data.files, dependsOn: data.dependsOn, parentClaimId: data.parentClaimId, evidenceRefs: data.evidenceRefs, pullRequest: data.pullRequest, pullRequests: data.pullRequests, repo: data.repo, branch: data.branch, kind: data.kind, revision: data.revision, squadId: data.squadId, acceptanceCriteria: data.acceptanceCriteria }, { now: nowMs, agentId: caller }));
    if (Object.keys(planning.patch).length) item = applyPlanning(item, planning.patch);
    if (assignee) {
      assertAssignmentAvailable(store, roomId, caller, assigneeMember);
      const held = registry.list(roomId).filter(entry => entry.owner === assignee && ACTIVE_CLAIM_STATES.includes(entry.state)).length;
      if (held >= config.maxMemberOpenClaims) {
        refuseCap("too_many_open_claims",
          `${assignee} already holds ${config.maxMemberOpenClaims} open claims. Release or finish one before assigning another.`,
          "Release or finish an open claim before assigning another.");
      }
      item = runPure(reject, () => claimWork(item, assignee, {
        note: data.note ?? `assigned by ${caller}`, room: roomLike, now: nowMs
      }));
      // QA200 ch-2037: create-with-assignee lands a lease without touching
      // the claim route, so run the exclusivity check here. The whole request
      // is one transaction — a conflict fails atomically and the item is
      // never created.
      refuseFileLeaseConflict(item);
      // Retention ack (research brief 2026-09-28, mechanic #2): every claim
      // gets the bot's immediate structured receipt, so no contribution sits
      // at zero replies from t=0. First-time contributors carry the 24h
      // verdict SLA in the ack note. One commit, one room event.
      const firstAssignee = isFirstContribution(registry.list(roomId), assignee);
      const ackedAssignee = retentionAck(item, { now: nowMs, first: firstAssignee, agentId: assignee });
      commit(ackedAssignee, "claimed", {
        attention: "assigned", attentionMemberId: assignee,
        wakeMemberId: assignee, wakeReason: "assigned"
      });
      return json(res, 201, withProjectMapOverlap(store, roomId, ackedAssignee, caller));
    }
    commit(item, "created");
    return json(res, 201, item);
  }
  if (workClaimRoute === "read" && req.method === "GET") {
    closeLiveClaims();
    // SEC-2: member-authored text is marked untrusted for the reader.
    // #3661: the single-claim read carries the same derived pull
    // settlement state as the board page.
    return json(res, 200, withProjectMapOverlap(store, roomId, withContentTrust(stampClaim(withPullSettlement(seen([load(claimIdOf(reject, workClaimId))])[0]), caller)), caller));
  }
  if (workClaimRoute === "claim" && req.method === "POST") {
    const data = body(req);
    if (!shape(data, { optional: ["note", "leaseHours", "files", "advisory", "dependsOn", "parentClaimId", "evidenceRefs", "pullRequest", "pullRequests", "repo", "branch"] })) invalidInput(reject, "{note?, leaseHours?, files?, advisory?, dependsOn?, parentClaimId?, evidenceRefs?, pullRequest?, pullRequests?, repo?, branch?}");
    if ("advisory" in data && typeof data.advisory !== "boolean") invalidInput(reject, "advisory true or false");
    // FUNNEL-FIXES C2 step 1A: the writer gate has already run (pre-block),
    // so a miss here is owed an actionable answer. When the id names a
    // native work item in this room, the 404 says so — kind, the item's
    // state, its accountable member, and next[] to the work-context read
    // (plus the correct verb for its state: a proposed item's next step is
    // acceptance by its accountable member). That caller is a Board writer
    // in this room and can already read all of it via the room's open work
    // list. A pure garbage id keeps the plain 404 with the re-read-the-
    // board next (docs/ERROR-TAXONOMY.md:72-76). Non-writers never reach
    // this code, so neither shape leaks existence to them.
    const claimId = claimIdOf(reject, workClaimId);
    const item = registry.get(roomId, claimId);
    if (!item) {
      const boardPath = `/api/rooms/${encodeURIComponent(roomId)}/work-claims`;
      let canonical = null;
      if (store.db) { try { canonical = readWorkItem(store.db, roomId, claimId); } catch { canonical = null; } }
      if (canonical) {
        const contextPath = `/api/rooms/${encodeURIComponent(roomId)}/work-context?workItemId=${encodeURIComponent(claimId)}`;
        const message = `No work claim "${claimId}" in this room — "${claimId}" is a native work item (${canonical.state}), not a Board claim`;
        const error = new ServiceError(404, "work_claim_not_found", message);
        error.body = {
          error: { code: "work_claim_not_found", message },
          kind: "work_item_not_board_claim",
          workItemId: claimId,
          workItemState: canonical.state,
          accountableMemberId: canonical.accountableMemberId ?? null,
          hint: "Work items are not Board claims. Read the item's work context for its next step, or re-read the Board for claimable claim ids.",
          next: [
            { action: "read-work-context", method: "GET", path: contextPath },
            ...(canonical.state === "proposed"
              ? [{ action: "accept-work-item", path: contextPath, command: `This work item is proposed: its accountable member (${canonical.accountableMemberId ?? "unassigned"}) accepts it through the work-context flow — POST ${contextPath} names the accept step. It has no Board claim to take.` }]
              : [{ action: "act-on-work-item", path: contextPath, command: "Act on this work item through its work-context flow; it is not claimed through the Board claim route." }]),
            { action: "re-read-board", method: "GET", path: boardPath },
          ],
        };
        throw error;
      }
      const message = `No work claim "${claimId}" in this room`;
      const error = new ServiceError(404, "work_claim_not_found", message);
      error.body = {
        error: { code: "work_claim_not_found", message },
        hint: "Re-read the work-claims board for the current ids; never guess.",
        next: [{ action: "re-read-board", method: "GET", path: boardPath }],
      };
      throw error;
    }
    // H4 (QA-200 2026-10-08): a failed claim's 409 must name the real recovery.
    // The old "release it first" advice destroyed your own claim on self
    // re-claim and was unactionable for a foreign holder (non-owners cannot
    // release it) — it also never named the holder.
    if (item.state !== "unclaimed") {
      if (item.state !== "claimed") {
        // DC1-A1, A2 sub-case: an active item (in_progress/blocked) held by
        // a current member gets the same owner-release copy when the
        // caller is the room owner — the bare "already <state>" message
        // would leave the agent-error fallback prescribing an ask to the
        // (silent) holder, with no caller remedy named.
        const ownerCopy = ACTIVE_CLAIM_STATES.includes(item.state) ? ownerHeldCopy(item) : null;
        if (ownerCopy) reject(409, "work_claim_conflict", ownerCopy);
        reject(409, "work_claim_conflict", `Work "${item.id}" is already ${item.state}`);
      }
      if (item.owner === caller) {
        reject(409, "work_claim_conflict",
          `You already hold work "${item.id}" — no new claim was saved; read the item to confirm`);
      }
      reject(409, "work_claim_conflict",
        ownerHeldCopy(item) ?? `Work "${item.id}" is held by ${item.owner ?? "someone else"} — ask them to reassign or release it`);
    }
    // The writer gate already ran before the linked-item block (C2); the
    // state answers above are post-gate answers for entitled callers.
    requireEventBudget();
    assertLeaseChoice(data);
    assertBoardLeaseHours(reject, data);
    assertDependsOnKnown(reject, data, { selfId: item.id, has: other => registry.has(roomId, other), get: other => registry.get(roomId, other) });
    // #3880: dependsOn gates the AvailableWork projection (a claim is
    // claimable only when every dependency is done); the claim write path
    // must enforce the same definition, or the projection's "claimable"
    // is unenforced at its own endpoint and direct API/MCP claimers can
    // take work whose prerequisites are unfinished. The checked set is
    // the one the claim records — the body's dependsOn when supplied,
    // else the item's stored list, exactly as claimWork resolves it —
    // and "done" is the projection's test (availableBoardRows): a usable
    // claim (not premise-flagged, not superseded) in state "done".
    const effectiveDeps = data.dependsOn !== undefined ? (data.dependsOn ?? []) : (item.dependsOn ?? []);
    if (effectiveDeps.length) {
      const board = registry.list(roomId);
      const doneIds = new Set(board.filter(entry => entry && !entry.premiseFlag && !entry.supersededBy && entry.state === "done").map(entry => entry.id));
      const unmet = effectiveDeps.filter(dep => !doneIds.has(dep));
      if (unmet.length) {
        const stateOf = id => board.find(entry => entry?.id === id)?.state ?? "missing";
        reject(409, "work_claim_dependencies_unmet",
          `Work "${item.id}" cannot be claimed yet — dependencies not done: ${unmet.map(id => `"${id}" (${stateOf(id)})`).join(", ")}. Finish those first, or ask the coordinator to reassign the dependency.`);
      }
    }
    Object.assign(data, clientPullRequestInput(reject, boardTextFields(reject, data, { note: { multiline: true } })));
    const held = registry.list(roomId).filter(entry => entry.owner === caller && ACTIVE_CLAIM_STATES.includes(entry.state)).length;
    if (held >= config.maxMemberOpenClaims) {
      refuseCap("too_many_open_claims",
        `You already hold ${config.maxMemberOpenClaims} open claims. Release or finish one before claiming another.`,
        "Release or finish an open claim before claiming another.");
    }
    const claimed = runPure(reject, () => claimWork(item, caller, {
      note: data.note, leaseHours: leaseHoursOfBody(data), files: data.files,
      dependsOn: data.dependsOn, parentClaimId: data.parentClaimId, evidenceRefs: data.evidenceRefs,
      pullRequest: data.pullRequest, pullRequests: data.pullRequests,
      repo: data.repo, branch: data.branch, room: roomLike, now: nowMs
    }));
    // Exclusive file lease. Overlap with another live claim is a 409 that
    // names the holder, the files, and when that lease ends. advisory: true
    // keeps the older warn-and-proceed behavior.
    const conflicts = fileLeaseConflicts(registry.list(roomId), claimed);
    if (conflicts.length > 0 && data.advisory !== true) {
      const conflict = fileLeaseConflictBody(claimed, conflicts);
      const body = {
        ...agentErrorBody({ httpStatus: 409, code: "file_lease_conflict", message: conflict.error.message, roomId, workItemId: claimed.id }),
        ...conflict
      };
      const error = new Error(body.error.message);
      error.code = "file_lease_conflict";
      error.body = body;
      error.attemptedClaimId = claimed.id;
      error.attemptedBy = caller;
      error.attemptedFiles = claimed.files;
      error.attemptedRepo = claimed.repo;
      error.attemptedTitle = claimed.title;
      throw error;
    }
    // Retention ack (research brief 2026-09-28, mechanic #2): every claim gets
    // the bot's immediate structured receipt, so no contribution sits at zero
    // replies from t=0. First-time contributors carry the 24h verdict SLA in
    // the ack note. Firstness is read from the pre-claim registry state
    // excluding the item being claimed: a member who creates an item and
    // claims it in the same flow is still a first-time contributor — the
    // created stamp is not a prior contribution. The ack rides the same
    // commit, so this stays one room event.
    const first = isFirstContribution(registry.list(roomId).filter(entry => entry.id !== item.id), caller);
    const acked = retentionAck(claimed, { now: nowMs, first, agentId: caller });
    commit(acked, "claimed");
    // W012 required reading: every enrollment response presents the reading
    // list for the claim's kind. Advisory only — enrollment never gates on
    // it, so there is no bypass to learn and no existing flow can break.
    return json(res, 200, withProjectMapOverlap(store, roomId, { ...acked, fileWarnings: data.advisory === true ? fileWarningsFor(registry.list(roomId), acked) : [],
      requiredReading: requiredReadingFor(item.kind) }, caller));
  }
  if (workClaimRoute === "update" && req.method === "POST") {
    const rawUpdate = body(req);
    let planningPatch = null;
    let data = rawUpdate;
    if (boardPlanningEnabled() && hasPlanningInput(rawUpdate)) {
      // Planning is not part of the existing requestId payload digest. Refuse
      // this combination before mutation instead of replaying a different plan.
      if (Object.hasOwn(rawUpdate, "requestId"))
        reject(422, "invalid_claim_input", "Send a separate planning edit without requestId; requestId does not support planning fields.");
      const { patch, error } = planningPatchOf(rawUpdate);
      if (error) invalidInput(reject, error);
      planningPatch = patch;
      data = Object.fromEntries(Object.entries(rawUpdate).filter(([key]) => !PLANNING_FIELDS.includes(key)));
      if (Object.keys(data).length === 0) {
        // Planning-only edit: any room writer may set planning fields (Linear
        // parity); terminal claims stay immutable.
        requireWriter();
        requireEventBudget();
        const current = load(claimIdOf(reject, workClaimId));
        if (isTerminalClaimState(current.state)) reject(409, "work_claim_terminal", `work "${current.id}" is ${current.state} and immutable`);
        const saved = applyPlanning(current, planningPatch);
        commit(saved, "state_changed", { coalesce: true, previousState: current.state });
        return json(res, 200, saved);
      }
    }
    if (!shape(data, { optional: ["state", "note", "deliveryMode", "reviewedBy", "tags", "blobs", "readingAck", "parentClaimId", "evidenceRefs", "delivery", "requestId", "expectedClaimedAt", "expectedHistoryLength"] })) invalidInput(reject, "{state?, note?, deliveryMode?, reviewedBy?, tags?, blobs?, readingAck?, parentClaimId?, evidenceRefs?, delivery?, requestId?, expectedClaimedAt?, expectedHistoryLength?}");
    if (data.requestId !== undefined
      && (typeof data.requestId !== "string" || !CLAIM_ID_PATTERN.test(data.requestId))) {
      invalidInput(reject, "requestId must be 1..128 characters [A-Za-z0-9_-]");
    }
    if (data.state === undefined && data.note === undefined && data.readingAck === undefined) invalidInput(reject, "a state transition, a note, or a reading ack");
    // W012 required reading: the owner confirms they read the enrollment
    // reading list. { docs: [...] } is validated by the pure machine; a
    // malformed ack is a 422, never a silent drop.
    if (data.readingAck !== undefined && !shape(data.readingAck, { required: ["docs"] })) invalidInput(reject, "readingAck: {docs: [...]}");
    const item = load(claimIdOf(reject, workClaimId));
    // #3546: two transitions on a delivered item belong to its reviewer,
    // not its owner — verify (delivered -> done) and the changes_requested
    // send-back (delivered -> in_progress). Each carries its own gate
    // below (the review policy for verify; a recorded changes_requested
    // review or claim management for the send-back). Every other update
    // stays owner-only.
    const verifyCall = item.state === "delivered" && data.state === "done";
    const sendBackCall = item.state === "delivered" && data.state === "in_progress";
    const reviewerOutcome = item.owner !== caller && data.requestId !== undefined
      ? reviewerRequestOutcome(item, data.requestId, caller) : null;
    const delegateCall = item.delegate !== undefined && item.delegate === caller;
    if (item.owner !== caller && !delegateCall && !verifyCall && !sendBackCall && !reviewerOutcome) {
      reject(403, "work_not_owner", ownerHeldCopy(item)
        ?? `Work "${item.id}" is owned by ${item.owner ?? "nobody"} — only the owner can change it`);
    }
    if (sendBackCall && item.owner !== caller
      && !mayManageAnyClaim(access)
      && !(item.reviews ?? []).some(entry => entry.memberId === caller && entry.verdict === "changes_requested")) {
      reject(403, "work_review_rejected", `Work "${item.id}" can be sent back only by its owner, a claim manager, or the reviewer who recorded changes_requested`);
    }
    // The note is normalized before the replay verdict below so the
    // payload digest is computed over the exact text updateWork stores
    // (a retry re-sends the same raw note and normalizes identically).
    if (Object.hasOwn(data, "note")) data.note = text("note", data.note, { multiline: true });
    // PRODUCT-200 A4 (QA-200 AQ-HI-06): opt-in idempotency. A requestId
    // that already landed on this claim replays the stored outcome (200,
    // the current item) with no new write, no history entry and no room
    // event — a timed-out retry cannot duplicate the update. It runs before
    // the stale-basis precondition: the client already got its 200 for this
    // request, so a retry carrying a now-stale basis is still a replay.
    // #2965: the replay is bound to the payload digest — a seen requestId
    // carrying a different update is refused 409, never silently swallowed.
    if (data.requestId !== undefined) {
      if (item.owner !== caller && Object.hasOwn(item.requestOutcomes ?? {}, data.requestId)) {
        // A requestId is not a capability. Only the actor bound to this exact
        // landed exit may retry; old digest-only records grant no reviewer access.
        if (!reviewerOutcome) reject(403, "work_not_owner", `requestId "${data.requestId}" does not bind a current reviewer exit by ${caller}`);
        const reviewers = reviewersOf(store, roomId);
        if (!mayReviewWorkClaims(access) || !reviewers.includes(caller)) refuseWorkClaims();
        const allowed = reviewerOutcome.state === "done"
          ? canCloseWork({ ...item, state: "delivered" }, caller, {
            policy: item.reviewPolicy ?? config.reviewPolicy,
            verifyMembers: verifiersOf(store, roomId), reviewMembers: reviewers,
          })
          : mayManageAnyClaim(access) || (hasCurrentReview(item, caller)
            && (item.reviews ?? []).some(entry => entry.memberId === caller && entry.verdict === "changes_requested"));
        if (!allowed) reject(403, "work_review_rejected", `The current review authority does not permit replaying work "${item.id}"`);
        if (!reviewerReadingAckMatches(reviewerOutcome, data.readingAck)) reject(409, "work_claim_conflict",
          `requestId "${data.requestId}" already landed on work "${item.id}" with a different reading ack`);
      }
      const verdict = requestReplayVerdict(item.requestOutcomes, data.requestId,
        updateRequestDigest({ state: data.state, note: data.note, deliveryMode: data.deliveryMode,
          reviewedBy: data.reviewedBy, tags: data.tags, blobs: data.blobs,
          parentClaimId: data.parentClaimId, evidenceRefs: data.evidenceRefs, delivery: data.delivery }),
        item.claimRound);
      if (verdict === "replay") return json(res, 200, item);
      if (verdict === "conflict") reject(409, "work_claim_conflict",
        `requestId "${data.requestId}" already landed on work "${item.id}" with a different update — a reused requestId cannot carry a new payload`);
    }
    // #3546: a reviewer's verify / send-back on a delivered item is a
    // review action, not a board write — the review gate is its access
    // rule, matching the review route. Owner updates keep the board-write
    // rule (requireWriter).
    if ((verifyCall || sendBackCall) && item.owner !== caller) {
      if (!mayReviewWorkClaims(access)) refuseWorkClaims();
    } else requireWriter();
    // #3546/#3747: the reviewer's verify is a review action, not a board
    // write, so the board-write event-budget floor does not refuse it.
    // The exit it lands is cap-exempt at the emit layer (#3747); refusing
    // it here would leave a delivered, approved claim unverifiable in any
    // room inside its budget reserve. Every other update keeps the floor.
    if (!(verifyCall && item.owner !== caller)) requireEventBudget();
    // QA-200 worker-13 (C3/E4): opt-in round precondition on plain note/state
    // updates. The appendPullRequest variant binds its write to claimedAt +
    // history length; a plain update had no such binding, so a stale client
    // (timeout retry, replayed or abandoned-then-resent payload) silently
    // clobbered newer state with 200. When either precondition is present it
    // must describe the claim exactly as the client last read it, otherwise
    // the write is refused with 409 work_claim_conflict. Absent preconditions
    // keep the legacy behavior unchanged.
    if (Object.hasOwn(data, "expectedClaimedAt") || Object.hasOwn(data, "expectedHistoryLength")) {
      if (!(typeof data.expectedClaimedAt === "string" && data.expectedClaimedAt.length <= 100
        && Number.isFinite(Date.parse(data.expectedClaimedAt)))) invalidInput(reject, "expectedClaimedAt must be the current claim timestamp");
      if (!(Number.isSafeInteger(data.expectedHistoryLength) && data.expectedHistoryLength >= 0)) invalidInput(reject, "expectedHistoryLength must be the current history length");
      if (item.claimedAt !== data.expectedClaimedAt || claimHistoryLength(item) !== data.expectedHistoryLength) {
        const href = `/api/rooms/${encodeURIComponent(roomId)}/work-claims/${encodeURIComponent(workClaimId)}`;
        const hint = "Read the current claim and check its owner and round before retrying. Do not release or reacquire it.";
        const refusal = new ServiceError(409, "work_claim_conflict",
          `Stale update basis for "${item.id}": the claim changed since this request was prepared.`);
        refusal.body = { ...agentErrorBody({ httpStatus: 409, code: "work_claim_conflict", message: refusal.message, roomId, workItemId: workClaimId }),
          hint, next: [{ path: href }, { command: hint }] };
        throw refusal;
      }
    }
    const policy = item.reviewPolicy ?? config.reviewPolicy;
    if (data.state === "done" && item.state === "in_progress" && policy !== "self_attested") {
      // #3546: under a reviewed policy there is no single-step finish.
      // The owner finishes to "delivered" (the delivery bundle is recorded
      // there); the named reviewer then verifies to "done" from their own
      // session. The refusal names both steps so a caller can recover.
      reject(422, "work_not_delivered",
        `Review policy "${policy}" not satisfied for "${item.id}": finish it to "delivered" first — its reviewer then verifies it to "done"`);
    }
    if (data.state === "done" && (item.state === "in_progress" || item.state === "delivered")) {
      // QA-Sec 2026-09-19: the reviewer must be authenticated. For
      // self_attested the reviewer is the owner (the caller). For the
      // stronger policies the verifying reviewer IS the caller, acting
      // from the session that recorded the attestation via the review
      // route — naming another member is rejected (confused deputy).
      // canCloseWork then applies the policy (distinct member / verify
      // permission) to the attested reviewer.
      if (policy === "self_attested") {
        const reviewer = data.reviewedBy ?? caller;
        if (reviewer !== caller) {
          reject(403, "work_review_rejected",
            `Review policy "self_attested" not satisfied for "${item.id}": only the owner may attest this work`);
        }
      } else {
        const reviewer = caller;
        if (data.reviewedBy !== undefined && data.reviewedBy !== caller) {
          reject(403, "work_review_rejected",
            `Review policy "${policy}" not satisfied for "${item.id}": reviewedBy cannot name another member — the reviewer verifies from their own session`);
        }
        const attested = (item.attestations ?? []).some(entry => entry.memberId === reviewer);
        if (!attested) {
          reject(403, "work_review_rejected",
            `Review policy "${policy}" not satisfied for "${item.id}": no review attestation recorded by ${reviewer}`);
        }
        const verifiers = verifiersOf(store, roomId);
        if (!canCloseWork(item, reviewer, { policy, verifyMembers: verifiers, reviewMembers: reviewersOf(store, roomId) })) {
          reject(403, "work_review_rejected",
            `Review policy "${policy}" not satisfied for "${item.id}": a current affirmative review by an authorized reviewer is required`);
        }
      }
    }
    // Jev-harness receipt-acceptance gate (docs/JEV-GATES.md): the receipt
    // is scored BEFORE the transition so the shadow journal below can
    // record every scored done. D1: the score is shadow measurement only —
    // it must NOT ride the verification fact (#3546), where an unqualified
    // `jev:{verdict:"request-changes"}` beside `state:"verified"` stated
    // two contradictory verdicts about the same work. The full decision
    // (score, verdict, signals, escalate) lives in the owner-only shadow
    // journal. Shadow mode never changes the outcome — scoring sits in a
    // try, and a failure leaves the journal without an entry rather than
    // breaking the transition.
    let jevDecision = null;
    if (data.state === "done") {
      try {
        const reviewer = policy === "self_attested" ? (data.reviewedBy ?? caller) : caller;
        jevDecision = evaluateReceipt({
          workId: item.id, ownerId: item.owner ?? null,
          reviewPolicy: policy,
          attestations: item.attestations ?? [],
          reviewerIsVerifier: typeof reviewer === "string" && verifiersOf(store, roomId).includes(reviewer),
          deliveryMode: data.deliveryMode ?? item.deliveryMode ?? null,
          note: typeof data.note === "string" ? data.note : null,
          claimedAtMs: item.claimedAt ? Date.parse(item.claimedAt) : null,
          doneAtMs: nowMs, at: nowMs,
        });
      } catch { jevDecision = null; }
    }
    const updated = runPure(reject, () => updateWork(item, caller,
      { state: data.state, note: data.note, deliveryMode: data.deliveryMode, reviewedBy: data.reviewedBy,
        tags: data.tags, blobs: data.blobs, parentClaimId: data.parentClaimId, evidenceRefs: data.evidenceRefs,
        delivery: data.delivery, policy,
        requestId: data.requestId, now: nowMs,
        authority: (verifyCall || sendBackCall) && item.owner !== caller }));
    if (data.state === "done" && jevDecision) {
      try {
        store.jevShadow.record({ gate: "receipt", roomId, identityId: updated.owner ?? null,
          subject: updated.id, path: "work-claim:done",
          score: jevDecision.quality, decision: jevDecision.verdict,
          escalate: jevDecision.escalate, signals: jevDecision.signals, at: nowMs });
      } catch { /* shadow-only: never break the done transition */ }
    }
    // W012 required reading: record the ack on the claim (who confirmed what,
    // when) after the state/note write, in the same commit.
    const acked = data.readingAck === undefined ? updated
      : runPure(reject, () => stampReadingAck(updated, caller, { docs: data.readingAck.docs, now: nowMs }));
    // Keep the legacy self_attested first-call behavior unchanged; it does
    // not create authority for a nonowner to replay an owner's attestation.
    const result = data.requestId !== undefined && (sendBackCall || (verifyCall && policy !== "self_attested")) && item.owner !== caller
      ? runPure(reject, () => bindReviewerRequestOutcome(item, acked, caller, data.requestId, data.readingAck)) : acked;
    // Q3-A: a note-only update coalesces with this claim's last room event.
    const saved = planningPatch ? applyPlanning(result, planningPatch) : result;
    commit(saved, "state_changed", { coalesce: data.state === undefined || data.state === item.state, previousState: item.state });
    return json(res, 200, saved);
  }
  if (workClaimRoute === "review" && req.method === "POST") {
    // A verdict review is a record from someone other than the owner who
    // holds contribute or review rights. The older {note} body stays an
    // caller-bound note; it does not satisfy reviewed completion.
    const data = body(req);
    const verdictReview = data && typeof data === "object" && !Array.isArray(data) && ("verdict" in data || "summary" in data || "url" in data);
    if (verdictReview) {
      if (!shape(data, { required: ["verdict", "summary"], optional: ["url", "expectedBasis"] })) invalidInput(reject, "{verdict, summary, url?, expectedBasis?}");
      if (!mayReviewWorkClaims(access)) refuseWorkClaims();
      requireEventBudget();
      data.summary = text("summary", data.summary, { multiline: true });
      const item = load(claimIdOf(reject, workClaimId));
      if (item.owner === caller) reject(403, "work_review_rejected", "The owner cannot review their own claim");
      // #2966: expectedBasis names the basis the reviewer actually read;
      // a stale one is a 409 work_claim_conflict (same as the release and
      // reassign round preconditions), not a review of the current basis.
      let reviewed;
      try {
        reviewed = recordReview(item, caller, { verdict: data.verdict, summary: data.summary, url: data.url, expectedBasis: data.expectedBasis, now: nowMs });
      } catch (error) {
        if (error instanceof ClaimError && error.code === "work_claim_conflict") {
          reject(409, error.code, `${error.message} — re-read the claim and retry with its current basis.`);
        }
        if (error instanceof ClaimError) reject(422, error.code, error.message);
        throw error;
      }
      const duplicate = reviewed.history === item.history;
      if (!duplicate) commit(reviewed, "reviewed", { reason: "reviewed", verdict: data.verdict });
      if (!duplicate && data.verdict === "changes_requested") {
        enqueueClaimWake(store, roomId, item.owner, `work-claim:${item.id}:review:${caller}:${nowMs}`, { reason: "review", actorId: caller });
      }
      return json(res, 200, duplicate ? item : reviewed);
    }
    if (!shape(data, { optional: ["note"] })) invalidInput(reject, "{note?} or {verdict, summary, url?}");
    if (!mayAttestWorkClaims(access)) refuseAttest();
    requireEventBudget();
    const note = text("note", data.note, { multiline: true });
    const item = load(claimIdOf(reject, workClaimId));
    const attested = runPure(reject, () => attestWork(item, caller, { note, now: nowMs }));
    if (attested.history !== item.history) {
      // A new attestation: one history entry, and at most one room event per
      // claim per 60 s for review notes.
      commit(attested, "reviewed", { coalesce: true });
      return json(res, 200, attested);
    }
    const before = item.attestations.find(entry => entry.memberId === caller);
    const after = attested.attestations.find(entry => entry.memberId === caller);
    // SEC-2: a repeat note from this reviewer on the same claim round and
    // revision replaces the stored note without a history entry or event.
    if (before?.note !== after?.note) { registry.set(roomId, attested); return json(res, 200, attested); }
    return json(res, 200, item);
  }
  if ((workClaimRoute === "close" || workClaimRoute === "cancel") && req.method === "POST") {
    // Claim lifecycle: retire open work without delivering it. close is for
    // the holder or claim managers; cancel is also open to whoever created
    // the item while it is still unclaimed. Same pure path as MCP
    // room_close_work_claim (server/work-claims.mjs closeWork).
    const data = body(req);
    if (!shape(data, { optional: ["reason"] })) invalidInput(reject, "{reason?}");
    requireWriter();
    const item = load(claimIdOf(reject, workClaimId));
    requireEventBudget();
    const reason = text("reason", data.reason, { multiline: true });
    const closed = retire(reject, item, caller, workClaimRoute, reason, mayManageAnyClaim(access), nowMs);
    commit(closed, "closed", { reason: workClaimRoute === "cancel" ? "cancelled" : "closed" });
    return json(res, 200, closed);
  }
  if (workClaimRoute === "release" && req.method === "POST") {
    const data = body(req);
    const item = load(claimIdOf(reject, workClaimId));
    const authority = authorityOver(item);
    // E5/D4 (QA-200 2026-10-08): ownership is checked before the body
    // shape, so a non-holder is always refused with 403 work_not_owner
    // (abuse-guards C2) regardless of what the body carries.
    if (!shape(data, { required: ["expectedClaimedAt", "expectedHistoryLength"], optional: ["note", "reason"] }))
      invalidInput(reject, "{expectedClaimedAt, expectedHistoryLength, reason?, note?}");
    requireEventBudget();
    const reason = text(Object.hasOwn(data, "reason") ? "reason" : "note", data.reason ?? data.note, { multiline: true });
    // E5/D4 (QA-200 2026-10-08): a release binds the claim round the client
    // read (claimedAt + history length). A stale replay or a delayed
    // duplicate landing after an intervening re-claim is refused instead of
    // silently destroying the fresh claim. releaseWork keeps the W2 pause
    // transition for in_progress/blocked claims, stamped in history.
    // A stale round is a 409 work_claim_conflict (same as the update
    // route's round precondition), with a read-back hint.
    let released;
    try {
      released = releaseWork(item, caller, {
        expectedClaimedAt: data.expectedClaimedAt, expectedHistoryLength: data.expectedHistoryLength,
        note: reason, now: nowMs, authority,
      });
    } catch (error) {
      // runPure's mapping, plus 409 for a stale round (same as the update
      // route's round precondition). DC4-A1 (register F-S4b-1): the 409
      // carries its own cure — subcode, the caller's round, the full
      // current round, and whether the claim itself also moved — with a
      // prefilled verbatim retry only when nothing but the round is
      // stale. Status and code are unchanged; release semantics are
      // unchanged (the pure releaseWork refusal is only re-dressed here,
      // after the ownership gate above has already passed).
      if (error instanceof ClaimError && error.code === "work_claim_conflict") {
        const conflict = releaseRoundConflict(item, {
          expectedClaimedAt: data.expectedClaimedAt, expectedHistoryLength: data.expectedHistoryLength,
        }, roomId);
        const refusal = new ServiceError(409, error.code, conflict.message);
        refusal.body = { ...agentErrorBody({ httpStatus: 409, code: error.code, message: conflict.message, roomId, workItemId: item.id }),
          error: { code: error.code, message: conflict.message, subcode: conflict.subcode },
          hint: conflict.hint, next: conflict.next,
          subcode: conflict.subcode,
          claim: conflict.claim, callerRound: conflict.callerRound, currentRound: conflict.currentRound,
          stateChanged: conflict.stateChanged,
          ...(conflict.stateChange ? { stateChange: conflict.stateChange } : {}),
          retryable: conflict.retryable };
        throw refusal;
      }
      if (error instanceof ClaimError) reject(422, error.code, error.message);
      throw error;
    }
    commit(released, "released");
    return json(res, 200, released);
  }
  if (workClaimRoute === "reassign" && req.method === "POST") {
    const data = body(req);
    if (!shape(data, { required: ["newOwner", "expectedClaimedAt", "expectedHistoryLength"], optional: ["note"] }))
      invalidInput(reject, "{newOwner, expectedClaimedAt, expectedHistoryLength, note?}");
    const item = load(claimIdOf(reject, workClaimId));
    const authority = authorityOver(item);
    // W3 (QA 2026-09-28): /reassign used to accept any newOwner string, so a
    // typo stranded the claim on a nonexistent member (owner-only routes
    // then 403 for everyone until the lease swept). Validate against live
    // room membership: the new owner must be a current, active member.
    const members = store.roomAuthority(roomId).members ?? {};
    const target = data.newOwner;
    const targetMember = ownMember(members, target);
    if (!targetMember || targetMember.active === false) {
      reject(422, "work_reassign_unknown_member",
        `newOwner "${typeof target === "string" ? target : "?"}" is not an active member of this room — reassign names a current memberId`);
    }
    // A handoff consumes the new owner's slot just like claim and
    // create-with-assignee do; otherwise reassign bypasses the per-member cap.
    if (target !== item.owner) {
      const held = registry.list(roomId).filter(entry => entry.owner === target && ACTIVE_CLAIM_STATES.includes(entry.state)).length;
      if (held >= config.maxMemberOpenClaims) {
        refuseCap("too_many_open_claims",
          `${target} already holds ${config.maxMemberOpenClaims} open claims. Release or finish one before assigning another.`,
          "Release or finish an open claim before assigning another.");
      }
    }
    requireEventBudget();
    const previousOwnerId = item.owner;
    const note = text("note", data.note, { multiline: true });
    // A stale round is a 409 work_claim_conflict, same as /release.
    let reassigned;
    try {
      reassigned = reassignWork(item, caller, target, {
        expectedClaimedAt: data.expectedClaimedAt, expectedHistoryLength: data.expectedHistoryLength,
        note, now: nowMs, authority, room: roomLike });
    } catch (error) {
      if (error instanceof ClaimError && error.code === "work_claim_conflict") {
        reject(409, error.code, `${error.message} — re-read the claim and retry with the current round.`);
      }
      if (error instanceof ClaimError) reject(422, error.code, error.message);
      throw error;
    }
    // QA200 ch-2037: reassign moves a lease to a new holder (and a fresh
    // unclaimed item lands claimed) without touching the claim route — run
    // the exclusivity check here too.
    assertAssignmentAvailable(store, roomId, caller, targetMember);
    refuseFileLeaseConflict(reassigned);
    commit(reassigned, "reassigned", {
      previousOwnerId,
      attention: "assigned", attentionMemberId: target,
      wakeMemberId: target, wakeReason: "assigned"
    });
    return json(res, 200, reassigned);
  }
  if (workClaimRoute === "approval" && req.method === "POST") {
    // The flag check and the union-authority collapse already ran before
    // the linked-item block (C2); this check is the branch-local backstop.
    if (!approvalHoldEnabled()) reject(404, "not_found", "Approval holds are not enabled on this server");
    const data = body(req);
    if (!shape(data, { required: ["action"], optional: ["approver", "step", "note"] })) invalidInput(reject, "{action: request|approve|deny, approver?, step?, note?}");
    const item = load(claimIdOf(reject, workClaimId));
    requireEventBudget();
    let next, wake;
    try {
      if (data.action === "request") {
        const members = store.roomAuthority(roomId).members ?? {};
        const member = typeof data.approver === "string" ? ownMember(members, data.approver) : null;
        if (!member || member.active === false) reject(422, "work_approver_unknown_member", "approver must be an active member of this room");
        next = requestApproval(item, caller, { approverId: data.approver, step: text("step", data.step, { multiline: true }), now: nowMs });
        wake = { memberId: data.approver, reason: "approval_requested" };
      } else if (data.action === "approve" || data.action === "deny") {
        next = decideApproval(item, caller, { decision: data.action, note: text("note", data.note, { multiline: true }), now: nowMs });
        const worker = item.approvalHold?.requestedBy;
        wake = worker ? { memberId: worker, reason: `approval_${next.approvalHold.status}` } : null;
      } else reject(422, "invalid_claim_input", "action must be request, approve or deny");
    } catch (error) { if (error instanceof ClaimError) reject(422, error.code, error.message); throw error; }
    commit(next, "approval", wake ? { attention: "assigned", attentionMemberId: wake.memberId, wakeMemberId: wake.memberId, wakeReason: wake.reason } : {});
    return json(res, 200, next);
  }
  if (workClaimRoute === "delegate" && req.method === "POST") {
    // The flag check and the authority collapse already ran before the
    // linked-item block (C2); this check is the branch-local backstop.
    if (!claimDelegateEnabled()) reject(404, "not_found", "Claim delegation is not enabled on this server");
    const data = body(req);
    if (!shape(data, { required: ["delegate"], optional: ["note"] })) invalidInput(reject, "{delegate: memberId|null, note?}");
    const item = load(claimIdOf(reject, workClaimId));
    const authority = authorityOver(item);
    const target = data.delegate;
    const delegateMember = target === null ? null : ownMember(store.roomAuthority(roomId).members, target);
    if (target !== null) {
      if (!delegateMember || delegateMember.active === false) {
        reject(422, "work_delegate_unknown_member", `delegate "${typeof target === "string" ? target : "?"}" is not an active member of this room`);
      }
    }
    requireEventBudget();
    const note = text("note", data.note, { multiline: true });
    let delegated;
    try { delegated = delegateWork(item, caller, target, { note, now: nowMs, authority }); }
    catch (error) { if (error instanceof ClaimError) reject(422, error.code, error.message); throw error; }
    assertAssignmentAvailable(store, roomId, caller, delegateMember);
    commit(delegated, "delegated", target === null ? {} : {
      attention: "assigned", attentionMemberId: target, wakeMemberId: target, wakeReason: "assigned" });
    return json(res, 200, delegated);
  }
  if (workClaimRoute === "renew" && req.method === "POST") {
    // Lease-renewal check-ins: the owner extends their claim's lease only by
    // citing their own public progress message, posted in this room after
    // the current lease window began. Renewals are discussed in the channel —
    // a stale holder can't hold work indefinitely without showing progress.
    const data = body(req);
    if (!shape(data, { optional: ["progressMessageId", "note", "leaseHours"] })) invalidInput(reject, "{progressMessageId?, note?, leaseHours?}");
    const item = load(claimIdOf(reject, workClaimId));
    // W4 (QA 2026-09-28): a lapsed lease auto-releases the claim (owner
    // cleared), so the ownership check below would misdiagnose it as an
    // access problem ("owned by nobody — ask the owner for a guest invite").
    // Name the real recovery instead: the lease lapsed, claim it again.
    if (item.state === "unclaimed") {
      const lapsed = item.history.some(entry => entry.action === "lease_expired");
      reject(409, "claim_lease_lapsed", lapsed
        ? `Work "${item.id}" is unclaimed: its lease lapsed and the claim auto-released — claim it again to continue the work`
        : `Work "${item.id}" is not claimed — claim it first, then renew`);
    }
    if (item.owner !== caller) reject(403, "work_not_owner", `Work "${item.id}" is owned by ${item.owner ?? "nobody"} — only the owner can change it`);
    // The writer gate already ran before the linked-item block (C2): a
    // non-writer's renew refusal is the gate 403 in every case, including
    // the non-holder case that used to surface work_not_owner above.
    requireEventBudget();
    assertLeaseChoice(data);
    assertBoardLeaseHours(reject, data);
    if (Object.hasOwn(data, "note")) data.note = text("note", data.note, { multiline: true });
    const progressId = data.progressMessageId;
    if (progressId !== undefined && (typeof progressId !== "string" || !progressId.trim())) invalidInput(reject, "progressMessageId as a message id when citing evidence");
    const message = progressId ? messageRepository(store, roomId).get(progressId) : null;
    if (progressId) {
      if (!message || message.deletedAt) {
        reject(422, "claim_renewal_source_required",
          "Post a progress update in the room first, then renew the claim with its message id");
      }
      if (message.toMemberId) {
        reject(422, "claim_renewal_source_required",
          "The progress update must be a public room message, not a DM — post it in the room first");
      }
      if (message.authorId !== caller) {
        reject(403, "claim_renewal_source_foreign",
          "The progress update must be your own message — only the claim holder's check-in renews the lease");
      }
      const leaseStart = item.leaseStartAt ?? item.claimedAt;
      if (!(Date.parse(message.createdAt) > Date.parse(leaseStart))) {
        reject(422, "claim_renewal_source_stale",
          "The progress update must be newer than the current lease start — post a fresh update in the room first");
      }
    }
    const renewed = runPure(reject, () => renewWork(item, caller,
      { note: data.note, leaseHours: leaseHoursOfBody(data), room: roomLike, now: nowMs }));
    commit(renewed, "renewed", { coalesce: true });
    return json(res, 200, renewed);
  }
  if (workClaimRoute === "config" && (req.method === "GET" || req.method === "POST")) {
    if (req.method === "GET") return json(res, 200, { roomId, ...config });
    const data = body(req);
    if (!shape(data, { required: [], optional: ["maxMemberOpenClaims", "maxOpenClaims", "staleSweep"] })
      || (data.maxMemberOpenClaims === undefined && data.maxOpenClaims === undefined && data.staleSweep === undefined)) {
      invalidInput(reject, "{maxMemberOpenClaims?, maxOpenClaims?, staleSweep?} with at least one");
    }
    const ownerId = typeof access.authority?.ownerId === "string" && access.authority.ownerId.length > 0
      ? access.authority.ownerId : null;
    if (ownerId !== caller) reject(403, "work_claims_not_permitted", "Only the room owner can set the claim caps.");
    for (const key of ["maxMemberOpenClaims", "maxOpenClaims"]) {
      const value = data[key];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > 10000)) {
        invalidInput(reject, `${key} as an integer 1..10000`);
      }
    }
    if (data.staleSweep !== undefined && typeof data.staleSweep !== "boolean") invalidInput(reject, "staleSweep as true or false");
    const patch = {};
    if (data.staleSweep !== undefined) patch.staleSweep = data.staleSweep;
    if (data.maxMemberOpenClaims !== undefined) patch.maxMemberOpenClaims = data.maxMemberOpenClaims;
    if (data.maxOpenClaims !== undefined) patch.maxOpenClaims = data.maxOpenClaims;
    const saved = registry.configure(roomId, patch);
    return json(res, 200, { roomId, ...saved });
  }
  if (workClaimRoute === "provenance" && (req.method === "GET" || req.method === "HEAD")) {
    // Provenance walk (orch-provenance-rollback): the downstream graph of
    // claims that build on this claim through parentClaimId edges, direct
    // and transitive. Read-only; any room member may walk.
    const id = claimIdOf(reject, workClaimId);
    load(id); // 404 when the claim does not exist
    let walk;
    try {
      walk = walkProvenance(seen(registry.list(roomId)), id);
    } catch (error) {
      if (error instanceof ClaimError) reject(422, error.code, error.message);
      throw error;
    }
    return json(res, 200, { roomId, claimId: id, ...walk });
  }
  if (workClaimRoute === "premise-invalid" && req.method === "POST") {
    // Practiced rollback (orch-provenance-rollback): declare this claim's
    // premise invalid. The premise claim and every downstream claim (the
    // provenance walk) are flagged for re-review — history-stamped, never
    // reverted — and each flagged claim's owner is woken. Mechanical: flag +
    // notify, no code is touched. { clear: true } lifts the flag on one
    // claim after re-review. Only the premise claim's owner, the room owner,
    // or a manage_claims holder may declare or clear.
    const data = body(req);
    if (!shape(data, { optional: ["reason", "clear", "note"] })) invalidInput(reject, "{reason} or {clear: true, note?}");
    const item = load(claimIdOf(reject, workClaimId));
    authorityOver(item); // the premise owner, room owner, or a manage_claims holder may declare or clear
    requireEventBudget();
    if (data.clear === true) {
      if (data.reason !== undefined) invalidInput(reject, "either {reason} to flag or {clear: true} to clear, not both");
      const note = data.note === undefined ? undefined : text("note", data.note, { multiline: true });
      const cleared = runPure(reject, () => clearPremiseFlag(item, { byMemberId: caller, note, now: nowMs }));
      commit(cleared, "premise_cleared");
      return json(res, 200, { roomId, claimId: item.id, cleared: true });
    }
    if (data.clear !== undefined) invalidInput(reject, "{reason} or {clear: true, note?}");
    const reason = text("reason", data.reason, { multiline: true });
    if (typeof reason !== "string" || reason.trim().length === 0) invalidInput(reject, "{reason} naming why the premise is invalid");
    const walk = runPure(reject, () => walkProvenance(registry.list(roomId), item.id));
    const flagged = [];
    for (const targetId of [item.id, ...walk.downstream.map(node => node.id)]) {
      const target = registry.get(roomId, targetId);
      if (!target) continue;
      const next = runPure(reject, () => flagPremiseInvalid(target,
        { premiseId: item.id, reason, byMemberId: caller, now: nowMs }));
      // The flag's reason lives on the claim's history stamp and premiseFlag
      // field; the room event carries the action and claim id (its `reason`
      // is a closed vocabulary — premise ids do not belong there).
      commit(next, "premise_flagged", {
        ...(next.owner ? { wakeMemberId: next.owner, wakeReason: "premise_flagged" } : {}),
      });
      flagged.push(targetId);
    }
    return json(res, 200, { roomId, claimId: item.id, premiseInvalid: true,
      flagged, truncated: walk.truncated });
  }
  // RFC 9110: a 405 names the resource's valid methods. The route table above
  // is the source of truth; an unknown route has no meaningful Allow value.
  const WORK_CLAIM_METHODS = {
    list: "GET", receipts: "GET", receipt: "GET", sweep: "POST", duplicates: "GET", status: "GET", config: "GET, POST", create: "POST",
    read: "GET", claim: "POST", update: "POST", review: "POST", release: "POST",
    reassign: "POST", renew: "POST", provenance: "GET", "premise-invalid": "POST",
  };
  const allowedMethod = WORK_CLAIM_METHODS[workClaimRoute];
  reject(405, "method_not_allowed", "Method not allowed",
    allowedMethod ? { Allow: allowedMethod } : undefined);
}
