import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { RoomStore } from "../store.mjs";
import { initialRoom } from "../bootstrap.mjs";
import { textVersion } from "../text-results.mjs";
import { nativeApprovalAuthority } from "./native-approval.mjs";
import { spawnAttemptWire, withNativeProtocol } from "./native-protocol.mjs";

const modelSource = process.argv[2];
const delegatedRoot = process.argv[3];
const { startFixtureResponses } = await import(pathToFileURL(modelSource));
const target = "quantity.mjs";
const taskSeed = "/fixture/input/quantity-seed";
const change = [
  "*** Begin Patch",
  "*** Update File: quantity.mjs",
  "@@",
  " export function parseQuantity(value) {",
  "+  if (typeof value === 'string' && value.trim() === '') return null;",
  "   return Number(value);",
  " }",
  "*** End Patch",
  "",
].join("\n");
const testTask = cwd => spawnSync(process.execPath, ["--test", "quantity.test.mjs"], { cwd, encoding: "utf8" });
const roomId = "fixture-native";
const actorId = "owner";
const report = (mode, event, values = {}) => console.log(JSON.stringify({ mode, event, ...values }));
const timeout = (promise, reason) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error(reason)), 18000);
  promise.then(
    value => { clearTimeout(timer); resolve(value); },
    error => { clearTimeout(timer); reject(error); },
  );
});

function treeDigest(path) {
  const hash = createHash("sha256");
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })
    .sort((left, right) => join(left.parentPath, left.name).localeCompare(join(right.parentPath, right.name)))) {
    hash.update(join(entry.parentPath, entry.name) + "\0");
    if (entry.isFile()) hash.update(readFileSync(join(entry.parentPath, entry.name)));
    else assert.equal(entry.isDirectory(), true, "fixture worktree has an unexpected special file");
    hash.update("\0");
  }
  return hash.digest("hex");
}

