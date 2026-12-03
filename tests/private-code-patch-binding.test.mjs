import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { RoomStore } from "../server/store.mjs";
import { textVersion } from "../server/text-results.mjs";
import { event, EVENT_TYPES as T } from "../src/events.js";

const roomId = "commons";
const workItemId = "private-parser";

function fixture(t, normalized, { limitedHistory = false } = {}) {
  let now = Date.now();
  const store = new RoomStore(":memory:", { now: () => ++now });
  t.after(() => store.close());
  const history = initialRoom(roomId);
  if (limitedHistory) history.push(event({ roomId, actorId: "owner", type: T.ROOM_HISTORY_VISIBILITY_SET,
    data: { historyVisibility: "since_join" } }));
  for (const [memberId, kind, permissions] of [
    ["worker", "agent", ["accept_work", "complete_work"]],
    ["requester", "human", []],
  ]) {
    history.push(event({ roomId, actorId: "owner", type: T.MEMBER_ADDED,
      data: { memberId, displayName: memberId, kind, permissions } }));
  }
  for (const entry of history) entry.at = new Date(++now).toISOString();
  store.initialize(history, normalized ? { representation: "normalized-current-v1" } : undefined);
  const keys = Object.fromEntries(["owner", "worker", "requester"].map(id => [id, store.issueAccessKey(roomId, id)]));
  let sequence = 0;
  const send = (actor, type, data, id = `test-${++sequence}`) => store.command(keys[actor], roomId, { id, type, data });
  const work = () => store.workContext(keys.worker, roomId, workItemId).work;
  const mutate = (type, data = {}) => send("worker", type, { workItemId, expectedRevision: work().revision, ...data });
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Fix parser", definitionOfDone: "Inspect exact patch",
    accountableMemberId: "worker", mode: "read" });
  send("requester", T.MESSAGE_POSTED, { messageId: "initial-request", workItemId, toMemberId: "worker",
    requestKind: "reply", body: "Please send the parser patch privately." });
  mutate(T.WORK_ACCEPTED);
  mutate(T.WORK_STARTED);
  const post = (messageId, body, actor = "worker", toMemberId = "requester") =>
    send(actor, T.MESSAGE_POSTED, { messageId, workItemId, body, toMemberId });
  const makeCompletion = (post, id) => ({ id, type: T.WORK_COMPLETED, data: {
    workItemId, expectedRevision: work().revision, evidenceKind: "room_text",
    evidenceMessageId: post.event.data.messageId, evidenceMessageEventId: post.event.id,
    evidenceVersion: textVersion(post.event.data.body), previousCompletionEventId: work().receipt?.eventId ?? null,
    producerId: "worker", summary: "Parser changes", nextAction: "Review the exact patch",
  } });
  const complete = command => store.command(keys.worker, roomId, command);
  const stage = (patch, actor = "worker") => store.roomAttachments.stage(keys[actor], roomId, {
    id: patch.id, filename: "parser.patch", mediaType: "text/plain", data: patch.bytes.toString("base64"),
  });
  const commit = (id, messageId, actor = "worker") => store.roomAttachments.commit(keys[actor], roomId, { id, messageId });
  const getFile = (actor, id) => store.roomAttachments.get(keys[actor], roomId, id).attachment;
  const readResult = (actor, completionEventId) => store.workResult(keys[actor], roomId, workItemId, { completionEventId });
  return { store, keys, send, work, mutate, post, makeCompletion, complete, stage, commit, getFile, readResult };
}

