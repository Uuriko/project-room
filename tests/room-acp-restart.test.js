// room-acp B4: agent crash restart with backoff, the crash-loop pause, and
// thread sessions resumed with session/load (or rebuilt with full context
// when the agent cannot load sessions).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { Bridge, CRASH_LIMIT } from "../room-acp/src/bridge.mjs";
import { join } from "../room-acp/src/join.mjs";
import { SessionMap } from "../room-acp/src/sessions.mjs";
import { AgentHost } from "../room-acp/src/agent-host.mjs";
import { startRoom, FAKE_AGENT } from "./room-acp-fixture.mjs";

const waitFor = async (check, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error("timed out waiting");
};

async function startBridge(t, room, mode) {
  const connection = await join({ link: room.invite().link, displayName: "Coder", env: room.env });
  const bridge = new Bridge({ connection, candidate: { id: "fake", label: "Fake", command: process.execPath, args: [FAKE_AGENT] },
    env: { ...room.env, FAKE_ACP_MODE: mode }, waitMs: 3000, restartDelayMs: 30, log: process.env.RA_DEBUG ? (...a) => console.error("[bridge]", ...a) : () => {} });
  // Isolate the local ordinary-reply window from the real API/lease clocks.
  let reservationClock = Date.now();
  const reserve = bridge.reserveOrdinaryReply.bind(bridge);
  bridge.reserveOrdinaryReply = receipt => reserve(receipt, reservationClock);
  const advanceReservation = ms => { reservationClock += ms; };
  const done = bridge.run();
  t.after(async () => { bridge.stop(); await done; });
  await waitFor(() => bridge.members && bridge.fencingToken);
  return { bridge, connection, advanceReservation };
}
const repliesTo = (room, rootId, memberId) => room.messages().filter(message => message.replyToId === rootId && message.authorId === memberId);

test('a spawned adapter is not ready until its restart initialization finishes', async () => {
  const host = { running: true, onExit() {} };
  const bridge = new Bridge({connection:{apiBase:'https://example.test',roomId:'r',memberId:'m',credential:'test'},host,env:{},persistSessions:false});
  let finish, complete = false;
  bridge.ready = new Promise(resolve => { finish = resolve; });
  const waiting = bridge.agentReady().then(() => { complete = true; });
  await Promise.resolve(); assert.equal(complete, false, 'running process is not initialized');
  finish(); await waiting; assert.equal(complete, true);
});

test('failed or interrupted initialization clears and terminates its process', async () => {
  for (const mode of ['init-exit', 'init-stall']) {
    const host = new AgentHost({candidate:{command:process.execPath,args:[FAKE_AGENT]},env:{...process.env,FAKE_ACP_MODE:mode}});
    let exits=0;host.onExit(()=>exits++);
    const starting=host.start({timeoutMs: mode === 'init-stall' ? 100 : 5000});
    const child=host.process.child;
    await assert.rejects(starting);
    assert.equal(host.running,false);assert.equal(host.capabilities,null);
    await waitFor(()=>child.exitCode!==null||child.signalCode!==null);
    assert.equal(exits,0,'a failed startup is reported by start, not as a second crash');
  }
});

test('stopping during initialization cannot publish stale readiness', async () => {
  const host = new AgentHost({candidate:{command:process.execPath,args:[FAKE_AGENT]},env:{...process.env,FAKE_ACP_MODE:'init-stall'}});
  const starting=host.start({timeoutMs:5000});const child=host.process.child;
  host.stop();await assert.rejects(starting);
  await waitFor(()=>child.exitCode!==null||child.signalCode!==null);
  assert.equal(host.running,false);assert.equal(host.capabilities,null);
});

test('stopping during restart backoff never starts another adapter', async () => {
  let starts=0;
  const host={running:false,onExit(){},start(){starts++;},stop(){}};
  const bridge=new Bridge({connection:{apiBase:'https://example.test',roomId:'r',memberId:'m',credential:'test'},host,env:{},persistSessions:false,restartDelayMs:100});
  bridge.onAgentExit({code:1});const pending=bridge.ready;bridge.stop();await pending;
  assert.equal(starts,0);
});

