import assert from "node:assert/strict";
import test from "node:test";
import { initialRoom } from "../server/bootstrap.mjs";
import { readConversation, readMessageContext } from "../server/conversation-sync.mjs";
import { readSharedAskAcknowledgments } from "../server/mention-receipts.mjs";
import { RoomStore } from "../server/store.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { linkWithProof } from "./helpers/link-with-proof.mjs";

const roomId = "commons";
const targetId = "requested-agent";
const otherId = "bystander-agent";
const observerId = "observer";

function setup(t, representation) {
  const store = new RoomStore(":memory:");
  t.after(() => store.close());
  const history = initialRoom(roomId);
  history.push(event({ roomId, actorId: "owner", type: T.MEMBER_ADDED,
    data: { memberId: observerId, kind: "human", displayName: "Observer", permissions: [] } }));
  store.initialize(history, representation ? { representation } : undefined);
  const ownerKey = store.issueAccessKey(roomId, "owner");
  const observerKey = store.issueAccessKey(roomId, observerId);
  const agents = new Map();
  for (const [memberId, displayName] of [[targetId, "Requested"], [otherId, "Bystander"]]) {
    const identity = store.identities.create(displayName);
    linkWithProof(store, ownerKey, roomId, identity, { memberId, displayName, permissions: [] });
    store.agentHeartbeats.heartbeat({ agentId: identity.identityId, hostId: `${memberId}-host`, mode: "pull-only", cadenceSeconds: 60 });
    agents.set(memberId, identity);
  }
  const account = store.accountForMember(roomId, "owner");
  const slot = store.createAccountSessionSlot();
  const login = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
  const command = { id: "shared-ask-command", type: T.MESSAGE_POSTED, data: {
    messageId: "shared-ask-message", channelId: "general", sharedAgentId: targetId,
    body: "Check the parser. Reference: @Bystander @Observer.",
  } };
  const send = (input = command, token = slot.token, binding = login.sessionBinding) =>
    store.command(token, roomId, structuredClone(input), binding);
  const askId = command.data.messageId;
  const targetKey = agents.get(targetId).secret;
  const otherKey = agents.get(otherId).secret;
  const wakes = memberId => store.agentHeartbeats.pendingWakes(agents.get(memberId).identityId);
  const mentionRows = eventId => store.db.prepare(
    "SELECT mentioned_member_id AS memberId,state FROM mention_states WHERE room_id=? AND message_event_id=? ORDER BY memberId"
  ).all(roomId, eventId).map(({ memberId, state }) => ({ memberId, state }));
  const reply = (token, messageId, extra = {}) => send({ id: `${messageId}-command`, type: T.MESSAGE_POSTED,
    data: { channelId: "general", messageId, replyToId: askId, body: "Parser checked", ...extra } }, token, null);
  const conversation = token => readConversation(store, token, roomId, { messageId: askId, limit: 1, resolveAddressing: true });
  const acknowledged = (ids = [askId]) => readSharedAskAcknowledgments(store, slot.token, roomId, ids, login.sessionBinding).acknowledgments;
  return { store, send, command, ownerKey, observerKey, askId, targetKey, otherKey, wakes, mentionRows, reply, conversation, acknowledged };
}

