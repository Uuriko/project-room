import assert from "node:assert/strict";
import test from "node:test";
import { hostPatchAttachmentReplyBody } from "../client/host-result.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { readConversation } from "../server/conversation-sync.mjs";
import { auditRecovery } from "../server/recovery.mjs";
import { readRoomSnapshot } from "../server/snapshot-window.mjs";
import { RoomStore } from "../server/store.mjs";
import { textVersion } from "../server/text-results.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { PRIVATE_RESULT_DECISION_REASON } from "../src/work-packet.js";

const roomId = "commons";
const workItemId = "private-result";
const noteId = "private-rationale-note";
const reason = "Acceptance rationale visible only in this private conversation.";

function fixture(t, normalized, { withPatch = false } = {}) {
  const store = new RoomStore(":memory:");
  t.after(() => store.close());
  const history = initialRoom(roomId);
  for (const [memberId, kind, permissions] of [
    ["producer", "agent", ["accept_work", "complete_work"]], ["decider", "human", ["decide"]],
    ["reviewer", "agent", ["verify"]],
  ]) history.push(event({ roomId, actorId: "owner", type: T.MEMBER_ADDED,
    data: { memberId, kind, displayName: memberId, permissions } }));
  store.initialize(history, normalized ? { representation: "normalized-current-v1" } : undefined);
  const keys = Object.fromEntries(["owner", "producer", "decider", "reviewer"].map(id => [id, store.issueAccessKey(roomId, id)]));
  let counter = 0;
  const send = (member, type, data) => store.command(keys[member], roomId, { id: `test-${++counter}`, type, data });
  const work = (member = "decider") => store.workContext(keys[member], roomId, workItemId).work;
  const change = (type, data = {}) => send("producer", type, { workItemId, expectedRevision: work().revision, ...data });
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Private parser result", definitionOfDone: "Review exact findings",
    accountableMemberId: "producer", humanDecisionMakerId: "decider", ownerDecisionRequired: true,
    verifierMemberId: "reviewer", mode: "read" });
  send("decider", T.MESSAGE_POSTED, { messageId: "original-request", workItemId, toMemberId: "producer", requestKind: "reply",
    body: "Please prepare the parser result privately." });
  change(T.WORK_ACCEPTED);
  change(T.WORK_STARTED);

  const evidenceId = "parser-evidence";
  let body = "The parser accepts the expected inputs.";
  let attachmentId;
  if (withPatch) {
    const patch = `diff --git a/parser.mjs b/parser.mjs\n--- a/parser.mjs\n+++ b/parser.mjs\n@@ -1 +1 @@\n-// ${"x".repeat(2200)}\n+// ${"é".repeat(2200)}\n`;
    const { attachment } = store.roomAttachments.stage(keys.producer, roomId, { id: "private-acceptance-patch",
      filename: "parser.patch", mediaType: "text/plain", data: Buffer.from(patch).toString("base64") });
    attachmentId = attachment.id;
    body = hostPatchAttachmentReplyBody({ body, codeResult: { repositoryUrl: "https://example.invalid/parser",
      baseRevision: "a".repeat(40), revision: "b".repeat(40), patch, files: ["parser.mjs"], checks: [] } }, attachment);
  }
  const evidence = send("producer", T.MESSAGE_POSTED, { messageId: evidenceId, workItemId, toMemberId: "decider", body });
  if (attachmentId) store.roomAttachments.commit(keys.producer, roomId, { id: attachmentId, messageId: evidenceId });
  const completion = change(T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: evidenceId,
    evidenceMessageEventId: evidence.event.id, evidenceVersion: textVersion(body), previousCompletionEventId: null,
    producerId: "producer", summary: "Parser result", nextAction: "Review the exact findings" });
  const command = { id: "private-approval", type: T.OWNER_DECISION_RECORDED, privateDecisionReason: reason,
    data: { workItemId, expectedRevision: work().revision, completionEventId: completion.event.id,
      evidenceVersion: textVersion(body), decision: "approved", reason: PRIVATE_RESULT_DECISION_REASON, sourceMessageId: noteId } };

  function session(member) {
    const account = store.accountForMember(roomId, member);
    const slot = store.createAccountSessionSlot();
    const login = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
    return { token: slot.token, binding: login.sessionBinding };
  }
  const signedIn = session("decider");
  const approve = (input = command, identity = signedIn) => store.command(identity.token, roomId, input, identity.binding);
  const result = () => store.workResult(signedIn.token, roomId, workItemId,
    { completionEventId: completion.event.id, expectedSessionBinding: signedIn.binding });
  const head = () => store.headSequence(roomId);
  return { store, keys, work, send, session, signedIn, approve, result, command, head, evidenceId, completion, attachmentId };
}

function noPrivateRationale(value) {
  const serialized = JSON.stringify(value);
  assert.ok(!serialized.includes(reason), "private reason was exposed");
  assert.ok(!serialized.includes(noteId), "private note ID was exposed");
}

