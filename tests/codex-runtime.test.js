import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createCodexRuntimeHost, roomCodexHost } from "../client/codex-runtime.mjs";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { createAcceptanceFixture } from "../scripts/acceptance-fixture.mjs";
import { createRoomServer } from "../server/http.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const binding = { origin: "http://room", roomId: "commons", memberId: "producer", requestMessageId: "question",
  requestId: "host-question", attemptId: "attempt-one", roomCreatedEventId: "room-created", openingEventId: "question-opened" };
const input = { requestId: binding.requestId, request: { id: "question" }, messages: [], preparation: {} };
const turn = (status = "inProgress") => ({ id: "turn-one", status, items: status === "completed" ? [{ type: "agentMessage", id: "answer-one", text: "Reviewed result" }] : [] });
function transport({ complete = true, loseSteer = false, loseStart = false, early = false, startGate, interruptGate } = {}) {
  const calls = [], listeners = new Set(); let state = "inProgress";
  const event = (method, params) => listeners.forEach(fn => fn({ method, params }));
  const finish = () => { state = "completed"; event("turn/completed", { threadId: "thread-one", turn: turn(state) }); };
  return { calls, finish, event, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    notify(method, params) { assert.equal(method, "initialized"); assert.deepEqual(params, {}); },
    async request(method, params) {
      calls.push({ method, params });
      switch (method) {
        case "initialize": assert.deepEqual(Object.keys(params), ["clientInfo"]); return {};
        case "thread/start": assert.deepEqual(Object.keys(params).sort(), ["approvalPolicy", "cwd", "sandbox"]); return { thread: { id: "thread-one" } };
        case "turn/start":
          assert.deepEqual(Object.keys(params).sort(), ["input", "threadId"]);
          assert.equal(params.threadId, "thread-one");
          assert.deepEqual(Object.keys(params.input[0]).sort(), ["text", "text_elements", "type"]);
          if (startGate) await startGate;
          if (loseStart) {
            finish(); // A notification alone cannot attribute this attempt.
            throw new Error("Disconnected before turn start was confirmed");
          }
          if (complete) { if (early) finish(); else setTimeout(finish, 5); }
          return { turn: turn() };
        case "turn/steer":
          assert.deepEqual(Object.keys(params).sort(), ["clientUserMessageId", "expectedTurnId", "input", "threadId"]);
          assert.equal(params.expectedTurnId, "turn-one");
          if (loseSteer) throw new Error("Disconnected after accepting input");
          return { turnId: "turn-one" };
        case "turn/interrupt":
          assert.deepEqual(params, { threadId: "thread-one", turnId: "turn-one" });
          if (interruptGate) await interruptGate();
          return {};
        case "thread/read":
          assert.deepEqual(params, { threadId: "thread-one", includeTurns: true });
          return { thread: { id: "thread-one", turns: [turn(state)] } };
        default: throw new Error(`Unexpected method ${method}`);
      }
    } };
}
const waitUntil = async predicate => { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 2)); } throw new Error("Condition not reached"); };
function setup(t, { requestControl, sandbox = "read-only", timeoutMs = 1000, ...options } = {}) {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  const rpc = transport(options), events = [], authorized = [];
  const host = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: "/tmp/project", policy: { approvalPolicy: "never", sandbox }, timeoutMs,
    requestControl, authorize: async (b, action) => authorized.push(action), emit: event => events.push(event) });
  return { db, rpc, host, events, authorized };
}
test("exact thread/turn events complete despite notification preceding start response", async t => {
  const { host, rpc, db, events } = setup(t, { early: true });
  assert.deepEqual(await host(input, { binding }), { body: "Reviewed result" });
  await assert.rejects(host(input, { binding }), /already exists/);
  assert.deepEqual(await host.reconcile(binding), { status: "completed", body: "Reviewed result" });
  assert.equal(rpc.calls.filter(x => x.method === "turn/start").length, 1);
  const receipt = await host.turnReceipt(binding);
  assert.deepEqual(receipt, { status: "received", roomId: binding.roomId, memberId: binding.memberId,
    requestMessageId: binding.requestMessageId, triggeringEventId: binding.openingEventId, attemptId: binding.attemptId,
    threadId: "thread-one", turnId: "turn-one", sessionMode: "fresh", receivedAt: receipt.receivedAt,
    source: "codex_turn_start_response" });
  assert.ok(Number.isFinite(Date.parse(receipt.receivedAt)));
  assert.deepEqual(events, [{ type: "runtime_turn_received", ...receipt }]);
  assert.deepEqual(await host.turnReceipt({ ...binding, openingEventId: "another-opening" }), { status: "unavailable" });
  const reopened = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: "/tmp/project",
    policy: { approvalPolicy: "never", sandbox: "read-only" }, authorize: async () => {} });
  assert.deepEqual(await reopened.turnReceipt(binding), receipt);
});
test("lost start response leaves exact receipt unknown even with an early completion", async t => {
  const { host, rpc, events } = setup(t, { loseStart: true });
  await assert.rejects(host(input, { binding }), /Disconnected before turn start/);
  assert.deepEqual(await host.turnReceipt(binding), { status: "unavailable" });
  assert.deepEqual(events, []);
  await assert.rejects(host(input, { binding }), /already exists/);
  assert.equal(rpc.calls.filter(call => call.method === "turn/start").length, 1);
});

