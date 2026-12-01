import test from "node:test";
import assert from "node:assert/strict";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { listMentionReceipts } from "../server/mention-receipts.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";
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

for (const representation of [undefined, "normalized-current-v1"]) {
  test(`formal progress is visible only on its own mention in ${representation ?? "legacy"} storage`, t => {
    let now = Date.parse("2026-11-01T12:00:00Z");
    const store = new RoomStore(":memory:", { now: () => now });
    t.after(() => store.close());
    store.initialize(initialRoom("commons"), { representation });
    const owner = store.issueAccessKey("commons", "owner");
    const identity = store.identities.create("Receiver");
    linkWithProof(store, owner, "commons", identity, { memberId: "receiver", displayName: "Receiver", permissions: [] });
    const receiver = store.issueAccessKey("commons", "receiver");
    setTier(store.db, "commons", "receiver", "t2_standard", { updatedBy: "owner", nowMs: now });
    store.dmConsents.request("commons", "owner", "receiver", "Two related questions");
    store.dmConsents.decide("commons", "receiver", "owner", "approve");
    const ask = id => store.command(owner, "commons", { id, type: "message.posted",
      data: { messageId: id, body: "@Receiver please review", toMemberId: "receiver", requestKind: "reply" } }).event;
    const active = ask("active-ask"), quiet = ask("quiet-ask");
    store.dmConsents.request("commons", "receiver", "owner", "Return answer");
    store.dmConsents.decide("commons", "owner", "receiver", "approve");
    const report = (action, data = {}) => store.requestRuns.apply(receiver, "commons", {
      action, requestMessageId: "active-ask", attemptId: "attempt", ...data,
    });
    report("claim", { expectedRequestRevision: 0, contextEventId: active.id });
    const activeStatus = () => listMentionReceipts(store, owner, "commons").receipts.find(row => row.messageEventId === active.id).activity;
    assert.equal(activeStatus(), "reserved");
    now += 120_001;
    assert.equal(activeStatus(), "run_unconfirmed");
    for (const progress of ["accepted", "working", "needs_input", "error"]) {
      store.command(receiver, "commons", { id: progress, type: "reply_request.progressed",
        data: { requestMessageId: "active-ask", expectedRequestRevision: 0, progress } });
      const receipts = listMentionReceipts(store, owner, "commons").receipts;
      assert.equal(receipts.find(row => row.messageEventId === active.id).activity, progress);
      assert.equal(receipts.find(row => row.messageEventId === quiet.id).activity, "silent");
    }
    report("result_ready");
    assert.equal(activeStatus(), "result_ready");
    report("needs_attention");
    assert.equal(activeStatus(), "needs_attention");
    store.command(owner, "commons", { id: "cancel", type: "reply_request.cancelled",
      data: { requestMessageId: "active-ask", expectedRequestRevision: 0, reason: "No longer needed" } });
    assert.equal(listMentionReceipts(store, owner, "commons").receipts.find(row => row.messageEventId === active.id).activity, "cancelled");
  });
}
