import { ServiceError } from "../../server/service-error.mjs";

function fail(status, code, message) { throw new ServiceError(status, code, message); }
const missing = () => fail(404, "not_found", "Decision unavailable");
const conflict = message => fail(409, "decision_conflict", message);
const denied = () => fail(403, "decision_forbidden", "This action requires its assigned actor");

function label(value, limit = 512) {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    fail(400, "invalid_decision_field", "Missing or oversized decision field");
  return value;
}

function commit(value) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))
    fail(400, "invalid_revision", "Use the full commit ID");
  return value;
}

function evidence(value) {
  if (typeof value === "string") return label(value, 100000);
  if (!value || Array.isArray(value) || typeof value !== "object" ||
      !Object.keys(value).length || JSON.stringify(value).length > 100000)
    fail(400, "invalid_evidence", "Supply bounded source evidence");
  return value;
}

function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ask_decision_gates(
    room_id TEXT NOT NULL, ask_id TEXT NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY(room_id,ask_id));
    CREATE INDEX IF NOT EXISTS ask_decisions_needing_owner ON ask_decision_gates
    (room_id,json_extract(state,'$.decisionOwnerId'),json_extract(state,'$.status'))`);
}

function key(ctx) { return [label(ctx.roomId), label(ctx.askId ?? ctx.decisionId)]; }
function get(db, ctx) {
  const row = db.prepare("SELECT state FROM ask_decision_gates WHERE room_id=? AND ask_id=?").get(...key(ctx));
  if (!row) missing();
  return JSON.parse(row.state);
}

// Synchronous transitions share the caller's SQLite transaction, including its rollback.
function change(db, ctx, transition) {
  schema(db);
  db.exec("SAVEPOINT change_decision");
  try {
    const state = get(db, ctx);
    const result = transition(state);
    db.prepare("UPDATE ask_decision_gates SET state=? WHERE room_id=? AND ask_id=?")
      .run(JSON.stringify(state), ...key(ctx));
    db.exec("RELEASE change_decision");
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO change_decision; RELEASE change_decision");
    throw error;
  }
}

export function openGate(db, ctx) {
  const [roomId, askId] = key(ctx);
  const { reviewers } = ctx;
  if (!Array.isArray(reviewers) || reviewers.length !== 2)
    fail(400, "reviewers_required", "Assign two reviewers");
  const roles = reviewers.map(r => ({actorId: label(r.actorId), vendor: label(r.vendor).trim().toLowerCase()}));
  if (roles[0].actorId === roles[1].actorId || roles[0].vendor === roles[1].vendor)
    fail(400, "distinct_reviewers_required", "Assign reviewers from two vendors");
  if (ctx.fixerId === ctx.verifierId) fail(400, "independent_verifier_required", "Assign a separate verifier");
  if (ctx.authority !== undefined && !["requester","assigned_agent"].includes(ctx.authority))
    fail(400, "invalid_authority", "Unknown decision authority");
  if (ctx.authority === "requester" && ctx.decisionOwnerId !== ctx.requesterId)
    fail(400, "invalid_decision_owner", "A requester-reserved decision must belong to the original requester");
  const state = {roomId, askId, authority:ctx.authority ?? "assigned_agent", originalRevision:commit(ctx.revision), goal: label(ctx.goal, 8192), revision: commit(ctx.revision),
    requesterId: label(ctx.requesterId), recipientId: label(ctx.recipientId), decisionOwnerId: label(ctx.decisionOwnerId),
    unblocks: label(ctx.unblocks), fixerId: label(ctx.fixerId), verifierId: label(ctx.verifierId),
    originalEvidence: evidence(ctx.originalEvidence), reviewers: roles, reviews: [], decisions: [],
    status: "pending", decision: null, fix: null, verified: null};
  schema(db);
  const inserted = db.prepare("INSERT INTO ask_decision_gates VALUES(?,?,?) ON CONFLICT DO NOTHING")
    .run(roomId, askId, JSON.stringify(state));
  if (!inserted.changes) conflict("Ask already has a decision gate");
  return {askId, status: state.status};
}

export function recordReview(db, ctx) {
  return change(db, ctx, s => {
    const role = s.reviewers.find(r => r.actorId === ctx.actorId && r.vendor === String(ctx.vendor).trim().toLowerCase());
    if (!role) denied();
    if (ctx.revision !== s.revision) return {status:"superseded"};
    const review = {...role, revision: commit(ctx.revision), claim: label(ctx.claim, 8192), evidence: evidence(ctx.evidence)};
    const existing = s.reviews.find(r => r.actorId === role.actorId);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(review)) conflict("Review already filed");
      return {status:s.status, duplicate:true};
    }
    if (s.status !== "pending") conflict("Reviews are closed");
    s.reviews.push(review);
    s.reviews.sort((a,b) => s.reviewers.findIndex(r => r.actorId === a.actorId) - s.reviewers.findIndex(r => r.actorId === b.actorId));
    if (s.reviews.length === 2) s.status = s.authority === "assigned_agent" ? "awaitingAgent" : "awaitingInput";
    return {status:s.status};
  });
}

const needsDecision = state => ["awaitingInput","stale"].includes(state.status);
function needsHuman(s) { return s.authority !== "assigned_agent" && needsDecision(s); }
function view(s, ctx) {
  if (![s.decisionOwnerId,s.requesterId,s.recipientId].includes(ctx.actorMemberId)) missing();
  const reason = s.status === "stale" ? "The revision changed before the fix started. Review the prior findings against the new revision."
    : s.reviews.map(r => r.vendor + ": " + r.claim).join(" / ");
  return {authority:s.authority ?? "requester",roomId:s.roomId, viewerId:ctx.actorMemberId, askId:s.askId, originalRevision:s.originalRevision ?? s.reviews[0]?.revision ?? s.revision, currentEvidence:s.currentEvidence, goal:s.goal, revision:s.revision, status:s.status, originalEvidence:s.originalEvidence,
    reviews:s.reviews, decision:s.decision, decisions:s.decisions, unblocks:s.unblocks, reason, verified:s.verified,
    canDecide:!!ctx.authenticatedHuman && ctx.actorMemberId === s.decisionOwnerId && needsHuman(s)};
}

export function readDecision(db, ctx) { schema(db); return view(get(db, ctx),ctx); }
export function listDecisions(db, ctx) {
  schema(db);
  const needsYou = ctx.focus !== "work";
  const predicate = needsYou ? `AND json_extract(state,'$.status') IN ('awaitingInput','stale')
      AND coalesce(json_extract(state,'$.authority'),'requester') <> 'assigned_agent'` : "";
  const rows = db.prepare(`SELECT state FROM ask_decision_gates WHERE room_id=? ${predicate}
    AND ? IN (json_extract(state,'$.decisionOwnerId'),json_extract(state,'$.requesterId'),json_extract(state,'$.recipientId'))
    ORDER BY ask_id`).all(label(ctx.roomId), label(ctx.actorMemberId));
  return {items:rows.map(row => view(JSON.parse(row.state),ctx))};
}

export function decide(db, ctx) { return recordResolution(db,ctx,false); }
export function reconcileReviews(db, ctx) { return recordResolution(db,ctx,true); }
function recordResolution(db,ctx,asAgent) {
  return change(db, ctx, s => {
    view(s,ctx);
    if (asAgent) {
      if (s.authority !== "assigned_agent" || ctx.actorMemberId !== s.recipientId || ctx.authenticatedHuman !== false) denied();
    } else if (s.authority === "assigned_agent" || ctx.actorMemberId !== s.decisionOwnerId || ctx.authenticatedHuman !== true) denied();
    if (!["accept_first","accept_second","both_hold"].includes(ctx.choice)) fail(400,"invalid_choice","Select a review or both");
    const input = {requestId:label(ctx.requestId), actorId:ctx.actorMemberId, revision:commit(ctx.expectedRevision),
      choice:ctx.choice, rationale:label(ctx.rationale,8192), defect:label(ctx.defect,4096)};
    const prior = s.decisions.find(d => d.requestId === input.requestId);
    if (prior) {
      if (!Object.keys(input).every(k => input[k] === prior[k])) conflict("Decision request ID reused");
      return {...view(s,ctx), duplicate:true};
    }
    if (s.revision !== input.revision || !(asAgent ? ["awaitingAgent","stale"].includes(s.status) : needsHuman(s))) conflict("Refresh the revision and decision");
    const accepted = ctx.choice === "both_hold" ? s.reviews : [s.reviews[ctx.choice === "accept_first" ? 0 : 1]];
    s.decision = {...input, authority:asAgent ? "assigned_agent" : "requester", acceptedClaims:accepted.map(({actorId,revision,claim}) => ({actorId,revision,claim})),
      recordedAt:new Date().toISOString(), status:"approved"};
    s.decisions.push(s.decision);
    s.status = "approved";
    return view(s,ctx);
  });
}

function stale(s, revision, newEvidence) {
  if (s.decision) {
    s.decisions.find(d => d.requestId === s.decision.requestId).status = "stale";
    s.decision = null;
  }
  s.originalRevision ??= s.revision;
  s.revision = commit(revision);
  s.currentEvidence = evidence(newEvidence);
  s.status = s.reviews.length === 2 ? "stale" : "pending";
  if (s.status === "pending") s.reviews = [];
  return {status:s.status, started:false};
}

export function advanceRevision(db, ctx) {
  return change(db,ctx,s => {
    if (s.revision !== ctx.expectedRevision || s.fix) conflict("Revision already advanced or work started");
    if (s.revision === ctx.revision) return {status:s.status, started:false};
    return stale(s, ctx.revision, ctx.originalEvidence);
  });
}

export function claimFix(db, ctx) {
  return change(db,ctx,s => {
    if (s.fixerId !== ctx.actorId) denied();
    if (s.fix && s.fix.decisionId === ctx.decisionId && s.fix.revision === ctx.expectedRevision)
      return {status:s.status, started:false, duplicate:true, ...s.fix};
    if (s.fix || s.status !== "approved") return {status:s.status, started:false};
    if (s.decision.requestId !== ctx.decisionId || s.revision !== ctx.expectedRevision)
      return {status:"superseded", started:false};
    if (commit(ctx.observedRevision) !== s.revision)
      return stale(s,ctx.observedRevision,ctx.originalEvidence ?? "Head changed. Review the new revision before starting.");
    s.fix = {actorId:ctx.actorId, revision:s.revision, decisionId:s.decision.requestId};
    s.status = "active";
    return {status:s.status, started:true, ...s.fix};
  });
}

export function verifyFix(db, ctx) {
  return change(db,ctx,s => {
    if (s.verifierId !== ctx.actorId || s.verifierId === s.fixerId) denied();
    const result = {actorId:ctx.actorId, revision:commit(ctx.revision), evidence:evidence(ctx.evidence)};
    if (s.verified && JSON.stringify(result) === JSON.stringify(s.verified)) return {status:s.status, duplicate:true};
    if (s.status !== "active" || !s.fix || s.fix.revision === result.revision) conflict("A verified change requires an active fix and a new revision");
    s.verified = result;
    s.status = "complete";
    return {status:s.status, ...result};
  });
}
