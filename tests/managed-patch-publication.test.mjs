import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { publishManagedPatch } from "../client/managed-patch-publication.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { issueSpendGrantRoute, spendGrantSummary } from "../server/spend-grants.mjs";
import { RoomStore } from "../server/store.mjs";
import { textVersion } from "../server/text-results.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { parseReportedPatchAttachment, verifyWorkResult } from "../src/work-packet.js";

const roomId = "commons";
const workItemId = "review-parser";
const requestMessageId = "request-private-parser";
const api = `/api/rooms/${roomId}`;
const patch = `diff --git a/parser.mjs b/parser.mjs\n--- a/parser.mjs\n+++ b/parser.mjs\n@@ -1 +1 @@\n-// ${"a".repeat(2200)}\n+// ${"é".repeat(2200)}\n`;
const bytes = Buffer.from(patch, "utf8");
const result = {
  body: "The parser patch is ready for review.",
  codeResult: { repositoryUrl: "https://example.invalid/parser", baseRevision: "a".repeat(40), revision: "b".repeat(40),
    patch, files: ["parser.mjs"], checks: [] },
};

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "managed-patch-test-"));
  const store = new RoomStore(":memory:");
  const server = createRoomServer({ store });
  t.after(async () => {
    server.closeStreams();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const history = initialRoom(roomId);
  for (const [memberId, kind, permissions] of [
    ["producer", "agent", ["accept_work", "complete_work"]], ["requester", "human", []],
  ]) history.push(event({ roomId, actorId: "owner", type: T.MEMBER_ADDED,
    data: { memberId, kind, displayName: memberId, permissions } }));
  store.initialize(history, { representation: "normalized-current-v1" });
  const keys = Object.fromEntries(["owner", "requester", "producer"].map(id => [id, store.issueAccessKey(roomId, id)]));
  let sequence = 0;
  const send = (actor, type, data) => store.command(keys[actor], roomId, { id: `fixture-${++sequence}`, type, data });
  const work = () => store.workContext(keys.producer, roomId, workItemId).work;
  const change = (type, data = {}) => send("producer", type, { workItemId, expectedRevision: work().revision, ...data });
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Parser patch", definitionOfDone: "Inspect private diff",
    accountableMemberId: "producer", mode: "read" });
  send("requester", T.MESSAGE_POSTED, { messageId: requestMessageId, workItemId,
    requestKind: "reply", toMemberId: "producer", body: "Please submit the parser patch privately." });
  change(T.WORK_ACCEPTED);
  change(T.WORK_STARTED);
  issueSpendGrantRoute(store, keys.owner, roomId, { agentId: "producer", capCents: "20", perTxCapCents: "5",
    allowlist: ["room_put_file"] });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  function rows() {
    const files = store.db.prepare("SELECT id, state, message_id FROM room_attachments WHERE room_id=?").all(roomId);
    const workerEvents = store.db.prepare(`SELECT body FROM events WHERE room_id=?
      AND json_extract(body,'$.actorId')='producer' ORDER BY sequence`).all(roomId).map(row => JSON.parse(row.body));
    return { files, messages: workerEvents.filter(entry => entry.type === T.MESSAGE_POSTED),
      completions: workerEvents.filter(entry => entry.type === T.WORK_COMPLETED) };
  }

  async function get(actor, path, status = 200) {
    const response = await fetch(`${origin}${api}${path}`, { headers: { Authorization: `Bearer ${keys[actor]}` } });
    assert.equal(response.status, status, `${actor} GET ${path}`);
    return response.json();
  }

  async function exact(completionEventId) {
    const packet = await get("requester", `/work-result?${new URLSearchParams({ workItemId, completionEventId })}`);
    await verifyWorkResult(packet, { roomId, workItemId, completionEventId });
    const pin = parseReportedPatchAttachment(packet.result.text.body);
    assert.ok(pin);
    assert.equal(pin.byteLength, bytes.length);
    assert.equal(pin.sha256, createHash("sha256").update(bytes).digest("hex"));
    const { attachment } = await get("requester", `/files/${pin.id}`);
    assert.equal(attachment.messageId, packet.result.text.messageId);
    assert.equal(attachment.uploaderId, "producer");
    assert.equal(attachment.state, "committed");
    assert.deepEqual(Buffer.from(attachment.data, "base64"), bytes);
    return { packet, pin };
  }

  return { store, origin, change, send, rows, exact, get, args: { requestMessageId, expectedRevision: work().revision,
    journalDirectory: join(directory, "journal"), connection: { origin, roomId, memberId: "producer", token: keys.producer } } };
}

