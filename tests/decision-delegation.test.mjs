import test from "node:test";
import assert from "node:assert/strict";
import { buildReplyCommand } from "../client/reply-actions.mjs";
import { openGate,readDecision } from "../packages/decision-gate/gate.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { advanceDelegation,selectedDelegationAssignment } from "../server/decision-delegation.mjs";
import { RoomStore } from "../server/store.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";

process.env.ROOM_DECISION_GATE="1";
const roomId="commons",askId="original",revision="a".repeat(40);
function fixture(t,representation) {
  let time=Date.now();
  const store=new RoomStore(":memory:",{now:()=>time});
  t.after(()=>store.close());
  store.initialize(initialRoom(),{representation});
  const owner=store.issueAccessKey(roomId,"owner");
  const seats={};
  for (const [name,vendor] of Object.entries({p:"primary",b:"one",r:"two",s:"one",fallback:"two"})) {
    const identity=store.identities.create(name+" seat");
    linkWithProof(store,owner,roomId,identity,{displayName:name+" seat",permissions:[]});
    seats[name]={memberId:identity.identityId,vendor,secret:identity.secret};
    setTier(store.db,roomId,identity.identityId,"t2_standard",{updatedBy:"owner",nowMs:time});
  }
  const {p,b,r,s,fallback}=seats;
  const consent=(from,to)=>{
    store.dmConsents.request(roomId,from,to,"Delegation fixture");
    store.dmConsents.decide(roomId,to,from,"approve");
  };
  consent("owner",p.memberId);
  for (const actor of [b,r,s,fallback]) consent(p.memberId,actor.memberId);
  store.command(owner,roomId,{id:"open",type:"message.posted",data:{requestKind:"reply",messageId:askId,toMemberId:p.memberId,body:"private source never approved for sharing"}});
  const plan={primary:p,builder:b,reviewers:[r,s],standby:fallback,goal:"shared goal",settles:"shared completion condition",revision,evidence:{testOutput:"shared observation"}};
  openGate(store.db,{roomId,askId,authority:"requester",requesterId:"owner",decisionOwnerId:"owner",recipientId:p.memberId,
    goal:plan.goal,revision,originalEvidence:plan.evidence,unblocks:plan.settles,reviewers:[r,s].map(a=>({actorId:a.memberId,vendor:a.vendor})),fixerId:b.memberId,verifierId:s.memberId});
  store.db.exec("CREATE TABLE decision_delegations(room_id,ask_id,plan,PRIMARY KEY(room_id,ask_id))");
  const publicPlan=JSON.stringify(plan,(k,v)=>k==="secret"?undefined:v);
  store.db.prepare("INSERT INTO decision_delegations VALUES(?,?,?)").run(roomId,askId,publicPlan);
  function advance(who=p) {return advanceDelegation(store,who.secret,roomId,askId,{action:"advance",expectedRevision:revision});}
  function select(actor,id) {return store.replyRequests.selected(actor.secret,roomId,id);}
  function projected(actor,id) {return selectedDelegationAssignment(store,actor.secret,roomId,select(actor,id));}
  function write(actor,name,args) {
    const command=buildReplyCommand({roomId,memberId:actor.memberId},name,args);
    return store.command(actor.secret,roomId,command);
  }
  function progress(actor,id,state) {
    return write(actor,"room_progress_request",{requestId:id+state,requestMessageId:id,expectedRequestRevision:0,progress:state});
  }
  function answer(actor,id,body=JSON.stringify({forAsk:askId,revision,claim:actor.vendor+" finding",evidence:"shareable excerpt"})) {
    return write(actor,"room_respond_to_request",{requestId:"answer"+id,responseToRequestId:id,toMemberId:p.memberId,workItemId:null,
      responseOutcome:"answered",...select(actor,id).current.answerBasis,body});
  }
  return {store,owner,seats,advance,projected,select,progress,answer,tick:ms=>time+=ms};
}
for (const representation of [undefined,"normalized-current-v1"]) {
  test("registered delegation records timely work and substitutes only the silent role in "+(representation??"legacy"),t=>{
    const f=fixture(t,representation),{p,b,r,s,fallback}=f.seats;
    assert.throws(()=>f.advance(r));
    const first=f.advance(),id=actor=>first.assignments.find(a=>a.memberId===actor.memberId).askId;
    assert.deepEqual(first,f.advance());
    const marker=f.projected(b,id(b));
    assert.equal(marker.role,"builder");assert.equal(marker.askId,askId);
    assert.doesNotMatch(JSON.stringify(f.select(b,id(b))),/private source never approved/);
    assert.equal(f.projected(p,id(b)),null);
    const selected=f.select(b,id(b));
    const scoped=Object.create(f.store);
    const scopes=["rooms:read","chat:read","work:read","chat:write"];
    scoped.authenticate=()=>({kind:"oauth-agent",member:{kind:"agent",id:b.memberId},oauthScopes:scopes});
    assert.ok(selectedDelegationAssignment(scoped,b.secret,roomId,selected),"review tasks do not require permission to decide");
    assert.throws(()=>advanceDelegation(scoped,b.secret,roomId,askId,{action:"advance",expectedRevision:revision}),{status:404});
    scopes.pop();
    assert.equal(selectedDelegationAssignment(scoped,b.secret,roomId,selected),null,"read-only grant has no execution marker");
    f.tick(1000);
    f.progress(s,id(s),"accepted");f.progress(s,id(s),"working");f.progress(r,id(r),"accepted");
    f.answer(b,id(b));
    assert.equal(f.advance().assignments.find(a=>a.memberId===s.memberId).state,"active");
    f.tick(9000);
    assert.equal(f.projected(r,id(r)),null);
    const rerouted=f.advance();
    assert.equal(rerouted.assignments.length,4);
    assert.equal(rerouted.assignments.find(a=>a.memberId===r.memberId).state,"unresponsive");
    const replacement=rerouted.assignments.find(a=>a.memberId===fallback.memberId);
    assert.equal(f.projected(fallback,replacement.askId).role,"reviewer");
    f.answer(r,id(r),"late protected result");
    f.answer(fallback,replacement.askId);f.answer(s,id(s));
    const done=f.advance();
    assert.equal(done.status,"awaitingInput");
    assert.equal(done.assignments.find(a=>a.memberId===r.memberId).state,"superseded");
    assert.deepEqual(done,f.advance());
    const gate=readDecision(f.store.db,{roomId,askId,actorMemberId:"owner"});
    assert.deepEqual(gate.reviews.map(x=>x.actorId),[fallback.memberId,s.memberId]);
    assert.doesNotMatch(JSON.stringify(gate),/late protected/);
  });

  test("withdrawn source, foreign role and unlabeled private answer cannot authorize collection in "+(representation??"legacy"),t=>{
    const f=fixture(t,representation),{b,r,s,p}=f.seats;
    const assignments=f.advance().assignments,id=actor=>assignments.find(a=>a.memberId===actor.memberId).askId;
    f.answer(r,id(r),"private unapproved result");
    const invalid=f.advance().assignments.find(a=>a.memberId===r.memberId);
    assert.equal(invalid.state,"unavailable");assert.doesNotMatch(JSON.stringify(invalid),/unapproved/);
    assert.throws(()=>f.select(s,id(b)));
    f.store.dmConsents.block(roomId,p.memberId,"owner");
    assert.equal(f.projected(b,id(b)),null);
    assert.throws(()=>f.advance(),e=>[403,404,409].includes(e.status));
  });
}
