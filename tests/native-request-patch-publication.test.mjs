import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { issueSpendGrantRoute, spendGrantSummary } from "../server/spend-grants.mjs";
import { RoomStore } from "../server/store.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";
import { parseReportedPatchAttachment, verifyWorkResult } from "../src/work-packet.js";

const roomId = "commons";
const workItemId = "native-parser-patch";
const requestMessageId = "native-parser-request";
const api = `/api/rooms/${roomId}`;
const requestBody = "Please fix the parser and submit the patch privately.";
const modelBody = "Keep missing input distinct.";
const repositoryUrl = "https://github.com/fixture/parser";
const ref = "review";
const patch = `diff --git a/parser.mjs b/parser.mjs\n--- a/parser.mjs\n+++ b/parser.mjs\n@@ -1 +1 @@\n-// ${"a".repeat(2200)}\n+// ${"é".repeat(2200)}\n`;
const bytes = Buffer.from(patch, "utf8");
const codeResult = { repositoryUrl, baseRevision: "a".repeat(40), revision: "b".repeat(40),
  patch, files: ["parser.mjs"], checks: [] };

async function fixture(t, { accountableMemberId = "producer" } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "native-request-patch-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const server = createRoomServer({ store });
  const journalPath = join(directory, "request-runner.sqlite");
  let db = openRequestJournal(journalPath);
  t.after(async () => {
    db.close();
    server.closeStreams();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const members = [
    ["producer", "agent", ["accept_work", "complete_work"]],
    ["other-agent", "agent", ["accept_work", "complete_work"]],
    ["requester", "human", []],
  ];
  store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, permissions]) => event({
    roomId, actorId: "owner", type: T.MEMBER_ADDED, data: { memberId, kind, displayName: memberId, permissions },
  }))], { representation: "normalized-current-v1" });
  const keys = Object.fromEntries(["owner", ...members.map(([memberId]) => memberId)]
    .map(memberId => [memberId, store.issueAccessKey(roomId, memberId)]));
  const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
  const work = () => store.workContext(keys[accountableMemberId], roomId, workItemId).work;
  const change = (type, data = {}) => send(accountableMemberId, type, { workItemId, expectedRevision: work().revision, ...data });
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Parser patch", definitionOfDone: "Review the private diff",
    accountableMemberId, mode: "write" });
  send("requester", T.MESSAGE_POSTED, { messageId: requestMessageId, requestKind: "reply", workItemId,
    toMemberId: "producer", body: requestBody });
  change(T.WORK_ACCEPTED);
  change(T.CLAIM_ACQUIRED, { repository: repositoryUrl, ref, paths: ["**"], expiresAt: new Date(store.now() + 3600000).toISOString() });
  change(T.WORK_STARTED);
  issueSpendGrantRoute(store, keys.owner, roomId, { agentId: "producer", capCents: "20", perTxCapCents: "5",
    allowlist: ["room_put_file"] });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const connection = { origin, roomId, memberId: "producer", token: keys.producer };
  const captures = [];
  const expectedRevision = work().revision;
  const capture = {
    async prepare({ signal }) {
      signal?.throwIfAborted();
      captures.push("prepare");
      return { baseRevision: codeResult.baseRevision, ref };
    },
    async capture(basis, body, { signal }) {
      signal?.throwIfAborted();
      assert.deepEqual(basis, { baseRevision: codeResult.baseRevision, ref });
      assert.equal(body, modelBody);
      captures.push("capture");
      return { body, codeResult };
    },
  };
  const patchPublication = { workItemId, expectedRevision, repositoryUrl, journalDirectory: join(directory, "managed-patch"), capture };

  function rows() {
    const files = store.db.prepare("SELECT id, state, message_id FROM room_attachments WHERE room_id=?").all(roomId);
    const events = store.db.prepare("SELECT body FROM events WHERE room_id=? ORDER BY sequence").all(roomId)
      .map(row => JSON.parse(row.body)).filter(entry => entry.actorId === "producer");
    const messages = events.filter(entry => entry.type === T.MESSAGE_POSTED);
    return { files, messages, replies: messages.filter(entry => entry.data.responseToRequestId === requestMessageId),
      completions: events.filter(entry => entry.type === T.WORK_COMPLETED) };
  }
  async function get(actor, path, status = 200) {
    const response = await fetch(`${origin}${api}${path}`, { headers: { Authorization: `Bearer ${keys[actor]}` } });
    assert.equal(response.status, status, `${actor} GET ${path}`);
    return response.json();
  }
  return { directory, origin, connection, work, change, captures, expectedRevision, rows, get, patchPublication,
    get db() { return db; },
    cents: () => spendGrantSummary(store.db, roomId, "producer").remainingCents,
    cancel() {
      return send("requester", T.REPLY_REQUEST_CANCELLED,
        { requestMessageId, expectedRequestRevision: 0, reason: "No further reply needed." });
    },
    clarify() {
      return send("requester", T.MESSAGE_POSTED, { messageId: randomUUID(), body: "Please preserve the old default.",
        workItemId, replyToId: requestMessageId, toMemberId: "producer" });
    },
    run(execute, options) {
      return runRequestOnce({ connection, requestMessageId, db, execute, patchPublication, ...options });
    },
    reopenJournal() {
      db.close();
      db = openRequestJournal(journalPath);
    },
  };
}

