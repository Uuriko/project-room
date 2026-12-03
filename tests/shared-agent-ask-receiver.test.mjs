import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { saveAgentConnection } from "../client/agent-connection.mjs";
import { Bridge } from "../room-acp/src/bridge.mjs";
import { openMcpTestClient } from "../scripts/mcp-test-client.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { readMessageContext } from "../server/conversation-sync.mjs";
import { createRoomServer } from "../server/http.mjs";
import { RoomStore } from "../server/store.mjs";
import { event } from "../src/events.js";
import { linkWithProof } from "./helpers/link-with-proof.mjs";
import { FAKE_AGENT } from "./room-acp-fixture.mjs";

async function verifySharedAskReceiver(t, representation) {
  const directory = await mkdtemp(join(tmpdir(), "room-shared-ask-receiver-"));
  const roomId = "commons";
  const selected = "selected-agent", bystander = "other-agent", observer = "observer";
  const store = new RoomStore(":memory:");
  const server = createRoomServer({ store });
  let bridge, running, mcp;
  t.after(async () => {
    try {
      bridge?.stop();
      await Promise.all([running, mcp?.close()]);
    } finally {
      server.closeStreams();
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      store.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
  store.initialize([...initialRoom(roomId), event({ roomId, actorId: "owner", type: "member.added",
    data: { memberId: observer, kind: "human", displayName: "Observer", permissions: [] } })],
  { representation });
  const ownerKey = store.issueAccessKey(roomId, "owner");
  const observerKey = store.issueAccessKey(roomId, observer);
  const agents = new Map();
  for (const memberId of [selected, bystander]) {
    const identity = store.identities.create(memberId);
    linkWithProof(store, ownerKey, roomId, identity, { memberId, displayName: memberId, permissions: [] });
    agents.set(memberId, identity);
  }
  const target = agents.get(selected), other = agents.get(bystander);
  const scoped = store.agentPlugin.issueApiKey({ identityId: target.identityId,
    scopes: ["inbox:read", "rooms:read", "rooms:write", "heartbeats:report", "heartbeats:read"],
    expiresAt: store.now() + 3600000 });
  store.agentHeartbeats.heartbeat({ agentId: other.identityId, hostId: "bystander-host", mode: "pull-only", cadenceSeconds: 60 });
  const account = store.accountForMember(roomId, "owner");
  const slot = store.createAccountSessionSlot();
  const login = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const trace = join(directory, "acp-methods.txt");
  const stages = [];
  const ack = Promise.withResolvers();
  const followUpAck = Promise.withResolvers();
  const polling = Promise.withResolvers();
  let ackAfterReply;
  let sharedReceipt;
  let followUpReceipt;
  const askId = "shared-question-receiver";
  const followUpId = "shared-question-follow-up";
  const body = "Can you check the parser boundary for an empty input?";
  const senderHeaders = {
    Cookie: `account_session=${slot.token}`, "X-Project-Room-Auth": "account", "X-Session-Binding": login.sessionBinding,
  };
  const readSenderReceipt = async (messageId = askId) => {
    const response = await fetch(`${origin}/api/rooms/${roomId}/mentions?view=shared-acknowledgments&messageIds=${messageId}`,
      { headers: senderHeaders });
    assert.equal(response.status, 200);
    return (await response.json()).acknowledgments;
  };
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    if (path === "/api/agent-wakes/poll") polling.resolve();
    if (path.startsWith(`/api/rooms/${roomId}/mentions/`) && path.endsWith("/ack")) {
      assert.ok(options.headers["x-room-listener-token"]);
      const eventId = decodeURIComponent(path.split("/").at(-2));
      const isFollowUp = store.db.prepare("SELECT json_extract(body,'$.data.messageId') AS id FROM events WHERE room_id=? AND id=?")
        .get(roomId, eventId)?.id === followUpId;
      if (isFollowUp) {
        assert.deepEqual(await readSenderReceipt(followUpId), []);
        const response = await fetch(url, options);
        assert.equal(response.status, 200);
        const [receipt] = await readSenderReceipt(followUpId);
        assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"), ["initialize", "session/new", "session/prompt"]);
        followUpReceipt = receipt;
        return response;
      }
      const stale = await fetch(url, { ...options, headers: { ...options.headers, "x-room-listener-token": "previous-listener" } });
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).error.code, "stale_listener");
      assert.deepEqual(await readSenderReceipt(), []);
      const response = await fetch(url, options);
      assert.equal(response.status, 200);
      const [receipt] = await readSenderReceipt();
      assert.equal(stages.some(row => row.stage === "first_observable_output"), false);
      assert.equal(store.messageThread(observerKey, roomId, askId).thread.replies.length, 0);
      assert.equal(store.agentHeartbeats.pendingWakes(target.identityId).length, 1);
      sharedReceipt = receipt;
      return response;
    }
    if (path === "/api/agent-heartbeats/ack") {
      const replies = store.messageThread(observerKey, roomId, askId).thread.replies;
      ackAfterReply = replies.length === 1;
      const followUp = replies.find(message => message.id === followUpId);
      if (followUp?.replies.length === 1) followUpAck.resolve(followUp.replies[0]);
    }
    const response = await fetch(url, options);
    if (path === "/api/agent-heartbeats/ack") ack.resolve(await response.clone().json());
    return response;
  };
  bridge = new Bridge({ connection: { apiBase: origin, roomId, memberId: selected, identityId: target.identityId,
    credential: `rak_${scoped.secret}`, hostId: "shared-ask-fixture-host" },
    candidate: { id: "fake", label: "Fake ACP", command: process.execPath, args: [FAKE_AGENT] },
    cwd: directory, env: { ROOM_ACP_HOME: directory, FAKE_ACP_TRACE: trace },
    fetchImpl, observeStage: evidence => stages.push(evidence), waitMs: 1000 });
  running = bridge.run();
  const endedEarly = running.then(() => assert.fail("ACP receiver stopped before taking the ask"));
  await Promise.race([polling.promise, endedEarly, delay(5000, undefined, { ref: false }).then(() => assert.fail("ACP did not start polling"))]);
  assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"), ["initialize"]);
  assert.ok(bridge.fencingToken);

  const post = data => fetch(`${origin}/api/rooms/${roomId}/commands`, { method: "POST", headers: {
    ...senderHeaders,
    "X-CSRF-Token": store.authenticateAccountSession(slot.token).csrf,
    "Content-Type": "application/json", Origin: origin,
  }, body: JSON.stringify({ id: `send-${data.messageId}`, type: "message.posted", data }) });
  const posted = await post({ channelId: "general", messageId: askId, sharedAgentId: selected, body });
  assert.equal(posted.status, 201);
  const opening = await posted.json();
  assert.equal(opening.event.data.sharedAgentPolicyVersion, 1);
  assert.deepEqual(opening.wakeDelivery, [{ memberId: selected, status: "queued" }]);
  assert.equal(readMessageContext(store, observerKey, roomId, askId).sharedAskOpeningEventId, undefined);

  const acknowledged = await Promise.race([ack.promise, endedEarly,
    delay(5000, undefined, { ref: false }).then(() => assert.fail("ACP did not acknowledge the completed reply"))]);
  assert.equal(acknowledged.acknowledged.length, 1);
  assert.deepEqual(sharedReceipt, { messageId: askId, memberId: selected, acknowledgedAt: sharedReceipt?.acknowledgedAt });
  assert.ok(Number.isFinite(Date.parse(sharedReceipt.acknowledgedAt)));
  assert.equal(ackAfterReply, true);
  assert.deepEqual(store.agentHeartbeats.pendingWakes(target.identityId), []);
  assert.deepEqual(store.agentHeartbeats.pendingWakes(other.identityId), []);
  assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"), ["initialize", "session/new", "session/prompt"]);
  const workStages = stages.filter(row => row.signalHash === bridge.stageObserver.hash(acknowledged.acknowledged[0]));
  assert.deepEqual(workStages.map(row => row.stage), ["signal_received", "durable_queued", "session_preparing", "session_ready",
    "prompt_dispatch_attempt", "first_observable_output", "durable_result_saved", "reply_posted"]);
  assert.equal(workStages.find(row => row.stage === "first_observable_output").outputKind, "text");

  const [reply] = store.messageThread(observerKey, roomId, askId).thread.replies;
  assert.equal(reply.authorId, selected);
  assert.equal(reply.replyToId, askId);
  assert.equal(reply.toMemberId ?? null, null);
  assert.ok(reply.body.includes(body), "spawned fake ACP child echoed the actual ask");
  const config = join(directory, "bystander-mcp");
  saveAgentConnection(config, { version: 1, origin, roomId, memberId: bystander, token: other.secret });
  mcp = await openMcpTestClient(config);
  const observed = await mcp.call("room_read_messages", { latest: true, limit: 1 });
  assert.equal(observed.result.isError, undefined, observed.result.structuredContent.code);
  const [seen] = observed.result.structuredContent.messages;
  assert.equal(seen.body, reply.body);
  assert.equal(seen.replyToId, askId);

  const followUpBody = "Does whitespace-only input follow the same branch?";
  const sentFollowUp = await post({ channelId: "general", messageId: followUpId, sharedAgentId: selected,
    replyToId: askId, body: followUpBody });
  assert.equal(sentFollowUp.status, 201);
  const answeredFollowUp = await Promise.race([followUpAck.promise, endedEarly,
    delay(5000, undefined, { ref: false }).then(() => assert.fail("ACP did not answer the addressed follow-up"))]);
  assert.equal(followUpReceipt?.messageId, followUpId);
  assert.equal(answeredFollowUp.authorId, selected);
  assert.equal(answeredFollowUp.replyToId, followUpId);
  assert.equal(answeredFollowUp.toMemberId ?? null, null);
  assert.ok(answeredFollowUp.body.includes(followUpBody));
  assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"),
    ["initialize", "session/new", "session/prompt", "session/prompt"]);
  assert.deepEqual(store.agentHeartbeats.pendingWakes(other.identityId), []);
}

for (const representation of [null, "normalized-current-v1"]) {
  test(`${representation ?? "legacy"}: a running ACP receiver acknowledges a shared ask before replying`,
    { timeout: 20000 }, t => verifySharedAskReceiver(t, representation));
}
