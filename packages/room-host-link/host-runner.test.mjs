import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_REPLY_RESPONSE_CHARS } from "../../src/reply-requests.js";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { HubClient } from "./hub-client.mjs";
import { runHostAsk } from "./host-runner.mjs";
import { createRoomServer } from "../../server/http.mjs";
import { RoomStore } from "../../server/store.mjs";
import { initialRoom } from "../../server/bootstrap.mjs";
import { linkWithProof } from "../../tests/helpers/link-with-proof.mjs";

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "room-host-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new RoomStore(":memory:");
  store.initialize(initialRoom());
  const owner = store.issueAccessKey("commons", "owner");
  const agent = store.identities.create("Host runner fixture");
  linkWithProof(store, owner, "commons", agent, {
    memberId: "worker",
    permissions: [],
  });
  const ask = store.command(owner, "commons", {
    id: "open",
    type: "message.posted",
    data: {
      messageId: "ask",
      toMemberId: "worker",
      body: "In the current isolated worktree change the existing fixture.txt line from before to after. Do not commit. Answer only with a short result describing the change.",
      requestKind: "reply",
    },
  });
  const server = createRoomServer({ store });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  t.after(async () => {
    server.closeStreams();
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    store.close();
  });
  const args = {
    origin: "http://127.0.0.1:" + server.address().port,
    roomId: "commons",
  };
  const client = new HubClient({
    ...args,
    memberId: "worker",
    token: agent.secret,
  });
  const reader = {
    readAsk: async (id) =>
      (
        await fetch(
          args.origin +
            "/api/rooms/commons/reply-context?" +
            new URLSearchParams({ requestMessageId: id }),
          { headers: { authorization: "Bearer " + owner } },
        )
      ).json(),
  };
  const selected = await client.readAsk("ask");
  const basis = {
    requestMessageId: "ask",
    attemptId: "fixture-run",
    expectedRequestRevision: selected.request.revision,
    contextEventId: selected.request.contextEventId,
  };
  const config = {
    ...args,
    memberId: "worker",
    workItemId: null,
    binary: join(root, "missing-t3"),
    project: join(root, "project"),
    hostData: root,
    journal: join(root, "admission.sqlite"),
    model: "gpt-6.2-sol",
    provider: "codex",
    base: "main",
    waitMs: 1500,
  };
  mkdirSync(config.project);
  mkdirSync(join(root, "userdata"));
  const fixture = new DatabaseSync(join(root, "userdata", "statev2.sqlite"));
  fixture.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id,title,payload_json,project_id);
    CREATE TABLE projection_projects(project_id,workspace_root,deleted_at);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,provider_instance_id)`);
  fixture.close();
  return { client, reader, config, basis, createdAt: ask.event.at };
}

test("known pre-start failure is reported on the original requester receipt and cannot launch again", async (t) => {
  const { client, reader, config, basis } = await setup(t);
  assert.equal(
    (await runHostAsk({ client, config, basis })).status,
    "needs_attention",
  );
  const after = await reader.readAsk("ask");
  assert.equal(after.request.progressState, "error");
  assert.match(after.request.progressNote, /No provider turn began/);
  assert.equal(
    (await runHostAsk({ client, config, basis })).status,
    "needs_attention",
  );
  await assert.rejects(
    runHostAsk({ client, config: { ...config, model: "another" }, basis }),
    /binding changed/,
  );
});

test("lost reserve response and competing Host cannot launch", async (t) => {
  const { client, reader, config, basis } = await setup(t);
  const lost = Object.create(client);
  lost.readAsk = client.readAsk.bind(client);
  lost.reserve = async (b) => {
    await client.reserve(b);
    throw new Error("lost reservation");
  };
  await assert.rejects(
    runHostAsk({ client: lost, config, basis }),
    /lost reservation/,
  );
  assert.equal(
    (await runHostAsk({ client, config, basis })).status,
    "needs_attention",
  );
  assert.equal((await reader.readAsk("ask")).request.progressState, "error");
  await assert.rejects(
    runHostAsk({
      client,
      config: { ...config, journal: config.journal + ".other" },
      basis,
    }),
    { code: "request_run_owned" },
  );
  assert.notEqual(
    (await reader.readAsk("ask")).request.progressState,
    "working",
  );
});

test(
  "pinned T3 delivers the exact answered Ask after loss of Hub confirmation",
  {
    skip: !process.env.ROOM_TRIAL_T3,
  },
  async (t) => {
    const { client, reader, config, basis, createdAt } = await setup(t);
    Object.assign(config, {
      binary: process.env.ROOM_TRIAL_T3,
      hostData: process.env.ROOM_TRIAL_T3_DATA,
      project: process.env.ROOM_TRIAL_T3_PROJECT,
      waitMs: 120000,
    });
    const real = client.submitAnswer.bind(client);
    client.submitAnswer = async (command) => {
      await real(command);
      throw new Error("deliberately lost answer response");
    };
    await assert.rejects(
      runHostAsk({ client, config, basis }),
      /deliberately lost answer response/,
    );
    client.submitAnswer = real;
    assert.equal(
      (await runHostAsk({ client, config, basis })).status,
      "delivered",
    );
    assert.equal(
      (await runHostAsk({ client, config, basis })).status,
      "delivered",
    );
    const selected = await reader.readAsk("ask");
    assert.equal(selected.request.status, "answered");
    const answers = selected.page.items.filter((x) => x.kind === "answered");
    assert.equal(answers.length, 1);
    assert.ok(answers[0].message.body.trim());
    const log = new DatabaseSync(config.journal, { readOnly: true });
    const { label } = log.prepare("SELECT label FROM host_asks").get();
    log.close();
    const state = new DatabaseSync(
      join(config.hostData, "userdata", "statev2.sqlite"),
      { readOnly: true },
    );
    const rows = state
      .prepare(
        `SELECT count(DISTINCT a.attempt_id) AS attempts,min(json_extract(e.payload_json,'$.startedAt')) AS started
    FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_run_attempts a USING(thread_id)
    JOIN orchestration_events e ON json_extract(e.payload_json,'$.runAttemptId')=a.attempt_id
    WHERE t.title=? AND e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.status')='running'`,
      )
      .get(label);
    state.close();
    assert.equal(rows.attempts, 1);
    const latency = Date.parse(rows.started) - Date.parse(createdAt);
    assert(latency >= 0 && latency < 10000);
    t.diagnostic(
      JSON.stringify({
        realProviderAttempts: rows.attempts,
        wakeToNativeStartMs: latency,
        originalAnswers: answers.length,
      }),
    );
  },
);