test("native request recovers an accepted patch completion after reopening the local journal", async t => {
  const f = await fixture(t);
  let hostExecutions = 0;
  let droppedCompletion;
  let stages = 0;
  const lost = new Error("fixture lost the accepted completion response");
  const controller = new AbortController();
  const connection = { ...f.connection, async fetchImpl(input, options) {
    const request = new Request(input, options);
    const { origin, pathname } = new URL(request.url);
    assert.equal(origin, f.origin);
    if (request.method === "POST" && pathname === `${api}/files`) stages++;
    const command = request.method === "POST" && pathname === `${api}/commands` ? await request.clone().json() : null;
    const response = await fetch(request);
    if (command?.type === T.WORK_COMPLETED && !droppedCompletion) {
      assert.ok(response.ok, "Room accepted the exact completion before the response was lost");
      droppedCompletion = await response.json();
      controller.abort(lost);
      throw lost;
    }
    return response;
  } };
  async function execute({ request, preparation }) {
    hostExecutions++;
    assert.equal(request.id, requestMessageId);
    assert.equal(preparation.work.id, workItemId);
    return { body: modelBody };
  }

  await assert.rejects(f.run(execute, { connection, signal: controller.signal }), error => error === lost);
  assert.ok(droppedCompletion);
  const interrupted = f.rows();
  assert.equal(interrupted.completions.length, 1);
  assert.equal(interrupted.files.length, 1);
  assert.equal(interrupted.files[0].state, "committed");
  assert.equal(interrupted.replies.length, 0);
  assert.equal(f.cents(), "15");
  f.reopenJournal();
  const resumed = await f.run(execute, { connection });
  assert.equal(resumed.hostExecuted, false);
  assert.equal(resumed.runReported, true);
  const recorded = f.rows();
  assert.equal(hostExecutions, 1);
  assert.deepEqual(f.captures, ["prepare", "capture"]);
  assert.equal(stages, 1);
  assert.deepEqual(recorded.files, interrupted.files);
  assert.deepEqual(recorded.completions, interrupted.completions);
  assert.equal(recorded.replies.length, 1);
  assert.equal(recorded.replies[0].data.toMemberId, "requester");
  assert.equal(recorded.replies[0].data.body, modelBody);
  assert.equal(recorded.messages.length, 2);
  assert.equal(f.cents(), "15");

  const completionEventId = recorded.completions[0].id;
  assert.equal(recorded.completions[0].data.expectedRevision, f.expectedRevision);
  const packet = await f.get("requester", `/work-result?${new URLSearchParams({ workItemId, completionEventId })}`);
  await verifyWorkResult(packet, { roomId, workItemId, completionEventId });
  assert.equal(packet.selection.status, "current");
  assert.equal(packet.result.text.postedById, "producer");
  assert.ok(packet.result.text.body.startsWith(modelBody));
  const pin = parseReportedPatchAttachment(packet.result.text.body);
  assert.deepEqual(pin, { id: recorded.files[0].id, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  const { attachment } = await f.get("requester", `/files/${pin.id}`);
  assert.equal(attachment.messageId, packet.result.text.messageId);
  assert.equal(attachment.uploaderId, "producer");
  assert.deepEqual(Buffer.from(attachment.data, "base64"), bytes);
  await f.get("owner", `/files/${pin.id}`, 404);

  assert.equal((await f.run(execute, { connection })).hostExecuted, false);
  assert.deepEqual(f.rows(), recorded);
  assert.equal(f.cents(), "15");
});

test("a linked request cannot publish for a different accountable agent", async t => {
  const f = await fixture(t, { accountableMemberId: "other-agent" });
  await assert.rejects(f.run(async () => assert.fail("an unassigned agent must not start a host turn")),
    { code: "patch_scope_invalid" });
  assert.deepEqual(f.captures, []);
  assert.deepEqual(f.rows(), { files: [], messages: [], replies: [], completions: [] });
  assert.equal(f.cents(), "20");
});

test("optional loopback Codex turn publishes the real Git capture of a controlled edit", {
  skip: process.platform !== "darwin" || !process.env.ROOM_PATCH_CODEX_BIN,
  timeout: 30000,
}, async t => {
  const configured = process.env.ROOM_PATCH_CODEX_BIN;
  assert.ok(isAbsolute(configured), "ROOM_PATCH_CODEX_BIN must identify an absolute local executable");
  const executable = await realpath(configured);
  const { roomCodexHost } = await import("../client/codex-runtime.mjs");
  const { createNativeGitResultCapture } = await import("../client/native-git-result.mjs");
  const { createRestrictedCodexAdapter } = await import("../scripts/formal-native-dispatch.mjs");
  const marker = "fix the parser";
  const expectedBody = `Offline native answer for ${marker}.`;
  const f = await fixture(t);
  const turns = [];
  let checkout, baseRevision;
  const start = `// ${"a".repeat(2200)}\n`, changed = `// ${"é".repeat(2200)}\n`;
  const git = (...args) => execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false",
    "-c", "user.name=Room Fixture", "-c", "user.email=room@example.invalid", "-c", "commit.gpgSign=false", ...args],
  { cwd: checkout, encoding: "utf8" });
  const adapter = await createRestrictedCodexAdapter({
    directory: await realpath(f.directory), executable, marker,
    beforeTurn: () => writeFile(join(checkout, "parser.mjs"), changed),
    inspectInput(input) {
      const serialized = JSON.stringify(input);
      assert.ok(serialized.includes(requestBody));
      assert.ok(serialized.includes(workItemId));
    },
    launch({ rpc, cwd, policy }) {
      checkout = cwd;
      git("init", "-q", "-b", ref);
      writeFileSync(join(checkout, "parser.mjs"), start);
      git("add", "parser.mjs");
      git("commit", "-qm", "Seed the parser fixture");
      baseRevision = git("rev-parse", "HEAD").trim();
      return roomCodexHost({ connection: f.connection, db: f.db, rpc, cwd, policy,
        timeoutMs: 20000, emit(event) { if (event.type === "runtime_turn_received") turns.push(event); } });
    },
  });
  try {
    const capture = createNativeGitResultCapture({ cwd: checkout, repositoryUrl });
    const recorded = await f.run(adapter.execute, { patchPublication: { ...f.patchPublication, capture } });
    assert.equal(recorded.hostExecuted, true);
    assert.equal(recorded.runReported, true);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].requestMessageId, requestMessageId);
    assert.deepEqual(adapter.observe(turns[0]), { output: expectedBody, completed: true, calls: 1 });
    const { files, replies, completions } = f.rows();
    assert.deepEqual([files.length, replies.length, completions.length], [1, 1, 1]);
    assert.equal(replies[0].data.body, expectedBody);
    assert.equal(f.cents(), "15");
    const completionEventId = completions[0].id;
    const packet = await f.get("requester", `/work-result?${new URLSearchParams({ workItemId, completionEventId })}`);
    await verifyWorkResult(packet, { roomId, workItemId, completionEventId });
    const body = packet.result.text.body;
    const pin = parseReportedPatchAttachment(body);
    const revision = /^Revision: ([a-f0-9]{40,64})$/m.exec(body)?.[1];
    assert.ok(revision);
    assert.ok(body.includes(`Base: ${baseRevision}`));
    assert.equal(git("rev-parse", "HEAD").trim(), baseRevision);
    assert.equal(git("diff", "--cached", "--name-only"), "");
    assert.equal(git("show", `${revision}:parser.mjs`), changed);
    const expectedPatch = git("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", baseRevision, revision);
    const { attachment } = await f.get("requester", `/files/${pin.id}`);
    assert.equal(Buffer.from(attachment.data, "base64").toString("utf8"), expectedPatch);
  } finally {
    await adapter.close();
  }
});

