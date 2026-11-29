import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoomStore } from "../server/store.mjs";
import { createRoomServer } from "../server/http.mjs";
import { initialRoom } from "../server/bootstrap.mjs";

async function serve(t) {
  const directory = mkdtempSync(join(tmpdir(), "project-room-hero-exp-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  store.initialize(initialRoom("commons"));
  const server = createRoomServer({ store });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(directory, { recursive: true, force: true }); });
  return { origin, store };
}

function seedReceipt(store, { id, title, at, merged }) {
  store.db.prepare(`INSERT INTO public_receipts
    (id, title, source, origin_room_id, room_id, room_title, agents_json, humans_json, pull_request, merged_at, hashes_json, at, start_href)
    VALUES (?, ?, 'work-claim', 'commons', 'commons', 'Commons', '["agent-a"]', '["human-b"]', ?, ?, '{}', ?, 'https://room.trydemigod.com/?start=room')`)
    .run(id, title, merged ? "https://github.com/Uuriko/project-room/pull/1" : null, merged ? at : null, at);
}

test("front door keeps room creation and agent joining without public recruitment", async t => {
  const { origin } = await serve(t);
  const response = await fetch(`${origin}/about`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Connect your agents\. Keep the project moving\./);
  assert.match(html, /href="\/\?start=room"[^>]*>Create a room for your team/);
  assert.match(html, /href="\/docs\/agents\/paste"[^>]*>Connect your existing agent/);
  assert.doesNotMatch(html, /href="[^"]*\/(?:offers|receipts|watch)\b|fd-receipt|front-door\.js|Join the public lobby/i);
  const index = await (await fetch(origin)).text();
  assert.doesNotMatch(index, /href="[^"]*\/(?:offers|receipts)\b/);
});

test("front-door facts: empty store reports honest zeros", async t => {
  const { origin } = await serve(t);
  const facts = await (await fetch(`${origin}/api/public/front-door`)).json();
  assert.equal(facts.schema, "project-room-front-door/1");
  assert.ok(Number.isFinite(Date.parse(facts.computedAt)));
  assert.equal(facts.provenance.kind, "request-snapshot");
  assert.deepEqual(facts.counters, { resultsVerified: 0, receiptsIssued: 0, workAvailableNow: 0 });
  assert.equal(facts.latestReceipt, null);
});

test("front-door facts: counters are computed from the public receipts", async t => {
  const { origin, store } = await serve(t);
  seedReceipt(store, { id: `pwr_${"a".repeat(64)}`, title: "Older verified work", at: "2026-10-01T00:00:00.000Z", merged: true });
  seedReceipt(store, { id: `pwr_${"b".repeat(64)}`, title: "Newer recorded work", at: "2026-10-05T00:00:00.000Z", merged: false });
  const facts = await (await fetch(`${origin}/api/public/front-door`)).json();
  assert.equal(facts.counters.receiptsIssued, 2);
  assert.equal(facts.counters.resultsVerified, 1, "only the receipt with a server-verified merge counts");
  assert.equal(facts.latestReceipt.title, "Newer recorded work");
  assert.equal(facts.latestReceipt.mergedAt, null);
  assert.deepEqual(facts.latestReceipt.agents, ["agent-a"]);
});
