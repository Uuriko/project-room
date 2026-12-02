// Slow jobs ride the two-hour safety-net cron. A pass can start a few
// seconds before the cadence anchor; the due slack still lets that pass
// run the job, and the next pass is a full cadence later.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobByName, jobIsDue, DAY_MS, SAFETY_NET_MS } from "../server/jobs.mjs";

const T = Date.parse("2026-10-17T10:30:35.702Z");
const PASSES_PER_DAY = Math.round(DAY_MS / SAFETY_NET_MS);
// Pass start = slot + the same offset, +/- up to 20 s of deterministic jitter.
const jitter = i => ((i * 7919) % 41) * 1000 - 20_000;

function simulate(job, passes) {
  let last = T, runs = 0, previousRan = false, back2back = 0;
  for (let i = 1; i <= passes; i++) {
    const at = T + i * SAFETY_NET_MS + jitter(i);
    const ran = jobIsDue(job, null, at, last);
    if (ran) { if (previousRan) back2back += 1; last = at; runs += 1; }
    previousRan = ran;
  }
  return { runs, back2back };
}

test("safety-net slow jobs run once per cron pass across a day of jitter", () => {
  for (const name of ["integrity", "retention", "store-growth"]) {
    const job = jobByName(name);
    assert.equal(job.slow, true);
    assert.equal(job.cadenceMs, SAFETY_NET_MS);
    const { runs, back2back } = simulate(job, PASSES_PER_DAY);
    assert.equal(runs, PASSES_PER_DAY, `${name}: one run per two-hour pass`);
    assert.equal(back2back, PASSES_PER_DAY - 1, `${name}: each pass is one cadence after the last run`);
  }
});

test("the daily backup runs once per day across two days of passes", () => {
  const job = jobByName("room-backup");
  assert.equal(job.cadenceMs, DAY_MS);
  assert.equal(simulate(job, PASSES_PER_DAY * 2).runs, 2);
});