function patch(id, replacement) {
  const bytes = Buffer.from(`diff --git a/parser.mjs b/parser.mjs\n--- a/parser.mjs\n+++ b/parser.mjs\n@@ -1 +1 @@\n-// ${"x".repeat(2300)}\n+// ${replacement.repeat(2300)}\n`);
  return { id, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function report({ id, bytes, sha256 }, { length = bytes.length, end = "" } = {}) {
  return `Inspect the parser patch.\n\nCode result · host-reported\nRepository: https://example.invalid/parser\nBase: ${"a".repeat(40)}\nRevision: ${"b".repeat(40)}\nFiles: parser.mjs\nChecks · host-reported, not independently verified:\n• No checks reported.\nPatch attachment: ${id} ${length} ${sha256}${end}`;
}

for (const normalized of [false, true]) {
  const storage = normalized ? "normalized" : "legacy";

  test(`${storage} refuses invalid patch bindings before appending a completion`, t => {
    const f = fixture(t, normalized);
    const file = patch("intended", "a");
    const evidence = f.post("intent", report(file));
    const command = f.makeCompletion(evidence, "complete-intent");
    const refuse = attempted => {
      const sequence = f.store.headSequence(roomId);
      assert.throws(() => f.complete(attempted), { code: "invalid_patch_attachment" });
      assert.equal(f.store.headSequence(roomId), sequence);
      assert.equal(f.work().receipt, null);
    };

    refuse(command);
    f.stage(file);
    refuse(command);
    f.commit(file.id, "intent");

    // Simulate changed storage bytes without altering the row's pinned
    // metadata, byte length, or schema.
    const changedBytes = Buffer.from(file.bytes);
    changedBytes[changedBytes.length - 2] = "z".charCodeAt(0);
    const replaceBytes = bytes => f.store.transaction(() => f.store.roomAttachments.write(roomId,
      () => f.store.db.prepare("UPDATE room_attachments SET bytes=? WHERE room_id=? AND id=?").run(bytes, roomId, file.id)));
    try {
      assert.equal(replaceBytes(changedBytes).changes, 1);
      refuse(command);
    } finally {
      replaceBytes(file.bytes);
    }

    // A valid committed ID is insufficient when attached to another message.
    const otherEvidence = f.post("other-intent", report(file));
    refuse(f.makeCompletion(otherEvidence, "complete-other-intent"));

    for (const [name, body, actor, recipient] of [
      ["digest", report({ ...file, id: "wrong-digest", sha256: "f".repeat(64) }), "worker", "requester"],
      ["length", report({ ...file, id: "wrong-length" }, { length: file.bytes.length + 1 }), "worker", "requester"],
      ["author", report({ ...file, id: "wrong-author" }), "requester", "worker"],
      ["audience", report({ ...file, id: "wrong-audience" }), "worker", null],
    ]) {
      const attachmentId = `wrong-${name}`;
      const messageId = `intent-${name}`;
      f.stage({ ...file, id: attachmentId }, actor);
      const wrongEvidence = f.post(messageId, body, actor, recipient);
      f.commit(attachmentId, messageId, actor);
      refuse(f.makeCompletion(wrongEvidence, `complete-wrong-${name}`));
    }

    const receipt = f.complete(command);
    assert.equal(receipt.duplicate, false);
    assert.equal(f.complete(command).duplicate, true);
  });

  test(`${storage} reads each exact private patch and preserves withdrawal`, t => {
    const f = fixture(t, normalized);
    function publish(file, messageId, end = "") {
      assert.ok(file.bytes.length > 4096);
      const body = report(file, { end });
      assert.equal(f.stage(file).attachment.sha256, file.sha256);
      const evidence = f.post(messageId, body);
      assert.equal(f.commit(file.id, messageId).attachment.messageId, messageId);
      assert.equal(f.commit(file.id, messageId).duplicate, true);
      const command = f.makeCompletion(evidence, `complete-${messageId}`);
      const completion = f.complete(command);
      return { file, body, messageId, command, completionEventId: completion.event.id };
    }
    const first = publish(patch("patch-first", "b"), "result-first");
    f.mutate(T.WORK_BLOCKED, { reason: "Revise", nextAction: "Submit an updated patch" });
    f.mutate(T.WORK_BLOCKER_RESOLVED, { resolution: "Updated parser" });
    f.mutate(T.WORK_STARTED);
    const second = publish(patch("patch-second", "c"), "result-second", "\n");

    for (const [release, status] of [[first, "historical"], [second, "current"]]) {
      const result = f.readResult("requester", release.completionEventId);
      assert.equal(result.selection.status, status);
      assert.equal(result.result.receipt.eventId, release.completionEventId);
      assert.equal(result.result.receipt.evidenceVersion, textVersion(release.body));
      assert.equal(result.result.text.body, release.body);
      const saved = f.getFile("requester", release.file.id);
      assert.equal(saved.state, "committed");
      assert.equal(saved.messageId, release.messageId);
      assert.equal(saved.uploaderId, "worker");
      assert.equal(saved.sha256, release.file.sha256);
      assert.deepEqual(Buffer.from(saved.data, "base64"), release.file.bytes);
      assert.throws(() => f.getFile("owner", release.file.id), { code: "attachment_not_found" });
      assert.throws(() => f.readResult("owner", release.completionEventId), { code: "result_unavailable" });
    }

    // Removing the old file cannot substitute the current patch and does not
    // let a retry create another completion for the older artifact.
    f.store.roomAttachments.discard(f.keys.worker, roomId, first.file.id);
    assert.throws(() => f.getFile("requester", first.file.id), { code: "attachment_unavailable" });
    assert.throws(() => f.getFile("owner", first.file.id), { code: "attachment_not_found" });
    const replay = f.complete(first.command);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.event.id, first.completionEventId);
    assert.equal(f.readResult("requester", first.completionEventId).result.text.body, first.body);
    assert.deepEqual(Buffer.from(f.getFile("requester", second.file.id).data, "base64"), second.file.bytes);
  });

  test(`${storage} re-enrollment with limited history hides old patch bytes and listings`, async t => {
    const f = fixture(t, normalized, { limitedHistory: true });
    const old = patch("before-re-enrollment", "d");
    f.stage(old);
    const evidence = f.post("old-private-result", report(old));
    f.commit(old.id, "old-private-result");
    const completion = f.complete(f.makeCompletion(evidence, "complete-before-re-enrollment"));
    assert.equal(f.getFile("requester", old.id).data, old.bytes.toString("base64"));

    for (const active of [false, true]) {
      const member = f.store.roomAuthority(roomId, { memberId: "requester" }).members.requester;
      f.send("owner", T.MEMBER_ACCESS_CHANGED, { memberId: member.id, expectedMemberRevision: member.revision,
        permissions: member.permissions, active });
    }
    const renewed = f.store.issueAccessKey(roomId, "requester");
    assert.ok(f.store.historyFloor(roomId, "requester").sequence > evidence.sequence);
    const fresh = patch("after-re-enrollment", "e");
    f.stage(fresh);
    f.post("fresh-private-message", "Newly visible private patch.");
    f.commit(fresh.id, "fresh-private-message");

    const server = createRoomServer({ store: f.store });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const origin = `http://127.0.0.1:${server.address().port}/api/rooms/${roomId}`;
      const read = path => fetch(`${origin}${path}`, { headers: { Authorization: `Bearer ${renewed}` } });
      const missing = await read("/files/no-such-patch");
      const download = await read(`/files/${old.id}`);
      assert.equal(download.status, 404);
      assert.equal(missing.status, download.status);
      assert.equal((await download.json()).error.code, (await missing.json()).error.code);
      const selected = await read("/files?messageId=old-private-result");
      if (normalized) assert.equal(selected.status, 404);
      else {
        assert.equal(selected.status, 200);
        assert.deepEqual((await selected.json()).files.map(file => file.id), [fresh.id]);
      }
      const visible = await read("/files?messageId=fresh-private-message");
      assert.equal(visible.status, 200);
      assert.deepEqual((await visible.json()).files.map(file => file.id), [fresh.id]);
      const followUp = await read(`/files/${fresh.id}`);
      assert.equal(followUp.status, 200);
      assert.equal((await followUp.json()).attachment.data, fresh.bytes.toString("base64"));
      assert.throws(() => f.store.workResult(renewed, roomId, workItemId, { completionEventId: completion.event.id }),
        { code: "result_unavailable" });
    } finally {
      server.closeStreams();
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  });
}