test("only nonempty assistant output from the exact active turn reports provider activity", async t => {
  const { host, rpc, events } = setup(t, { complete: false });
  let activity = 0;
  const executing = host(input, { binding, reportActivity: async () => { activity++; } });
  await waitUntil(() => events.some(event => event.type === "runtime_turn_received"));
  assert.equal(activity, 0, "turn admission does not report activity");

  const frame = { threadId: "thread-one", turnId: "turn-one", itemId: "answer", delta: "Observed output" };
  rpc.event("item/started", { ...frame, item: { type: "agentMessage", id: "answer", text: "A started item" } });
  rpc.event("item/agentMessage/delta", { ...frame, threadId: "foreign-thread" });
  rpc.event("item/agentMessage/delta", { ...frame, turnId: "foreign-turn" });
  rpc.event("item/agentMessage/delta", { ...frame, itemId: "" });
  rpc.event("item/agentMessage/delta", { ...frame, delta: "  " });
  assert.equal(activity, 0);

  rpc.event("item/agentMessage/delta", frame);
  rpc.event("item/agentMessage/delta", frame);
  rpc.event("item/completed", { ...frame, item: { type: "agentMessage", id: "answer", text: "Completed answer" } });
  rpc.finish();
  rpc.event("item/agentMessage/delta", frame);
  await executing;
  assert.equal(activity, 1);
});

test("completed assistant item reports provider activity when no deltas arrived", async t => {
  const { host, rpc, events } = setup(t, { complete: false });
  let activity = 0;
  const executing = host(input, { binding, reportActivity: async () => { activity++; } });
  await waitUntil(() => events.some(event => event.type === "runtime_turn_received"));
  const exact = { threadId: "thread-one", turnId: "turn-one" };
  rpc.event("item/completed", { ...exact, item: { type: "commandExecution", id: "command", text: "No assistant output" } });
  assert.equal(activity, 0);
  rpc.event("item/completed", { ...exact, item: { type: "agentMessage", id: "answer", text: "Complete assistant output" } });
  assert.equal(activity, 1);
  rpc.finish();
  await executing;
});

