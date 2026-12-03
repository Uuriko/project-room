// Disposable macOS qualification for two directed requests. The native
// executable sees a fresh profile and can reach only its own offline model.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { chromium } from "playwright";
import { roomCodexHost } from "../client/codex-runtime.mjs";
import { openCodexStdio } from "../client/codex-stdio.mjs";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { RoomAgentClient } from "../client/room-agent.mjs";
import { createRoomServer } from "../server/http.mjs";
import { createAcceptanceFixture } from "./acceptance-fixture.mjs";
import { signInFixture } from "./auth-signin.mjs";
import { revealRecord } from "./reveal-record.mjs";
import { clickChrome, openComposerOptions } from "./room-chrome.mjs";

const modelName = "room-offline-dispatch";
const roomId = "commons";
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
function listen(server) {
  server.listen(0, "127.0.0.1");
  return once(server, "listening");
}
function close(server) {
  server.closeAllConnections();
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function startModel(marker, inspectInput) {
  let calls = 0;
  const answer = `Offline native answer for ${marker}.`;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, "/v1/responses");
      assert.equal(request.method, "POST");
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers["x-api-key"], undefined);
      const codec = request.headers["content-encoding"];
      assert.ok([undefined, "identity", "gzip", "zstd"].includes(codec));
      const source = codec === "gzip" ? request.pipe(createGunzip())
        : codec === "zstd" ? request.pipe(createZstdDecompress()) : request;
      let bytes = 0;
      const chunks = [];
      for await (const chunk of source) {
        bytes += chunk.length;
        assert.ok(bytes <= 262144, "bounded fixture input");
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model, modelName);
      assert.equal(body.stream, true);
      assert.ok(JSON.stringify(body.input).includes(marker), "native model received exact request text");
      inspectInput?.(body.input);
      assert.equal(++calls, 1, "one provider call per routed turn");
      const id = `offline-${marker}`;
      const frames = [
        { type: "response.created", response: { id } },
        { type: "response.output_item.done", item: { type: "message", role: "assistant", id: `${id}-answer`,
          phase: "final_answer", content: [{ type: "output_text", text: answer }] } },
        { type: "response.completed", response: { id, usage: { input_tokens: 0, input_tokens_details: null,
          output_tokens: 0, output_tokens_details: null, total_tokens: 0 } } },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(frames.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    } catch {
      response.writeHead(422, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Offline request failed fixture scope checks" } }));
    }
  });
  await listen(server);
  return { port: server.address().port, answer, calls: () => calls, close: () => close(server) };
}

// A secondary factory may supply its own execute and observation methods.
// It receives fixture paths and callbacks, without the Room connection.
export async function createRestrictedCodexAdapter({ directory, executable, marker, beforeTurn, beforeAdmission, launch, inspectInput }) {
  assert.equal(process.platform, "darwin", "this runner needs the macOS loopback-only Seatbelt profile");
  const cwd = join(directory, "checkout"), codexHome = join(directory, "codex-home");
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(codexHome, { mode: 0o700 });
  const offline = await startModel(marker, inspectInput);
  const port = offline.port;
  const profile = `(version 1) (allow default) (deny network*) (allow network-outbound (remote ip "localhost:${port}"))`;
  const provider = `{name="Room offline qualification",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
  const extra = ["-c", 'model_provider="room_fixture"', "-c", `model_providers.room_fixture=${provider}`,
    "-c", 'web_search="disabled"'];
  const command = join(directory, "sandboxed-codex");
  writeFileSync(command, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p ${shell(profile)} ${shell(executable)} "$@" ${extra.map(shell).join(" ")}\n`,
    { flag: "wx", mode: 0o700 });
  const policy = { approvalPolicy: "never", sandbox: "read-only" };
  const native = [];
  let raw;
  try {
    raw = openCodexStdio({ command, cwd, codexHome, policy, model: modelName, turnTimeoutMs: 20000 });
    const rpc = { ...raw, async request(method, params) {
      if (method === "turn/start") await beforeTurn();
      const response = await raw.request(method, params);
      if (method === "thread/start") await beforeAdmission?.(response.thread?.id);
      return response;
    } };
    raw.subscribe(event => {
      if (event.method === "turn/completed" || event.method === "item/completed" && event.params?.item?.type === "agentMessage") native.push(event);
    });
    return {
      execute: launch({ rpc, cwd, policy }),
      modelCalls: offline.calls,
      observe({ threadId, turnId }) {
        const matched = native.filter(event => event.params.threadId === threadId
          && (event.params.turnId ?? event.params.turn?.id) === turnId);
        return { output: matched.find(event => event.method === "item/completed")?.params.item.text,
          completed: matched.some(event => event.method === "turn/completed" && event.params.turn.status === "completed"),
          calls: offline.calls() };
      },
      close: async () => { try { await raw.close(); } finally { await offline.close(); } },
    };
  } catch (error) {
    try { await raw?.close(); } finally { await offline.close(); }
    throw error;
  }
}

