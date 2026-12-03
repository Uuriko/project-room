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
import { signInFixtureInPlace } from "./in-place-fixture-signin.mjs";
import { revealRecord } from "./reveal-record.mjs";

const roomId = "commons";
const model = "room-offline-interrupt";
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sse = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const policy = { approvalPolicy: "never", sandbox: "read-only" };
const candidate = process.argv[3] === "--chat-candidate";

async function start(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function close(server) {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function bounded(promise, description, timeoutMs = 15000) {
  return Promise.race([promise, deadline(timeoutMs, undefined, { ref: false }).then(() => {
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
  const server = createRoomServer({ store: fixture.store, streamInterval: 60, requestPreviewEnabled: candidate });
  const cleanup = [
    () => rmSync(fixture.directory, { recursive: true, force: true }),
    () => fixture.store.close(),
    async () => { server.closeStreams(); await close(server); },
  ];
  let failure;
  try {
    const origin = `http://127.0.0.1:${await start(server)}`;
    const connection = { origin, roomId, memberId: "producer", token: fixture.keys.producer };
    const marker = randomUUID();
    const body = `Check this read-only fixture ${marker}.`;
    let requestMessageId = marker;
    let opening;
    if (!candidate) opening = fixture.store.command(fixture.keys.owner, roomId, {
      id: randomUUID(), type: "message.posted",
      data: { messageId: requestMessageId, toMemberId: connection.memberId, requestKind: "reply", body },
    }).event;
    const browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"],
      ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    let row;
    if (candidate) {
      await signInFixtureInPlace(page, fixture.store, fixture.keys.owner, roomId);
      const preview = await page.goto(`${origin}/request-preview/?room=${roomId}`);
      assert.equal(preview.status(), 200);
      assert.match(preview.headers()["content-security-policy"], /default-src 'none'; script-src 'self'/);
      await page.getByRole("button", { name: "Choose an agent", exact: true }).click();
      await page.getByRole("button", { name: "Test producer", exact: true }).click();
      await page.getByRole("textbox", { name: "Message to Test producer", exact: true }).fill(body);
      const sent = page.waitForResponse(response => response.url() === `${origin}/api/rooms/${roomId}/commands` &&
        response.request().postDataJSON()?.data?.requestKind === "reply");
      await page.getByRole("button", { name: "Send to Test producer", exact: true }).click();
      const response = await sent;
      assert.equal(response.status(), 201);
      opening = (await response.json()).event;
      requestMessageId = opening.data.messageId;
      assert.equal(opening.data.toMemberId, connection.memberId);
      assert.equal(opening.data.body, body);
      row = page.getByRole("article", { name: "Reply request" });
    } else {
      await signInFixture(page, fixture.keys.owner);
      row = await revealRecord(page, requestMessageId);
    }
    function status(label) {
      return row.getByRole("status").filter({ hasText: candidate ? label + " · Test producer" : label });
    }
    await status("Reply requested").waitFor();
    const stopButton = row.getByRole("button", { name: "Stop agent", exact: true });
    assert.equal(await stopButton.count(), 0, "an unclaimed request has no native stop control");

    const root = realpathSync(fixture.directory);
    const cwd = join(root, "checkout"), codexHome = join(root, "codex-home"), journalPath = join(root, "native.sqlite");
    mkdirSync(cwd, { mode: 0o700 });
    mkdirSync(codexHome, { mode: 0o700 });
    const db = openRequestJournal(journalPath);
    cleanup.push(() => db.close());
    const offline = await heldModel(marker);
    cleanup.push(offline.close);
    const sandbox = `(version 1) (allow default) (deny network*) (allow network-outbound (remote ip "localhost:${offline.port}"))`;
    const provider = `{name="Room offline interrupt",base_url="http://127.0.0.1:${offline.port}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
    const flags = ["-c", 'model_provider="room_fixture"', "-c", `model_providers.room_fixture=${provider}`, "-c", 'web_search="disabled"'];
    const command = join(root, "sandboxed-codex");
    writeFileSync(command, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p ${shell(sandbox)} ${shell(executable)} "$@" ${flags.map(shell).join(" ")}\n`,
      { flag: "wx", mode: 0o700 });
    const raw = openCodexStdio({ command, cwd, codexHome, policy, model, turnTimeoutMs: 20000 });
    let run;
    const allowNativeInterrupt = Promise.withResolvers();
    cleanup.push(async () => {
      allowNativeInterrupt.resolve();
      try { await raw.close(); } finally { await run?.catch(() => {}); }
    });
    const admitted = Promise.withResolvers(), nativeTerminal = Promise.withResolvers();
    const acknowledgedInterrupt = Promise.withResolvers();
    const calls = [], interrupts = [];
    let discarded = 0;
    const matchesStop = event => event.method === "turn/completed" && interrupts.some(target =>
      target.threadId === event.params?.threadId && target.turnId === event.params.turn?.id);
    const rpc = { ...raw, async request(method, params) {
      calls.push(method);
      if (method !== "turn/interrupt") return raw.request(method, params);
      interrupts.push(params);
      // The real host may poll as soon as the UI submits. Hold the native RPC
      // until the browser can show the service's pending stop state.
      await allowNativeInterrupt.promise;
      const result = await raw.request(method, params);
      acknowledgedInterrupt.resolve();
      return result;
    }, subscribe(listener) {
      return raw.subscribe(event => {
        if (hideTerminal && matchesStop(event)) { discarded++; return; }
        listener(event);
      });
    } };
    raw.subscribe(event => { if (matchesStop(event)) nativeTerminal.resolve(event.params); });
    const createHost = journal => roomCodexHost({ connection, db: journal, rpc, cwd, policy, timeoutMs: 40000,
      emit: event => { if (event.type === "runtime_turn_received") admitted.resolve(event); } });
    const host = createHost(db);
    let binding;
    const execute = Object.assign((args, scope) => {
      binding = scope.binding;
      return host(args, scope);
    }, host);
    const input = { connection, db, requestMessageId, execute };
    run = runRequestOnce(input).then(result => ({ result }), error => ({ error }));
    const receipt = await bounded(admitted.promise, "native turn admission");
    assert.equal(receipt.triggeringEventId, opening.id);
    assert.equal(receipt.requestMessageId, requestMessageId);
    assert.equal(receipt.memberId, connection.memberId);
    assert.equal(receipt.attemptId, binding.attemptId);
    await bounded(offline.connected, "held native model stream");
    await status("Agent started").waitFor({ timeout: 15000 });
    const current = () => fixture.store.room(roomId).state.replyRequests[requestMessageId];
    assert.equal(current().status, "open");
    const stopResponse = page.waitForResponse(response => {
      const request = response.request();
      return response.url() === `${origin}/api/rooms/${roomId}/request-runs` && request.method() === "POST" &&
        request.postDataJSON()?.action === "stop";
    });
    await stopButton.click();
    const response = await stopResponse;
    assert.equal(response.status(), 200);
    const stopReceipt = await response.json();
    assert.equal(stopReceipt.requestMessageId, requestMessageId);
    assert.equal(stopReceipt.viewerId, current().requesterId);
    assert.equal(stopReceipt.control?.state, "requested");
    await status("Stop requested").waitFor({ timeout: 15000 });
    allowNativeInterrupt.resolve();
    await bounded(acknowledgedInterrupt.promise, "real native interrupt acknowledgment");
    const terminal = await bounded(nativeTerminal.promise, "real native interrupt terminal");
    assert.deepEqual(interrupts, [{ threadId: receipt.threadId, turnId: receipt.turnId }]);
    assert.equal(terminal.turn.status, "interrupted");
    assert.equal(discarded, hideTerminal ? 1 : 0);
    await bounded(offline.disconnected, "native cancellation of the model stream");
    await raw.close();
    const stopStatus = hideTerminal ? "Stop unconfirmed" : "Agent turn interrupted";
    await status(stopStatus).waitFor({ timeout: 45000 });
    const { error } = await bounded(run, "formal host settlement after stop", 45000);
    assert.match(error?.message ?? "", hideTerminal ? /Runtime outcome uncertain/ : /Runtime turn interrupted/);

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
    assert.deepEqual(storedRun.control, { id: stopReceipt.control.id,
      state: hideTerminal ? "unconfirmed" : "interrupted" });
    assert.equal(await stopButton.count(), 0);
    assert.equal(current().status, "open");
    assert.ok(!current().responseMessageId);
    assert.equal(fresh.prepare("SELECT response FROM request_runs WHERE attempt_id=?").get(receipt.attemptId).response, null);
    assert.equal(offline.calls(), 1);
    assert.equal(calls.filter(method => method === "turn/start").length, 1);
    assert.deepEqual(interrupts, [{ threadId: receipt.threadId, turnId: receipt.turnId }]);
    return { requestMessageId, openingEventId: opening.id, attemptId: receipt.attemptId,
      threadId: receipt.threadId, turnId: receipt.turnId, interruptAcknowledged: true,
      authenticatedBrowserStop: true, surface: candidate ? "chat-task-card" : "conversation", browserSentRequest: candidate,
      browserObservedPendingStop: true, browserStopStatus: stopStatus,
      nativeTerminal: terminal.turn.status, terminalDeliveredToAdapter: !hideTerminal,
      durableRuntimeState: before.state, freshReconciliation: hideTerminal ? "unconfirmed" : "interrupted",
      roomRequest: current().status, storedRun: storedRun.state, storedStop: storedRun.control.state, modelCalls: offline.calls(),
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

if (process.platform !== "darwin" || (!candidate && process.argv.length !== 3) || process.argv.length > 4 || !isAbsolute(process.argv[2] ?? ""))
  throw new Error("Pass the absolute path to the local macOS Codex executable, with optional --chat-candidate.");
const executable = realpathSync(process.argv[2]);
const evidence = [];
for (const hideTerminal of [false, true]) evidence.push(await qualify(executable, hideTerminal));
console.log(JSON.stringify({ evidence, source: "Real native Codex on a held synthetic loopback stream." }, null, 2));