test("runtime records the exact input digest and brief version before execution without retaining prompt text", async t => {
  const { host, rpc, db } = setup(t);
  const workBrief = { version: 'a'.repeat(64) };
  await host({ ...input, preparation: { workBrief, note: 'Private context marker' } }, { binding });
  const prompt = rpc.calls.find(call => call.method === 'turn/start').params.input[0].text;
  const observation = await host.contextObservation(binding);
  assert.equal(observation.inputDigest, createHash('sha256').update(prompt).digest('hex'));
  assert.equal(observation.inputBytes, Buffer.byteLength(prompt));
  assert.equal(observation.workBriefVersion, workBrief.version);
  assert.equal(observation.authorityGranted, false);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM codex_runtime_contexts').all()).includes('Private context marker'), false);
  const reopened = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: '/tmp/project',
    policy: { approvalPolicy: 'never', sandbox: 'read-only' }, authorize: async () => {} });
  assert.deepEqual(await reopened.contextObservation(binding), observation);
  await assert.rejects(reopened({ ...input, preparation: {} }, { binding }), /already exists/);
  assert.equal(rpc.calls.filter(call => call.method === 'turn/start').length, 1);
});
test("lost steering response is uncertain and never automatically sent twice", async t => {
  const { host, rpc, events } = setup(t, { complete: false, loseSteer: true });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  rpc.event("item/agentMessage/delta", { threadId: "foreign-thread", turnId: "turn-one", delta: "secret" });
  rpc.event("item/agentMessage/delta", { threadId: "thread-one", turnId: "foreign-turn", delta: "secret" });
  rpc.event("item/agentMessage/delta", { threadId: "thread-one", turnId: "turn-one", itemId: "answer", delta: "Hi" });
  await assert.rejects(host.steer(binding, "contribution", "Keep it simple"), /Disconnected/);
  assert.deepEqual(await host.steer(binding, "contribution", "Keep it simple"), { status: "uncertain" });
  await assert.rejects(host.steer(binding, "contribution", "Different"), /reused/);
  assert.equal(rpc.calls.filter(x => x.method === "turn/steer").length, 1);
  assert.deepEqual(events.filter(event => event.type === "answer_delta").map(event => event.delta), ["Hi"]);
  rpc.finish(); await executing;
});
test("interrupt acknowledgement remains stopping until terminal observation", async t => {
  const { host, rpc } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  assert.deepEqual(await host.interrupt(binding), { status: "stopping" });
  rpc.event("turn/completed", { threadId: "thread-one", turn: turn("interrupted") });
  await assert.rejects(executing, /interrupted/);
  await assert.rejects(host.steer(binding, "later", "No"), /not accepting/);
});
test("abort during turn start interrupts once the exact turn is confirmed", async t => {
  const start = Promise.withResolvers();
  const { host, rpc, db } = setup(t, { complete: false, startGate: start.promise });
  const controller = new AbortController();
  const executing = host({ ...input, signal: controller.signal }, { binding });
  const stopped = assert.rejects(executing, /cancellation requested/);
  try {
    await waitUntil(() => rpc.calls.some(call => call.method === "turn/start"));
    controller.abort();
    assert.equal(rpc.calls.filter(call => call.method === "turn/interrupt").length, 0);
    assert.deepEqual(await host.turnReceipt(binding), { status: "unavailable" });
  } finally {
    start.resolve();
  }
  await stopped;
  assert.deepEqual(rpc.calls.filter(call => call.method === "turn/interrupt"), [
    { method: "turn/interrupt", params: { threadId: "thread-one", turnId: "turn-one" } },
  ]);
  assert.equal(db.prepare("SELECT state FROM codex_runtime_attempts").get().state, "stopping");
  await assert.rejects(host(input, { binding }), /already exists/);
  assert.equal(rpc.calls.filter(call => call.method === "turn/start").length, 1);
});

test("abort and lost turn start leave an uncertain attempt without a guessed interrupt", async t => {
  const start = Promise.withResolvers();
  const { host, rpc } = setup(t, { complete: false, loseStart: true, startGate: start.promise });
  const controller = new AbortController();
  const executing = host({ ...input, signal: controller.signal }, { binding });
  const stopped = assert.rejects(executing, /Disconnected before turn start/);
  try {
    await waitUntil(() => rpc.calls.some(call => call.method === "turn/start"));
    controller.abort();
  } finally {
    start.resolve();
  }
  await stopped;
  assert.equal(rpc.calls.filter(call => call.method === "turn/interrupt").length, 0);
  assert.deepEqual(await host.turnReceipt(binding), { status: "unavailable" });
  await assert.rejects(host.reconcile(binding), /start is uncertain/);
  await assert.rejects(host(input, { binding }), /already exists/);
  assert.equal(rpc.calls.filter(call => call.method === "turn/start").length, 1);
});

test("read-only formal browser stop waits for the exact native interrupted turn", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const start = Promise.withResolvers(), actions = [];
  const requestControl = async (seenBinding, action) => {
    assert.equal(seenBinding, binding);
    actions.push(action);
    return { state: "working", stopRequested: action === "control" };
  };
  const { host, rpc, db } = setup(t, { complete: false, startGate: start.promise, requestControl });
  const executing = host(input, { binding });
  const stopped = assert.rejects(executing, /Runtime turn interrupted/);
  try {
    await waitUntil(() => rpc.calls.some(call => call.method === "turn/start"));
    t.mock.timers.tick(1000);
    assert.deepEqual(actions, [], "pending native response grants no stop capability");
  } finally { start.resolve(); }
  await waitUntil(() => actions.includes("interruptible"));
  t.mock.timers.tick(1000);
  await waitUntil(() => rpc.calls.some(call => call.method === "turn/interrupt"));
  assert.equal(db.prepare("SELECT state FROM codex_runtime_attempts").get().state, "stopping");
  rpc.event("turn/completed", { threadId: "thread-one", turn: { ...turn("interrupted"), id: "wrong-turn" } });
  t.mock.timers.tick(1000);
  assert.deepEqual(actions, ["interruptible", "control"], "ACK or another turn never reports interruption");
  assert.deepEqual(rpc.calls.filter(call => call.method === "turn/interrupt"), [
    { method: "turn/interrupt", params: { threadId: "thread-one", turnId: "turn-one" } },
  ]);
  rpc.event("turn/completed", { threadId: "thread-one", turn: turn("interrupted") });
  rpc.event("turn/completed", { threadId: "thread-one", turn: turn("interrupted") });
  rpc.event("turn/completed", { threadId: "thread-one", turn: turn("completed") });
  await stopped;
  assert.deepEqual(actions, ["interruptible", "control", "interrupted"]);
  assert.equal(db.prepare("SELECT state FROM codex_runtime_attempts").get().state, "interrupted");
  t.mock.timers.tick(3000);
  assert.equal(actions.length, 3, "polling is removed after the native terminal event");
});