async function register(page, displayName) {
  await clickChrome(page, "#connect-agent-button");
  await page.locator("#agent-connect-dialog").waitFor();
  await page.locator("#agent-connect-name").fill(displayName);
  const posted = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/agent-connections"));
  await page.locator("#agent-create").click();
  assert.equal((await posted).status(), 201);
  await page.locator("#agent-private-details > summary").click();
  await page.waitForFunction(() => globalThis.document.querySelector("#agent-private-config").value.length > 0);
  const connection = JSON.parse(await page.locator("#agent-private-config").inputValue());
  await page.locator("#agent-connect-done").click();
  // Drop setup reference from the UI before entering the formal composer.
  if (await page.locator("#agent-connect-dialog").isVisible()) await page.keyboard.press("Escape");
  return connection;
}

async function sendFormal(page, memberId, marker) {
  await openComposerOptions(page);
  await page.locator("#request-reply").click();
  await page.locator("#message-to-select").selectOption(memberId);
  await page.locator("#message-input").fill(`Return an answer for test marker ${marker}.`);
  const posted = page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname.endsWith("/commands")
    && response.request().postDataJSON()?.data?.requestKind === "reply");
  await page.locator("#message-input").press("Enter");
  const response = await posted;
  assert.equal(response.status(), 201);
  const { event } = await response.json();
  assert.equal(event.actorId, "owner");
  assert.equal(event.data.toMemberId, memberId);
  await page.locator("#request-mode-bar").waitFor({ state: "hidden" });
  return { requestMessageId: event.data.messageId, openingEventId: event.id };
}

async function closeFormal(page, requestMessageId) {
  const row = await revealRecord(page, requestMessageId);
  await row.locator('[data-message-action="request-cancelled"]').click();
  const input = page.locator("#message-input");
  await input.fill("Close this request before the host starts the turn.");
  const posted = page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname.endsWith("/commands")
    && response.request().postDataJSON()?.type === "reply_request.cancelled");
  await input.press("Enter");
  const response = await posted;
  assert.equal(response.status(), 201);
  const { event } = await response.json();
  assert.equal(event.actorId, "owner");
  assert.equal(event.data.requestMessageId, requestMessageId);
  await row.getByText("Request closed", { exact: true }).waitFor();
  await page.locator("#request-mode-bar").waitFor({ state: "hidden" });
}

