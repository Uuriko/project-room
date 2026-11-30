import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoomServer } from "../../server/http.mjs";
import { RoomStore } from "../../server/store.mjs";
import { initialRoom } from "../../server/bootstrap.mjs";
import { linkWithProof } from "../../tests/helpers/link-with-proof.mjs";
import { HubClient } from "./hub-client.mjs";

async function setup(t, representation) {
  const store = new RoomStore(":memory:");
  store.initialize(initialRoom(), representation ? { representation } : {});
  const owner = store.issueAccessKey("commons", "owner");
  const agent = store.identities.create("Fixture Host");
  linkWithProof(store, owner, "commons", agent, {
    memberId: "worker",
    permissions: [],
  });
  const send = (id, body) =>
    store.command(owner, "commons", { id, type: "message.posted", data: body });
  send("open", {
    messageId: "ask",
    toMemberId: "worker",
    body: "Review the exact file",
    requestKind: "reply",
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
    memberId: "worker",
    token: agent.secret,
  };
  const hub = new HubClient(args);
  const selected = await hub.readAsk("ask");
  const basis = {
    requestMessageId: "ask",
    attemptId: "attempt-1",
    expectedRequestRevision: selected.request.revision,
    contextEventId: selected.request.contextEventId,
  };
  return {
    store,
    send,
    selected,
    basis,
    hub,
    args,
    reader: {
      readAsk: async (id) =>
        (
          await fetch(
            args.origin +
              "/api/rooms/commons/reply-context?" +
              new URLSearchParams({ requestMessageId: id }),
            { headers: { authorization: "Bearer " + owner } },
          )
        ).json(),
    },
    owner,
  };
}

for (const representation of [null, "normalized-current-v1"]) {
  test(`replay receipts, original answer and requester activity (${representation ?? "legacy"})`, async (t) => {
    const { selected, basis, hub, args, reader } = await setup(
      t,
      representation,
    );
    assert.equal(selected.openingBody, "Review the exact file");
    assert.equal((await hub.reserve(basis)).state, "working");
    await assert.rejects(hub.reserve(basis), {
      status: 409,
      code: "request_run_owned",
    });
    await assert.rejects(hub.reserve({ ...basis, attemptId: "other-host" }), {
      status: 409,
      code: "request_run_owned",
    });
    const lost = new HubClient({
      ...args,
      fetch: async (url, options) => {
        const response = await fetch(url, options);
        if (options.method !== "POST") return response;
        assert(response.ok);
        await response.arrayBuffer();
        throw Error("response lost after commit");
      },
    });
    await assert.rejects(
      lost.reportProgress(basis, "working", "Native provider start observed"),
      { code: "hub_response_unconfirmed" },
    );
    const replay = await hub.reportProgress(
      basis,
      "working",
      "Native provider start observed",
    );
    assert.equal(replay.duplicate, true);
    assert.equal(
      (await reader.readAsk("ask")).request.progressState,
      "working",
    );
    await assert.rejects(
      hub.reportProgress(basis, "working", "Different payload"),
      { status: 409 },
    );
    assert.equal(
      (await hub.reportRun(basis, "result_ready")).state,
      "result_ready",
    );
    const command = hub.prepareAnswer(
      selected,
      basis,
      "Checked original file.",
    );
    assert.deepEqual(
      command,
      hub.prepareAnswer(
        await hub.readAsk("ask"),
        basis,
        "Checked original file.",
      ),
    );
    await assert.rejects(lost.submitAnswer(command), {
      code: "hub_response_unconfirmed",
    });
    assert.equal((await hub.submitAnswer(command)).duplicate, true);
    assert.equal((await hub.reportRun(basis, "delivered")).state, "delivered");
    const answered = await reader.readAsk("ask");
    assert.equal(answered.request.status, "answered");
    assert.equal(
      answered.page.items.filter((item) => item.kind === "answered").length,
      1,
    );
    assert.equal(
      answered.page.items.find((item) => item.kind === "answered").message.body,
      "Checked original file.",
    );
    await assert.rejects(hub.reportRun(basis, "needs_attention"), {
      status: 409,
    });
  });
}

test("a lost reservation never lets the same or a competing host start", async (t) => {
  const { args, basis, hub, reader, owner } = await setup(t);
  const lost = new HubClient({
    ...args,
    fetch: async (url, options) => {
      const r = await fetch(url, options);
      if (options.method !== "POST") return r;
      assert.equal(r.status, 200);
      await r.arrayBuffer();
      throw Error("lost reservation receipt");
    },
  });
  await assert.rejects(lost.reserve(basis), {
    code: "hub_response_unconfirmed",
  });
  await assert.rejects(hub.reserve(basis), {
    code: "request_run_owned",
    status: 409,
  });
  await assert.rejects(
    new HubClient({ ...args, memberId: "owner", token: owner }).reportRun(
      basis,
      "needs_attention",
    ),
    { code: "identity_mismatch" },
  );
  await hub.reportRun(basis, "needs_attention");
  await hub.reportProgress(basis, "error", "Provider result unknown");
  assert.equal(
    (await reader.readAsk("ask")).request.progressNote,
    "Provider result unknown",
  );
});

test("stale context disallows new execution, progress, and answer", async (t) => {
  const { hub, reader, basis, send, selected, args } = await setup(t);
  await hub.reserve(basis);
  const prior = hub.prepareAnswer(
    selected,
    basis,
    "Answer prepared before clarification",
  );
  send("clarify", {
    messageId: "added",
    toMemberId: "worker",
    replyToId: "ask",
    body: "Correction: compare both files.",
  });
  await assert.rejects(hub.reserve(basis), { status: 409 });
  await assert.rejects(hub.reportProgress(basis, "working", "Stale event"), {
    status: 409,
  });
  await assert.rejects(hub.submitAnswer(prior), { status: 409 });
  assert.throws(
    () =>
      hub.prepareAnswer(
        selected,
        { ...basis, contextEventId: "another" },
        "No",
      ),
    { status: 409 },
  );
  await assert.rejects(hub.reportRun(basis, "result_ready"), {
    status: 409,
    code: "request_run_changed",
  });
  await assert.rejects(hub.reportRun(basis, "needs_attention"), {
    status: 409,
    code: "request_run_changed",
  });
  const legacy = await fetch(args.origin + "/api/rooms/commons/request-runs", {
    method: "POST",
    headers: {
      authorization: "Bearer " + args.token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ...basis, action: "needs_attention" }),
  });
  assert.equal(legacy.status, 200);
  assert.equal((await reader.readAsk("ask")).request.status, "open");
});

