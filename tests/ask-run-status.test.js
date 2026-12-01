import test from "node:test";
import assert from "node:assert/strict";
import { askRunNotice, askRunStatus } from "../src/reply-requests.js";

const opened = Date.parse("2026-11-29T00:00:00Z");
const ask = { status: "open", createdAt: new Date(opened).toISOString() };
const run = { state: "working", updatedAt: opened };

test("local deadline uses the opening with or without a reservation", () => {
  for (const observation of [null, run]) {
    const pending = askRunNotice(ask, observation, opened + 9999);
    assert.match(pending.label, /awaiting.*activity/i);
    assert.equal(pending.nextAt, opened + 10_000);
    assert.match(askRunStatus(ask, observation, opened + 10_000), /Unresponsive/);
  }
  assert.match(askRunStatus(ask, run, opened + 120_000), /Unresponsive/);
  assert.match(askRunStatus(ask, run, opened + 120_001), /connection lost/);
  assert.deepEqual(askRunNotice(ask, null, opened + 10_001, false), {label:"",nextAt:null});
});

test("only this Ask's recipient progress supersedes silence", () => {
  const now = opened + 20_000;
  assert.match(askRunStatus({...ask, progressState:"acknowledged"},run,now), /acknowledged/);
  assert.match(askRunStatus({...ask, progressState:"accepted"},run,now), /accepted/);
  assert.match(askRunStatus({...ask, progressState:"working"},run,now), /reported working/);
  const interrupted = {...ask,progressState:"error",progressNote:"Provider stopped after verified start"};
  assert.match(askRunStatus(interrupted,run,now), /after verified start/);
  assert.match(askRunStatus(interrupted,{state:"result_ready"},now), /delivery pending/);
  assert.match(askRunStatus({...ask,progressState:"needs_input",progressNote:"Which source?"},run,now), /Which source/);
  for (const status of ["answered","cancelled","declined"]) assert.deepEqual(askRunNotice({...interrupted,status},run,now),{label:"",nextAt:null});
});
