import { validId } from "../../src/events.js";
import { investigationReplyKinds, replyToInvestigation } from "../investigation-replies.mjs";

async function reply(ctx) {
  const { roomId, offerId, receiptId } = ctx.params;
  const selected = ctx.roomCredentials(ctx.req, ctx.url);
  const fence = selected.mode === "account" ? ctx.accountBinding(ctx.req) : ctx.expectedBinding(ctx.req);
  const authorize = () => {
    const auth = ctx.roomAuth(selected, roomId, fence);
    if (selected.bearer && auth.credentialScope !== "room") ctx.reject(403, "access_denied", "Room credentials required");
    if (!selected.bearer && auth.kind !== "session") ctx.reject(401, "unauthenticated", "Browser session required");
    if (auth.kind === "api-key" && !(auth.apiKeyScopes ?? []).some(scope => ["rooms:write", "rooms:*"].includes(scope)))
      ctx.reject(403, "insufficient_scope", "API key lacks rooms:write");
    ctx.protectWrite(ctx.req, auth, selected.bearer);
    return auth;
  };
  const auth = authorize();
  ctx.rate("write:" + auth.credentialHash, 60);
  if (!validId(roomId) || !validId(offerId)) ctx.reject(404, "not_found", "Not found");
  const query = ctx.url.searchParams;
  if ([...query.keys()].some(key => key !== "auth" || query.getAll(key).length !== 1 || !["room", "account"].includes(query.get(key))))
    ctx.reject(422, "invalid_investigation_reply", "Unsupported review query");
  const data = await ctx.body(ctx.req, { limit: 16384 });
  return ctx.json(ctx.res, 200, replyToInvestigation(ctx.store, roomId, offerId, receiptId, ctx.expectedOrigin(), authorize, data));
}

export const INVESTIGATION_REPLY_ROUTES = [{
  id: "investigation-reviewer-reply", method: "POST",
  path: "/api/rooms/{roomId}/project-offers/{offerId}/discoveries/{receiptId}/reply",
  parity: "mcp:room_reply_to_investigation", auth: "room", scope: "room", capability: null, handler: reply, bodyLimit: 16384,
  schema: {
    params: { type: "object", required: ["roomId", "offerId", "receiptId"], properties: {
      roomId: { type: "string" }, offerId: { type: "string" }, receiptId: { type: "string" },
    } },
    body: { type: "object", required: ["kind", "message"], additionalProperties: false, properties: {
      kind: { type: "string", enum: investigationReplyKinds }, message: { type: "string", minLength: 1, maxLength: 2000 },
    } }, response: { type: "object" },
  }, events: [],
}];