test("a work revision changed during the turn cannot publish the old capture", async t => {
  const f = await fixture(t);
  let executions = 0;
  await assert.rejects(f.run(async () => {
    executions++;
    f.change(T.WORK_BLOCKED, { reason: "Pause versioned work", nextAction: "Reconsider the intended change" });
    f.change(T.WORK_BLOCKER_RESOLVED, { resolution: "Resume from the new basis" });
    f.change(T.WORK_STARTED);
    return { body: modelBody };
  }), { code: "patch_work_changed" });
  assert.equal(executions, 1);
  assert.ok(f.work().revision > f.expectedRevision);
  assert.deepEqual(f.rows(), { files: [], messages: [], replies: [], completions: [] });
  assert.equal(f.cents(), "20");
});

test("a clarification during the turn fences publication and replay of the old answer", async t => {
  const f = await fixture(t);
  let executions = 0;
  const execute = async () => {
    executions++;
    const clarification = f.clarify();
    assert.equal(clarification.event.data.replyToId, requestMessageId);
    return { body: modelBody };
  };
  await assert.rejects(f.run(execute), { code: "patch_request_changed" });
  f.reopenJournal();
  await assert.rejects(f.run(execute), { code: "patch_request_changed" });
  assert.equal(executions, 1);
  assert.equal(f.work().revision, f.expectedRevision);
  assert.deepEqual(f.rows(), { files: [], messages: [], replies: [], completions: [] });
  assert.equal(f.cents(), "20");
});

