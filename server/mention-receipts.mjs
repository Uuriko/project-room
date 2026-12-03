// Sender-facing mention receipts.
//
// A mention row is written as delivered when the @ resolves (store.trackMentions).
// The mentioned member's acknowledgement, or a reply that answers it, is the
// read/ack. This lists those rows for the member who sent the mention, so they
// can see whether it landed without reading someone else's inbox.
//
// delivered is true for every row: the row is the delivery record. read and
// acked are true once the state has moved to acknowledged or responded.
// Deadline state is independent of read/response evidence. False means no
// recorded evidence; legacy timeout rows cannot reconstruct lost history.

import { DEFAULT_CHANNEL_ID, validId } from "../src/events.js";
import { isCurrentRoom, readCurrentMessage, withCurrentReadContext } from "./current-room-repository.mjs";
import { messageInHistory, messageVisibleToViewer } from "./history-visibility.mjs";
import { selectedMessageRecord } from "./message-repository.mjs";
import { ServiceError } from "./service-error.mjs";

const READ_STATES = new Set(["acknowledged", "responded"]);

// Admission, receiver pickup and the listener's acknowledgment must see the same root.
export function canAddressAgentInThread(store, roomId, root, authorId, sharedAgentId, channelId) {
  if (!root || root.toMemberId || root.replyToId ||
    (root.channelId ?? DEFAULT_CHANNEL_ID) !== (channelId ?? DEFAULT_CHANNEL_ID)) return false;
  if (root.sharedAgentId) {
    if (root.authorId !== authorId || root.sharedAgentId !== sharedAgentId) return false;
  } else if (root.kind || root.workItemId ||
    store.roomAuthority(roomId, { memberId: root.authorId }).members[root.authorId]?.kind !== "human") {
    return false;
  }
  return messageVisibleToViewer(root, authorId, store.historyFloor(roomId, authorId)) &&
    messageVisibleToViewer(root, sharedAgentId, store.historyFloor(roomId, sharedAgentId));
}

export function readSharedAskAcknowledgments(store, token, roomId, messageIds, expectedSessionBinding = null) {
  if (!Array.isArray(messageIds) || !messageIds.length || messageIds.length > 32
      || !messageIds.every(validId) || new Set(messageIds).size !== messageIds.length)
    throw new ServiceError(422, "invalid_mention_query", "Choose between one and 32 distinct message IDs");
  return store.readTransaction(() => withCurrentReadContext(store.db, roomId, budget => {
    const auth = store.authenticate(token, roomId, expectedSessionBinding);
    if (auth.credentialScope !== "account-session" || auth.member.kind !== "human")
      throw new ServiceError(403, "shared_ack_account_required", "Sign in to read your shared ask acknowledgments");
    const viewerId = auth.member.id;
    // Each requested ID drives exact message, opening event and observation
    // lookups. Skip unacknowledged and other people's asks before loading bodies.
    const rows = store.db.prepare(`
      SELECT m.message_id AS messageId, m.seq AS sequence, o.mentioned_member_id AS memberId,
        o.acknowledged_at AS acknowledgedAt, json_extract(e.body,'$.at') AS sourceAt
      FROM json_each(?) requested
      CROSS JOIN messages m ON m.room_id=? AND m.message_id=requested.value
      CROSS JOIN events e ON e.room_id=m.room_id AND e.sequence=m.seq
      CROSS JOIN mention_observations o ON o.room_id=e.room_id AND o.message_event_id=e.id
        AND o.mentioned_member_id=json_extract(e.body,'$.data.sharedAgentId')
      WHERE m.author_id=? AND (m.to_member_id IS NULL OR m.to_member_id='') AND m.deleted_at IS NULL
        AND json_extract(e.body,'$.actorId')=m.author_id AND json_extract(e.body,'$.id')=e.id
        AND json_extract(e.body,'$.roomId')=m.room_id AND json_extract(e.body,'$.type')='message.posted'
        AND json_extract(e.body,'$.data.messageId')=m.message_id AND json_extract(e.body,'$.data.sharedAgentPolicyVersion')=1
        AND o.acknowledged_at IS NOT NULL`).all(JSON.stringify(messageIds), roomId, viewerId);
    const acknowledgments = [];
    if (rows.length) {
      const floor = store.historyFloor(roomId, viewerId);
      const normalized = isCurrentRoom(store.db, roomId);
      for (const row of rows) {
        const current = normalized ? readCurrentMessage(store.db, roomId, row.messageId, budget) : null;
        const message = normalized ? current?.value : selectedMessageRecord(store, roomId, row.messageId, true);
        if (!message || (normalized && current.row.seq !== row.sequence) || message.createdAt !== row.sourceAt
          || message.authorId !== viewerId || message.toMemberId || message.deletedAt || message.body == null
          || message.sharedAgentId !== row.memberId || !messageInHistory(message, floor)) continue;
        acknowledgments.push({ messageId: row.messageId, memberId: row.memberId,
          acknowledgedAt: new Date(row.acknowledgedAt).toISOString() });
      }
    }
    return { roomId, viewerId, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null,
      viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null, acknowledgments };
  }, { maxRecords: 512 }));
}

export function listMentionReceipts(store, token, roomId, expectedSessionBinding = null) {
  const auth = store.authenticate(token, roomId, expectedSessionBinding);
  return store.transaction(() => {
    store.flipExpiredMentions(roomId);
    const rows = store.db.prepare(
      `SELECT m.message_event_id AS messageEventId, m.mentioned_member_id AS memberId, m.state,
              m.created_at AS createdAt, m.timeout_at AS timeoutAt, m.decided_at AS decidedAt,
              o.acknowledged, o.acknowledged_at AS acknowledgedAt, o.responded_at AS respondedAt
       FROM mention_states m
       LEFT JOIN mention_observations o ON o.room_id=m.room_id
         AND o.message_event_id=m.message_event_id AND o.mentioned_member_id=m.mentioned_member_id
       JOIN events e ON e.room_id = m.room_id AND e.id = m.message_event_id
       WHERE m.room_id = ? AND json_extract(e.body, '$.actorId') = ?
         AND json_extract(e.body, '$.type') = 'message.posted'
       ORDER BY m.created_at DESC LIMIT 200`
    ).all(roomId, auth.member.id);
    const members = store.room(roomId).state.members ?? {};
    return {
      roomId,
      senderId: auth.member.id,
      receipts: rows.map(row => ({
        messageEventId: row.messageEventId,
        memberId: row.memberId,
        displayName: members[row.memberId]?.displayName ?? row.memberId,
        delivered: true,
        state: row.state,
        read: READ_STATES.has(row.state) || Boolean(row.acknowledged),
        acked: READ_STATES.has(row.state) || Boolean(row.acknowledged),
        acknowledgedAt: row.acknowledgedAt == null ? null : new Date(row.acknowledgedAt).toISOString(),
        respondedAt: row.respondedAt == null ? null : new Date(row.respondedAt).toISOString(),
        createdAt: new Date(row.createdAt).toISOString(),
        timeoutAt: new Date(row.timeoutAt).toISOString(),
        decidedAt: row.decidedAt === null ? null : new Date(row.decidedAt).toISOString()
      }))
    };
  });
}
