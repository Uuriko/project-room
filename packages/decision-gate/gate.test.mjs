import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { openGate, readDecision, listDecisions, recordReview, decide, reconcileReviews, advanceRevision, claimFix, verifyFix } from "./gate.mjs";

const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40);
const ask = {roomId:"private", askId:"ask-1"};
const reviewers = [{actorId:"review-a",vendor:"openai"},{actorId:"review-b",vendor:"anthropic"}];
const config = {...ask,authority:"requester",requesterId:"owner",recipientId:"primary-agent",decisionOwnerId:"owner",reviewers,
  fixerId:"fixer",verifierId:"verifier",goal:"Resolve the 401",revision:a,
  originalEvidence:"API returned 200 and the view returned 401",unblocks:"Fix selected Ask access"};
const owner = {...ask,actorMemberId:"owner",authenticatedHuman:true};
const input = {...owner,choice:"both_hold",expectedRevision:a,rationale:"The launcher and the view exercise separate paths.",
  defect:"The view omits the authenticated account session",requestId:"decision-1"};
const report = (role,claim) => ({...ask,...role,revision:a,claim,evidence:"source and test output"});

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  openGate(db,config);
  recordReview(db,report(reviewers[1],"Launcher passes its isolation test"));
  recordReview(db,report(reviewers[0],"Requester gets 401 in the view"));
  return db;
}

test("A retry cannot start twice, and a new head needs a new human decision", t => {
  const db = fixture(t);
  const first = decide(db,input);
  assert.equal(first.decision.acceptedClaims[0].actorId,"review-a");
  assert.equal(first.decision.acceptedClaims[1].actorId,"review-b");
  assert.equal(decide(db,input).duplicate,true);
  assert.throws(()=>decide(db,{...input,rationale:"changed"}),{status:409});
  assert.deepEqual(claimFix(db,{...ask,actorId:"fixer",observedRevision:b,decisionId:"decision-1",expectedRevision:a}),{status:"stale",started:false});
  assert.equal(listDecisions(db,owner).items.length,1);
  assert.equal(decide(db,input).status,"stale");
  assert.throws(()=>decide(db,{...input,requestId:"different"}),{status:409});
  const second = decide(db,{...input,requestId:"decision-2",expectedRevision:b});
  assert.equal(second.decisions[0].status,"stale");
  assert.equal(second.decision.revision,b);
  assert.ok(second.decision.acceptedClaims.every(r=>r.revision===a));
  assert.equal(second.originalEvidence,config.originalEvidence);
  assert.equal(second.originalRevision,a);
  assert.deepEqual(claimFix(db,{...ask,actorId:"fixer",observedRevision:a,expectedRevision:a,decisionId:"decision-1"}),{status:"superseded",started:false});
  assert.equal(readDecision(db,owner).decision.requestId,"decision-2");
  const start = {...ask,actorId:"fixer",observedRevision:b,expectedRevision:b,decisionId:"decision-2"};
  assert.ok(claimFix(db,start).started);
  assert.deepEqual(claimFix(db,start),{status:"active",started:false,duplicate:true,actorId:"fixer",revision:b,decisionId:"decision-2"});
  const verification = {...ask,actorId:"verifier",revision:c,evidence:"4 identities passed"};
  assert.throws(()=>verifyFix(db,{...verification,actorId:"fixer"}),{status:403});
  assert.equal(verifyFix(db,verification).status,"complete");
  assert.equal(verifyFix(db,verification).duplicate,true);
  assert.deepEqual(listDecisions(db,owner).items,[]);
});

test("Bound party, role, vendor and revision before recording any action", t => {
  const db = fixture(t);
  const agent = {...owner,actorMemberId:"primary-agent",authenticatedHuman:false};
  assert.equal(readDecision(db,agent).canDecide,false);
  assert.equal(listDecisions(db,agent).items.length,1);
  assert.deepEqual(listDecisions(db,{...owner,actorMemberId:"outsider"}).items,[]);
  assert.throws(()=>readDecision(db,{...owner,actorMemberId:"outsider"}),{status:404});
  assert.throws(()=>decide(db,{...input,...agent}),{status:403});
  assert.throws(()=>decide(db,{...input,authenticatedHuman:false}),{status:403});
  assert.throws(()=>recordReview(db,report({...reviewers[0],vendor:"other"},"x")),{status:403});
  assert.equal(recordReview(db,{...report(reviewers[0],"x"),revision:b}).status,"superseded");
  assert.throws(()=>advanceRevision(db,{...ask,expectedRevision:b,revision:c,originalEvidence:"x"}),{status:409});
  assert.equal(readDecision(db,owner).revision,a);
});

test("Engineering findings go back to the assigned agent; the human decision remains reserved", t => {
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const principal={...input,actorMemberId:"primary-agent",authenticatedHuman:false};
  openGate(db,{...config,authority:undefined});
  for (const r of reviewers) recordReview(db,report(r,"Scoped review"));
  assert.deepEqual(listDecisions(db,owner).items,[]);
  assert.throws(()=>reconcileReviews(db,{...principal,actorMemberId:"owner"}),{status:403});
  assert.throws(()=>decide(db,input),{status:403});
  assert.equal(reconcileReviews(db,principal).decision.actorId,"primary-agent");
  advanceRevision(db,{...ask,expectedRevision:a,revision:b,originalEvidence:"Unrelated file changed"});
  assert.deepEqual(listDecisions(db,owner).items,[]);
  assert.equal(reconcileReviews(db,{...principal,expectedRevision:b,requestId:"confirmed-b"}).decision.revision,b);
  const reserved=fixture(t);
  assert.throws(()=>reconcileReviews(reserved,principal),{status:403});
  assert.equal(readDecision(reserved,owner).status,"awaitingInput");
});

test("A requester-reserved decision must be reachable by its original requester", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const decisionOwnerId of ["unrelated-owner",config.recipientId]) {
    assert.throws(() => openGate(db,{...config,decisionOwnerId}),{status:400,code:"invalid_decision_owner"});
  }
  assert.equal(openGate(db,config).status,"pending");
});