async function projectedRun(
  t,
  {
    phase = "final_answer",
    content = "verified",
    foreignProject = false,
    slow = false,
  } = {},
) {
  const ctx = await setup(t);
  const { config, basis, client } = ctx;
  const db = new DatabaseSync(
    join(config.hostData, "userdata", "statev2.sqlite"),
  );
  db.exec(`CREATE TABLE orchestration_v2_projection_run_attempts(thread_id,run_id,attempt_id);
    CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY, event_type, stream_id, occurred_at, payload_json);
    CREATE TABLE orchestration_v2_projection_messages(message_id,run_id,role,streaming,payload_json)`);
  t.after(() => db.close());
  config.binary = "/usr/bin/true";
  config.waitMs = 500;
  writeFileSync(
    join(config.hostData, "userdata", "server-runtime.json"),
    JSON.stringify({ pid: process.pid }),
  );
  // Plant the pinned provider event shapes only after the local admission
  // exists. The real-vendor integration above qualifies the actual adapter.
  const timer = setInterval(() => {
    if (!statSync(config.journal, { throwIfNoEntry: false })) return;
    const journal = new DatabaseSync(config.journal, { readOnly: true });
    const ask = journal.prepare("SELECT label,stage FROM host_asks").get();
    journal.close();
    if (ask?.stage !== "admitted") return;
    clearInterval(timer);
    db.prepare(
      "INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,?)",
    ).run(
      "thread",
      ask.label,
      JSON.stringify({
        worktreePath: join(config.hostData, "worktrees", "fixture"),
      }),
      "p",
    );
    db.prepare("INSERT INTO projection_projects VALUES(?,?,NULL)").run(
      "p",
      foreignProject ? "/unrelated" : config.project,
    );
    db.prepare(
      "INSERT INTO orchestration_v2_projection_runs VALUES(?,?,?,?)",
    ).run("thread", "run", slow ? "running" : "completed", "codex");
    db.prepare(
      "INSERT INTO orchestration_v2_projection_run_attempts VALUES(?,?,?)",
    ).run("thread", "run", "attempt");
    const event = (kind, payload) =>
      db
        .prepare(
          "INSERT INTO orchestration_events(event_type,stream_id,occurred_at,payload_json) VALUES(?,?,?,?)",
        )
        .run(kind, "thread", new Date().toISOString(), JSON.stringify(payload));
    event("provider-turn.updated", {
      id: "native",
      status: "running",
      runAttemptId: "attempt",
      nativeTurnRef: { strength: "strong" },
    });
    function complete() {
      db.prepare(
        "UPDATE orchestration_v2_projection_runs SET status='completed'",
      ).run();
      db.prepare(
        "INSERT INTO orchestration_v2_projection_messages VALUES('message','run','assistant',0,?)",
      ).run(JSON.stringify({ text: content }));
      event("turn-item.updated", {
        runId: "run",
        messageId: "message",
        type: "assistant_message",
        phase,
        status: "completed",
        providerTurnId: "native",
      });
    }
    if (slow) setTimeout(complete, 900);
    else complete();
  }, 5);
  t.after(() => clearInterval(timer));
  return { ...ctx, result: await runHostAsk({ client, config, basis }) };
}

