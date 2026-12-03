// Disposable macOS qualification. Only the synthetic model's loopback socket
// is reachable from the native executable. No runtime is asked to edit files.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { setTimeout as deadline } from "node:timers/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { chromium } from "playwright";
import { roomCodexHost } from "../client/codex-runtime.mjs";
import { openCodexStdio } from "../client/codex-stdio.mjs";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { createRoomServer } from "../server/http.mjs";
import { createAcceptanceFixture } from "./acceptance-fixture.mjs";
import { signInFixture } from "./auth-signin.mjs";
import { revealRecord } from "./reveal-record.mjs";

const roomId = "commons";
const model = "room-offline-interrupt";
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sse = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const policy = { approvalPolicy: "never", sandbox: "read-only" };

async function start(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function close(server) {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function bounded(promise, description) {
  return Promise.race([promise, deadline(15000, undefined, { ref: false }).then(() => {
    throw new Error(`Did not observe ${description}`);
  })]);
}

async function heldModel(marker) {
  let calls = 0;
  const connected = Promise.withResolvers(), disconnected = Promise.withResolvers();
  const server = createServer(async (request, response) => {
    try {
      assert.equal(++calls, 1, "one native model request");
      assert.equal(request.url, "/v1/responses");
      assert.equal(request.method, "POST");
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers["x-api-key"], undefined);
      const encoding = request.headers["content-encoding"];
      assert.ok([undefined, "identity", "gzip", "zstd"].includes(encoding));
      const source = encoding === "gzip" ? request.pipe(createGunzip())
        : encoding === "zstd" ? request.pipe(createZstdDecompress()) : request;
      let bytes = 0;
      const chunks = [];
      for await (const chunk of source) {
        bytes += chunk.length;
        assert.ok(bytes <= 262144, "bounded fixture input");
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model, model);
      assert.equal(body.stream, true);
      assert.ok(JSON.stringify(body.input).includes(marker), "model received the original request");
      const id = `offline-${marker}`;
      response.once("close", disconnected.resolve);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sse({ type: "response.created", response: { id } }));
      response.write(sse({ type: "response.output_item.done", item: { type: "message", role: "assistant",
        id: `${id}-progress`, phase: "commentary", content: [{ type: "output_text", text: "Checking the fixture." }] } }));
      // Keep the socket open. Only the real native interrupt can settle this turn.
      connected.resolve();
    } catch {
      response.writeHead(422, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Offline request failed fixture scope checks" } }));
    }
  });
  return { port: await start(server), close: () => close(server), calls: () => calls,
    connected: connected.promise, disconnected: disconnected.promise };
}

async function qualify(executable, hideTerminal) {
  const fixture = createAcceptanceFixture({ dmConsent: true });
  const server = createRoomServer({ store: fixture.store, streamInterval: 60 });
  const cleanup = [
    () => rmSync(fixture.directory, { recursive: true, force: true }),
    () => fixture.store.close(),
    async () => { server.closeStreams(); await close(server); },
  ];
  let failure;
  try {
    const origin = `http://127.0.0.1:${await start(server)}`;
    const connection = { origin, roomId, memberId: "producer", token: fixture.keys.producer };
    const requestMessageId = randomUUID();
    const opening = fixture.store.command(fixture.keys.owner, roomId, {
      id: randomUUID(), type: "message.posted",
      data: { messageId: requestMessageId, toMemberId: connection.memberId, requestKind: "reply",
        body: `Check this read-only fixture ${requestMessageId}.` },
    }).event;
    const browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"],
      ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    await signInFixture(page, fixture.keys.owner);
    const row = await revealRecord(page, requestMessageId);
    await row.getByText("Reply requested", { exact: true }).waitFor();

    const root = realpathSync(fixture.directory);
    const cwd = join(root, "checkout"), codexHome = join(root, "codex-home"), journalPath = join(root, "native.sqlite");
    mkdirSync(cwd, { mode: 0o700 });
    mkdirSync(codexHome, { mode: 0o700 });
    const db = openRequestJournal(journalPath);
    cleanup.push(() => db.close());
    const offline = await heldModel(requestMessageId);
    cleanup.push(offline.close);
    const sandbox = `(version 1) (allow default) (deny network*) (allow network-outbound (remote ip "localhost:${offline.port}"))`;
    const provider = `{name="Room offline interrupt",base_url="http://127.0.0.1:${offline.port}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
    const flags = ["-c", 'model_provider="room_fixture"', "-c", `model_providers.room_fixture=${provider}`, "-c", 'web_search="disabled"'];
    const command = join(root, "sandboxed-codex");
    writeFileSync(command, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p ${shell(sandbox)} ${shell(executable)} "$@" ${flags.map(shell).join(" ")}\n`,
      { flag: "wx", mode: 0o700 });
    const raw = openCodexStdio({ command, cwd, codexHome, policy, model, turnTimeoutMs: 20000 });
    let run;
    cleanup.push(async () => {
      try { await raw.close(); } finally { await run?.catch(() => {}); }
    });
    const admitted = Promise.withResolvers(), nativeTerminal = Promise.withResolvers();
    const calls = [], interrupts = [];
    let discarded = 0;
    const matchesStop = event => event.method === "turn/completed" && interrupts.some(target =>
      target.threadId === event.params?.threadId && target.turnId === event.params.turn?.id);
    const rpc = { ...raw, request(method, params) {
      calls.push(method);
      if (method === "turn/interrupt") interrupts.push(params);
      return raw.request(method, params);
    }, subscribe(listener) {
      return raw.subscribe(event => {
        if (hideTerminal && matchesStop(event)) { discarded++; return; }
        listener(event);
      });
    } };
    raw.subscribe(event => { if (matchesStop(event)) nativeTerminal.resolve(event.params); });
    const createHost = journal => roomCodexHost({ connection, db: journal, rpc, cwd, policy, timeoutMs: 25000,
      emit: event => { if (event.type === "runtime_turn_received") admitted.resolve(event); } });
    const host = createHost(db);
    let binding;
    const input = { connection, db, requestMessageId, execute(args, scope) {
      binding = scope.binding;
      return host(args, scope);
    } };
    run = assert.rejects(runRequestOnce(input), hideTerminal ? /Runtime outcome uncertain/ : /Runtime turn interrupted/);
    void run.catch(() => {});
    const receipt = await bounded(admitted.promise, "native turn admission");
    assert.equal(receipt.triggeringEventId, opening.id);
    assert.equal(receipt.requestMessageId, requestMessageId);
    assert.equal(receipt.memberId, connection.memberId);
    assert.equal(receipt.attemptId, binding.attemptId);
    await bounded(offline.connected, "held native model stream");
    await row.getByText("Agent started", { exact: true }).waitFor({ timeout: 15000 });
    const current = () => fixture.store.room(roomId).state.replyRequests[requestMessageId];
    assert.equal(current().status, "open");
    const ack = await host.interrupt(binding);
    const terminal = await bounded(nativeTerminal.promise, "real native interrupt terminal");
    assert.deepEqual(interrupts, [{ threadId: receipt.threadId, turnId: receipt.turnId }]);
    assert.equal(terminal.turn.status, "interrupted");
    assert.equal(discarded, hideTerminal ? 1 : 0);
    assert.ok(hideTerminal ? ack.status === "stopping" : ["stopping", "interrupted"].includes(ack.status));
    await bounded(offline.disconnected, "native cancellation of the model stream");
    await raw.close();
    await run;

    const fresh = openRequestJournal(journalPath);
    cleanup.push(() => fresh.close());
    const runtime = () => fresh.prepare("SELECT thread_id, turn_id, state, result FROM codex_runtime_attempts").get();
    const before = { ...runtime() };
    assert.deepEqual(before, { thread_id: receipt.threadId, turn_id: receipt.turnId,
      state: hideTerminal ? "stopping" : "interrupted", result: null });
    const observedCalls = calls.length;
    const reconciliation = createHost(fresh).reconcile(binding);
    if (hideTerminal) await assert.rejects(reconciliation, /Runtime disconnected; reconcile original attempt/);
    else assert.deepEqual(await reconciliation, { status: "interrupted" });
    assert.deepEqual(calls.slice(observedCalls), hideTerminal ? ["thread/read"] : []);
    assert.deepEqual({ ...runtime() }, before);
    await assert.rejects(runRequestOnce(input), /Host outcome is unknown/);
    const storedRun = fixture.store.requestRuns.list(fixture.keys.owner, roomId).runs[requestMessageId];
    assert.equal(storedRun.state, "needs_attention");
    assert.equal(current().status, "open");
    assert.ok(!current().responseMessageId);
    assert.equal(fresh.prepare("SELECT response FROM request_runs WHERE attempt_id=?").get(receipt.attemptId).response, null);
    assert.equal(offline.calls(), 1);
    assert.equal(calls.filter(method => method === "turn/start").length, 1);
    return { requestMessageId, openingEventId: opening.id, attemptId: receipt.attemptId,
      threadId: receipt.threadId, turnId: receipt.turnId, interruptAcknowledgment: ack.status,
      nativeTerminal: terminal.turn.status, terminalDeliveredToAdapter: !hideTerminal,
      durableRuntimeState: before.state, freshReconciliation: hideTerminal ? "unconfirmed" : "interrupted",
      roomRequest: current().status, storedRun: storedRun.state, modelCalls: offline.calls(),
      duplicateTurn: false, roomAnswer: false };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = [];
    for (const stop of cleanup.reverse()) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors, "Fixture cleanup failed");
  }
}

if (process.platform !== "darwin" || process.argv.length !== 3 || !isAbsolute(process.argv[2]))
  throw new Error("Pass the absolute path to the local macOS Codex executable.");
const executable = realpathSync(process.argv[2]);
const evidence = [];
for (const hideTerminal of [false, true]) evidence.push(await qualify(executable, hideTerminal));
console.log(JSON.stringify({ evidence, source: "Real native Codex on a held synthetic loopback stream." }, null, 2));