for (const mode of ["approved", "revoked", "expired"]) {
  const parent = "/worktree/native-" + mode;
  const checkout = join(parent, "checkout");
  const home = join(parent, "worker-home");
  const transportDirectory = join(parent, "transport");
  const attemptId = "room-attempt-native-" + mode;
  mkdirSync(checkout, { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(transportDirectory, { mode: 0o700 });
  writeFileSync(join(home, ".codex", "config.toml"), readFileSync("/fixture/input/model-provider.toml"));
  for (const name of [target, "quantity.test.mjs"]) {
    writeFileSync(join(checkout, name), readFileSync(join(taskSeed, name)));
  }
  assert.equal(testTask(checkout).status, 1);
  const worker = "room-" + mode;
  execFileSync("adduser", ["-D", "-H", "-h", home, worker]);
  execFileSync("chown", ["-R", worker + ":" + worker, home, checkout]);
  const baseRevision = createHash("sha256").update(readFileSync(join(checkout, target))).digest("hex");
  const location = join(parent, "launch.sh");
  writeFileSync(location, `#!/bin/sh
exec /usr/local/bin/codex app-server --listen stdio://
`, { mode: 0o755 });
  const model = await startFixtureResponses({ patchText: change, report: entry => report(mode, entry.state, entry) });
  const store = new RoomStore(join(parent, "room.sqlite"));
  let wire, server;
  const requestArrived = Promise.withResolvers();
  const completed = Promise.withResolvers();
  let threadId, turnId, nativeRequest, requestId;
  let allowTransport = true;
  let viewState = "starting";
  let writes = 0;
  let awaiting;
  try {
    store.initialize(initialRoom(roomId));
    const operator = store.issueAccessKey(roomId, actorId);
    const viewer = store.mintAccessKey(roomId, actorId);
    const command = (type, data) => store.command(operator, roomId, { id: randomUUID(), type, data });
    command("work.proposed", { workItemId: "native", title: "Approve one native file change",
      definitionOfDone: "Room records the exact native output", accountableMemberId: actorId,
      humanDecisionMakerId: actorId, ownerDecisionRequired: true, mode: "write" });
    const item = () => store.room(roomId).state.workItems.native;
    const work = (type, data = {}) => command(type, {
      workItemId: "native", expectedRevision: item().revision, ...data,
    });
    work("work.accepted");
    work("claim.acquired", { repository: "fixture/native", ref: "main", paths: [target],
      expiresAt: new Date(Date.now() + 180000).toISOString() });
    const authority = nativeApprovalAuthority(store, {
      roomId, actorId, attemptId, send(frame) { wire.write(frame); writes++; },
    });
    authority.reserve();
    assert.throws(() => authority.reserve());

    const visible = () => ({
      attemptId, worktree: checkout, baseRevision, state: viewState,
      approval: requestId ? { requestId, summary: "Allow the native fixture file edit", canRespond: viewState === "waiting-for-approval" } : null,
    });
    server = createServer(async (req, res) => {
      try {
        const token = req.headers.authorization?.replace(/^Bearer /, "");
        try {
          if (store.authenticate(token, roomId).member.id !== actorId) return res.writeHead(403).end();
        } catch {
          return res.writeHead(403).end();
        }
        if (req.method === "GET" && (req.url === "/" || /^\/assets\/[A-Za-z0-9_.-]+$/.test(req.url))) {
          const name = req.url === "/" ? "index.html" : req.url.slice(1);
          const content = new URL("./ui/dist/" + name, import.meta.url);
          if (!existsSync(content)) return res.writeHead(404).end();
          const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html";
          res.setHeader("Content-Type", type);
          return res.end(readFileSync(content));
        }
        if (req.method === "GET" && req.url === "/attempt") {
          res.setHeader("Content-Type", "application/json");
          return res.end(JSON.stringify(visible()));
        }
        if (req.method !== "POST" || req.url !== "/attempt/approval") return res.writeHead(404).end();
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 4096) return res.writeHead(413).end();
        }
        const body = JSON.parse(raw);
        if (body.attemptId !== attemptId || body.requestId !== requestId) return res.writeHead(409).end();
        const outcome = authority.record(token, body.requestId, body.decision);
        if (outcome !== "recorded") return res.writeHead(409).end(outcome);
        const delivered = authority.deliver(token, body.requestId, { allowTransport });
        if (delivered === "held") viewState = "approval-recorded-waiting-room";
        if (delivered === "sent") viewState = "active";
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ outcome, delivered }));
      } catch (error) {
        res.writeHead(422).end(error.message);
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const roomURL = "http://127.0.0.1:" + server.address().port;
    const read = () => fetch(roomURL + "/attempt", { headers: { Authorization: "Bearer " + viewer } }).then(reply => reply.json());
    const approve = (id) => fetch(roomURL + "/attempt/approval", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + operator },
      body: JSON.stringify({ attemptId, requestId: id, decision: "accept" }),
    });

    assert.equal((await fetch(roomURL + "/attempt")).status, 403);
    const page = await fetch(roomURL + "/", { headers: { Authorization: "Bearer " + viewer } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<script[^>]+src="[^"]*\/assets\//);
    report(mode, "room-owned-approval-ui-served");
    wire = spawnAttemptWire({
      socketDirectory: transportDirectory, helper: "/fixture/linux-cgroup.sh", delegatedRoot, attemptId,
      command: "/bin/su", args: ["-s", "/bin/sh", worker, "-c", "/bin/sh " + location], cwd: checkout,
    });
    const handlers = {
      request(message) {
        if (message.method === "item/fileChange/requestApproval" || message.method === "item/commandExecution/requestApproval") {
          requestArrived.resolve(message);
        } else {
          report(mode, "other-native-request", { method: message.method });
        }
      },
      notification(message) {
        if (message.method === "turn/completed") completed.resolve(message.params);
      },
    };
    awaiting = withNativeProtocol(wire, handlers, async link => {
      const ready = await link.request("initialize", { clientInfo: { name: "room-fixture", version: "1.0" }, capabilities: { experimentalApi: true } });
      await link.notify("initialized");
      assert.match(wire.state(), /populated 1/);
      authority.confirmStart();
      viewState = "active";
      report(mode, "native-initialized", { userAgent: String(ready.userAgent ?? "").split(" ")[0] });
      const opened = await link.request("thread/start", {
        cwd: checkout, approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true,
      });
      threadId = opened.thread.id;
      const started = await link.request("turn/start", { threadId,
        input: [{ type: "text", text: "Make only the single approved fixture edit specified by the local model." }],
        cwd: checkout, approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" },
      });
      turnId = started.turn.id;
      nativeRequest = await timeout(requestArrived.promise, "Native provider did not request approval");
      requestId = authority.pending(nativeRequest, { threadId, turnId, checkout, baseRevision });
      viewState = "waiting-for-approval";
      report(mode, "native-approval-pending", { method: nativeRequest.method, requestId, nativeId: nativeRequest.id });
      assert.equal((await read()).approval.requestId, requestId);
      assert.equal((await approve("invalid-id")).status, 409);

      const frozenTree = treeDigest(checkout);
      allowTransport = false;
      wire.freeze();
      const result = await (await approve(requestId)).json();
      assert.deepEqual(result, { outcome: "recorded", delivered: "held" });
      assert.equal((await read()).state, "approval-recorded-waiting-room");
      assert.equal((await approve(requestId)).status, 409);
      assert.equal(writes, 0);
      assert.equal(treeDigest(checkout), frozenTree);
      if (mode === "revoked") {
        authority.revoke(operator);
        assert.equal(authority.deliver(operator, requestId), "rejected");
        assert.equal((await approve(requestId)).status, 403);
        viewState = "approval-not-delivered-access-ended";
        assert.equal((await read()).state, "approval-not-delivered-access-ended");
        assert.equal(writes, 0);
        assert.equal(treeDigest(checkout), frozenTree);
        report(mode, "native-delivery-blocked", { writes, treeUnchanged: true });
        return;
      }

      const expiresAt = performance.now() + 15000;
      await delay(mode === "expired" ? 15000 : 5000);
      assert.equal(treeDigest(checkout), frozenTree);
      if (mode === "expired") {
        assert.ok(performance.now() >= expiresAt);
        authority.revoke(operator);
        viewState = "access-ended-stop-pending";
        assert.equal((await read()).state, "access-ended-stop-pending");
        assert.equal(authority.deliver(operator, requestId), "rejected");
        assert.equal(writes, 0);
        report(mode, "native-expiry-blocked", { writes, treeUnchanged: true });
        return;
      }
      assert.match(wire.state(), /frozen 1/);
      assert.equal(store.authenticate(operator, roomId).member.id, actorId);
      wire.resume();
      assert.equal(authority.deliver(operator, requestId), "sent");
      assert.equal(authority.deliver(operator, requestId), "sent");
      assert.equal(writes, 1);
      const finish = await timeout(completed.promise, "Native turn did not finish after approval");
      assert.equal(finish.threadId, threadId);
      assert.equal(finish.turn.id, turnId);
      assert.equal(finish.turn.status, "completed", JSON.stringify(finish.turn.error));
      const test = testTask(checkout);
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(model.toolOutputSeen, true);
      const exactVersion = createHash("sha256").update(readFileSync(join(checkout, target))).digest("hex");
      const body = "Native fixture produced " + target + " at SHA-256 " + exactVersion + "\n" + test.stdout.trim();
      const posted = command("message.posted", { messageId: randomUUID(), workItemId: "native", body }).event;
      const completion = work("work.completed", {
        summary: "Verified native file change", nextAction: "Review exact fixture output",
        evidenceKind: "room_text", evidenceMessageId: posted.data.messageId, evidenceMessageEventId: posted.id,
        evidenceVersion: textVersion(body), previousCompletionEventId: item().receipt?.eventId ?? null, producerId: actorId,
      }).event;
      const decisionNote = command("message.posted", { messageId: randomUUID(), workItemId: "native", body: "Accept the exact fixture output " + exactVersion }).event;
      work("owner.decision_recorded", {
        completionEventId: completion.id, evidenceVersion: item().receipt.evidenceVersion,
        decision: "approved", reason: "Verified native fixture result", sourceMessageId: decisionNote.data.messageId,
      });
      assert.equal(item().decision.decision, "approved");
      viewState = "completed";
      report(mode, "native-approval-completed", { threadId, turnId, writes, exactVersion, roomDecision: "approved", testPassed: true });
    });
    await Promise.race([
      awaiting,
      wire.exit.then(exit => { throw Error("Native app-server exited before fixture completion: " + JSON.stringify(exit) + "\n" + wire.errorText); }),
    ]);
  } finally {
    try {
      if (wire) {
        await wire.close();
        await wire.exit.catch(() => {});
        report(mode, "cgroup-stopped-and-removed");
      }
    } finally {
      store.close();
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      await model.close();
    }
  }
}