test("reject insecure external origins and credentials in URLs", () => {
  for (const origin of [
    "http://example.com",
    "https://example.com/path",
    "https://user:pass@example.com",
  ]) {
    assert.throws(
      () =>
        new HubClient({
          origin,
          roomId: "commons",
          memberId: "worker",
          token: "x".repeat(43),
        }),
      { code: "invalid_hub_connection" },
    );
  }
});

test("a request with multiple conversation pages preserves the original body and latest clarification", async (t) => {
  const { hub, send, basis, store } = await setup(t);
  let clock = store.now();
  store.now = () => (clock += 5000);
  for (let i = 0; i < 51; i++)
    send("addition-" + i, {
      messageId: "context-" + i,
      replyToId: "ask",
      toMemberId: "worker",
      body: "Source " + i,
    });
  const selected = await hub.readAsk("ask");
  assert.equal(selected.page.hasMore, false);
  assert.equal(selected.page.items.length, 52);
  assert.equal(selected.openingBody, "Review the exact file");
  assert.equal(selected.page.items.at(-1).message.body, "Source 50");
  assert.throws(() => hub.prepareAnswer(selected, basis, "Old conclusion"), {
    code: "request_context_changed",
  });
});

test("a stalled Hub transport times out without exposing its credential", async (t) => {
  const { args } = await setup(t);
  const hub = new HubClient({
    ...args,
    timeoutMs: 15,
    fetch: async (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  });
  await assert.rejects(
    hub.readAsk("ask"),
    (error) =>
      error.code === "hub_timeout" && !error.message.includes(args.token),
  );
});

test("later error observations keep separate stable receipts on the same ask", async (t) => {
  const { hub, basis, reader } = await setup(t);
  const first = await hub.reportProgress(
    basis,
    "error",
    "No provider activity yet",
    "silence",
  );
  const final = await hub.reportProgress(
    basis,
    "error",
    "Provider exited before start",
    "provider-failed",
  );
  assert.notEqual(first.event.id, final.event.id);
  assert.equal(
    (
      await hub.reportProgress(
        basis,
        "error",
        "No provider activity yet",
        "silence",
      )
    ).duplicate,
    true,
  );
  assert.equal(
    (await reader.readAsk("ask")).request.progressNote,
    "Provider exited before start",
  );
  await assert.rejects(
    hub.reportProgress(basis, "error", "changed payload", "silence"),
    { status: 409 },
  );
  await assert.rejects(
    hub.reportProgress(basis, "error", "invalid id", "contains spaces"),
    { status: 422 },
  );
});
