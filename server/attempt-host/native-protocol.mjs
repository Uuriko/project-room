import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants, lstatSync, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { makeCodexAppServerPatchedProtocol } from "../../vendor/t3/effect-codex-app-server/src/protocol.ts";

const require = createRequire(new URL("../../vendor/t3/effect-codex-app-server/package.json", import.meta.url));
const [Effect, Sink, Stdio, Stream] = await Promise.all(
  ["Effect", "Sink", "Stdio", "Stream"].map(name => import(pathToFileURL(require.resolve("effect/" + name)))),
);

export function spawnAttemptWire({ socketDirectory, helper, delegatedRoot, attemptId, command, args, cwd }) {
  const control = operation => execFileSync("/bin/sh", [helper, operation, delegatedRoot, attemptId], {
    encoding: "utf8", timeout: 10000,
  });
  control("create");
  const group = resolve(delegatedRoot, attemptId);
  const original = lstatSync(group, { bigint: true });
  const verifyGroup = () => {
    const current = lstatSync(group, { bigint: true });
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
      throw Error("The original attempt cgroup was replaced");
  };
  const path = join(socketDirectory, "provider-in");
  let anchor, writer, reader, child;
  try {
    execFileSync("mkfifo", ["-m", "600", path]);
    anchor = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
    writer = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
    reader = openSync(path, constants.O_RDONLY);
    child = spawn("/bin/sh", [helper, "start", delegatedRoot, attemptId, command, ...args], {
      cwd, stdio: [reader, "pipe", "pipe"],
    });
  } catch (error) {
    if (writer !== undefined) closeSync(writer);
    verifyGroup();
    control("remove");
    throw error;
  } finally {
    if (reader !== undefined) closeSync(reader);
    if (anchor !== undefined) closeSync(anchor);
  }
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", bytes => { stderr = (stderr + bytes).slice(-4096); });
  const exit = once(child, "close");
  void exit.catch(() => {});
  const launcherExit = once(child, "exit");
  void launcherExit.catch(() => {});
  let sealed = false, removed = false, drain, receipt;

  const checkedControl = operation => {
    verifyGroup();
    const output = control(operation);
    if (operation !== "remove") verifyGroup();
    return output;
  };
  const liveControl = operation => {
    if (sealed) throw Error("Attempt admission is sealed");
    return checkedControl(operation);
  };
  const sealAndDrain = () => {
    if (receipt) return Promise.resolve(receipt);
    drain ??= (async () => {
      if (!sealed) {
        sealed = true;
        closeSync(writer);
      }
      // Begin kernel stop even if the launcher cannot exit promptly. An
      // unfinished launch must also be unable to join after certification.
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        checkedControl("stop");
        const timeout = new AbortController();
        try {
          await Promise.race([launcherExit, delay(5000, undefined, { signal: timeout.signal }).then(() => {
            throw Error("Attempt launcher exit is unconfirmed");
          })]);
        } finally {
          timeout.abort();
        }
      }
      checkedControl("stop");
      const state = checkedControl("state").trim();
      if (!/^populated 0\nfrozen 1$/.test(state)) throw Error("Attempt drain is unconfirmed");
      receipt = Object.freeze({ attemptId, populated: 0, frozen: 1 });
      return receipt;
    })().finally(() => { drain = undefined; });
    return drain;
  };

  const write = payload => {
    if (sealed) throw Error("Native transport is closed");
    const frame = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    if (frame.length > 4096) throw Error("Fixture frame exceeds the Linux atomic pipe write bound");
    if (writeSync(writer, frame) !== frame.length) throw Error("Incomplete native transport write");
  };

  return {
    input: child.stdout,
    write,
    exit,
    get errorText() { return stderr; },
    freeze: () => liveControl("freeze"),
    resume: () => liveControl("resume"),
    state: () => checkedControl("state"),
    sealAndDrain,
    async close() {
      if (removed) return;
      await sealAndDrain();
      if (!removed) {
        checkedControl("remove");
        removed = true;
      }
    },
  };
}

export function withNativeProtocol(wire, handlers, use) {
  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdin: Stream.fromAsyncIterable(wire.input, cause => cause),
    stdout: () => Sink.forEach(frame => Effect.sync(() => wire.write(frame))),
    stderr: () => Sink.drain,
  });
  return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    // Adopt the donor's framing and request correlation. Explicit approval
    // responses use Room's synchronous transport writer, outside its queue.
    const protocol = yield* makeCodexAppServerPatchedProtocol({ stdio });
    yield* Stream.runForEach(protocol.incomingRequests, request =>
      Effect.sync(() => handlers.request(request))).pipe(Effect.forkScoped);
    yield* Stream.runForEach(protocol.incomingNotifications, notification =>
      Effect.sync(() => handlers.notification(notification))).pipe(Effect.forkScoped);
    return yield* Effect.promise(() => use({
      request: (method, params) => Effect.runPromise(protocol.request(method, params).pipe(Effect.timeout("35 seconds"))),
      notify: (method, params) => Effect.runPromise(protocol.notify(method, params)),
    }));
  })));
}
