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

import { firstBlockedWakeTarget, isMutedBy } from "../src/events.js";
import { mayWake } from "./agent-talk-policy.mjs";
import { isScopedListenerHostId } from "./agent-heartbeats.mjs";
import { identityIdForWakeMember, memberIdForWakeIdentity } from "./wake-identity-resolution.mjs";
import { hasWakeSubscription, sleeperWakeEnabled } from "./sleeper-wake.mjs";
import { isCurrentRoom, readCurrentRecord, readCurrentWakePolicyState } from "./current-room-repository.mjs";
import { scopedReceiverPrefixes } from "./room-key-presence.mjs";
import { observeSelectedRuns } from "./request-runs.mjs";
import { mentionActivity, MENTION_SILENCE_MS } from "./mention-lifecycle.mjs";

const READ_STATES = new Set(["acknowledged", "responded"]);

// Current route evidence is independent of a particular message's progress. An
// expired room lease must not borrow freshness from its own host's longer
// presence window, or from a listener scoped to another room.
function receiverRoutes(store, state, roomId, senderId, memberId, now, leases) {
  const unknown = { route: "unknown", leaseExpiresAt: null, alternateAvailable: false };
  const member = state.members[memberId];
  if (!member || member.active === false || member.kind !== "agent" || state.room.archivedAt
      || firstBlockedWakeTarget(state, senderId, [memberId]) || isMutedBy(state, memberId, senderId)
      || !mayWake(store.db, state, roomId, senderId, memberId)) return unknown;
  const identityId = identityIdForWakeMember(store.db, roomId, memberId);
  if (!identityId || memberIdForWakeIdentity(store.db, roomId, identityId, now) !== memberId
      || store.agentPlugin.identityRevoked(identityId)) return unknown;
  if (store.wakeQueue.pauseStatus(roomId, memberId)) return { ...unknown, route: "paused" };

  const rows = leases?.all(identityId, roomId) ?? [];
  const lease = rows.find(row => row.room_key === roomId);
  const globalLease = rows.find(row => row.room_key === "");
  const hosts = store.agentHeartbeats.statusOf(identityId).hosts;
  const otherHosts = hosts.filter(host => host.state === "online" && host.hostId !== lease?.listener_id
    && host.hostId !== globalLease?.listener_id);
  let scopedPrefixes;
  function canReceive(hostId) {
    if (!isScopedListenerHostId(hostId)) return true;
    scopedPrefixes ??= scopedReceiverPrefixes(store, roomId, memberId, identityId, now);
    return scopedPrefixes.some(prefix => hostId.startsWith(prefix));
  }
  const listenerActive = Boolean(lease && lease.lease_expires_at > now && canReceive(lease.listener_id));
  const alternateAvailable = Boolean(
    (globalLease && globalLease.lease_expires_at > now && (!listenerActive || globalLease.listener_id !== lease.listener_id)
      && canReceive(globalLease.listener_id))
    || otherHosts.some(host => canReceive(host.hostId))
    || store.agentHeartbeats.hasWakeWaiter(identityId, roomId,
      hostId => (!listenerActive || hostId !== lease.listener_id) && canReceive(hostId))
    || store.hasNativeMentionRoute?.(roomId, memberId)
    || ((hosts.length || sleeperWakeEnabled(store, roomId)) && hasWakeSubscription(store, identityId))
    || store.agentHeartbeats.pushTargets(identityId).length
  );
  let route = "unknown";
  if (listenerActive) route = "listener";
  else if (alternateAvailable) route = "alternate";
  else if (lease && lease.lease_expires_at <= now) route = "expired";
  return { route, leaseExpiresAt: lease ? new Date(lease.lease_expires_at).toISOString() : null, alternateAvailable };
}

function listenerLeaseQuery(db) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_wake_listener_leases'").get()
      ? db.prepare("SELECT room_key, listener_id, lease_expires_at FROM agent_wake_listener_leases WHERE agent_id=? AND room_key IN ('',?)")
      : null;
}

