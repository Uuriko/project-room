import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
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
  let closed = false;

  const write = payload => {
    if (closed) throw Error("Native transport is closed");
    const frame = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    if (frame.length > 4096) throw Error("Fixture frame exceeds the Linux atomic pipe write bound");
    if (writeSync(writer, frame) !== frame.length) throw Error("Incomplete native transport write");
  };

  return {
    input: child.stdout,
    write,
    exit,
    get errorText() { return stderr; },
    freeze: () => control("freeze"),
    resume: () => control("resume"),
    state: () => control("state"),
    close() {
      if (closed) return;
      closed = true;
      closeSync(writer);
      control("stop");
      control("remove");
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