for (const normalized of [false, true]) {
  const representation = normalized ? "normalized" : "legacy";

  test(`${representation} acceptance records one private note and one sanitized exact decision`, t => {
    const f = fixture(t, normalized);
    assert.deepEqual(f.result().privateAcceptance, { recipientId: "producer", available: true });
    const before = f.head();
    assert.throws(() => f.approve(f.command, { token: f.keys.decider }), { code: "private_decision_forbidden" });
    assert.throws(() => f.approve(f.command, f.session("owner")), error => [403, 422].includes(error.status));
    assert.equal(f.head(), before);
    assert.equal(f.work().decision, null);

    const accepted = f.approve();
    assert.equal(accepted.duplicate, false);
    assert.equal(accepted.sequence, before + 2);
    const { sourceMessageId, ...publicBasis } = f.command.data;
    assert.deepEqual(accepted.event.data, publicBasis);
    assert.equal(accepted.event.actorId, "decider");
    noPrivateRationale(accepted);
    const recordedHead = f.head();
    const repeated = f.approve();
    assert.equal(repeated.duplicate, true);
    assert.deepEqual(repeated.event, accepted.event);
    assert.throws(() => f.approve(f.command, { token: f.keys.decider }), { code: "private_decision_forbidden" });
    assert.throws(() => f.approve({ ...f.command, privateDecisionReason: "Changed private reason" }), { code: "idempotency_conflict" });
    assert.equal(f.head(), recordedHead);

    for (const member of ["decider", "producer"]) {
      const observed = readConversation(f.store, f.keys[member], roomId, { messageId: sourceMessageId, limit: 1 });
      const [note] = observed.messages;
      assert.equal(note.id, noteId);
      assert.equal(note.body, reason);
      assert.equal(note.authorId, "decider");
      assert.equal(note.toMemberId, "producer");
      assert.equal(note.workItemId, workItemId);
      assert.equal(note.replyToId, f.evidenceId);
    }
    for (const member of ["owner", "reviewer"]) {
      const context = f.store.workContext(f.keys[member], roomId, workItemId);
      assert.equal(context.work.decision.decision, "approved", "this participant can read the work record");
      assert.equal(context.work.decision.eventId, accepted.event.id);
      noPrivateRationale(context);
      noPrivateRationale(f.store.eventsAfter(f.keys[member], roomId, before, 50));
      noPrivateRationale(readRoomSnapshot(f.store, f.keys[member], roomId, null, { windowed: true }));
      assert.throws(() => readConversation(f.store, f.keys[member], roomId, { messageId: noteId, limit: 1 }),
        { code: "message_not_found" });
    }
    assert.equal(f.result().approval.eventId, accepted.event.id);
    f.send("decider", T.MESSAGE_DELETED, { messageId: noteId, expectedMessageRevision: 0 });
    assert.equal(f.result().approval.eventId, accepted.event.id);
    assert.equal(f.approve().event.id, accepted.event.id);
    assert.doesNotThrow(() => auditRecovery(f.store));
  });

  test(`${representation} stale revision and a late command failure leave no note or decision`, t => {
    const f = fixture(t, normalized);
    const before = f.head();
    const stale = { ...f.command, data: { ...f.command.data, expectedRevision: f.command.data.expectedRevision - 1 } };
    assert.throws(() => f.approve(stale), { code: "private_decision_changed", status: 409 });
    const wrongEvidence = { ...f.command, data: { ...f.command.data, evidenceVersion: `sha256:${"a".repeat(64)}` } };
    assert.throws(() => f.approve(wrongEvidence), { code: "private_decision_changed", status: 409 });
    // The nested note would be valid, but the outer decision has no valid
    // causal event. Its rejection must roll the note back as well.
    assert.throws(() => f.approve({ ...f.command, causationId: "missing-decision-cause" }), { code: "invalid_cause" });
    assert.equal(f.head(), before);
    assert.equal(f.work().decision, null);
    assert.throws(() => readConversation(f.store, f.keys.producer, roomId, { messageId: noteId, limit: 1 }),
      { code: "message_not_found" });
    assert.equal(f.approve().sequence, before + 2, "the original operation IDs are still available after rollback");
  });

  test(`${representation} cannot accept a submitted patch after attachment withdrawal`, t => {
    const f = fixture(t, normalized, { withPatch: true });
    assert.equal(f.result().privateAcceptance.available, true);
    f.store.roomAttachments.discard(f.keys.producer, roomId, f.attachmentId);
    const before = f.head();
    assert.throws(() => f.approve(), { code: "private_decision_changed", status: 409 });
    assert.equal(f.head(), before);
    assert.equal(f.work().decision, null);
    assert.throws(() => readConversation(f.store, f.keys.producer, roomId, { messageId: noteId, limit: 1 }),
      { code: "message_not_found" });
  });

  test(`${representation} accepts a pinned private patch and recovers that approval after withdrawal`, t => {
    const f = fixture(t, normalized, { withPatch: true });
    const readFile = member => f.store.roomAttachments.get(f.keys[member], roomId, f.attachmentId).attachment;
    const attachment = readFile("decider");
    assert.equal(attachment.messageId, f.evidenceId);
    assert.equal(attachment.state, "committed");
    assert.match(Buffer.from(attachment.data, "base64").toString("utf8"), /^diff --git /u);
    assert.throws(() => readFile("reviewer"), { code: "attachment_not_found" });
    const accepted = f.approve();
    assert.equal(accepted.duplicate, false);
    assert.equal(accepted.event.data.completionEventId, f.completion.event.id);
    assert.equal(accepted.event.data.evidenceVersion, f.command.data.evidenceVersion);
    assert.equal(f.result().approval.eventId, accepted.event.id);

    f.store.roomAttachments.discard(f.keys.producer, roomId, f.attachmentId);
    const withdrawnHead = f.head();
    const replay = f.approve();
    assert.equal(replay.duplicate, true);
    assert.equal(replay.sequence, accepted.sequence);
    assert.deepEqual(replay.event, accepted.event);
    assert.equal(f.head(), withdrawnHead);
    assert.equal(f.result().approval.eventId, accepted.event.id);
    assert.throws(() => readFile("decider"), { code: "attachment_unavailable" });
    assert.throws(() => readFile("reviewer"), { code: "attachment_not_found" });
  });
}