test("teardown waits for an interruption report received during a pending interrupt RPC", async t => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const registered = Promise.withResolvers(), interruptSent = Promise.withResolvers();
  const interruptAcknowledgment = Promise.withResolvers(), teardown = Promise.withResolvers();
  const reportResponse = Promise.withResolvers(), actions = [];
  const requestControl = async (_binding, action, signal) => {
    actions.push(action);
    if (action === "interruptible") registered.resolve();
    if (action === "control") signal.addEventListener("abort", teardown.resolve, { once: true });
    if (action === "interrupted") await reportResponse.promise;
    return { state: "working", stopRequested: action === "control" };
  };
  const { host, rpc, db } = setup(t, { complete: false, requestControl, timeoutMs: 2500,
    interruptGate: () => { interruptSent.resolve(); return interruptAcknowledgment.promise; } });
  const executing = host(input, { binding });
  let settled = false;
  const failed = assert.rejects(executing.finally(() => { settled = true; }), /Runtime outcome uncertain/);
  try {
    await registered.promise;
    await Promise.resolve();
    t.mock.timers.tick(1000);
    await interruptSent.promise;
    t.mock.timers.tick(1500);
    await teardown.promise;

    rpc.event("turn/completed", { threadId: "thread-one", turn: turn("interrupted") });
    rpc.event("turn/completed", { threadId: "thread-one", turn: turn("completed") });
    assert.deepEqual(actions, ["interruptible", "control", "interrupted"]);
    interruptAcknowledgment.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, "a report initiated during teardown must settle before the executor returns");
  } finally {
    interruptAcknowledgment.resolve();
    reportResponse.resolve();
  }
  await failed;
  assert.equal(db.prepare("SELECT state FROM codex_runtime_attempts").get().state, "interrupted");
});

test("writable Codex attempts do not register browser stop", async t => {
  const { host } = setup(t, { sandbox: "workspace-write", requestControl: async () => assert.fail("Unexpected control request") });
  assert.deepEqual(await host(input, { binding }), { body: "Reviewed result" });
});

test("older Room services can refuse browser stop support without failing the turn", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  const { host, rpc } = setup(t, { complete: false, requestControl: async () => {
    calls++;
    throw Object.assign(new Error("Unknown request action"), { status: 422, code: "invalid_request_run" });
  } });
  const executing = host(input, { binding });
  await waitUntil(() => calls === 1);
  t.mock.timers.tick(3000);
  assert.equal(calls, 1);
  rpc.finish();
  assert.deepEqual(await executing, { body: "Reviewed result" });
});