test("a completed run with only commentary cannot become a final answer", async (t) => {
  const { reader, result } = await projectedRun(t, { phase: "commentary" });
  assert.equal(result.status, "needs_attention");
  assert.equal((await reader.readAsk("ask")).request.status, "open");
});

test("provider monitor survives its startup deadline and delivers the later result", async (t) => {
  const { reader, result } = await projectedRun(t, { slow: true });
  assert.equal(result.status, "delivered");
  assert.equal((await reader.readAsk("ask")).request.status, "answered");
});

test("oversized answer is kept exactly in an owner-only file", async (t) => {
  const content = "a".repeat(MAX_REPLY_RESPONSE_CHARS + 1);
  const { config, reader, result } = await projectedRun(t, { content });
  assert.equal(result.status, "needs_attention");
  assert.equal((await reader.readAsk("ask")).request.progressState, "error");
  const folder = config.journal + ".results";
  const [name] = readdirSync(folder);
  assert.equal(readFileSync(join(folder, name), "utf8"), content);
  assert.equal(statSync(join(folder, name)).mode & 0o077, 0);
});

test("file capture configuration is refused before a Hub reservation", async (t) => {
  const { config, client, basis, reader } = await setup(t);
  await assert.rejects(
    runHostAsk({
      config: { ...config, evidencePath: "fixture.txt" },
      client,
      basis,
    }),
    /file capture is unavailable/,
  );
  assert.equal((await reader.readAsk("ask")).current.hostAttempt, undefined);
});

test("a thread under a different registered project cannot publish to the Ask", async (t) => {
  const { reader, result } = await projectedRun(t, { foreignProject: true });
  assert.equal(result.status, "needs_attention");
  assert.equal((await reader.readAsk("ask")).request.status, "open");
});

test("the T3 control client gets an isolated working directory and a minimal environment", async (t) => {
  const { config, client, basis } = await setup(t);
  // Record only whether a harmless marker was present. No credential values
  // or operator environment contents are printed or written to the fixture.
  const previously = process.env.ROOM_TRIAL_SENTINEL;
  process.env.ROOM_TRIAL_SENTINEL = "fixture-only";
  t.after(() => {
    if (previously === undefined) delete process.env.ROOM_TRIAL_SENTINEL;
    else process.env.ROOM_TRIAL_SENTINEL = previously;
  });
  config.binary = join(config.hostData, "test-control-cli");
  writeFileSync(
    config.binary,
    '#!/bin/sh\nif [ -n "$ROOM_TRIAL_SENTINEL" ] || [ ! "$PWD" -ef "$T3CODE_HOME" ] || [ "$HOME" != "$T3CODE_HOME" ]; then echo wrong > control-env-check; else echo isolated > control-env-check; fi\necho "No T3 Code project matches" >&2\nexit 1\n',
    { mode: 0o700 },
  );
  await runHostAsk({ config, client, basis });
  assert.equal(
    readFileSync(join(config.hostData, "control-env-check"), "utf8").trim(),
    "isolated",
  );
});
