import test from "node:test";
import assert from "node:assert/strict";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { listMentionReceipts } from "../server/mention-receipts.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";

test("a fresh receiver and transport acknowledgment cannot conceal ten seconds of silence on a mention", t => {
  const sentAt = Date.parse("2026-11-01T12:00:00Z");
  let now = sentAt;
  const store = new RoomStore(":memory:", { now: () => now });
  t.after(() => store.close());
  store.initialize(initialRoom("commons"));
  const owner = store.issueAccessKey("commons", "owner");
  const identity = store.identities.create("Receiver");
  linkWithProof(store, owner, "commons", identity, { memberId: "receiver", displayName: "Receiver", permissions: [] });
  const receiver = store.issueAccessKey("commons", "receiver");
  const heartbeat = () => store.agentHeartbeats.heartbeat({ agentId: identity.identityId, hostId: "fixture", mode: "pull-only" });
  const post = (key, messageId, body, replyToId = null) => store.command(key, "commons", {
    id: "send-" + messageId, type: "message.posted", data: { messageId, body, replyToId },
  });
  heartbeat();
  const request = post(owner, "ask", "@Receiver please check").event;
  const receipt = () => listMentionReceipts(store, owner, "commons").receipts.find(row => row.messageEventId === request.id);
  now = sentAt + 9_999;
  const pending = heartbeat().pendingWakes.find(wake => wake.messageId === "ask");
  assert.ok(pending, "mention was transported to the receiver");
  assert.deepEqual(store.agentHeartbeats.ackWakes({ agentId: identity.identityId, signalIds: [pending.signalId] }).acknowledged, [pending.signalId]);
  post(receiver, "unrelated", "I am working on something else");
  assert.equal(receipt().activity, "waiting");
  now++;
  assert.equal(receipt().activity, "silent");

  store.acknowledgeMention(receiver, "commons", request.id);
  assert.equal(receipt().activity, "acknowledged");
  now += 60_000;
  assert.equal(receipt().activity, "acknowledged");
  assert.equal(receipt().respondedAt, null);

  post(receiver, "answer", "Checked", "ask");
  assert.equal(receipt().state, "responded");
  assert.equal(receipt().activity, "responded");
});
