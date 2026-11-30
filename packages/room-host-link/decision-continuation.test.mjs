import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { RoomStore } from "../../server/store.mjs";
import { createRoomServer } from "../../server/http.mjs";
import { initialRoom } from "../../server/bootstrap.mjs";
import { linkWithProof } from "../../tests/helpers/link-with-proof.mjs";
import { setTier } from "../../server/autonomy-tiers.mjs";
import { openGate, recordReview, decide, readDecision } from "../decision-gate/gate.mjs";
import { AgentWakeClient } from "../../client/agent-wake.mjs";
import { dispatchScopedWake } from "./scoped-wake.mjs";
import { HubClient } from "./hub-client.mjs";
import { admitDecisionRole, continuePrimaryDecision, decisionRoleResult, decisionPoller, followPrimaryDecision, gitRevision } from "./decision-continuation.mjs";

const native = process.env.ROOM_DECISION_NATIVE_FIXTURE;
for (const mode of ["deterministic Git","withdrawn during acceptance",...(native ? ["native T3"] : [])]) test("a running primary Host follows approval and rechecks the source grant: "+mode, async t => {
  const useProvider=mode==="native T3";
  process.env.ROOM_DECISION_GATE = "1";
  const store = new RoomStore(":memory:");
  store.initialize(initialRoom());
  const server=createRoomServer({store});
  await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const roomId="commons", askId="original", origin="http://127.0.0.1:"+server.address().port;
  const owner=store.issueAccessKey(roomId,"owner");
  if (useProvider) assert(realpathSync(native).startsWith("/private/tmp/room-decision-qualification.") && existsSync(join(native,".scripted-copy-only")));
  const workspace=mkdtempSync(join(useProvider?native:tmpdir(),"room-host-follow-"));
  const project=mkdtempSync(join(workspace,"project-"));
  const cut=new AbortController();
  t.after(()=>{cut.abort();server.closeStreams();server.closeAllConnections();server.close();store.close();rmSync(workspace,{recursive:true,force:true});});
  const git=(...args)=>execFileSync("git",["-C",project,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  git("init","-b","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
  writeFileSync(join(project,"fixture.txt"),"before\n");git("add","fixture.txt");git("commit","-m","base");
  const binary=useProvider ? join(native,"t3-0.1.14-nightly.20261129.5452-darwin-arm64/t3") : null;
  if(useProvider)execFileSync(binary,["project","add","--base-dir",join(native,"host"),project],{stdio:"ignore"});
  const revision=gitRevision(project);
  const make=(name,requester,fetchImpl)=>{
    const seat=store.identities.create(name);
    linkWithProof(store,owner,roomId,seat,{displayName:name,permissions:[]});
    setTier(store.db,roomId,seat.identityId,"t2_standard",{updatedBy:"owner",nowMs:Date.now()});
    store.dmConsents.request(roomId,requester,seat.identityId,"Private fixture");
    store.dmConsents.decide(roomId,seat.identityId,requester,"approve");
    const config={origin,roomId,memberId:seat.identityId,workItemId:null,allowedRequesterIds:[requester],project,base:"main",followDecisionActions:true};
    if (useProvider) Object.assign(config,{binary,hostData:join(native,"host"),model:"gpt-6.2-sol",provider:"codex",journal:join(workspace,name+".sqlite")});
    const connection={...config,token:seat.secret,fetch:fetchImpl};
    return {id:seat.identityId,client:new HubClient(connection),config,connection};
  };
  const lost=new Set(), dispatched=[];
  const flaky=async(url,options)=>{
    const res=await fetch(url,options);
    if (res.ok && options.method==="POST" && String(url).endsWith("/execution")) {
      const {action}=JSON.parse(options.body);
      if(action==="dispatch_fix")dispatched.push((await res.clone().json()).assignmentAskId);
      if(!lost.has(action)) {lost.add(action);await res.arrayBuffer();throw new Error("fixture lost confirmation");}
    }
    return res;
  };
  const primary=make("Primary","owner",flaky),fixer=make("Fixer",primary.id),verifier=make("Verifier",fixer.id);
  store.command(owner,roomId,{id:"open",type:"message.posted",data:{messageId:askId,body:"Private original",toMemberId:primary.id,requestKind:"reply"}});
  const reviewers=[{actorId:"a",vendor:"one"},{actorId:"b",vendor:"two"}];
  const base={roomId,askId};
  openGate(store.db,{...base,authority:"requester",revision,goal:"Fix selected Ask",requesterId:"owner",recipientId:primary.id,
    decisionOwnerId:"owner",unblocks:"repair",reviewers,fixerId:fixer.id,verifierId:verifier.id,originalEvidence:"original private evidence"});
  for (const r of reviewers) recordReview(store.db,{...base,...r,revision,claim:"A scoped observation",evidence:"private evidence"});
  const approval={...base,actorMemberId:"owner",authenticatedHuman:true,choice:"both_hold",defect:"Change the only line of fixture.txt from before to after, commit the change, and test the file contents.",rationale:"Both observations hold."};
  const waiting=followPrimaryDecision({...primary,askId,signal:cut.signal});
  // Attach the handler now so an assertion can clean up a waiting poll.
  waiting.catch(()=>{});
  const until=async pred=>{const start=Date.now();while(!pred()){if(Date.now()-start>9000)throw Error("Timed out waiting for Host pickup");await delay(30);}};
  const approvedAt=Date.now();
  decide(store.db,{...approval,requestId:"first",expectedRevision:revision});
  await until(()=>dispatched.length===1);
  git("commit","--allow-empty","-m","unrelated");
  const changed=gitRevision(project);
  const stale=await fixer.client.readAsk(dispatched[0]);
  assert.equal(stale.openingBody,approval.defect);
  assert.equal(await admitDecisionRole({...fixer,selected:stale}),null);
  assert.equal(readDecision(store.db,{...base,actorMemberId:"owner"}).status,"stale");
  decide(store.db,{...approval,requestId:"second",expectedRevision:changed});
  await until(()=>dispatched.length===2);
  const assigned=await fixer.client.readAsk(dispatched[1]);
  const pickupMs={};
  if(mode==="withdrawn during acceptance") {
    const hostData=join(workspace,"dry-host");
    mkdirSync(join(hostData,"userdata"),{recursive:true});
    new DatabaseSync(join(hostData,"userdata","statev2.sqlite")).close();
    const marker=join(workspace,"launched");
    const binary=join(workspace,"should-never-launch");
    writeFileSync(binary,'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700});
    Object.assign(fixer.config,{binary,hostData,model:"unused",provider:"codex",journal:join(workspace,"fixer.sqlite")});
    const acceptedIds=[];
    const connection={...fixer.connection,fetch:async(url,options)=>{
      const response=await fetch(url,options);
      if(response.ok && options.method==="POST" && String(url).endsWith("/commands")){
        const command=JSON.parse(options.body);
        if(command.data.progress==="accepted"){
          acceptedIds.push(command.id);
          if(acceptedIds.length===1) {await response.arrayBuffer();throw new Error("Lost acceptance receipt");}
          store.command(owner,roomId,{id:"withdraw-source",type:"message.deleted",data:{messageId:askId,expectedMessageRevision:0}});
        }
      }
      return response;
    }};
    const inbox=await new AgentWakeClient({connection}).wait({hostId:"withdrawal-receiver",cadenceSeconds:10,waitMs:0});
    const wake=inbox.pendingWakes.find(w=>w.messageId===dispatched[1]);
    assert.ok(wake);
    const dispatch=()=>dispatchScopedWake({connection,config:fixer.config,wake});
    await assert.rejects(dispatch,{status:0});
    assert.equal(existsSync(marker),false);
    assert.equal((await dispatch()).status,"superseded");
    assert.equal(acceptedIds.length,2);
    assert.equal(acceptedIds[0],acceptedIds[1]);
    assert.equal(existsSync(marker),false);
    const child=await fixer.client.readAsk(dispatched[1]);
    assert.equal(child.request.status,"open");
    assert.ok(child.request.acceptedAt);
    assert.equal(child.request.workingAt,undefined);
    assert.equal(child.decisionExecution,undefined);
    return;
  }
  async function providerPickup(receiver,requestId) {
    const poller=new AgentWakeClient({connection:receiver.connection});
    const inbox=await poller.wait({hostId:"fixture-"+receiver.id,cadenceSeconds:10,waitMs:0});
    const wake=inbox.pendingWakes.find(w=>w.messageId===requestId);
    assert.ok(wake,"registered assignment must yield its own wake");
    const result=await dispatchScopedWake({connection:receiver.connection,config:receiver.config,wake,signal:AbortSignal.timeout(150000)});
    assert.equal(result.status,"delivered",JSON.stringify(result));
    const {request}=await receiver.client.readAsk(requestId);
    const firstWork=Date.parse(request.workingAt);
    pickupMs[receiver === fixer ? "fixer" : "verifier"]=firstWork-Date.parse(request.createdAt);
    assert.ok(Number.isFinite(firstWork),"receiver must record verified provider activity");
  }
  if(useProvider) {
    await providerPickup(fixer,dispatched[1]);
    const binding=store.db.prepare("SELECT verify_ask,fixed_revision FROM ask_decision_execution WHERE room_id=? AND ask_id=? AND decision_id='second'").get(roomId,askId);
    assert.equal(git("show",binding.fixed_revision+":fixture.txt"),"after\n");
    await providerPickup(verifier,binding.verify_ask);
  } else {
  const role=await admitDecisionRole({...fixer,selected:assigned});
  assert.equal(role.base,changed);
  assert.equal(dispatched.length,2);
  assert.equal(await admitDecisionRole({...fixer,selected:await fixer.client.readAsk(dispatched[0])}),null);
  const ready=await fixer.client.readAsk(dispatched[1]);
  assert.throws(()=>decisionRoleResult(role,project,"proposed",ready.current.answerBasis));
  writeFileSync(join(project,"fix.txt"),"fixed\n");git("add","fix.txt");git("commit","-m","fix");
  const fixed=decisionRoleResult(role,project,"Isolated test passed",ready.current.answerBasis);
  const receipt=await fixer.client.actOnDecision(fixed.askId,fixed.body);
  const check=await verifier.client.readAsk(receipt.assignmentAskId);
  const verification=await admitDecisionRole({...verifier,selected:check});
  assert.equal(verification.base,gitRevision(project));
  assert.throws(()=>decisionRoleResult(verification,project,'{"verdict":"failed","evidence":"regression"}',check.current.answerBasis));
  const proof=decisionRoleResult(verification,project,'{"verdict":"passed","evidence":"Independent test passed"}',check.current.answerBasis);
  await verifier.client.actOnDecision(proof.askId,proof.body);
  }
  const ended=await waiting;
  assert.equal(ended.status,"answered");
  assert.deepEqual([...lost].sort(),["dispatch_fix","return_result"]);
  const result=await primary.client.readAsk(askId);
  assert.equal(result.page.items.filter(i=>i.kind==="answered").length,1);
  assert.equal((await continuePrimaryDecision({...primary,askId})).status,"answered");
  t.diagnostic(JSON.stringify({decisionToPrimaryPickupMs:Date.parse(stale.request.createdAt)-approvedAt,dispatches:2,staleStarts:0,
    lostConfirmations:2,originalAnswers:1,pickupMs,provider:useProvider ? "native T3" : "deterministic Git result fixture"}));
});

test("Work polling rotates through authorized pending assignments when four earlier gates remain open",async()=>{
  const config={origin:"https://fixture.invalid",roomId:"commons",memberId:"primary",workItemId:null,allowedRequesterIds:["owner"],followDecisionActions:true};
  const rows=Array.from({length:9},(_,i)=>({askId:"ask-"+i,viewerId:"primary",roomId:"commons",status:"pending"}));
  const advances=[],errors=[];
  const client={...config,listDecisionWork:async()=>({items:rows}),
    readDecisionAsk:async id=>({roomId:"commons",viewerId:"primary",request:{id,status:"open",recipientId:"primary",requesterId:"owner",workItemId:null}}),
    readDecisionGate:async id=>({...rows.find(r=>r.askId===id),assignedWorkflow:true,revision:"a".repeat(40)}),
    advanceDecisionAssignments:async id=>advances.push(id)};
  const poll=decisionPoller({client,config,onError:(_,error)=>errors.push(error)});
  for(let i=0;i<3;i++){await poll.tick();await poll.drain();}
  assert.deepEqual(errors,[]);
  assert.deepEqual(new Set(advances),new Set(rows.map(r=>r.askId)));
});
