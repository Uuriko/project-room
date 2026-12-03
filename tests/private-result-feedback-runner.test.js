import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { hostPatchAttachmentReplyBody } from "../client/host-result.mjs";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { createAcceptanceFixture } from "../scripts/acceptance-fixture.mjs";
import { createRoomServer } from "../server/http.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { RoomStore } from "../server/store.mjs";
import { textVersion } from "../server/text-results.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { confirmsReplyCommand } from "../src/reply-requests.js";

const roomId = "commons";
const workItemId = "private-feedback-check";
const originalRequestId = "private-feedback-source-request";
const feedbackId = "private-feedback-on-original";
const originalBody = "Original findings: the parser accepts a blank quantity.";
const replacementBody = "Replacement findings: the parser rejects a blank quantity.";
const feedbackNote = "Please explain why the original parser accepted this input.";
const patchId = "private-feedback-original-patch";
const originalPatch = `diff --git a/parser.mjs b/parser.mjs\n--- a/parser.mjs\n+++ b/parser.mjs\n@@ -1 +1 @@\n-// ${"x".repeat(2200)}\n+// ${"é".repeat(2200)}\n`;

async function normalizedFixture() {
  const directory = await mkdtemp(join(tmpdir(), "room-normalized-feedback-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const members = [
    ["guest", "human", []], ["producer", "agent", ["accept_work", "complete_work"]], ["reviewer", "agent", ["verify"]],
  ];
  try {
    store.initialize([...initialRoom(), ...members.map(([memberId, kind, permissions]) => event({
      roomId, actorId: "owner", type: T.MEMBER_ADDED,
      data: { memberId, displayName: `Test ${memberId}`, kind, permissions, ...(kind === "agent" && { accountableHumanId: "owner" }) },
    }))], { representation: "normalized-current-v1" });
    const keys = Object.fromEntries(["owner", ...members.map(([id]) => id)].map(id => [id, store.issueAccessKey(roomId, id)]));
    return { store, keys, directory };
  } catch (error) {
    store.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function fixture(t, normalized = false, patch = null) {
  const { store, keys, directory } = normalized ? await normalizedFixture() : createAcceptanceFixture({ dmConsent: true });
  const server = createRoomServer({ store });
  const journalPath = join(directory, "feedback-runner.sqlite");
  let db = openRequestJournal(journalPath);
  t.after(async () => {
    db.close();
    server.closeStreams();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const resultReads = [];
  const attachmentReads = [];
  const workContextReads = [];
  const connection = { origin, roomId, memberId: "producer", token: keys.producer, fetchImpl(url, options) {
    const requested = new URL(url);
    assert.equal(requested.origin, origin);
    if (requested.pathname === `/api/rooms/${roomId}/work-result`)
      resultReads.push([requested.searchParams.get("workItemId"), requested.searchParams.get("completionEventId")]);
    if (requested.pathname === `/api/rooms/${roomId}/work-context`)
      workContextReads.push(requested.searchParams.get("workItemId"));
    if (requested.pathname.startsWith(`/api/rooms/${roomId}/files/`))
      attachmentReads.push(requested.pathname.slice(`/api/rooms/${roomId}/files/`.length));
    return fetch(url, options);
  } };

  const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
  const item = () => store.workContext(keys.owner, roomId, workItemId).work;
  const change = (actor, type, data = {}) => send(actor, type, { workItemId, expectedRevision: item().revision, ...data });
  const complete = (body, summary, attachment) => {
    const messageId = randomUUID();
    const evidence = send("producer", T.MESSAGE_POSTED, { messageId, workItemId, toMemberId: "owner", body });
    if (attachment) store.roomAttachments.commit(keys.producer, roomId, { id: attachment.id, messageId });
    change("producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: messageId,
      evidenceMessageEventId: evidence.event.id, previousCompletionEventId: item().receipt?.eventId ?? null,
      evidenceVersion: textVersion(body), producerId: "producer", summary, nextAction: "Review the findings." });
    return item().receipt;
  };
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Check the parser privately", definitionOfDone: "Check blank quantities.",
    mode: "read", accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
  send("owner", T.MESSAGE_POSTED, { messageId: originalRequestId, workItemId, toMemberId: "producer", requestKind: "reply",
    body: "Report parser findings privately." });
  change("producer", T.WORK_ACCEPTED);
  change("producer", T.WORK_STARTED);
  const attachment = patch && store.roomAttachments.stage(keys.producer, roomId, {
    id: patchId, filename: "parser.patch", mediaType: "text/plain", data: Buffer.from(patch, "utf8").toString("base64"),
  }).attachment;
  const originalReport = attachment ? hostPatchAttachmentReplyBody({ body: originalBody, codeResult: {
    repositoryUrl: "https://example.invalid/parser", baseRevision: "a".repeat(40), revision: "b".repeat(40),
    patch, files: ["parser.mjs"], checks: [],
  } }, attachment) : originalBody;
  const original = complete(originalReport, "Original parser findings", attachment);
  const target = { workItemId, completionEventId: original.eventId, evidenceVersion: original.evidenceVersion,
    evidenceMessageId: original.nativeText.messageId };
  const account = store.accountForMember(roomId, "owner") ?? store.bindHumanAccount(roomId, "owner");
  const slot = store.createAccountSessionSlot();
  const session = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
  const command = { id: randomUUID(), type: T.MESSAGE_POSTED, causationId: target.completionEventId,
    ifWorkResult: { requestMessageId: originalRequestId, expectedRevision: item().revision, evidenceVersion: target.evidenceVersion },
    data: { messageId: feedbackId, body: feedbackNote, toMemberId: "producer", replyToId: target.evidenceMessageId,
      requestKind: "reply", workItemId } };
  const sendFeedback = () => store.command(slot.token, roomId, command, session.sessionBinding);
  function sendOrdinaryRequest() {
    const { id, type, data, causationId } = command;
    return store.command(slot.token, roomId, { id, type, data, causationId }, session.sessionBinding);
  }
  function publishReplacement() {
    change("reviewer", T.VERIFICATION_RECORDED, { result: "fail", completionEventId: original.eventId,
      evidenceVersion: original.evidenceVersion, summary: "The blank quantity check needs a revision.", nextAction: "Correct the report." });
    change("producer", T.WORK_BLOCKER_RESOLVED, { resolution: "Corrected the report." });
    change("producer", T.WORK_STARTED);
    return complete(replacementBody, replacementBody);
  }
  return {
    store, keys, directory, connection, command, target, resultReads, attachmentReads, workContextReads, originalReport,
    sendFeedback, sendOrdinaryRequest, publishReplacement,
    get db() { return db; },
    withdrawOriginal() {
      const message = store.room(roomId).state.messages.find(entry => entry.id === target.evidenceMessageId);
      send("producer", T.MESSAGE_DELETED, { messageId: message.id, expectedMessageRevision: message.revision ?? 0 });
    },
    run: (execute, preflight) => runRequestOnce({ connection, requestMessageId: feedbackId, db, execute, preflight }),
    reopenJournal() { db.close(); db = openRequestJournal(journalPath); },
  };
}

for (const normalized of [false, true]) test(`checked private feedback gives the ${normalized ? "normalized" : "legacy"} runner historical A and executes once after replay`, async t => {
  const f = await fixture(t, normalized);
  const sent = f.sendFeedback();
  const replacement = f.publishReplacement();
  assert.notEqual(replacement.eventId, f.target.completionEventId);
  const duplicate = f.sendFeedback();
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.event.id, sent.event.id);
  assert.equal(await confirmsReplyCommand(sent, f.command, roomId, "owner"), true);
  const olderReceipt = structuredClone(duplicate);
  delete olderReceipt.event.data.reviewTarget;
  assert.equal(await confirmsReplyCommand(olderReceipt, f.command, roomId, "owner"), true);
  assert.equal(await confirmsReplyCommand({ ...olderReceipt, duplicate: false }, f.command, roomId, "owner"), false);

  const context = f.store.replyRequests.selected(f.keys.producer, roomId, feedbackId, { view: "compact", limit: 1 });
  assert.deepEqual(context.preparation.reviewTarget, f.target);
  assert.equal(f.store.replyRequests.selected(f.keys.owner, roomId, feedbackId, { view: "compact", limit: 1 }).preparation.reviewTarget, undefined);
  assert.throws(() => f.store.replyRequests.selected(f.keys.guest, roomId, feedbackId, { view: "compact", limit: 1 }),
    { code: "reply_request_not_found" });
  const calls = [];
  const execute = async input => {
    calls.push(input.request.id);
    assert.equal(input.request.id, feedbackId);
    assert.equal(input.messages[0].message.body, feedbackNote);
    assert.deepEqual(input.preparation.reviewedResult, { ...f.target, body: originalBody,
      selectionStatus: "historical", trust: "untrusted-room-data" });
    assert.ok(!JSON.stringify(input).includes(replacementBody), "the replacement document never reaches the receiver");
    return { body: "The original submission described the blank quantity as accepted." };
  };
  assert.equal((await f.run(execute)).hostExecuted, true);
  f.reopenJournal();
  assert.equal((await f.run(execute)).hostExecuted, false);
  assert.deepEqual(calls, [feedbackId]);
  assert.deepEqual(f.resultReads, [[workItemId, f.target.completionEventId]]);
  assert.deepEqual(f.workContextReads, []);
  const request = f.store.replyRequests.selected(f.keys.owner, roomId, feedbackId).request;
  assert.equal(request.status, "answered");
  assert.equal(f.store.replyRequests.selected(f.keys.owner, roomId, originalRequestId).request.status, "open");
});

test("withdrawing the reviewed version refuses feedback execution without falling forward", async t => {
  const f = await fixture(t);
  f.sendFeedback();
  f.publishReplacement();
  f.withdrawOriginal();
  let hostCalls = 0, preflightCalls = 0;
  await assert.rejects(f.run(async () => { hostCalls++; return { body: "Unexpected execution" }; }, () => { preflightCalls++; }),
    /Exact reviewed result is unavailable/);
  assert.equal(hostCalls, 0);
  assert.equal(preflightCalls, 0);
  assert.deepEqual(f.resultReads, [[workItemId, f.target.completionEventId]]);
  assert.deepEqual(f.workContextReads, []);
  assert.deepEqual(f.store.requestRuns.list(f.keys.producer, roomId, null, [feedbackId]).runs, {});
  assert.equal(f.store.room(roomId).state.replyRequests[feedbackId].status, "open");
});

test("checked private feedback gives the runner only the historical attachment patch, once across restart", async t => {
  assert.ok(Buffer.byteLength(originalPatch, "utf8") > 4096);
  const f = await fixture(t, true, originalPatch);
  f.sendFeedback();
  const replacement = f.publishReplacement();
  assert.notEqual(replacement.eventId, f.target.completionEventId);
  let calls = 0;
  const execute = async input => {
    calls++;
    assert.deepEqual(input.preparation.reviewedResult, { ...f.target, body: f.originalReport, patch: originalPatch,
      selectionStatus: "historical", trust: "untrusted-room-data" });
    assert.ok(!JSON.stringify(input).includes(replacementBody), "the replacement document never reaches the receiver");
    return { body: "Reviewed the original parser patch." };
  };
  assert.equal((await f.run(execute)).hostExecuted, true);
  f.reopenJournal();
  assert.equal((await f.run(execute)).hostExecuted, false);
  assert.equal(calls, 1);
  assert.deepEqual(f.resultReads, [[workItemId, f.target.completionEventId]]);
  assert.deepEqual(f.attachmentReads, [patchId]);
  assert.deepEqual(f.workContextReads, []);
});

test("removing the historical patch refuses feedback before preflight or claim", async t => {
  const f = await fixture(t, true, originalPatch);
  f.sendFeedback();
  f.publishReplacement();
  f.store.roomAttachments.discard(f.keys.producer, roomId, patchId);
  let hostCalls = 0, preflightCalls = 0;
  await assert.rejects(f.run(async () => { hostCalls++; return { body: "Unexpected execution" }; }, () => { preflightCalls++; }),
    /Exact reviewed patch is unavailable/);
  assert.equal(hostCalls, 0);
  assert.equal(preflightCalls, 0);
  assert.deepEqual(f.resultReads, [[workItemId, f.target.completionEventId]]);
  assert.deepEqual(f.attachmentReads, [patchId]);
  assert.deepEqual(f.workContextReads, []);
  assert.deepEqual(f.store.requestRuns.list(f.keys.producer, roomId, null, [feedbackId]).runs, {});
  assert.equal(f.store.replyRequests.selected(f.keys.owner, roomId, feedbackId).request.status, "open");
});

test("an ordinary linked reply request does not automatically attach a result", async t => {
  const f = await fixture(t);
  const sent = f.sendOrdinaryRequest();
  assert.equal(sent.event.causationId, f.target.completionEventId);
  assert.equal(sent.event.data.replyToId, f.target.evidenceMessageId);
  assert.equal(sent.event.data.reviewTarget, undefined);
  f.publishReplacement();
  const result = await f.run(async input => {
    assert.equal(input.preparation.reviewTarget, undefined);
    assert.equal(input.preparation.reviewedResult, undefined);
    assert.equal(input.preparation.work.id, workItemId);
    return { body: "The ordinary linked request was answered." };
  });
  assert.equal(result.hostExecuted, true);
  assert.deepEqual(f.resultReads, []);
  assert.deepEqual(f.workContextReads, [workItemId]);
});

for (const [artifact, patch] of [["document", null], ["patch", originalPatch]]) test(`macOS native Codex sees the exact historical private ${artifact} on an offline provider`, {
  skip: process.platform !== "darwin" || !process.env.ROOM_FEEDBACK_CODEX_BIN,
  timeout: 30000,
}, async t => {
  const binaryPath = process.env.ROOM_FEEDBACK_CODEX_BIN;
  assert.ok(isAbsolute(binaryPath), "ROOM_FEEDBACK_CODEX_BIN must be an absolute local executable path");
  const executable = await realpath(binaryPath);
  const { createRestrictedCodexAdapter } = await import("../scripts/formal-native-dispatch.mjs");
  const { roomCodexHost } = await import("../client/codex-runtime.mjs");
  const f = await fixture(t, false, patch);
  const feedback = f.sendFeedback();
  const replacement = f.publishReplacement();
  const admissions = [];
  const marker = "Original findings";
  const adapter = await createRestrictedCodexAdapter({ directory: await realpath(f.directory), executable, marker,
    beforeTurn: async () => {},
    inspectInput(input) {
      const message = input.find(item => item.role === "user" && item.content?.some(part => part.text?.includes(feedbackNote)));
      assert.ok(message, "the native provider sees the exact feedback");
      const prompt = message.content.find(part => part.text?.includes(feedbackNote)).text;
      const { reviewedResult } = JSON.parse(prompt).context.preparation;
      assert.equal(reviewedResult.body, f.originalReport, "the native provider sees the reviewed report");
      assert.equal(reviewedResult.patch, patch ?? undefined, "the native provider receives patch bytes only for the pinned attachment");
      assert.ok(!JSON.stringify(input).includes(replacementBody), "the native provider sees neither the replacement text nor its summary");
    },
    launch: ({ rpc, cwd, policy }) => roomCodexHost({ connection: f.connection, db: f.db, rpc, cwd, policy,
      timeoutMs: 20000, emit: event => { if (event.type === "runtime_turn_received") admissions.push(event); } }),
  });
  try {
    const result = await f.run(adapter.execute);
    assert.equal(result.hostExecuted, true);
    assert.equal(result.runReported, true);
    assert.notEqual(replacement.eventId, f.target.completionEventId);
    assert.deepEqual(f.resultReads, [[workItemId, f.target.completionEventId]]);
    assert.deepEqual(f.attachmentReads, patch ? [patchId] : []);
    assert.deepEqual(f.workContextReads, []);
    assert.equal(admissions.length, 1);
    assert.equal(admissions[0].requestMessageId, feedbackId);
    assert.equal(admissions[0].triggeringEventId, feedback.event.id);
    const native = adapter.observe(admissions[0]);
    assert.equal(native.completed, true);
    assert.equal(native.calls, 1);
    const state = f.store.room(roomId).state;
    const request = state.replyRequests[feedbackId];
    assert.equal(request.status, "answered");
    assert.equal(state.replyRequests[originalRequestId].status, "open");
    const answer = state.messages.find(message => message.id === request.responseMessageId);
    assert.equal(answer.authorId, "producer");
    assert.equal(answer.toMemberId, "owner");
    assert.equal(answer.body, native.output);
    assert.equal((await f.run(adapter.execute)).hostExecuted, false);
    assert.equal(adapter.modelCalls(), 1);
  } finally {
    await adapter.close();
  }
});