test("foreign room identity fails before authorization or runtime access", async t => {
  const { host, rpc, authorized } = setup(t);
  await assert.rejects(host(input, { binding: { ...binding, roomId: "foreign" } }), /wrong Room/);
  assert.equal(rpc.calls.length, 0); assert.equal(authorized.length, 0);
});
test("uncertain thread start is journaled before side effects and never retried", async t => {
  const { db } = setup(t);
  let starts = 0;
  const rpc = transport();
  const request = rpc.request;
  rpc.request = (method, params) => { if (method === "thread/start") { starts++; throw new Error("lost"); } return request(method, params); };
  const host = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: "/tmp/project", policy: { approvalPolicy: "never", sandbox: "read-only" }, authorize: async () => {} });
  await assert.rejects(host(input, { binding }), /lost/);
  await assert.rejects(host(input, { binding }), /already exists/);
  await assert.rejects(host.reconcile(binding), /uncertain/);
  assert.equal(starts, 1);
});
test("authenticated Room runner uses the adapter, persists result and retries delivery without runtime execution", async t => {
  const f = createAcceptanceFixture(), server = createRoomServer({ store: f.store });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const db = openRequestJournal(join(f.directory, "runtime.sqlite"));
  t.after(async () => { db.close(); server.closeStreams(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); f.store.close(); rmSync(f.directory, { recursive: true, force: true }); });
  f.store.dmConsents.request("commons", "owner", "producer", "fixture");
  f.store.dmConsents.decide("commons", "producer", "owner", "approve");
  f.store.dmConsents.request("commons", "producer", "owner", "fixture");
  f.store.dmConsents.decide("commons", "owner", "producer", "approve");
  const requestMessageId = "question-runtime";
  f.store.command(f.keys.owner, "commons", { id: "ask-runtime", type: "message.posted", data: { messageId: requestMessageId,
    requestKind: "reply", toMemberId: "producer", body: "Review this plan", workItemId: "test-handoff" } });
  let stopRequested = false;
  const connection = { version: 1, origin: `http://127.0.0.1:${server.address().port}`, roomId: "commons", memberId: "producer", token: f.keys.producer,
    async fetchImpl(url, options) {
      const response = await fetch(url, options);
      if (stopRequested && response.ok && options.method === "POST" && new URL(url).pathname.endsWith("/request-runs")
        && JSON.parse(options.body).action === "working") {
        return new Response(JSON.stringify({ ...await response.json(), stopRequested: true }), { status: response.status });
      }
      return response;
    } };
  const admitted = Promise.withResolvers();
  const rpc = transport({ complete: false });
  const execute = roomCodexHost({ connection, db, rpc, cwd: f.directory, policy: { approvalPolicy: "never", sandbox: "read-only" },
    emit: event => { if (event.type === "runtime_turn_received") admitted.resolve(); } });
  const running = runRequestOnce({ connection, requestMessageId, db, execute });
  await Promise.race([admitted.promise, running]);
  const mapping = JSON.parse(db.prepare("SELECT binding FROM codex_runtime_attempts").get().binding);
  try {
    assert.deepEqual(await execute.steer(mapping, "first", "A permitted contribution"), { status: "received" });
    stopRequested = true;
    await assert.rejects(execute.steer(mapping, "blocked", "Input after the stop request"), { code: "request_stop_requested" });
    assert.equal(rpc.calls.filter(call => call.method === "turn/steer").length, 1);
  } finally { rpc.finish(); }
  const result = await running;
  assert.equal(result.status, "delivered"); assert.equal(result.hostExecuted, true);
  const saved = db.prepare("SELECT * FROM codex_runtime_attempts").get();
  assert.equal(mapping.attemptId, db.prepare("SELECT attempt_id FROM request_runs").get().attempt_id);
  assert.equal(mapping.memberId, "producer"); assert.equal(saved.turn_id, "turn-one");
  const prompt = JSON.parse(rpc.calls.find(call => call.method === "turn/start").params.input[0].text);
  assert.equal(prompt.context.preparation.workBrief.scope.workItemId, "test-handoff");
  assert.equal((await execute.contextObservation(mapping)).workBriefVersion, prompt.context.preparation.workBrief.version);
  assert.equal(JSON.stringify(rpc.calls).includes(f.keys.producer), false);
  const retry = await runRequestOnce({ connection, requestMessageId, db, execute });
  assert.equal(retry.hostExecuted, false);
  assert.equal(rpc.calls.filter(x => x.method === "turn/start").length, 1);
});
test("local revocation cancellation still interrupts the originally owned turn", async t => {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  const rpc = transport({ complete: false }); let revoked = false;
  const host = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: "/tmp/project", policy: { approvalPolicy: "never", sandbox: "read-only" }, authorize: async () => {
    if (revoked) throw new Error("Membership revoked");
  } });
  const controller = new AbortController();
  const executing = host({ ...input, signal: controller.signal }, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  revoked = true;
  await assert.rejects(host.steer(binding, "blocked", "Do more"), /revoked/);
  controller.abort();
  await assert.rejects(executing, /cancellation requested/);
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/interrupt"));
  assert.equal(db.prepare("SELECT state FROM codex_runtime_attempts").get().state, "stopping");
});
test("terminal notification can omit items: durable item completions supply the result", async t => {
  const { host, rpc, db } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  rpc.event("item/completed", { threadId: "thread-one", turnId: "turn-one", item: { id: "final", type: "agentMessage", text: "Durable answer" } });
  rpc.event("turn/completed", { threadId: "thread-one", turn: { id: "turn-one", status: "completed", items: [] } });
  assert.deepEqual(await executing, { body: "Durable answer" });
  assert.equal(db.prepare("SELECT result FROM codex_runtime_attempts").get().result, "Durable answer");
});
test("a new adapter reconciles the original timed-out turn without another execution", async t => {
  const { db, rpc } = setup(t, { complete: false });
  const options = { db, rpc, scope: binding, cwd: "/tmp/project", policy: { approvalPolicy: "never", sandbox: "read-only" }, authorize: async () => {}, timeoutMs: 10 };
  const original = createCodexRuntimeHost(options);
  await assert.rejects(original(input, { binding }), /uncertain/);
  rpc.finish();
  const resumed = createCodexRuntimeHost(options);
  assert.deepEqual(await resumed.reconcile(binding), { status: "completed", body: "Reviewed result" });
  assert.equal(rpc.calls.filter(x => x.method === "turn/start").length, 1);
});
test("final answer excludes commentary phase output", async t => {
  const { host, rpc } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  rpc.event("item/completed", { threadId: "thread-one", turnId: "turn-one", item: { id: "progress", type: "agentMessage", phase: "commentary", text: "Checking now" } });
  rpc.event("item/completed", { threadId: "thread-one", turnId: "turn-one", item: { id: "final", type: "agentMessage", phase: "final_answer", text: "Only this is the answer" } });
  rpc.event("turn/completed", { threadId: "thread-one", turn: { id: "turn-one", status: "completed", items: [] } });
  assert.deepEqual(await executing, { body: "Only this is the answer" });
});
test("stream deltas use started item phase and exclude commentary and reasoning", async t => {
  const { host, rpc, events } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  for (const [id, phase] of [["progress", "commentary"], ["answer", "final_answer"]]) {
    rpc.event("item/started", { threadId: "thread-one", turnId: "turn-one", item: { id, type: "agentMessage", phase } });
    rpc.event("item/agentMessage/delta", { threadId: "thread-one", turnId: "turn-one", itemId: id, delta: id });
  }
  rpc.event("item/reasoning/textDelta", { threadId: "thread-one", turnId: "turn-one", itemId: "thought", delta: "not public" });
  rpc.finish(); await executing;
  assert.deepEqual(events.filter(x => x.type === "answer_delta").map(x => [x.delta, x.phase]), [["answer", "final_answer"]]);
});
test("durable completed reconciliation keeps only final answer after disconnect", async t => {
  const { host, rpc } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  rpc.event("item/completed", { threadId: "thread-one", turnId: "turn-one", item: { id: "progress", type: "agentMessage", phase: "commentary", text: "Checking" } });
  rpc.event("turn/completed", { threadId: "thread-one", turn: { id: "turn-one", status: "completed", items: [{ id: "final", type: "agentMessage", phase: "final_answer", text: "Verified answer" }] } });
  await executing;
  rpc.request = async () => { throw new Error("Disconnected"); };
  assert.deepEqual(await host.reconcile(binding), { status: "completed", body: "Verified answer" });
  assert.deepEqual(await host.reconcile({ ...binding, attemptId: "another" }), { status: "not_started" });
});


test("structured tool approval refusal survives completed turn and adapter restart", async t => {
  const { host, rpc, db } = setup(t, { complete: false });
  const executing = host(input, { binding });
  await waitUntil(() => rpc.calls.some(x => x.method === "turn/start"));
  const item = { id: "blocked-input", type: "mcpToolCall", status: "failed",
    error: { message: "MCP tool call requires approval, but approval policy is never" } };
  rpc.event("item/completed", { threadId: "foreign", turnId: "turn-one", item });
  assert.equal(db.prepare("SELECT count(*) n FROM codex_runtime_tool_blocks").get().n, 0);
  rpc.event("item/completed", { threadId: "thread-one", turnId: "turn-one", item });
  rpc.finish();
  assert.deepEqual(await executing, { body: "Reviewed result", attention: "tool_approval_required" });
  const resumed = createCodexRuntimeHost({ db, rpc, scope: binding, cwd: "/tmp/project",
    policy: { approvalPolicy: "never", sandbox: "read-only" }, authorize: async () => {} });
  assert.deepEqual(await resumed.reconcile(binding), {
    status: "completed", body: "Reviewed result", attention: "tool_approval_required"
  });
  assert.equal(rpc.calls.filter(x => x.method === "turn/start").length, 1);
});