async function writeStage(request) {
  if (request.method !== "POST") return null;
  const { pathname } = new URL(request.url);
  if (pathname === `${api}/files`) return "stage";
  if (pathname.startsWith(`${api}/files/`) && pathname.endsWith("/commit")) return "commit";
  if (pathname !== `${api}/commands`) return null;
  const command = await request.clone().json();
  if (command.type === T.MESSAGE_POSTED) return "post";
  if (command.type === T.WORK_COMPLETED) return "complete";
  return null;
}

async function interruptAfterWrite(f, lostStage) {
  const controller = new AbortController();
  const transportError = new Error(`fixture dropped ${lostStage} response after commit`);
  const initialWrites = [];
  let droppedResponse;
  async function interruptFetch(input, options) {
    const request = new Request(input, options);
    assert.equal(new URL(request.url).origin, f.origin);
    const stage = await writeStage(request);
    if (stage) initialWrites.push(stage);
    const response = await fetch(request);
    if (stage === lostStage && !droppedResponse) {
      assert.ok(response.ok, `Room admitted ${stage} before response was lost`);
      droppedResponse = await response.json();
      controller.abort(transportError);
      throw transportError;
    }
    return response;
  }
  let interrupted;
  try {
    interrupted = await publishManagedPatch({ ...f.args, result, fetchImpl: interruptFetch, signal: controller.signal });
  } catch (error) {
    assert.ok(droppedResponse, error.stack);
  }
  assert.ok(droppedResponse);
  assert.notEqual(interrupted?.status, "recorded");
  assert.equal(initialWrites.at(-1), lostStage);
}

for (const [lostStage, expectedFileState, expectedMessages, expectedCompletions] of [
  ["stage", "staged", 0, 0], ["post", "staged", 1, 0], ["commit", "committed", 1, 0],
  ["complete", "committed", 1, 1],
]) {
  test(`managed patch resumes a lost ${lostStage} response without duplicating publication`, async t => {
    const f = await fixture(t);
    await interruptAfterWrite(f, lostStage);
    const interruptedRows = f.rows();
    assert.equal(interruptedRows.files.length, 1);
    assert.equal(interruptedRows.files[0].state, expectedFileState);
    assert.equal(interruptedRows.messages.length, expectedMessages);
    assert.equal(interruptedRows.completions.length, expectedCompletions);

    const resumed = await publishManagedPatch(f.args);
    assert.equal(resumed.status, "recorded");
    const recorded = f.rows();
    assert.equal(recorded.files.length, 1);
    assert.equal(recorded.files[0].state, "committed");
    assert.equal(recorded.messages.length, 1);
    assert.equal(recorded.completions.length, 1);
    assert.equal(recorded.files[0].id, interruptedRows.files[0].id);
    assert.equal(recorded.completions[0].id, resumed.completionEventId);
    assert.equal(recorded.completions[0].data.expectedRevision, f.args.expectedRevision);
    assert.equal(recorded.messages[0].data.toMemberId, "requester");
    assert.equal(recorded.files[0].message_id, recorded.messages[0].data.messageId);
    assert.equal(spendGrantSummary(f.store.db, roomId, "producer").remainingCents, "15");

    const original = await f.exact(resumed.completionEventId);
    assert.equal(original.packet.selection.status, "current");
    await f.get("owner", `/files/${original.pin.id}`, 404);
    if (lostStage === "complete") {
      f.change(T.WORK_BLOCKED, { reason: "Revise the patch", nextAction: "Submit a replacement" });
      f.change(T.WORK_BLOCKER_RESOLVED, { resolution: "Parser updated" });
      f.change(T.WORK_STARTED);
      const body = "Replacement findings for the parser.";
      const evidence = f.send("producer", T.MESSAGE_POSTED, { messageId: "replacement", workItemId, body, toMemberId: "requester" });
      const replacement = f.change(T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: "replacement",
        evidenceMessageEventId: evidence.event.id, evidenceVersion: textVersion(body), previousCompletionEventId: resumed.completionEventId,
        producerId: "producer", summary: "Replacement", nextAction: "Review" });
      const beforeReplay = f.rows();
      const replay = await publishManagedPatch(f.args);
      assert.equal(replay.status, "recorded");
      assert.equal(replay.completionEventId, resumed.completionEventId);
      assert.deepEqual(f.rows(), beforeReplay);
      const historical = await f.exact(replay.completionEventId);
      assert.equal(historical.packet.selection.status, "historical");
      assert.equal(historical.packet.current.completionEventId, replacement.event.id);
      assert.deepEqual(historical.pin, original.pin);
    }
  });
}

