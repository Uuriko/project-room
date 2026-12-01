import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRoomServer } from "../../server/http.mjs";
import { RoomStore } from "../../server/store.mjs";
import { initialRoom } from "../../server/bootstrap.mjs";
import { linkWithProof } from "../../tests/helpers/link-with-proof.mjs";
import { AgentWakeClient } from "../../client/agent-wake.mjs";
import { dispatchScopedWake } from "./scoped-wake.mjs";

async function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "room-scoped-wake-"));
  const store = new RoomStore(":memory:");
  store.initialize(initialRoom());
  const owner = store.issueAccessKey("commons", "owner");
  const agent = store.identities.create("Host fixture");
  linkWithProof(store, owner, "commons", agent, {
    memberId: "worker",
    permissions: [],
  });
  const opened = store.command(owner, "commons", {
    id: "open",
    type: "message.posted",
    data: {
      messageId: "ask",
      toMemberId: "worker",
      requestKind: "reply",
      body: "Read fixture.txt in the disposable worktree. If its only line says before, answer with exactly ROOM_VERIFIED_BEFORE.",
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
    rmSync(temp, { recursive: true, force: true });
  });
  const connection = {
    origin: "http://127.0.0.1:" + server.address().port,
    roomId: "commons",
    memberId: "worker",
    token: agent.secret,
  };
  const config = {
    origin: connection.origin,
    roomId: "commons",
    memberId: "worker",
    allowedRequesterIds: ["owner"],
    workItemId: null,
    hostData: process.env.ROOM_TRIAL_T3_DATA,
    binary: process.env.ROOM_TRIAL_T3,
    project: process.env.ROOM_TRIAL_T3_PROJECT,
    journal: join(temp, "host.sqlite"),
    provider: "codex",
    model: "gpt-6.2-sol",
    base: "main",
  };
  const receiver = new AgentWakeClient({ connection });
  const page = await receiver.wait({
    hostId: "fixture",
    cadenceSeconds: 60,
    waitMs: 0,
  });
  assert.equal(page.status, "signals_received");
  const wake = page.pendingWakes.find((s) => s.messageId === "ask");
  assert.equal(wake?.kind, "dm");
  return { temp, store, opened, owner, config, connection, wake };
}

test("a real addressed wake from an unapproved requester never reserves the Host", async (t) => {
  const { store, config, connection, wake } = await fixture(t);
  const result = await dispatchScopedWake({
    config: { ...config, allowedRequesterIds: ["different-requester"] },
    connection,
    wake,
  });
  assert.equal(result.reason, "requester_not_allowed");
  assert.equal(result.acknowledge, false);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM request_runs").get().n,
    0,
  );
  const publicAsk = await dispatchScopedWake({
    config,
    connection,
    wake: { ...wake, kind: "ask" },
  });
  assert.equal(publicAsk.reason, "not_an_opening_pointer");
  const wrongWork = await dispatchScopedWake({
    config: { ...config, workItemId: "different-work" },
    connection,
    wake,
  });
  assert.equal(wrongWork.reason, "outside_work_scope");
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM request_runs").get().n,
    0,
  );
});

test(
  "a real scoped wake reaches an exact Ask once on redelivery",
  { skip: !process.env.ROOM_TRIAL_T3 },
  async (t) => {
    const { store, config, connection, wake, owner, opened } = await fixture(t);
    const result = await dispatchScopedWake({ config, connection, wake });
    assert.equal(result.status, "delivered");
    assert.equal(result.acknowledge, true);
    assert.equal(
      (await dispatchScopedWake({ config, connection, wake })).status,
      "delivered",
    );
    const page = await (
      await fetch(
        connection.origin +
          "/api/rooms/commons/reply-context?requestMessageId=ask",
        { headers: { authorization: "Bearer " + owner } },
      )
    ).json();
    const answers = page.page.items.filter((i) => i.kind === "answered");
    assert.equal(answers.length, 1);
    assert.equal(answers[0].message.body.trim(), "ROOM_VERIFIED_BEFORE");
    const db = new DatabaseSync(config.journal, { readOnly: true });
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM scoped_wake_bases").get().n,
      1,
    );
    const { label } = db.prepare("SELECT label FROM host_asks").get();
    db.close();
    const host = new DatabaseSync(
      join(config.hostData, "userdata", "statev2.sqlite"),
      { readOnly: true },
    );
    const row = host
      .prepare(
        `SELECT count(DISTINCT a.attempt_id) AS attempts,min(e.occurred_at) AS started
    FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_run_attempts a USING(thread_id)
    JOIN orchestration_events e ON e.stream_id=t.thread_id AND json_extract(e.payload_json,'$.runAttemptId')=a.attempt_id
    WHERE t.title=? AND e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.status')='running'
    AND json_extract(e.payload_json,'$.nativeTurnRef.strength')='strong'`,
      )
      .get(label);
    host.close();
    assert.equal(row.attempts, 1);
    const elapsed = Date.parse(row.started) - Date.parse(opened.event.at);
    assert(elapsed >= 0 && elapsed < 10000);
    assert.equal(
      store.db.prepare("SELECT count(*) AS n FROM request_runs").get().n,
      1,
    );
    t.diagnostic(
      JSON.stringify({
        wakeKind: wake.kind,
        providerAttempts: row.attempts,
        wakeToNativeMs: elapsed,
        originalAnswers: answers.length,
      }),
    );
  },
);
