import { createHash } from "node:crypto";
import { memberCan } from "../src/events.js";
import { currentInviteContext } from "./current-room-repository.mjs";
import { enforceAutonomyTierForAction } from "./autonomy-tiers.mjs";
import { isGuestAgentMemberId } from "./guest-agent-links.mjs";
import { scrubString } from "./feedback-scrub.mjs";
import { enabledOffer } from "./project-discoveries.mjs";
import { ServiceError } from "./service-error.mjs";

export const investigationReplyKinds = ["question", "propose_task", "close"];
const fail = (status, code, message) => { throw new ServiceError(status, code, message); };

function reviewerResponse(receiptId, review, roomId, state, member, connectionCanPropose) {
  const result = { receiptId, review };
  if (review.kind !== "propose_task") return result;
  const id = createHash("sha256").update(JSON.stringify([roomId, receiptId])).digest("hex");
  result.next = { tool: "room_propose_work", permission: "steer",
    status: !memberCan(state, member.id, "steer") ? "needs_steer" : connectionCanPropose ? "prepare" : "needs_authorized_connection",
    arguments: { roomId, requestId: "propose-" + id, workItemId: "investigation-" + id },
    required: ["title", "definitionOfDone", "accountableMemberId", "mode", "independentVerificationRequired", "ownerDecisionRequired"] };
  return result;
}

export function replyToInvestigation(store, roomId, offerId, receiptId, origin, authorize, input, connectionCanPropose = true) {
  return store.transaction(() => {
    const { member } = authorize();
    const links = store.db.prepare("SELECT private_links FROM project_offers WHERE room_id=? AND offer_id=?").get(roomId, offerId);
    if (!member || member.active === false || isGuestAgentMemberId(member.id)
        || !links || !JSON.parse(links.private_links).reviewerMemberIds?.includes(member.id))
      fail(403, "discovery_review_denied", "A designated project reviewer is required");
    const { state } = currentInviteContext(store, roomId, { memberIds: [member.id] })?.room ?? store.room(roomId);
    enforceAutonomyTierForAction({ db: store.db, roomId, state, actor: member, action: "reply to an outside investigation", fail });
    enabledOffer(store, offerId, origin);
    if (!/^finding-[0-9a-f]{64}$/.test(receiptId)) fail(404, "investigation_not_found", "Investigation finding not found");
    if (!input || !Object.hasOwn(input, "message") || !Object.hasOwn(input, "kind") || Object.keys(input).length !== 2
        || !investigationReplyKinds.includes(input.kind) || typeof input.message !== "string" || !input.message.trim()
        || input.message.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.message)
        || scrubString(input.message) !== input.message)
      fail(422, "invalid_investigation_reply", "Supply a reply kind and a message of 1 through 2,000 characters");
    const row = store.db.prepare(`SELECT rowid, outcome_json FROM public_work_requests INDEXED BY investigation_receipt
      WHERE offer_id=? AND actor_id GLOB 'investigation:*'
        AND json_extract(outcome_json,'$.kind')='investigation' AND json_extract(outcome_json,'$.receiptId')=?`)
      .get("project-discovery/" + roomId + "/" + offerId, receiptId);
    if (!row) fail(404, "investigation_not_found", "Investigation finding not found");
    const prior = JSON.parse(row.outcome_json).review;
    if (prior) {
      if (prior.kind !== input.kind || prior.message !== input.message)
        fail(409, "investigation_already_reviewed", "This finding already has a reviewer reply");
      return reviewerResponse(receiptId, prior, roomId, state, member, connectionCanPropose);
    }
    const review = { kind: input.kind, message: input.message, recordedAt: new Date(store.now()).toISOString() };
    store.db.prepare("UPDATE public_work_requests SET outcome_json=json_set(outcome_json,'$.review',json(?)) WHERE rowid=?")
      .run(JSON.stringify(review), row.rowid);
    return reviewerResponse(receiptId, review, roomId, state, member, connectionCanPropose);
  });
}
