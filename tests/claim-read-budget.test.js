// Claim schedulers used to scan every historical row. A full scan's rows all
// count against the Durable Object rows_read budget, so eligibility has to
// stay on the partial indexes even after the registry grows.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { earliestFutureAlarm, JOBS } from "../server/jobs.mjs";
import { openPullNextDue, syncClaimPullRequests } from "../server/claim-pr-sync.mjs";

test("claim eligibility reads indexes, not the historical registry", async t => {
  const directory = mkdtempSync(join(tmpdir(), "claim-read-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.initialize(initialRoom());
  store.transaction(() => {
    const insert = store.db.prepare("INSERT INTO work_claims (room_id, claim_id, item_json, updated_at) VALUES ('commons', ?, ?, 1)");
    for (let i = 0; i < 400; i++) {
      insert.run(`done-${i}`, JSON.stringify({ v: 1, kind: "work-claim", data: { id: `done-${i}`, state: "done" } }));
    }
  });
  const later = Date.now() + 86_400_000;
  store.workClaims.set("commons", {
    id: "open-pr", state: "claimed", owner: "owner", title: "Open",
    pullRequest: { url: "https://github.com/uuriko/project-room/pull/1", nextPollAt: later },
  });
  const plans = [];
  const original = store.db.prepare.bind(store.db);
  store.db.prepare = sql => {
    const stmt = original(sql);
    if (!/^\s*SELECT/i.test(sql) || !/\bwork_claims\b/i.test(sql) || /sqlite_master|EXPLAIN/i.test(sql)) return stmt;
    const detail = () => original(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => row.detail).join(" | ");
    return {
      all(...args) { plans.push(detail()); return stmt.all(...args); },
      get(...args) { plans.push(detail()); return stmt.get(...args); },
      run: (...args) => stmt.run(...args),
    };
  };
  assert.equal(openPullNextDue(store), later);
  earliestFutureAlarm(JOBS, { env: {}, store, now: Date.now(), lastRan: {}, runtime: "worker" });
  const tick = await syncClaimPullRequests(store, {
    env: {}, fetchImpl: async () => { throw new Error("network unused"); }, deadline: Date.now() + 2000, nowMs: Date.now(),
  });
  assert.equal(tick.checked, 0);
  const scans = plans.filter(plan => /\bSCAN work_claims\b/.test(plan) && !/USING (?:COVERING )?INDEX/.test(plan));
  assert.deepEqual(scans, [], plans.filter(plan => /\bSCAN work_claims\b/.test(plan)).join("\n"));
});