for (const representation of [null, "normalized-current-v1"]) {
  const label = representation ? "normalized" : "legacy";

  test(`${label} sender sees explicit shared-ask acknowledgment independently of replies and the journal head`, t => {
    const f = setup(t, representation);
    const opened = f.send();
    assert.deepEqual(f.acknowledged(), []);
    assert.throws(() => f.acknowledged([f.askId, f.askId]), { status: 422 });
    assert.throws(() => f.acknowledged(Array.from({ length: 33 }, (_, index) => `message-${index}`)), { status: 422 });
    assert.throws(() => readSharedAskAcknowledgments(f.store, f.ownerKey, roomId, [f.askId]), { status: 403 });
    assert.throws(() => f.store.acknowledgeMention(f.otherKey, roomId, opened.event.id), { status: 403 });
    f.reply(f.targetKey, "private-comment", { toMemberId: "owner" });
    f.reply(f.targetKey, "public-comment");
    assert.deepEqual(f.acknowledged(), [], "neither reply is an explicit acknowledgment");
    const head = f.store.headSequence(roomId);
    f.store.acknowledgeMention(f.targetKey, roomId, opened.event.id);
    const [receipt] = f.acknowledged([f.askId, "unknown-message"]);
    assert.deepEqual(receipt, { messageId: f.askId, memberId: targetId, acknowledgedAt: new Date(Date.parse(receipt.acknowledgedAt)).toISOString() });
    f.store.acknowledgeMention(f.targetKey, roomId, opened.event.id);
    assert.deepEqual(f.acknowledged(), [receipt]);
    assert.equal(f.store.headSequence(roomId), head);
    f.send({ id: "delete-shared-ask", type: T.MESSAGE_DELETED, data: { messageId: f.askId, expectedMessageRevision: 0 } });
    assert.deepEqual(f.acknowledged(), []);
  });

  test(`${label} restores a faulted shared activity row for only the selected agent`, t => {
    const f = setup(t, representation);
    f.store.db.exec(`CREATE TEMP TRIGGER fail_shared_activity BEFORE INSERT ON activity_events
      WHEN NEW.user_id='requested-agent'
      BEGIN SELECT RAISE(ABORT, 'temporary shared activity fault'); END`);
    const original = f.send();
    const pending = () => f.store.db.prepare(
      "SELECT recovered_at FROM activity_fanout_failures WHERE room_id=? AND event_id=?",
    ).get(roomId, original.event.id);
    assert.equal(pending().recovered_at, null);
    f.store.db.exec("DROP TRIGGER fail_shared_activity");
    f.send({ id: "ordinary-message-after-fault", type: T.MESSAGE_POSTED,
      data: { messageId: "ordinary-follow-up", channelId: "general", body: "The activity writer is available again." } });
    assert.notEqual(pending().recovered_at, null);
    const recipients = f.store.db.prepare("SELECT user_id AS memberId FROM activity_events WHERE room_id=? AND message_id=? ORDER BY user_id")
      .all(roomId, f.askId).map(row => row.memberId);
    assert.deepEqual(recipients, [targetId]);
    assert.equal(f.wakes(targetId).length, 1);
    assert.deepEqual(f.wakes(otherId), []);
  });

  test(`${label} shared ask reaches only the selected agent and settles on its public reply`, t => {
    const f = setup(t, representation);
    const receipt = f.send();
    assert.equal(receipt.duplicate, false);
    assert.equal(receipt.event.actorId, "owner");
    assert.deepEqual(receipt.event.data, { ...f.command.data, sharedAgentPolicyVersion: 1 });
    assert.deepEqual(receipt.wakeDelivery, [{ memberId: targetId, status: "queued" }]);
    assert.deepEqual(f.wakes(targetId).map(({ kind, messageId }) => ({ kind, messageId })), [{ kind: "mention", messageId: f.askId }]);
    assert.deepEqual(f.wakes(otherId), []);
    const delivered = [{ memberId: targetId, state: "delivered" }];
    assert.deepEqual(f.mentionRows(receipt.event.id), delivered);

    const addressed = f.store.agentInbox(f.targetKey, roomId);
    assert.deepEqual(addressed.directMentions.map(({ messageId, private: isPrivate }) => ({ messageId, isPrivate })),
      [{ messageId: f.askId, isPrivate: false }]);
    assert.deepEqual(addressed.directMessages, []);
    assert.deepEqual(addressed.dmRequests, []);
    assert.deepEqual(addressed.assignments, []);
    assert.deepEqual(f.store.agentInbox(f.otherKey, roomId).directMentions, []);
    for (const [token, expected] of [[f.targetKey, true], [f.otherKey, false], [f.observerKey, false]]) {
      const observed = f.conversation(token);
      assert.equal(observed.messages[0].id, f.askId);
      assert.equal(observed.messages[0].toMemberId ?? null, null);
      assert.equal(observed.addressing.explicitlyMentioned, expected);
    }

    f.reply(f.otherKey, "bystander-reply");
    assert.deepEqual(f.mentionRows(receipt.event.id), delivered);
    f.reply(f.targetKey, "private-reply", { toMemberId: "owner" });
    assert.deepEqual(f.mentionRows(receipt.event.id), delivered);
    assert.equal(readConversation(f.store, f.targetKey, roomId, { messageId: "private-reply" }).messages[0].id, "private-reply");
    assert.throws(() => readConversation(f.store, f.observerKey, roomId, { messageId: "private-reply" }), { code: "message_not_found" });
    f.reply(f.targetKey, "selected-reply");
    assert.deepEqual(f.mentionRows(receipt.event.id), [{ memberId: targetId, state: "responded" }]);
    const thread = f.store.messageThread(f.observerKey, roomId, f.askId).thread;
    assert.deepEqual(thread.replies.map(({ id }) => id).sort(), ["bystander-reply", "selected-reply"]);
  });

  test(`${label} shared ask rejects broader scopes and preserves exact account retry after revocation`, t => {
    const f = setup(t, representation);
    const before = f.store.headSequence(roomId);
    assert.throws(() => f.send(f.command, f.ownerKey, null), { code: "shared_ask_account_required", status: 403 });
    assert.throws(() => f.send(f.command, f.targetKey, null), { code: "shared_ask_account_required", status: 403 });
    for (const sharedAgentId of [observerId, "unknown-agent"])
      assert.throws(() => f.send({ ...f.command, data: { ...f.command.data, sharedAgentId } }),
        { code: "shared_ask_unavailable", status: 409 });
    for (const data of [{ toMemberId: targetId }, { replyToId: null }, { sharedAgentPolicyVersion: 1 },
      { messageId: null }, { channelId: null }, { body: "" }])
      assert.throws(() => f.send({ ...f.command, data: { ...f.command.data, ...data } }),
        { code: "invalid_command", status: 422 });
    assert.equal(f.store.headSequence(roomId), before);
    assert.deepEqual(f.wakes(targetId), []);
    assert.deepEqual(f.wakes(otherId), []);

    const original = f.send();
    const member = f.store.roomAuthority(roomId).members[targetId];
    f.send({ id: "revoke-selected-agent", type: T.MEMBER_ACCESS_CHANGED,
      data: { memberId: targetId, expectedMemberRevision: member.revision, permissions: member.permissions, active: false } }, f.ownerKey, null);
    const head = f.store.headSequence(roomId);
    const beforeRetry = f.wakes(targetId);
    const retry = f.send();
    assert.equal(retry.duplicate, true);
    assert.equal(retry.sequence, original.sequence);
    assert.deepEqual(retry.event, original.event);
    assert.throws(() => f.send(f.command, f.ownerKey, null), { code: "shared_ask_account_required", status: 403 });
    assert.throws(() => f.send({ ...f.command, data: { ...f.command.data, sharedAgentId: otherId } }),
      { code: "idempotency_conflict", status: 409 });
    assert.throws(() => f.send({ ...f.command, id: "fresh-ask-command", data: { ...f.command.data, messageId: "fresh-message" } }),
      { code: "shared_ask_unavailable", status: 409 });
    assert.equal(f.store.headSequence(roomId), head);
    assert.deepEqual(f.wakes(targetId), beforeRetry);
    assert.deepEqual(f.wakes(otherId), []);
  });

  test(`${label} exact shared follow-up keeps the original requester and selected agent`, t => {
    const f = setup(t, representation);
    const opening = f.send();
    const command = { id: "follow-up-command", type: T.MESSAGE_POSTED, data: {
      ...f.command.data, messageId: "follow-up", replyToId: f.askId,
    } };
    const observer = f.store.bindHumanAccount(roomId, observerId);
    const slot = f.store.createAccountSessionSlot();
    const auth = f.store.loginAccountSession(slot.token, f.store.issueAccountAccessKey(observer.id), slot.session.sessionRevision);
    assert.throws(() => f.send(command, slot.token, auth.sessionBinding), { code: "shared_follow_up_unavailable" });
    assert.throws(() => f.send(command, f.targetKey, null), { code: "shared_ask_account_required" });
    assert.throws(() => f.send({ ...command, data: { ...command.data, sharedAgentId: otherId } }), { code: "shared_follow_up_unavailable" });
    assert.throws(() => f.send({ ...command, data: { ...command.data, replyToId: "unavailable" } }), { code: "shared_follow_up_unavailable" });
    assert.deepEqual(f.wakes(otherId), []);
    const followUp = f.send(command);
    assert.equal(followUp.event.data.sharedAgentPolicyVersion, 1);
    assert.deepEqual(followUp.wakeDelivery, [{ memberId: targetId, status: "queued" }]);
    assert.deepEqual(f.wakes(targetId).map(({ messageId }) => messageId).sort(), ["follow-up", f.askId]);
    assert.deepEqual(f.mentionRows(followUp.event.id), [{ memberId: targetId, state: "delivered" }]);
    assert.equal(readMessageContext(f.store, f.observerKey, roomId, "follow-up").sharedAskOpeningEventId, undefined);
    assert.equal(readMessageContext(f.store, f.targetKey, roomId, "follow-up").sharedAskOpeningEventId, followUp.event.id);

    f.store.acknowledgeMention(f.targetKey, roomId, followUp.event.id);
    assert.equal(f.acknowledged([f.askId, "follow-up"])[0]?.messageId, "follow-up");
    f.reply(f.targetKey, "answer-root");
    assert.deepEqual(f.mentionRows(followUp.event.id), [{ memberId: targetId, state: "acknowledged" }]);
    f.reply(f.targetKey, "answer-follow-up", { replyToId: "follow-up" });
    assert.deepEqual(f.mentionRows(followUp.event.id), [{ memberId: targetId, state: "responded" }]);
    assert.deepEqual(f.mentionRows(opening.event.id), [{ memberId: targetId, state: "responded" }]);
    assert.deepEqual(f.wakes(otherId), []);
    const thread = f.store.messageThread(f.observerKey, roomId, f.askId).thread;
    assert.equal(thread.replies.find(message => message.id === "follow-up").replies[0].id, "answer-follow-up");

    f.send({ id: "withdraw-original", type: T.MESSAGE_DELETED, data: { messageId: f.askId, expectedMessageRevision: 0 } });
    assert.equal(readMessageContext(f.store, f.targetKey, roomId, "follow-up").sharedAskOpeningEventId, undefined);
    assert.throws(() => f.send({ id: "next-follow-up", type: T.MESSAGE_POSTED,
      data: { ...command.data, messageId: "next-follow-up" } }), { code: "shared_follow_up_unavailable" });
    assert.equal(f.send(command).duplicate, true);
  });
}
