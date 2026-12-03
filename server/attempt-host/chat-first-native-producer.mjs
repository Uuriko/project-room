import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, chownSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnAttemptWire, withNativeProtocol } from "./native-protocol.mjs";

const sandboxPolicy = {
  type: "workspaceWrite",
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true,
};

function timeout(promise, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), 18000);
    promise.then(value => {
      clearTimeout(timer);
      resolve(value);
    }, error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function createNativeProducer({ modelSource, delegatedRoot, helper }) {
  assert.equal(process.platform, "linux", "native fixture requires the offline Linux guest");
  assert.equal(process.getuid(), 0, "native fixture requires its guest supervisor");
  assert.deepEqual(readdirSync("/sys/class/net"), ["lo"], "native fixture requires a loopback-only guest");
  assert.ok(lstatSync("/fixture-mounted-root-ready").isFile(), "native fixture requires a mounted root");
  assert.ok([modelSource, delegatedRoot, helper].every(isAbsolute));

  return async function produceNative({ repo, variant, patchText, target, onActivity }) {
    assert.ok(isAbsolute(repo));
    assert.ok([1, 2].includes(variant));
    assert.equal(target, "quantity.mjs");
    assert.ok(onActivity === undefined || typeof onActivity === "function");
    const touched = [...patchText.matchAll(/^\*\*\* (?:Update|Add) File: (.+)$/gm)].map(match => match[1]);
    assert.ok(touched.includes(target) && new Set(touched).size === touched.length);
    assert.ok(touched.every(path => path === target || (variant === 2 && path === "quantity.test.mjs")));

    const { startFixtureResponses, model: modelName, callId } = await import(pathToFileURL(modelSource));
    const nonce = randomUUID().replaceAll("-", "").slice(0, 16);
    const worker = "room-" + nonce;
    const attemptId = "room-attempt-chat-" + nonce;
    const area = mkdtempSync("/worktree/chat-first-provider-");
    const home = join(area, "home");
    const transport = join(area, "transport");
    const originalOwners = new Map();
    let workerCreated = false;
    let model, wire, receipt, uid, activity;
    try {
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(transport, { mode: 0o700 });
      execFileSync("adduser", ["-D", "-H", "-h", home, worker]);
      workerCreated = true;
      uid = Number(execFileSync("id", ["-u", worker], { encoding: "utf8" }));
      const gid = Number(execFileSync("id", ["-g", worker], { encoding: "utf8" }));
      assert.ok(uid > 0 && gid > 0);
      // The worker needs its home and checkout, while the supervisor retains
      // exclusive access to its transport directory and does the Git work.
      chownSync(area, 0, gid);
      chmodSync(area, 0o710);
      chownSync(home, uid, gid);
      for (const path of [repo, ...touched.map(name => join(repo, name))]) {
        let stat;
        try {
          stat = lstatSync(path);
        } catch (error) {
          if (error.code !== "ENOENT" || path === repo || path === join(repo, target)) throw error;
        }
        if (stat) assert.ok(path === repo ? stat.isDirectory() : stat.isFile());
        originalOwners.set(path, stat ?? originalOwners.get(repo));
        if (stat) chownSync(path, uid, gid);
      }

      model = await startFixtureResponses({ port: 0, patchText });
      const provider = `{name="Room chat fixture",base_url="http://127.0.0.1:${model.port}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
      const argumentsForCodex = [
        "/usr/local/bin/codex", "app-server", "--listen", "stdio://", "--disable", "shell_snapshot",
        "-c", `model="${modelName}"`, "-c", 'model_provider="room_fixture"',
        "-c", `model_providers.room_fixture=${provider}`,
        "-c", 'approval_policy="on-request"', "-c", 'sandbox_mode="workspace-write"',
      ];
      const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
      const command = "exec /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin " + argumentsForCodex.map(shellQuote).join(" ");
      wire = spawnAttemptWire({ socketDirectory: transport, helper, delegatedRoot, attemptId,
        command: "/bin/su", args: ["-s", "/bin/sh", worker, "-c", command], cwd: repo });

      const completed = Promise.withResolvers();
      const unexpected = Promise.withResolvers();
      const approvalRequests = [];
      const fileChanges = [];
      const stopped = wire.exit.then(([code, signal]) => {
        throw new Error(`native app-server exited (${code ?? signal}): ${wire.errorText}`);
      });
      const ended = Promise.race([stopped, unexpected.promise]);
      void ended.catch(() => {});
      let threadId, turnId, activityCandidate, activityError, activityWork;
      const forwardActivity = () => {
        if (!onActivity || activity || !threadId || !turnId || !activityCandidate) return;
        const { method, params } = activityCandidate;
        if (params.threadId !== threadId || params.turnId !== turnId) return;
        activity = { threadId, turnId, itemId: callId, type: "fileChange", method };
        try {
          activityWork = Promise.resolve(onActivity(activity));
          void activityWork.catch(error => unexpected.reject(error));
        } catch (error) {
          activityError = error;
          unexpected.reject(error);
        }
      };
      const handlers = {
        request({ method, id }) {
          approvalRequests.push({ method, id });
          unexpected.reject(new Error(`unexpected native request ${method} (id ${String(id)})`));
        },
        notification({ method, params }) {
          if ((method === "item/started" || method === "item/completed") && params.item.type === "fileChange") {
            if (method === "item/completed") fileChanges.push(params);
            if (params.item.id === callId && !activity) {
              activityCandidate = { method, params };
              forwardActivity();
            }
          }
          if (method === "turn/completed") completed.resolve(params);
        },
      };

      receipt = await withNativeProtocol(wire, handlers, async link => {
        const compare = (operation, label) => timeout(Promise.race([operation, ended]), label);
        await compare(link.request("initialize", {
          clientInfo: { name: "room-chat-first-native", version: "1.0" }, capabilities: { experimentalApi: true },
        }), "native app-server initialization timed out");
        await link.notify("initialized");
        assert.match(wire.state(), /populated 1/);
        const { thread } = await compare(link.request("thread/start", {
          cwd: repo, model: modelName, approvalPolicy: "on-request", sandbox: "workspace-write", ephemeral: true,
        }), "native thread start timed out");
        threadId = thread.id;
        const { turn } = await compare(link.request("turn/start", {
          threadId: thread.id, cwd: repo, approvalPolicy: "on-request", sandboxPolicy,
          input: [{ type: "text", text: "Apply the fixture patch from the offline provider." }],
        }), "native turn start timed out");
        turnId = turn.id;
        forwardActivity();
        const terminal = await compare(completed.promise, "native turn completion timed out");
        assert.equal(terminal.threadId, thread.id);
        assert.equal(terminal.turn.id, turn.id);
        assert.equal(terminal.turn.status, "completed");
        assert.equal(model.requests, 2);
        assert.equal(model.toolOutputSeen, true);
        assert.deepEqual(approvalRequests, []);
        if (activityError) throw activityError;
        if (onActivity) assert.ok(activity, "native file change was never reported as activity");
        if (activityWork) await compare(activityWork, "native activity callback timed out");
        assert.equal(fileChanges.length, 1);
        const change = fileChanges[0];
        assert.equal(change.threadId, thread.id);
        assert.equal(change.turnId, turn.id);
        assert.equal(change.item.id, callId);
        assert.equal(change.item.status, "completed");
        assert.deepEqual(change.item.changes.map(item => resolve(repo, item.path)).sort(),
          touched.map(path => join(repo, path)).sort());
        return { threadId: thread.id, turnId: turn.id, approvalRequests };
      });
    } finally {
      try {
        if (wire) {
          await wire.close();
          await wire.exit;
        }
      } finally {
        await model?.close();
      }
      // A failed drain leaves this checkout and worker in place for inspection.
      // Reowning files cannot revoke a descriptor already open in a child.
      try {
        for (const [path, { uid: ownerId, gid: groupId }] of originalOwners) {
          try {
            chownSync(path, ownerId, groupId);
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
        }
      } finally {
        if (workerCreated) execFileSync("deluser", [worker], { stdio: "pipe" });
        rmSync(area, { recursive: true, force: true });
      }
    }
    console.log(JSON.stringify({ event: "chat-first-native-produced", variant, ...receipt, uid, activity,
      attemptId, sandbox: sandboxPolicy.type, networkAccess: sandboxPolicy.networkAccess }));
    return receipt;
  };
}
