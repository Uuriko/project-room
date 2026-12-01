import test from "node:test";
import assert from "node:assert/strict";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";
import { listMentionReceipts } from "../server/mention-receipts.mjs";
import { heartbeatWithListener } from "../server/agent-listener-contract.mjs";
import { roomKeyPresenceAuth } from "../server/room-key-presence.mjs";

test("the sender's original receipt follows exact lease expiry, alternate delivery and recovery", t => {
  const start = Date.parse("2026-11-28T20:00:00Z");
  let now = start;
  const store = new RoomStore(":memory:", { now: () => now });
  t.after(() => store.close());
  store.initialize(initialRoom("commons"));
  const owner = store.issueAccessKey("commons", "owner");
  const agent = store.identities.create("Listener");
  linkWithProof(store, owner, "commons", agent, { memberId: "listener", permissions: [] });
  const recipient = store.issueAccessKey("commons", "listener");
  const posted = store.command(owner, "commons", { id: "post-ask", type: "message.posted",
    data: { messageId: "original-ask", body: "@Listener please check" } }).event;
  const receipt = () => listMentionReceipts(store, owner, "commons").receipts[0];
  const lease = () => store.agentHeartbeats.acquireListenerLease({
    agentId: agent.identityId, listenerId: "primary", roomId: "commons", ttlMs: 12_000 });
  const hb = (hostId, activityRoomId = null) => store.agentHeartbeats.heartbeat({
    agentId: agent.identityId, hostId, mode: "pull-only", activityRoomId });
  assert.equal(receipt().receiverStatus.route, "unknown");
  assert.equal(receipt().messageEventId, posted.id);
  assert.equal(receipt().messageId, "original-ask");
  hb("primary");
  const firstLease = lease();
  const expiry = new Date(firstLease.leaseExpiresAt).toISOString();
  now = start + 11_999;
  assert.deepEqual(receipt().receiverStatus, { route: "listener", leaseExpiresAt: expiry, alternateAvailable: false });
  now++;
  assert.equal(receipt().activity, "silent");
  assert.deepEqual(receipt().receiverStatus, { route: "expired", leaseExpiresAt: expiry, alternateAvailable: false });
  const otherHost = "ak_" + "1".repeat(32) + "_other";
  hb(otherHost, "other");
  store.agentHeartbeats.acquireListenerLease({ agentId: agent.identityId, roomId: "other", listenerId: otherHost });
  assert.equal(receipt().receiverStatus.route, "expired");
  heartbeatWithListener(store, roomKeyPresenceAuth(store, recipient), { hostId: "second", mode: "pull-only" }, { roomKey: true });
  assert.deepEqual(receipt().receiverStatus, { route: "alternate", leaseExpiresAt: expiry, alternateAvailable: true });
  // Rotate the backup's credential while both its presence and poll remain fresh.
  const auth = roomKeyPresenceAuth(store, recipient);
  const release = store.agentHeartbeats.addWakeWaiter(agent.identityId, auth.hostPrefix + "derived", {
    roomId: "commons", onWake() {} });
  const replacement = store.issueAccessKey("commons", "listener");
  assert.equal(receipt().receiverStatus.route, "expired");
  release();
  heartbeatWithListener(store, roomKeyPresenceAuth(store, replacement), { hostId: "second", mode: "pull-only" }, { roomKey: true });
  const resumed = lease();
  assert.deepEqual(receipt().receiverStatus, { route: "listener", leaseExpiresAt: new Date(resumed.leaseExpiresAt).toISOString(), alternateAvailable: true });
  assert.equal(receipt().activity, "silent");
  assert.deepEqual(listMentionReceipts(store, replacement, "commons").receipts, []);
  store.db.prepare("INSERT INTO wake_queue_pause VALUES(?,?,?,?)").run("commons", "listener", now, "private reason");
  assert.deepEqual(receipt().receiverStatus, { route: "paused", leaseExpiresAt: null, alternateAvailable: false });
});