export async function qualify(executable, secondary = createRestrictedCodexAdapter, { closeBeforeAdmission = false } = {}) {
  assert.ok(isAbsolute(executable), "local Codex path must be absolute");
  executable = realpathSync(executable);
  const f = createAcceptanceFixture({ dmConsent: true });
  const server = createRoomServer({ store: f.store, streamInterval: 60 });
  const cleanup = [
    () => rmSync(f.directory, { recursive: true, force: true }),
    () => f.store.close(),
    async () => { server.closeStreams(); if (server.listening) await close(server); },
  ];
  let failed;
  try {
    await listen(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"],
      ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
    cleanup.push(() => browser.close());
    const owner = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    owner.setDefaultTimeout(8000);
    await owner.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await owner.goto(origin);
    await signInFixture(owner, f.keys.owner);
    const seats = [];
    const sameTextMarker = closeBeforeAdmission ? randomUUID() : undefined;
    for (const displayName of ["Codex proof", "Secondary proof"]) {
      const connection = await register(owner, displayName);
      assert.equal(connection.origin, origin);
      assert.equal(connection.roomId, roomId);
      assert.equal(f.store.authenticate(connection.token, roomId).member.id, connection.memberId);
      // The runner's reply and reservation require the recipient→owner consent.
      f.store.dmConsents.request(roomId, connection.memberId, "owner", "disposable qualification");
      f.store.dmConsents.decide(roomId, "owner", connection.memberId, "approve");
      const marker = sameTextMarker ?? randomUUID();
      const deferred = closeBeforeAdmission && seats.length > 0;
      seats.push({ connection, marker, ...(deferred ? {} : await sendFormal(owner, connection.memberId, marker)) });
    }
    assert.notEqual(seats[0].connection.memberId, seats[1].connection.memberId);
    const evidence = [];
    for (const [index, seat] of seats.entries()) {
      const closing = closeBeforeAdmission && index === 0;
      if (closeBeforeAdmission && index === 1) {
        const prior = f.store.room(roomId).state;
        assert.equal(prior.replyRequests[evidence[0].requestMessageId].status, "cancelled");
        assert.equal(Object.values(prior.replyRequests).filter(request => request.recipientId === seat.connection.memberId).length, 0);
        // Leave the original private conversation open while choosing B.
        assert.equal(await owner.locator('#direct-message-list [aria-current="page"]').getAttribute("data-direct-member"),
          evidence[0].memberId);
        Object.assign(seat, await sendFormal(owner, seat.connection.memberId, seat.marker));
        const messages = f.store.room(roomId).state.messages;
        const replacement = messages.find(message => message.id === seat.requestMessageId);
        assert.equal(replacement.body, messages.find(message => message.id === evidence[0].requestMessageId).body);
        assert.ok(!replacement.replyToId, "new request must not reference A's private thread");
      }
      const { connection, marker, requestMessageId, openingEventId } = seat;
      const directory = join(realpathSync(f.directory), `native-${index}`);
      mkdirSync(directory, { mode: 0o700 });
      const db = openRequestJournal(join(directory, "requests.sqlite"));
      cleanup.push(() => db.close());
      const lifecycle = [];
      const onAdmission = receipt => lifecycle.push(receipt);
      const launch = ({ rpc, cwd, policy }) => roomCodexHost({ connection, db, rpc, cwd, policy, timeoutMs: 20000,
        emit: event => { if (event.type === "runtime_turn_received") onAdmission(event); } });
      const neverExecute = () => assert.fail("refused run reached a provider");
      const otherSeat = seats[1 - index].connection;
      await assert.rejects(runRequestOnce({ connection: otherSeat, db, requestMessageId, execute: neverExecute }),
        { status: 404, code: "reply_request_not_found" });
      let checkedBeforeTurn = false;
      const requirePickup = async () => {
        const incoming = f.store.requestRuns.list(f.keys.owner, roomId).runs[requestMessageId];
        assert.equal(incoming.state, "working", "actual Room reservation exists before native turn");
        assert.equal(incoming.firstActivityAt, undefined, "reservation does not prove native activity");
        assert.equal(f.store.room(roomId).state.replyRequests[requestMessageId].status, "open");
        await revealRecord(owner, requestMessageId);
        await owner.waitForFunction(id => globalThis.document.querySelector(`[data-request-run="${id}"]`)?.textContent
          === "Host picked up request", requestMessageId, { timeout: 15000 });
        assert.deepEqual(lifecycle, [], "reservation and heartbeat cannot prove native admission");
        const competing = openRequestJournal(join(directory, "competing.sqlite"));
        try {
          await assert.rejects(runRequestOnce({ connection, db: competing, requestMessageId, execute: neverExecute }),
            { status: 409, code: "request_run_owned" });
        } finally { competing.close(); }
      };
      const beforeTurn = async () => {
        assert.equal(checkedBeforeTurn, false);
        checkedBeforeTurn = true;
        if (!closing) await requirePickup();
      };
      let closedThreadId;
      const beforeAdmission = closing ? async threadId => {
        assert.ok(threadId, "real native thread initialized before closing");
        await requirePickup();
        await closeFormal(owner, requestMessageId);
        closedThreadId = threadId;
      } : undefined;
      const adapter = await (index === 0 ? createRestrictedCodexAdapter : secondary)({
        directory, executable, marker, beforeTurn, beforeAdmission, onAdmission, launch,
      });
      cleanup.push(() => adapter.close());
      if (closing) {
        await assert.rejects(runRequestOnce({ connection, db, requestMessageId, execute: adapter.execute }),
          { status: 409, code: "request_run_changed" });
        assert.ok(closedThreadId, "the owner closed after pickup and native thread initialization");
        assert.equal(checkedBeforeTurn, false, "the final Room check refused before turn/start");
        assert.deepEqual(lifecycle, [], "no native turn admitted for the closed request");
        assert.equal(adapter.modelCalls(), 0);
        const closed = f.store.room(roomId).state.replyRequests[requestMessageId];
        assert.equal(closed.status, "cancelled");
        assert.equal(closed.recipientId, connection.memberId);
        assert.ok(!closed.responseMessageId);
        const prior = db.prepare("SELECT attempt_id, response FROM request_runs").get();
        assert.ok(prior.attempt_id);
        assert.equal(prior.response, null);
        evidence.push({ memberId: connection.memberId, requestMessageId, openingEventId,
          attemptId: prior.attempt_id, threadId: closedThreadId, browserPickupBeforeClose: true,
          finalRoomCheckRefused: true, nativeAdmissions: 0, modelCalls: 0, status: "cancelled" });
        continue;
      }
      let activityBinding;
      const execute = async (input, options) => {
        let activityReport, reportedActivity = 0;
        const result = await adapter.execute(input, { ...options, reportActivity() {
          reportedActivity += 1;
          activityReport = options.reportActivity();
          return activityReport;
        } });
        assert.equal(reportedActivity, 1, "exact native output reports activity once");
        await activityReport;
        // Hold delivery until the browser sees the host's evidence on the open request.
        const run = f.store.requestRuns.list(f.keys.owner, roomId).runs[requestMessageId];
        assert.equal(run.state, "working");
        assert.ok(Number.isSafeInteger(run.firstActivityAt), "service recorded the native output observation");
        const row = await revealRecord(owner, requestMessageId);
        await row.getByText("Agent started", { exact: true }).waitFor({ timeout: 15000 });
        assert.equal(f.store.room(roomId).state.replyRequests[requestMessageId].status, "open");
        activityBinding = options.binding;
        return result;
      };
      const input = { connection, db, requestMessageId, execute };
      const result = await runRequestOnce(input);
      assert.equal(result.hostExecuted, true);
      assert.equal(result.runReported, true);
      const client = new RoomAgentClient(connection);
      const canonical = await client.replyContext(requestMessageId);
      const { attempt_id: attemptId } = db.prepare("SELECT attempt_id FROM request_runs").get();
      assert.equal(canonical.request.openingEventId, openingEventId);
      assert.equal(canonical.request.status, "answered");
      assert.equal(checkedBeforeTurn, true);
      assert.equal(lifecycle.length, 1);
      const admitted = lifecycle[0];
      assert.equal(admitted.triggeringEventId, openingEventId);
      assert.equal(admitted.requestMessageId, requestMessageId);
      assert.equal(admitted.attemptId, attemptId);
      assert.equal(admitted.memberId, connection.memberId);
      const observed = adapter.observe(admitted);
      assert.equal(observed.completed, true);
      assert.ok(observed.output.includes(marker), "match the exact request's native answer");
      const answer = f.store.room(roomId).state.messages.find(message => message.id === canonical.request.responseMessageId);
      assert.equal(answer.authorId, connection.memberId);
      assert.equal(answer.body, observed.output);
      if (closeBeforeAdmission) {
        const state = f.store.room(roomId).state;
        const original = state.replyRequests[evidence[0].requestMessageId];
        assert.notEqual(original.id, canonical.request.id);
        assert.notEqual(original.openingEventId, openingEventId);
        assert.equal(original.status, "cancelled");
        assert.ok(!original.responseMessageId);
        assert.equal(state.messages.filter(message => message.authorId === connection.memberId && message.body === observed.output).length, 1);
      }
      const row = await revealRecord(owner, requestMessageId);
      await row.getByText("Answered", { exact: true }).waitFor();
      assert.equal((await runRequestOnce(input)).hostExecuted, false);
      assert.equal(adapter.observe(admitted).calls, 1);
      const settledRun = () => f.store.requestRuns.list(f.keys.owner, roomId).runs[requestMessageId];
      const settled = settledRun();
      assert.equal(settled.state, "delivered");
      await assert.rejects(client.requestRuns({ requestMessageId, attemptId, action: "activity",
        expectedRequestRevision: activityBinding.expectedRequestRevision, contextEventId: activityBinding.contextEventId }),
        { status: 409, code: "request_run_changed" });
      assert.deepEqual(settledRun(), settled, "late activity cannot rewrite the terminal attempt");
      evidence.push({ memberId: connection.memberId, requestMessageId, openingEventId, attemptId,
        threadId: admitted.threadId, turnId: admitted.turnId, nativeOutputObserved: true,
        answerMessageId: answer.id, storedRun: "delivered", duplicateExecution: false,
        browserPickupBeforeNativeAdmission: true, browserActivityBeforeReply: true, lateActivityRefused: true,
        wrongSeatRefused: true, competingReservationRefused: true });
    }
    assert.notEqual(evidence[0].threadId, evidence[1].threadId);
    return { evidence, ...(closeBeforeAdmission ? { manualNewRequest: true } : {}),
      source: "Native executable with loopback synthetic responses. No hosted inference or distinct provider asserted." };
  } catch (error) {
    failed = error;
    throw error;
  } finally {
    const errors = [];
    for (const stop of cleanup.reverse()) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(failed ? [failed, ...errors] : errors, "Fixture cleanup failed");
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const closeBeforeAdmission = process.argv[3] === "--close-before-admission";
  if (process.argv.length !== (closeBeforeAdmission ? 4 : 3))
    throw new Error("Pass the absolute path to the local Codex executable, optionally with --close-before-admission");
  console.log(JSON.stringify(await qualify(process.argv[2], undefined, { closeBeforeAdmission }), null, 2));
}
