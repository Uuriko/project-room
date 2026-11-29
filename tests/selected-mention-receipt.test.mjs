import test from "node:test";
import assert from "node:assert/strict";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { RoomStore } from "../server/store.mjs";
import { listMentionReceipts } from "../server/mention-receipts.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";

for (const representation of [undefined, "normalized-current-v1"]) {
  test(`selected request carries requester-only receipt across the ten-second boundary in ${representation ?? "legacy"} storage`, async t => {
    const start = Date.parse("2026-11-29T12:00:00Z");
    let now = start;
    const store = new RoomStore(":memory:", { now: () => now });
    t.after(() => store.close());
    store.initialize(initialRoom("commons"), { representation });
    const owner = store.issueAccessKey("commons", "owner");
    const agent = store.identities.create("Receiver");
    linkWithProof(store, owner, "commons", agent, { memberId: "receiver", displayName: "Receiver", permissions: [] });
    const sender = store.identities.create("Requester");
    linkWithProof(store, owner, "commons", sender, { memberId: "requester", displayName: "Requester", permissions: [] });
    const recipient = store.issueAccessKey("commons", "receiver");
    store.command(owner, "commons", { id: "add-observer", type: "member.added",
      data: { memberId: "observer", displayName: "Observer", kind: "human", permissions: [] } });
    const observer = store.issueAccessKey("commons", "observer");
    setTier(store.db, "commons", "receiver", "t2_standard", { updatedBy: "owner", nowMs: now });
    store.dmConsents.request("commons", "requester", "receiver", "Fixture");
    store.dmConsents.decide("commons", "receiver", "requester", "approve");
    const ask = (id, body) => store.command(sender.secret, "commons", { id: "send-" + id, type: "message.posted",
      data: { messageId: id, body, toMemberId: "receiver", requestKind: "reply" } });
    ask("original", "@Receiver please review");
    ask("other", "Separate question");

    const server = createRoomServer({ store });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeStreams();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function read(key, view, id = "original", expectedStatus = 200) {
      const res = await fetch(`${origin}/api/rooms/commons/reply-context?requestMessageId=${id}&view=${view}`,
        { headers: { Origin: origin, Authorization: "Bearer " + key } });
      const data = await res.json();
      assert.equal(res.status, expectedStatus, JSON.stringify(data));
      return data;
    }
    const expectReceipt = async (activity, route, nextAction) => {
      for (const view of ["compact", "full"]) {
        const { current } = await read(sender.secret, view);
        assert.ok(current.mentionReceipt, "sender has evidence in " + view);
        assert.equal(current.mentionReceipt.activity, activity);
        assert.equal(current.mentionReceipt.receiverStatus.route, route);
        assert.equal(current.mentionReceipt.nextAction, nextAction);
      }
    };

    now = start + 9_999;
    await expectReceipt("waiting", "unknown", "wait_for_activity");
    now++;
    await expectReceipt("silent", "unknown", "check_receiver_connection");
    const heartbeat = store.agentHeartbeats.heartbeat({ agentId: agent.identityId, hostId: "fixture", mode: "pull-only" });
    const wake = heartbeat.pendingWakes.find(item => item.messageId === "original");
    assert.ok(wake, "original mention reached the receiver transport");
    const ack = store.agentHeartbeats.ackWakes({ agentId: agent.identityId, signalIds: [wake.signalId] });
    assert.deepEqual(ack.acknowledged, [wake.signalId]);
    store.agentHeartbeats.acquireListenerLease({ agentId: agent.identityId, roomId: "commons", listenerId: "fixture", ttlMs: 1000 });
    await expectReceipt("silent", "listener", "check_recipient_progress");
    now += 1000;
    await expectReceipt("silent", "expired", "check_receiver_connection");
    // Make the original fall off the sender's recent receipts before using MCP.
    if (representation === "normalized-current-v1") {
      for (let i = 0; i < 200; i++) {
        now += 60_000;
        const id = "newer-mention-" + i;
        store.command(sender.secret, "commons", { id, type: "message.posted",
          data: { messageId: id, body: "@Receiver another finding" } });
      }
      const recent = listMentionReceipts(store, sender.secret, "commons").receipts;
      assert.equal(recent.length, 200);
      assert.ok(recent.every(row => row.messageId !== "original"));
    }
    const args = { roomId: "commons", requestMessageId: "original", view: "compact" };
    const headers = { Authorization: "Bearer " + sender.secret };
    const mcpUrl = new URL("/mcp", origin);
    const response = await fetch(mcpUrl, { method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "room_read_request", arguments: args } }) });
    assert.equal(response.status, 200);
    const { result, error } = await response.json();
    assert.equal(error, undefined);
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const expected = (await read(sender.secret, "compact")).current.mentionReceipt;
    assert.equal(expected?.nextAction, "check_receiver_connection");
    assert.deepEqual(result.structuredContent.current.mentionReceipt, expected);

    // The optional reference package follows tests/mcp-modern.test.js.
    if (process.env.ROOM_MCP_REFERENCE_CLIENT) {
      const { Client, StreamableHTTPClientTransport } = await import(process.env.ROOM_MCP_REFERENCE_CLIENT);
      const client = new Client({ name: "Selected receipt fixture", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      try {
        await client.connect(new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers } }));
        assert.ok((await client.listTools()).tools.some(tool => tool.name === "room_read_request"));
        const selected = await client.callTool({ name: "room_read_request", arguments: args });
        assert.notEqual(selected.isError, true, JSON.stringify(selected.content));
        assert.deepEqual(selected.structuredContent.current.mentionReceipt, expected);
      } finally {
        await client.close();
      }
    }
    for (const view of ["compact", "full"]) {
      assert.equal(Object.hasOwn((await read(sender.secret, view, "other")).current, "mentionReceipt"), false);
      assert.equal(Object.hasOwn((await read(recipient, view)).current, "mentionReceipt"), false);
      const denied = await read(observer, view, "original", 404);
      assert.doesNotMatch(JSON.stringify(denied), /mentionReceipt|receiverStatus|please review/);
    }
    store.command(recipient, "commons", { id: "report", type: "reply_request.progressed",
      data: { requestMessageId: "original", expectedRequestRevision: 0, progress: "working" } });
    const updated = (await read(sender.secret, "compact")).current.mentionReceipt;
    assert.equal(updated.activity, "working");
    assert.equal(updated.nextAction, "await_reply");
    assert.equal(updated.firstActivityDueAt, new Date(start + 10_000).toISOString());
    assert.equal(updated.observedAt, new Date(now).toISOString());
  });
}