function nextSenderAction(activity, route) {
  switch (activity) {
    case 'silent':
      return route === 'listener' || route === 'alternate' ? 'check_recipient_progress' : 'check_receiver_connection';
    case 'responded': return 'read_reply';
    case 'declined':
    case 'cancelled': return 'none';
    case 'needs_input':
    case 'error':
    case 'needs_attention':
    case 'run_unconfirmed': return 'inspect_request';
    case 'waiting': return 'wait_for_activity';
    default: return 'await_reply';
  }
}

// Called inside the authorized selected-request read. Bind the lookup to its
// immutable opening event so older requests work outside the recent-list window.
export function selectedMentionReceipt(store, roomId, request, viewerId, legacyState = null) {
  if (request.requesterId !== viewerId) return undefined;
  const row = store.db.prepare(`SELECT m.state, m.created_at AS createdAt,
      o.acknowledged, o.responded_at AS respondedAt
    FROM mention_states m LEFT JOIN mention_observations o
      USING (room_id, message_event_id, mentioned_member_id)
    WHERE m.room_id=? AND m.message_event_id=? AND m.mentioned_member_id=?`)
    .get(roomId, request.openingEventId, request.recipientId);
  if (!row) return undefined;
  const state = legacyState ?? readCurrentWakePolicyState(store, roomId, [viewerId, request.recipientId]);
  if (state.members[request.recipientId]?.kind !== 'agent') return undefined;
  const now = store.now();
  const receiverStatus = receiverRoutes(store, state, roomId, viewerId, request.recipientId, now, listenerLeaseQuery(store.db));
  const run = observeSelectedRuns(store, roomId, [request])[request.id];
  const activity = mentionActivity(row, now, request, run);
  return { activity, receiverStatus, observedAt: new Date(now).toISOString(),
    firstActivityDueAt: new Date(row.createdAt + MENTION_SILENCE_MS).toISOString(),
    nextAction: nextSenderAction(activity, receiverStatus.route) };
}

export function listMentionReceipts(store, token, roomId, expectedSessionBinding = null) {
  const auth = store.authenticate(token, roomId, expectedSessionBinding);
  return store.transaction(() => {
    store.flipExpiredMentions(roomId);
    const rows = store.db.prepare(
      `SELECT m.message_event_id AS messageEventId, COALESCE(NULLIF(json_extract(e.body,'$.data.messageId'),''), e.id) AS messageId,
              m.mentioned_member_id AS memberId, m.state, json_extract(e.body, '$.data.requestPolicyVersion') AS requestPolicyVersion,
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
    const senderId = auth.member.id;
    const currentRoom = isCurrentRoom(store.db, roomId);
    const state = currentRoom
      ? readCurrentWakePolicyState(store, roomId, [senderId, ...rows.map(row => row.memberId)])
      : store.room(roomId).state;
    const now = store.now();
    const leases = listenerLeaseQuery(store.db);
    const routes = new Map();
    for (const { memberId } of rows) {
      if (!routes.has(memberId)) routes.set(memberId, receiverRoutes(store, state, roomId, senderId, memberId, now, leases));
    }
    const requests = new Map();
    for (const row of rows) {
      if (row.requestPolicyVersion == null) continue;
      const request = currentRoom ? readCurrentRecord(store.db, roomId, "replyRequests", row.messageId)
        : state.replyRequests?.[row.messageId];
      if (request?.openingEventId === row.messageEventId && request.requesterId === senderId
          && request.recipientId === row.memberId) requests.set(row.messageEventId, request);
    }
    const runs = observeSelectedRuns(store, roomId, [...requests.values()]);
    return {
      roomId,
      senderId: auth.member.id,
      receipts: rows.map(row => ({
        messageEventId: row.messageEventId,
        messageId: row.messageId,
        memberId: row.memberId,
        activity: mentionActivity(row, now, requests.get(row.messageEventId), runs[row.messageId]),
        receiverStatus: routes.get(row.memberId),
        displayName: state.members[row.memberId]?.displayName ?? row.memberId,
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
