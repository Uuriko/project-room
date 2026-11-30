import { decisionAssignmentReceipts } from "./decision-delegation.mjs";
import { isDelegation } from "./decision-delegation-intake.mjs";
import { decisionExecutionNext, sourceCurrent } from "./decision-execution.mjs";
import { readDecision, listDecisions, decide, reconcileReviews } from "../packages/decision-gate/gate.mjs";
import { mcpOAuthToolAllowed } from "./mcp-oauth.mjs";
import { ServiceError } from "./service-error.mjs";

// Gate projections may outlive the private Ask. Bind every read and decision
// write to the still-visible opening (and, after return, its exact receipt).
function visibleDecisionSource(store, roomId, askId, viewerId) {
  const db=store.db;
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ask_decision_gates'").get()) return false;
  const row=db.prepare(`SELECT json_extract(state,'$.recipientId') AS recipientId,
    json_extract(state,'$.requesterId') AS requesterId, json_extract(state,'$.decision.requestId') AS decisionId
    FROM ask_decision_gates WHERE room_id=? AND ask_id=?`).get(roomId,askId);
  if (!row) return false;
  const hasBindings=row.decisionId && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ask_decision_execution'").get();
  const binding=hasBindings && db.prepare("SELECT original_context,return_id FROM ask_decision_execution WHERE room_id=? AND ask_id=? AND decision_id=?")
    .get(roomId,askId,row.decisionId);
  return sourceCurrent(store,{roomId,askId,...row},binding?.original_context,binding?.return_id,viewerId);
}

export function accessDecisionGate(store, token, roomId, { askId, record, focus = "needs_you", sessionBinding = null, humanSession = false } = {}) {
  if (globalThis.process?.env?.ROOM_DECISION_GATE !== "1") throw new ServiceError(404, "not_found", "Not found");
  const auth = store.authenticate(token, roomId, sessionBinding);
  const tool = record ? "room_record_decision" : askId === undefined ? "room_list_needs_you" : "room_read_decision_gate";
  if (auth.kind === "oauth-agent" && !mcpOAuthToolAllowed(tool, auth.oauthScopes))
    throw new ServiceError(403, "insufficient_scope", "This grant does not cover the selected decision action");
  const ctx = { roomId, actorMemberId: auth.member.id, authenticatedHuman: humanSession && auth.member.kind === "human"
    && auth.kind === "session" && auth.credentialScope === "account-session" && !!auth.account && !auth.delegate };
  function requireAsk(id) {
    if (!visibleDecisionSource(store,roomId,id,auth.member.id)) throw new ServiceError(404,"not_found","Decision unavailable");
    return store.replyRequests.selected(token, roomId, id, { view: "compact", limit: 1, expectedSessionBinding: sessionBinding });
  }
  if (askId === undefined) {
    const { items } = listDecisions(store.db, { ...ctx, focus });
    return { items: items.filter(item => {
      try { requireAsk(item.askId); return true; }
      catch (error) { if (error.status === 404) return false; throw error; }
    }) };
  }
  const selected = requireAsk(askId);
  function withNext(view) {
    if (isDelegation(store.db,roomId,askId)) view = {...view,assignedWorkflow:true,assignments:decisionAssignmentReceipts(store,roomId,askId,view.revision)};
    const next = decisionExecutionNext(view, selected);
    return next ? { ...view, decisionExecution: next } : view;
  }
  if (!record) return withNext(readDecision(store.db, { ...ctx, decisionId: askId }));
  const { choice, expectedRevision, rationale, defect, requestId } = record;
  if (record.action === "reconcile" && auth.member.kind !== "agent") throw new ServiceError(403,"decision_forbidden","Assigned agent required");
  const save = record.action === "reconcile" ? reconcileReviews : decide;
  return withNext(save(store.db, { choice, expectedRevision, rationale, defect, requestId, ...ctx, decisionId: askId }));
}

export function selectedDecisionVerification(store, token, roomId, askId, sessionBinding) {
  if (globalThis.process?.env?.ROOM_DECISION_GATE !== "1") return;
  if (!store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ask_decision_gates'").get()) return;
  const auth = store.authenticate(token,roomId,sessionBinding);
  if (auth.kind === "oauth-agent" && !mcpOAuthToolAllowed("room_read_decision_gate", auth.oauthScopes)) return;
  if (auth.kind === "api-key" && !(auth.apiKeyScopes ?? []).some(s => s === "work:read" || s === "work:*")) return;
  // Called only after selected() has authorized this Ask. A separate projection
  // keeps the original reply history and its cursor stable.
  const row = store.db.prepare(`SELECT state -> '$.verified' AS verified FROM ask_decision_gates
    WHERE room_id=? AND ask_id=? AND json_extract(state,'$.status')='complete'
    AND ? IN (json_extract(state,'$.requesterId'),json_extract(state,'$.recipientId'))`).get(roomId,askId,auth.member.id);
  if (row?.verified && visibleDecisionSource(store,roomId,askId,auth.member.id)) return JSON.parse(row.verified);
}
