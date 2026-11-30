import { readDecision, listDecisions, decide, reconcileReviews } from "../packages/decision-gate/gate.mjs";
import { mcpOAuthToolAllowed } from "./mcp-oauth.mjs";
import { ServiceError } from "./service-error.mjs";

export function accessDecisionGate(store, token, roomId, { askId, record, sessionBinding = null, humanSession = false } = {}) {
  if (globalThis.process?.env?.ROOM_DECISION_GATE !== "1") throw new ServiceError(404, "not_found", "Not found");
  const auth = store.authenticate(token, roomId, sessionBinding);
  const tool = record ? "room_record_decision" : askId === undefined ? "room_list_needs_you" : "room_read_decision_gate";
  if (auth.kind === "oauth-agent" && !mcpOAuthToolAllowed(tool, auth.oauthScopes))
    throw new ServiceError(403, "insufficient_scope", "This grant does not cover the selected decision action");
  const ctx = { roomId, actorMemberId: auth.member.id, authenticatedHuman: humanSession && auth.member.kind === "human"
    && auth.kind === "session" && auth.credentialScope === "account-session" && !!auth.account && !auth.delegate };
  function requireAsk(id) {
    store.replyRequests.selected(token, roomId, id, { view: "compact", limit: 1, expectedSessionBinding: sessionBinding });
  }
  if (askId === undefined) {
    const { items } = listDecisions(store.db, ctx);
    return { items: items.filter(item => {
      try { requireAsk(item.askId); return true; }
      catch (error) { if (error.status === 404) return false; throw error; }
    }) };
  }
  requireAsk(askId);
  if (!record) return readDecision(store.db, { ...ctx, decisionId: askId });
  const { choice, expectedRevision, rationale, defect, requestId } = record;
  if (record.action === "reconcile" && auth.member.kind !== "agent") throw new ServiceError(403,"decision_forbidden","Assigned agent required");
  const save = record.action === "reconcile" ? reconcileReviews : decide;
  return save(store.db, { choice, expectedRevision, rationale, defect, requestId, ...ctx, decisionId: askId });
}
