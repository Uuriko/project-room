import test from "node:test";
import assert from "node:assert/strict";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";
import { openGate, recordReview, reconcileReviews } from "../packages/decision-gate/gate.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";
process.env.ROOM_DECISION_GATE="1";

for (const representation of [undefined,"normalized-current-v1"]) {
  test("authenticated fix, independent verification and original recipient return in "+(representation??"legacy"),async t=>{
    const store=new RoomStore(":memory:");
    t.after(()=>store.close());
    const roomId="commons",askId="work", revision="a".repeat(40),fixedRevision="b".repeat(40);
    store.initialize(initialRoom(),{representation});
    const owner=store.issueAccessKey(roomId,"owner");
    function agent(name) {
      const a=store.identities.create(name);
      linkWithProof(store,owner,roomId,a,{displayName:name,permissions:[]});
      setTier(store.db,roomId,a.identityId,"t2_standard",{updatedBy:"owner",nowMs:Date.now()});
      return a;
    }
    const primary=agent("Primary"),fixer=agent("Fixer"),verifier=agent("Verifier"),other=agent("Other");
    const allow=(sender,receiver)=>{
      store.dmConsents.request(roomId,sender,receiver,"execution test");
      store.dmConsents.decide(roomId,receiver,sender,"approve");
    };
    allow("owner",primary.identityId);allow(primary.identityId,fixer.identityId);
    const server=createRoomServer({store});
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    t.after(()=>{server.closeStreams();server.closeAllConnections();server.close();});
    const origin="http://127.0.0.1:"+server.address().port,roomPath=origin+"/api/rooms/commons";
    const read=async(a,id,view="compact")=>{
      const r=await fetch(roomPath+"/reply-context?requestMessageId="+encodeURIComponent(id)+"&view="+view,{headers:{authorization:"Bearer "+a.secret}});
      return {code:r.status,value:await r.json()};
    };
    const call=async(a,posted,originalId=askId)=>{
      const r=await fetch(roomPath+"/decision-gates/"+originalId+"/execution",{method:"POST",headers:{authorization:"Bearer "+a.secret,"content-type":"application/json"},body:JSON.stringify(posted)});
      return {code:r.status,value:await r.json()};
    };
    async function decision(path) {
      const response=await fetch(roomPath+"/decision-gates"+path,{headers:{authorization:"Bearer "+primary.secret}});
      return {code:response.status,value:await response.json()};
    }
    async function assertHidden(id) {
      assert.equal((await decision("/"+id)).code,404);
      const work=await decision("?focus=work");
      assert.equal(work.code,200);
      assert.equal(work.value.items.some(item=>item.askId===id),false);
      const selected=await read(primary,id);
      assert.ok([200,404].includes(selected.code));
      assert.equal(selected.value.decisionVerification,undefined);
      assert.equal(selected.value.decisionExecution,undefined);
      const catchUp=await read(primary,id,"catch_up");
      assert.ok([200,404].includes(catchUp.code));
      if (catchUp.code===200) {
        assert.equal(catchUp.value.verifiedRevision,null);
        assert.equal(catchUp.value.decisionExecution,undefined);
      }
    }
    const command=(action,extra)=>({action,decisionId:"decision",expectedRevision:revision,...extra});
    const opening=store.command(owner,roomId,{id:"original-ask",type:"message.posted",data:{
      messageId:askId,body:"Private original marker",requestKind:"reply",toMemberId:primary.identityId}});
    const roles=[{actorId:"review1",vendor:"one"},{actorId:"review2",vendor:"two"}];
    openGate(store.db,{roomId,askId,revision,goal:"Private goal",requesterId:"owner",recipientId:primary.identityId,decisionOwnerId:"owner",unblocks:"repair",fixerId:fixer.identityId,verifierId:verifier.identityId,reviewers:roles,originalEvidence:"Private original marker"});
    for (const r of roles) recordReview(store.db,{roomId,askId,...r,revision,claim:"finding",evidence:"private review"});
    reconcileReviews(store.db,{roomId,askId,actorMemberId:primary.identityId,authenticatedHuman:false,expectedRevision:revision,requestId:"decision",choice:"both_hold",rationale:"apply both",defect:"approved repair"});

    const start=command("dispatch_fix",{brief:"Explicitly shared work brief"});
    assert.equal((await read(primary,askId)).value.decisionExecution.body.action,"dispatch_fix");
    const dispatch=await call(primary,start);assert.equal(dispatch.code,200,JSON.stringify(dispatch.value));
    const fixId=dispatch.value.assignmentAskId;
    assert.equal((await call(primary,start)).value.assignmentAskId,fixId);
    assert.equal((await read(fixer,askId)).code,404);
    const selected=(await read(fixer,fixId)).value;
    assert.equal(selected.page.items[0].message.body,start.brief);
    assert.equal(selected.decisionExecution.body.action,"claim_fix");
    assert.doesNotMatch(JSON.stringify(selected),/Private original marker|private review/);
    const claim=command("claim_fix",{observedRevision:revision});
    assert.equal((await call(other,claim)).code,404);
    assert.equal((await call(verifier,claim)).code,404);
    assert.equal((await call(fixer,claim)).value.started,true);
    assert.equal((await call(fixer,claim)).value.duplicate,true);
    const submission=command("submit_fix",{fixedRevision,evidence:"Shareable patch evidence",answerBasis:selected.current.answerBasis});
    store.dmConsents.block(roomId,verifier.identityId,fixer.identityId);
    const noConsent=await call(fixer,submission);
    assert.ok([403,409,422].includes(noConsent.code),JSON.stringify(noConsent));
    assert.equal((await read(fixer,fixId)).value.request.status,"open");
    store.dmConsents.unblock(roomId,verifier.identityId,fixer.identityId);
    allow(fixer.identityId,verifier.identityId);
    const submit=await call(fixer,submission);
    assert.equal(submit.code,200,JSON.stringify(submit.value));
    assert.equal((await call(fixer,submission)).value.duplicate,true);
    const verifyId=submit.value.assignmentAskId;
    assert.equal((await call(fixer,{...submission,evidence:"another result"})).code,409);
    assert.equal((await read(verifier,askId)).code,404);
    const verification=(await read(verifier,verifyId)).value;
    assert.equal(verification.decisionExecution.body.fixedRevision,fixedRevision);
    const verify=command("verify_fix",{fixedRevision,evidence:"Independent tests passed",verdict:"passed",answerBasis:verification.current.answerBasis});
    assert.equal((await call(verifier,{...verify,fixedRevision:revision})).code,409);
    assert.equal((await call(fixer,verify)).code,404);
    assert.equal((await call(verifier,verify)).code,200);
    assert.equal((await call(verifier,verify)).value.duplicate,true);
    const current=(await read(primary,askId)).value;
    assert.equal(current.request.status,"open");
    assert.equal(current.decisionVerification.revision,fixedRevision);
    const ret=current.decisionExecution.body;
    assert.equal(ret.action,"return_result");
    assert.equal(ret.answerBasis.contextEventId,opening.event.id);
    assert.equal((await call(verifier,ret)).code,404);
    const returned=await call(primary,ret);assert.equal(returned.code,200,JSON.stringify(returned.value));
    assert.equal((await call(primary,ret)).value.duplicate,true);
    const result=(await read({secret:owner},askId)).value;
    assert.equal(result.request.status,"answered");
    assert.equal(result.request.responseMessageId,returned.value.messageId);
    const answers=result.page.items.filter(r=>r.kind==="answered");
    assert.equal(answers.length,1);
    assert.equal(answers[0].actorId,primary.identityId);
    assert.equal(answers[0].message.replyToId,askId);
    assert.match(answers[0].message.body,/Independent tests passed/);
    assert.equal((await decision("/"+askId)).value.verified.revision,fixedRevision);
    const catchUp=await read(primary,askId,"catch_up");
    assert.equal(catchUp.value.verifiedRevision,fixedRevision);
    assert.equal(catchUp.value.decisionExecution,undefined);
    assert.match(catchUp.value.text,/Independent tests passed/);
    store.dmConsents.block(roomId,primary.identityId,"owner");
    await assertHidden(askId);
    store.dmConsents.unblock(roomId,primary.identityId,"owner");
    allow("owner",primary.identityId);
    assert.equal((await decision("/"+askId)).code,200);
    store.command(owner,roomId,{id:"withdraw-completed",type:"message.deleted",data:{messageId:askId,expectedMessageRevision:0}});
    await assertHidden(askId);
    // The primary may fix its own Ask. Keep that Ask open and avoid a self-DM.
    const second="primary-fixes";
    store.command(owner,roomId,{id:"secondary-opening",type:"message.posted",data:{messageId:second,toMemberId:primary.identityId,requestKind:"reply",body:"Second private assignment"}});
    openGate(store.db,{roomId,askId:second,revision,goal:"fix it",requesterId:"owner",recipientId:primary.identityId,decisionOwnerId:"owner",unblocks:"repair",fixerId:primary.identityId,verifierId:verifier.identityId,reviewers:roles,originalEvidence:"private input"});
    for (const r of roles) recordReview(store.db,{roomId,askId:second,...r,revision,claim:"finding",evidence:"evidence"});
    reconcileReviews(store.db,{roomId,askId:second,actorMemberId:primary.identityId,authenticatedHuman:false,expectedRevision:revision,requestId:"decision",choice:"both_hold",rationale:"apply",defect:"repair"});
    assert.equal((await call(primary,start,second)).value.assignmentAskId,second);
    assert.equal((await read(primary,second)).value.decisionExecution.body.action,"claim_fix");
    assert.equal((await call(primary,claim,second)).value.started,true);
    const selfInput=(await read(primary,second)).value;
    assert.equal(selfInput.request.status,"open");
    const selfSubmit=await call(primary,{...submission,answerBasis:selfInput.current.answerBasis},second);
    assert.equal(selfSubmit.code,200,JSON.stringify(selfSubmit.value));
    assert.equal((await read(primary,second)).value.request.status,"open");
    const secondVerification=(await read(verifier,selfSubmit.value.assignmentAskId)).value;
    assert.equal(secondVerification.decisionExecution.body.action,"verify_fix");
    assert.equal((await decision("/"+second)).code,200);
    store.command(owner,roomId,{id:"withdraw-second",type:"message.deleted",data:{messageId:second,expectedMessageRevision:0}});
    await assertHidden(second);
    assert.equal((await read(verifier,selfSubmit.value.assignmentAskId)).value.decisionExecution,undefined);
    assert.equal((await call(verifier,{...verify,answerBasis:secondVerification.current.answerBasis},second)).code,404);
  });
}