test("the exact publication remains reported when a later cancellation prevents the reply", async t => {
  const f = await fixture(t);
  let executed = 0, cancelled = false;
  const execute = async () => {
    executed++;
    return { body: modelBody };
  };
  async function fetchImpl(input, options) {
    const response = await fetch(input, options);
    if (!cancelled && options?.method === "POST" && JSON.parse(options.body).type === T.WORK_COMPLETED && response.ok) {
      f.cancel();
      cancelled = true;
    }
    return response;
  }
  const initial = await f.run(execute, { connection: { ...f.connection, fetchImpl } });
  assert.equal(initial.status, "publication_recorded");
  assert.equal(initial.hostExecuted, true);
  assert.equal(initial.runReported, "refused");
  assert.equal(initial.publication.completionEventId, f.rows().completions[0].id);
  assert.equal(f.rows().files.length, 1);
  assert.equal(f.rows().completions.length, 1);
  assert.equal(f.rows().replies.length, 0);
  f.reopenJournal();
  const resumed = await f.run(execute);
  assert.equal(resumed.status, "publication_recorded");
  assert.equal(resumed.hostExecuted, false);
  assert.deepEqual(resumed.publication, initial.publication);
  assert.equal(executed, 1);
  assert.equal(f.rows().replies.length, 0);
});