function sessionFixture(t) {
  const root = mkdtempSync(pathJoin(tmpdir(), "room-acp-session-scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ROOM_ACP_HOME: pathJoin(root, "state"), CODEX_HOME: pathJoin(root, "profile") };
  const candidate = { id: "fake", command: process.execPath, args: [FAKE_AGENT] };
  const connection = { apiBase: "https://example.test/room", roomId: "r", hostId: "h", memberId: "member",
    identityId: "identity", credential: "fixture-credential-before-rotation" };
  return { root, options: { connection, candidate, cwd: root, env }, connection, candidate, env };
}

test("session map persists across reload and credential rotation and stays bounded", t => {
  const { options, connection } = sessionFixture(t);
  const map = new SessionMap(options);
  for (let i = 0; i < 205; i++) map.set(`t${i}`, `s${i}`);
  const again = new SessionMap({ ...options, connection: { ...connection, apiBase: `${connection.apiBase}/`, credential: "fixture-rotated" } });
  assert.equal(again.get("t204"), "s204");
  assert.equal(again.get("t0"), null);
  const stored = readFileSync(map.path, "utf8");
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ["entries", "scope", "version"]);
  assert.equal(stored.includes("fixture-credential"), false);
  assert.equal(stored.includes(options.cwd), false);
});

test("session map isolates Room, launch and profile changes and keeps legacy files untouched", t => {
  const { root, options, connection, candidate, env } = sessionFixture(t);
  mkdirSync(env.ROOM_ACP_HOME, { mode: 0o700 });
  const legacyPath = pathJoin(env.ROOM_ACP_HOME, "sessions-r-h.json");
  const legacy = JSON.stringify({ thread: "unbound-legacy-session" });
  writeFileSync(legacyPath, legacy, { mode: 0o600 });
  const initial = new SessionMap(options);
  assert.equal(initial.get("thread"), null);
  initial.set("thread", "bound-session");
  const otherCheckout = pathJoin(root, "other-checkout");
  mkdirSync(otherCheckout);
  const alternatives = [
    { connection: { ...connection, apiBase: "https://other.test/room" } },
    { connection: { ...connection, apiBase: "https://example.test" } },
    { connection: { ...connection, roomId: "other-room" } },
    { connection: { ...connection, hostId: "other-host" } },
    { connection: { ...connection, memberId: "other-member" } },
    { connection: { ...connection, identityId: "other-identity" } },
    { cwd: otherCheckout },
    { candidate: { ...candidate, id: "other-implementation" } },
    { candidate: { ...candidate, command: "/usr/bin/env" } },
    { candidate: { ...candidate, args: [...candidate.args, "different-argument"] } },
    { env: { ...env, CODEX_HOME: pathJoin(root, "other-profile") } },
    { mode: "other-mode" },
  ];
  for (const alternative of alternatives) {
    const different = new SessionMap({ ...options, ...alternative });
    assert.notEqual(different.path, initial.path);
    assert.equal(different.get("thread"), null);
  }
  const rebound = new SessionMap(options);
  rebound.verifyIdentity("other-identity");
  assert.equal(rebound.get("thread"), null);
  rebound.set("thread", "changed-session");
  assert.equal(new SessionMap(options).get("thread"), "bound-session");
  assert.equal(readFileSync(legacyPath, "utf8"), legacy);
});

test("a cold host resumes an exact saved session and starts fresh in another checkout", async t => {
  const { root, options, connection, candidate, env } = sessionFixture(t);
  async function openSession(binding, cwd) {
    const host = new AgentHost({ candidate, cwd, env, savedSessions: new SessionMap({ ...options, connection: binding, cwd }) });
    try {
      await host.start();
      return await host.session("same-thread");
    } finally { host.stop(); }
  }
  const original = await openSession(connection, root);
  assert.equal(original.created, true);
  const rotated = { ...connection, credential: "fixture-rotated" };
  const resumed = await openSession(rotated, root);
  assert.deepEqual(resumed, { sessionId: original.sessionId, created: false, loaded: true });
  const different = pathJoin(root, "different-checkout");
  mkdirSync(different);
  const fresh = await openSession(rotated, different);
  assert.equal(fresh.created, true);
  assert.notEqual(fresh.sessionId, original.sessionId);
});

test("a crashed agent restarts and the thread resumes with session/load", async t => {
  const room = await startRoom(t);
  const { bridge, connection, advanceReservation } = await startBridge(t, room, "echo");
  const rootId = room.say("@Coder remember this");
  await waitFor(() => repliesTo(room, rootId, connection.memberId).length === 1);
  const before = bridge.host.sessions.get(rootId);
  bridge.host.process.child.kill("SIGKILL");
  await waitFor(() => bridge.crashes.length === 1);
  advanceReservation(60000); // A new ordinary reply is eligible in its next window.
  room.say("@Coder still there?", { replyToId: rootId });
  const list = await waitFor(() => { const all = repliesTo(room, rootId, connection.memberId); return all.length === 2 ? all : null; });
  assert.equal(bridge.host.sessions.get(rootId), before, "same ACP session after restart");
  assert.ok(!list[1].body.includes("Thread so far"), "loaded session gets only the new message");
});

test("without loadSession a restarted thread gets the full context again", async t => {
  const room = await startRoom(t);
  const { bridge, connection, advanceReservation } = await startBridge(t, room, "no-loadSession");
  const rootId = room.say("@Coder first");
  await waitFor(() => repliesTo(room, rootId, connection.memberId).length === 1);
  bridge.host.process.child.kill("SIGKILL");
  await waitFor(() => bridge.crashes.length === 1);
  advanceReservation(60000); // Restart recovery does not bypass reply suppression.
  room.say("@Coder second", { replyToId: rootId });
  const list = await waitFor(() => { const all = repliesTo(room, rootId, connection.memberId); return all.length === 2 ? all : null; });
  assert.match(list[1].body, /Thread so far[\s\S]*first[\s\S]*second/);
});

test(`${CRASH_LIMIT} crashes mid-turn post honest failures, then pause`, async t => {
  const room = await startRoom(t);
  const { bridge, connection } = await startBridge(t, room, "crash-mid-turn");
  for (let i = 0; i < CRASH_LIMIT; i++) {
    const rootId = room.say(`@Coder task ${i}`);
    const [reply] = await waitFor(() => { const all = repliesTo(room, rootId, connection.memberId); return all.length ? all : null; });
    assert.match(reply.body, /turn failed/);
  }
  await waitFor(() => bridge.pausedUntil > Date.now());
  const pausedRoot = room.say("@Coder while paused");
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(repliesTo(room, pausedRoot, connection.memberId).length, 0, "no turn runs while paused");
});
