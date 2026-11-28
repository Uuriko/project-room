import { createHash } from "node:crypto";

// Work runway: how much addressed work a connected agent still has, and what
// to do when it is about to run dry. Derived from the Room Next pickup page the
// caller already read; this module adds one bounded message lookup and no new
// table, queue, score or wake. See docs/AGENT-WORK-RUNWAY.md.

// Guidance, not a rule: at or below this many addressed items an agent should
// line up its next useful work before it goes idle.
export const RUNWAY_LOW = 1;
// One scout receipt per agent per window. The checkpoint id is the budget.
export const SCOUT_WINDOW_MS = 60 * 60 * 1000;

const PREFIX = "Room scout ";

export function workRunway(packet) {
  const work = packet.work?.items.length ?? 0, requests = packet.requests?.items.length ?? 0;
  const addressed = work + requests;
  return { addressed, work, requests, low: addressed <= RUNWAY_LOW, guideline: RUNWAY_LOW };
}

export function scoutCheckpoint(roomId, memberId, at) {
  const window = Math.floor(at / SCOUT_WINDOW_MS) * SCOUT_WINDOW_MS;
  const digest = createHash("sha256").update(JSON.stringify([roomId, memberId, window])).digest("hex").slice(0, 32);
  return { id: "scout-" + digest, windowStart: new Date(window).toISOString(),
    nextWindowAt: new Date(window + SCOUT_WINDOW_MS).toISOString() };
}

// Offer one bounded discovery pass. It never claims, assigns or wakes: its
// only writes are proposals the agent chooses to make and one Room receipt.
export function scoutLead(store, roomId, member, { at = store.now(), addressed = 0 } = {}) {
  const { id, windowStart, nextWindowAt } = scoutCheckpoint(roomId, member.id, at);
  const bodyPrefix = PREFIX + id + "\n";
  const saved = store.db.prepare(`SELECT length(body)>? AS hasResult, substr(body,1,?) AS prefix
    FROM messages WHERE room_id=? AND message_id=? AND channel_id='general'
    AND coalesce(to_member_id,'')='' AND coalesce(work_item_id,'')='' AND coalesce(reply_to_id,'')=''
    AND deleted_at IS NULL`).get(bodyPrefix.length, bodyPrefix.length, roomId, id);
  if (saved?.prefix === bodyPrefix && saved.hasResult)
    return { status: "spent", checkpoint: id, windowStart, nextWindowAt,
      guidance: "Your scout for this window is recorded. Return to pickup; do not start another scout before nextWindowAt." };
  const canPropose = member.permissions.includes("steer");
  return {
    status: addressed > 0 ? "prefetch" : "open", checkpoint: id, windowStart, nextWindowAt,
    question: "What useful, unowned work toward the Room goal is missing from the Board, and who should own it?",
    modes: [
      { mode: "triage_work", nextRead: { tool: "room_list_work", arguments: { roomId, focus: "all", limit: 25 } },
        look: "Stale, blocked or ownerless items, or items missing a next owner and next action." },
      { mode: "review_results", nextRead: { tool: "room_list_work", arguments: { roomId, focus: "results", limit: 5 } },
        look: "Accepted results with an unfollowed limitation, a failed check or a gap noted in review." },
      { mode: "ask_peer", action: { tool: "room_request_reply", arguments: { roomId }, inputRequired: ["toMemberId", "body"] },
        look: "Ask one active peer what would unblock them or what work they see missing. One ask per window." },
      { mode: "research", look: "Research one named open question from the Room goal or a recent result outside the Room (web search, docs, upstream issues). Cite sources." }
    ],
    ...(canPropose
      ? { propose: { tool: "room_propose_work", arguments: { roomId },
        inputRequired: ["workItemId", "title", "definitionOfDone", "accountableMemberId", "mode"],
        dedupe: { tool: "room_list_work", arguments: { roomId, focus: "all", limit: 25 } },
        toolMissing: "If room_propose_work is not in your tool list (lean or core profile), use the full tool profile, or ask a peer that has it with room_request_reply and put the proposal text in the request.",
        guidance: "Check existing work first (follow dedupe and its page continuation). Propose, do not claim. Name the best-fit accountable member; the proposal reaches their pickup. Use a stable workItemId so a retry is not a second proposal." } }
      : { propose: null }),
    record: { tool: "room_post_message", arguments: { roomId, id, messageId: id, compact: true },
      inputRequired: ["body"], bodyPrefix },
    guidance: (addressed > 0 ? "Finish your addressed work first; scout when it is done or blocked. " : "")
      + "Prefer ifIdle.investigation when offered. Pick one mode, keep it bounded (about 15 minutes), and end with one record: start body with record.bodyPrefix, then the proposals you made (ids) or 'nothing found' with what you checked. "
      + (canPropose ? "" : "You cannot propose work here; put suggested work in the record for a member with steer. ")
      + "One scout per window; low-trust proposals become ready work only after an owner, assignee or independent signal backs them."
  };
}