test("managed patch refuses changed input and a stale work revision without any write on restart", async t => {
  const f = await fixture(t);
  await interruptAfterWrite(f, "post");
  const fetchImpl = async (input, options) => {
    const request = new Request(input, options);
    assert.equal(new URL(request.url).origin, f.origin);
    assert.equal(request.method, "GET", "restart on an invalid basis must not write");
    return fetch(request);
  };
  const before = f.rows();
  const changed = { ...result, codeResult: { ...result.codeResult, patch: patch.replace("é", "y") } };
  await assert.rejects(publishManagedPatch({ ...f.args, result: changed, fetchImpl }), { code: "patch_input_changed" });
  assert.deepEqual(f.rows(), before);

  f.change(T.WORK_BLOCKED, { reason: "Pause review", nextAction: "Revisit the original request" });
  f.change(T.WORK_BLOCKER_RESOLVED, { resolution: "Resume with a newly reviewed basis" });
  f.change(T.WORK_STARTED);
  await assert.rejects(publishManagedPatch({ ...f.args, fetchImpl }), { code: "patch_work_changed" });
  assert.deepEqual(f.rows(), before);
  assert.equal(spendGrantSummary(f.store.db, roomId, "producer").remainingCents, "15");
});

test("only one concurrent publisher with the same binding can reach Room", async t => {
  const f = await fixture(t);
  const beforeStage = Promise.withResolvers();
  const releaseStage = Promise.withResolvers();
  let stages = 0;
  const active = publishManagedPatch({ ...f.args, result, async fetchImpl(input, options) {
    const request = new Request(input, options);
    if (await writeStage(request) === "stage") {
      stages++;
      beforeStage.resolve();
      await releaseStage.promise;
    }
    return fetch(request);
  } });
  try {
    await Promise.race([beforeStage.promise, active.then(() => assert.fail("publication did not stage a file"))]);
    const duplicate = await publishManagedPatch({ ...f.args, result, fetchImpl() {
      assert.fail("a blocked concurrent attempt reached Room");
    } });
    assert.equal(duplicate.status, "already_claimed");
    assert.equal(f.rows().files.length, 0);
    releaseStage.resolve();
    const recorded = await active;
    assert.equal(recorded.status, "recorded");
    assert.equal(recorded.operationId, duplicate.operationId);
    assert.equal(stages, 1);
    const rows = f.rows();
    assert.deepEqual([rows.files.length, rows.messages.length, rows.completions.length], [1, 1, 1]);
  } finally {
    releaseStage.resolve();
    await active.catch(() => {});
  }
});
