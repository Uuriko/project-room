import assert from "node:assert/strict";
import test from "node:test";
import { initialRoom } from "../server/bootstrap.mjs";
import { readConversation, readMessageContext } from "../server/conversation-sync.mjs";
import { callHostedStdioTool } from "../server/mcp-full-profile.mjs";
import { readSharedAskAcknowledgments } from "../server/mention-receipts.mjs";
import { deriveNotifications } from "../server/notifications.mjs";
import { RoomAssistant } from "../server/room-assistant.mjs";
import { createSquad } from "../server/squads.mjs";
import { RoomStore } from "../server/store.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { linkWithProof } from "./helpers/link-with-proof.mjs";

const roomId = "commons";
const targetId = "requested-agent";
const otherId = "bystander-agent";
const observerId = "observer";

function setup(t, representation, historyVisibility) {
  const store = new RoomStore(":memory:");
  t.after(() => store.close());
  const history = initialRoom(roomId);
  history.push(event({ roomId, actorId: "owner", type: T.MEMBER_ADDED,
    data: { memberId: observerId, kind: "human", displayName: "Observer", permissions: [] } }));
  if (historyVisibility) history.push(event({ roomId, actorId: "owner", type: T.ROOM_HISTORY_VISIBILITY_SET, data: { historyVisibility } }));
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
  return { store, send, command, targetIdentity: agents.get(targetId), ownerKey, observerKey, askId, targetKey, otherKey, wakes, mentionRows, reply, conversation, acknowledged };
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

  // A public answer and an explicit acknowledgment are independent observations.
  // Replay the shortest journey to each combination, then try each accepted and refused action.
  for (const prefix of [[], ["ack"], ["answer"], ["ack", "answer"]]) {
    test(`${label} shared delivery after ${prefix.join(" then ") || "opening"} matches each transition`, t => {
      const f = setup(t, representation);
      const sibling = f.send();
      const moves = ["ack", "answer", "private-answer", "bystander-answer", "wrong-ack", "retry", "retarget"];
      for (const move of moves) {
        const id = `ask-${move}`;
        const command = { ...f.command, id: `post-${id}`, data: { ...f.command.data, messageId: id } };
        const opened = f.send(command);
        const expected = { ack: false, answer: false };
        const trace = [...prefix, move];
        for (const [step, action] of trace.entries()) {
          const before = f.store.headSequence(roomId);
          const responseId = `reply-${move}-${step}`;
          switch (action) {
            case "ack":
              f.store.acknowledgeMention(f.targetKey, roomId, opened.event.id);
              expected.ack = true;
              break;
            case "answer":
              f.reply(f.targetKey, responseId, { replyToId: id });
              expected.answer = true;
              break;
            case "private-answer":
              f.reply(f.targetKey, responseId, { replyToId: id, toMemberId: "owner" });
              break;
            case "bystander-answer":
              f.reply(f.otherKey, responseId, { replyToId: id });
              break;
            case "wrong-ack":
              assert.throws(() => f.store.acknowledgeMention(f.otherKey, roomId, opened.event.id), { code: "mention_not_yours" });
              break;
            case "retry": {
              const receipt = f.send(command);
              assert.equal(receipt.duplicate, true);
              assert.equal(receipt.event.id, opened.event.id);
              break;
            }
            case "retarget":
              assert.throws(() => f.send({ ...command, data: { ...command.data, sharedAgentId: otherId } }), { code: "idempotency_conflict" });
              break;
          }
          const witness = `${label}: open → ${trace.slice(0, step + 1).join(" → ")}`;
          const state = expected.answer ? "responded" : expected.ack ? "acknowledged" : "delivered";
          assert.deepEqual(f.mentionRows(opened.event.id), [{ memberId: targetId, state }], witness);
          assert.deepEqual(f.acknowledged([id, f.askId]).map(row => [row.messageId, row.memberId]),
            expected.ack ? [[id, targetId]] : [], witness);
          assert.deepEqual(f.mentionRows(sibling.event.id), [{ memberId: targetId, state: "delivered" }], witness);
          assert.equal(f.wakes(targetId).filter(wake => wake.messageId === id).length, 1, witness);
          assert.deepEqual(f.wakes(otherId), [], witness);
          const createsReply = ["answer", "private-answer", "bystander-answer"].includes(action);
          assert.equal(f.store.headSequence(roomId), before + (createsReply ? 1 : 0), witness);
        }
      }
    });
  }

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

  test(`${label} a human brings one selected agent into another human's public thread`, t => {
    const f = setup(t, representation);
    const postRoot = (id, token = f.observerKey, fields = {}) => f.send({ id: `${id}-post`, type: T.MESSAGE_POSTED,
      data: { messageId: id, channelId: "general", body: "Review the parser in this thread.", ...fields } }, token, null);
    postRoot("human-root");
    postRoot("agent-root", f.otherKey);
    postRoot("private-root", f.observerKey, { toMemberId: "owner" });
    postRoot("nested-message", f.observerKey, { replyToId: "human-root" });
    const ask = { ...f.command, data: { ...f.command.data, replyToId: "human-root" } };
    for (const changes of [{ replyToId: "missing" }, { replyToId: "agent-root" }, { replyToId: "nested-message" },
      { replyToId: "private-root" }, { channelId: "different" }])
      assert.throws(() => f.send({ ...ask, data: { ...ask.data, ...changes } }), { code: "shared_follow_up_unavailable" });
    assert.deepEqual(f.wakes(targetId), []);
    const accepted = f.send(ask);
    assert.deepEqual(accepted.event.data, { ...ask.data, sharedAgentPolicyVersion: 1 });
    assert.deepEqual(f.wakes(targetId).map(wake => wake.messageId), [f.askId]);
    assert.deepEqual(f.wakes(otherId), []);
    assert.deepEqual(f.mentionRows(accepted.event.id), [{ memberId: targetId, state: "delivered" }]);
    assert.equal(readMessageContext(f.store, f.targetKey, roomId, f.askId).sharedAskOpeningEventId, accepted.event.id);
    assert.equal(readMessageContext(f.store, f.otherKey, roomId, f.askId).sharedAskOpeningEventId, undefined);
    const lease = f.store.agentHeartbeats.acquireListenerLease({ agentId: f.targetIdentity.identityId, roomId, listenerId: "thread-review" });
    assert.equal(lease.acquired, true);
    const ackFromListener = () => f.store.acknowledgeMention(f.targetKey, roomId, accepted.event.id, null, lease.fencingToken);
    ackFromListener();
    assert.equal(f.acknowledged()[0]?.memberId, targetId);
    f.reply(f.targetKey, "agent-answer");
    assert.deepEqual(f.mentionRows(accepted.event.id), [{ memberId: targetId, state: "responded" }]);
    const thread = f.store.messageThread(f.observerKey, roomId, "human-root").thread;
    assert.equal(thread.replies.find(message => message.id === f.askId).replies[0].id, "agent-answer");

    f.send({ id: "withdraw-human-root", type: T.MESSAGE_DELETED,
      data: { messageId: "human-root", expectedMessageRevision: 0 } }, f.observerKey, null);
    assert.equal(readMessageContext(f.store, f.targetKey, roomId, f.askId).sharedAskOpeningEventId, undefined);
    assert.throws(ackFromListener, { code: "mention_not_found" });
    assert.throws(() => f.store.acknowledgeMention(f.targetKey, roomId, accepted.event.id), { code: "mention_not_found" });
    assert.equal(f.send(ask).duplicate, true);
    assert.equal(f.wakes(targetId).length, 1);
  });

  test(`${label} agent recruitment checks the selected agent's current access to the human root`, t => {
    const f = setup(t, representation, "since_join");
    f.send({ id: "human-post", type: T.MESSAGE_POSTED, data: { messageId: "human-root",
      body: "Context from before reactivation", channelId: "general" } }, f.observerKey, null);
    const ask = { ...f.command, data: { ...f.command.data, replyToId: "human-root" } };
    const first = f.send(ask);
    for (const active of [false, true]) {
      const member = f.store.roomAuthority(roomId, { memberId: targetId }).members[targetId];
      f.send({ id: `agent-active-${active}`, type: T.MEMBER_ACCESS_CHANGED,
        data: { memberId: targetId, expectedMemberRevision: member.revision, permissions: member.permissions, active } }, f.ownerKey, null);
      const fresh = { ...ask, id: "fresh-ask", data: { ...ask.data, messageId: "fresh-message" } };
      assert.throws(() => f.send(fresh), { code: active ? "shared_follow_up_unavailable" : "shared_ask_unavailable" });
      const receipt = f.send(ask);
      assert.equal(receipt.duplicate, true);
      assert.equal(receipt.event.id, first.event.id);
    }
    assert.deepEqual(f.wakes(otherId), []);
  });

  test(`${label} literal replies bind only to visible public roots in their channel`, t => {
    const f = setup(t, representation);
    const post = (messageId, extra = {}) => f.send({ id: `command-${messageId}`, type: T.MESSAGE_POSTED,
      data: { messageId, body: `Quoted <@${targetId}>.`, channelId: "general", mentionPolicy: "literal", ...extra } });
    assert.throws(() => post("unknown", { replyToId: "absent" }), { code: "room_reply_unavailable" });
    f.send({ id: "private-command", type: T.MESSAGE_POSTED, data: { messageId: "private-root", body: "Private task",
      channelId: "general", requestKind: "reply", toMemberId: targetId, replyToId: null } });
    const previousWakes = f.wakes(targetId);
    assert.throws(() => post("private", { replyToId: "private-root" }), { code: "room_reply_unavailable" });
    post("public-root");
    const receipt = post("public-reply", { replyToId: "public-root" });
    assert.equal(receipt.event.data.replyToId, "public-root");
    assert.deepEqual(receipt.wakeDelivery ?? [], []);
    assert.deepEqual(f.mentionRows(receipt.event.id), []);
    assert.deepEqual(f.wakes(targetId), previousWakes);
    assert.throws(() => post("nested", { replyToId: "public-reply" }), { code: "room_reply_unavailable" });
    assert.throws(() => post("wrong-channel", { replyToId: "public-root", channelId: "other" }), { code: "room_reply_unavailable" });
    f.send({ id: "delete-public-root", type: T.MESSAGE_DELETED, data: { messageId: "public-root", expectedMessageRevision: 0 } });
    assert.equal(post("public-reply", { replyToId: "public-root" }).duplicate, true);
    assert.throws(() => post("withdrawn", { replyToId: "public-root" }), { code: "room_reply_unavailable" });
  });

  test(`${label} literal public posts keep pasted mentions visible and without attention`, async t => {
    const f = setup(t, representation);
    createSquad(f.store, f.ownerKey, roomId, { name: "crew", memberIds: [otherId] });
    const target = f.store.roomAuthority(roomId, { memberId: targetId }).members[targetId];
    f.send({ id: "enable-coordinator", type: T.MEMBER_ACCESS_CHANGED, data: {
      memberId: targetId, expectedMemberRevision: target.revision, active: true, permissions: ["accept_work"],
    } }, f.ownerKey, null);
    const assistant = new RoomAssistant(f.store);
    assistant.apply(roomId, { action: "configure", requestId: "configure-literal-test", expectedRevision: 0,
      name: "Room", coordinatorMemberId: targetId }, () => f.store.authenticate(f.ownerKey, roomId));
    const pushed = [];
    f.store.humanPush.notifyPosted = input => pushed.push(input.messageId);
    const body = `@Room copied this text: <@${targetId}> @Observer @squad/crew`;
    const command = { id: "literal-command", type: T.MESSAGE_POSTED, data: {
      messageId: "literal-post", body, channelId: "general", mentionPolicy: "literal",
    } };
    assert.throws(() => f.send(command, f.ownerKey, null), { code: "literal_post_account_required" });
    assert.throws(() => f.send(command, f.targetKey, null), { code: "literal_post_account_required" });
    for (const extra of [{ mentionPolicy: "unknown" }, { sharedAgentId: targetId }, { toMemberId: targetId }, { replyToId: "" }]) {
      assert.throws(() => f.send({ ...command, data: { ...command.data, ...extra } }), { code: "invalid_command" });
    }
    const posted = f.send(command);
    assert.deepEqual(posted.event.data, command.data);
    assert.equal(posted.wakeDelivery, undefined);
    assert.equal(posted.mentionWarnings, undefined);
    assert.deepEqual(f.mentionRows(posted.event.id), []);
    assert.deepEqual(f.wakes(targetId), []);
    assert.deepEqual(f.wakes(otherId), []);
    assert.deepEqual(pushed, []);
    const activityRows = f.store.db.prepare("SELECT user_id AS memberId FROM activity_events WHERE room_id=? AND message_id=?");
    const runs = f.store.db.prepare("SELECT json_extract(value,'$.sourceMessageId') AS messageId FROM room_assistant_runs WHERE room_id=?");
    assert.deepEqual(activityRows.all(roomId, command.data.messageId), []);
    assert.deepEqual(runs.all(roomId), []);
    for (const [token, memberId] of [[f.targetKey, targetId], [f.observerKey, observerId], [f.otherKey, otherId]]) {
      const context = readConversation(f.store, token, roomId, { messageId: command.data.messageId, resolveAddressing: true });
      assert.equal(context.addressing.explicitlyMentioned, false);
      const [message] = context.messages;
      assert.equal(message.body, body);
      assert.equal(message.mentionPolicy, "literal");
      const member = f.store.roomAuthority(roomId, { memberId }).members[memberId];
      assert.deepEqual(deriveNotifications({ events: [posted], state: { messages: [message] }, member }), []);
    }
    const digest = (await callHostedStdioTool(f.store, f.targetKey, "room_read_messages",
      { roomId, after: posted.sequence - 1, limit: 1, view: "digest" })).value;
    assert.deepEqual(digest.addressed, []);
    assert.deepEqual(digest.others[0].items, [[posted.sequence, body, command.data.messageId]]);

    const editedBody = `@Room updated: <@${otherId}> @(${targetId}) @Observer @squad/crew`;
    const edited = f.send({ id: "edit-literal-post", type: T.MESSAGE_EDITED, data: {
      messageId: command.data.messageId, body: editedBody, expectedMessageRevision: 0,
    } });
    const current = readConversation(f.store, f.otherKey, roomId, { messageId: command.data.messageId, resolveAddressing: true });
    assert.equal(current.messages[0].body, editedBody);
    assert.equal(current.messages[0].mentionPolicy, "literal");
    assert.equal(current.addressing.explicitlyMentioned, false);
    assert.deepEqual(f.mentionRows(edited.event.id), []);
    assert.deepEqual(f.wakes(targetId), []);
    assert.deepEqual(f.wakes(otherId), []);
    assert.deepEqual(pushed, []);
    assert.deepEqual(activityRows.all(roomId, command.data.messageId), []);
    assert.deepEqual(runs.all(roomId), []);

    const ordinary = f.send({ id: "unmarked-command", type: T.MESSAGE_POSTED,
      data: { messageId: "unmarked-post", body: body.replace("@squad/crew", "@Bystander"), channelId: "general" } });
    assert.deepEqual(f.mentionRows(ordinary.event.id).map(row => row.memberId), [otherId, observerId, targetId].sort());
    assert.deepEqual(f.wakes(targetId).map(wake => wake.messageId), ["unmarked-post"]);
    assert.deepEqual(f.wakes(otherId).map(wake => wake.messageId), ["unmarked-post"]);
    assert.deepEqual(pushed, ["unmarked-post"]);
    assert.deepEqual(runs.all(roomId).map(run => run.messageId), ["unmarked-post"]);
  });
}
