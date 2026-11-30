import test from "node:test";
import assert from "node:assert/strict";
import { askRunStatus } from "../src/reply-requests.js";

test("only this Ask's progress distinguishes reserved, running, interrupted and saved", () => {
  const open = {status:"open"};
  const run = {state:"working",updatedAt:1000};
  assert.match(askRunStatus(open,run,1000), /reserved/);
  assert.match(askRunStatus({...open,progressState:"acknowledged"},run,1000), /awaiting activity/);
  assert.match(askRunStatus({...open,progressState:"working"},run,1000), /reported working/);
  assert.match(askRunStatus(open,run,122000), /connection lost/);
  const interrupted = {...open,progressState:"error",progressNote:"Provider stopped after verified start"};
  assert.match(askRunStatus(interrupted,run,1000), /after verified start/);
  assert.match(askRunStatus(interrupted,{state:"result_ready"}), /delivery pending/);
  assert.equal(askRunStatus({...interrupted,status:"answered"},run),"");
});
