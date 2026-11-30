// Product journey across real loopback endpoints. The fixture creates identities,
// baseline permissions, consent, and a session. The workflow uses HTTP exclusively.
import { once } from "node:events";
import { fork, execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, realpathSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { AgentWakeClient } from "../client/agent-wake.mjs";
import { dispatchScopedWake } from "../packages/room-host-link/scoped-wake.mjs";
import { decisionPoller } from "../packages/room-host-link/decision-continuation.mjs";
import { HubClient } from "../packages/room-host-link/hub-client.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { buildReplyCommand } from "../client/reply-actions.mjs";
import { linkWithProof } from "./helpers/link-with-proof.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";

process.env.ROOM_DECISION_GATE = "1";
const revision = "a".repeat(40), fixedRevision = "b".repeat(40);
const vendors = {primary:"openai",builder:"openai",first:"anthropic",second:"openai",standby:"xai",fixer:"anthropic",verifier:"openai"};

async function setup(t, representation, boundVendors=vendors) {
  const roomId="commons", store=new RoomStore(":memory:");
  t.after(()=>store.close());
  store.initialize(initialRoom(),{representation});
  const owner=store.issueAccessKey(roomId,"owner"),roles={};
  for (const [name,vendor] of Object.entries(boundVendors)) {
    const agent=store.identities.create("Fixture "+name);
    linkWithProof(store,owner,roomId,agent,{displayName:name,permissions:[]});
    setTier(store.db,roomId,agent.identityId,"t2_standard",{updatedBy:"owner",nowMs:Date.now()});
    roles[name]={memberId:agent.identityId,vendor,headers:{authorization:"Bearer "+agent.secret}};
  }
  // This fixture's independent test seats explicitly authorize each expected handoff.
  for (const [from,to] of [["owner","primary"],["primary","builder"],["primary","first"],["primary","second"],
    ["primary","standby"],["primary","fixer"],["fixer","verifier"]]) {
    const sender=roles[from]?.memberId ?? from, recipient=roles[to].memberId;
    store.dmConsents.request(roomId,sender,recipient,"Synthetic journey");
    store.dmConsents.decide(roomId,recipient,sender,"approve");
  }
  const member = name=>({memberId:roles[name].memberId,vendor:roles[name].vendor});
  const team={primary:member("primary"),builder:member("builder"),reviewers:[member("first"),member("second")],
    standby:member("standby"),fixer:member("fixer"),verifier:member("verifier")};
  process.env.ROOM_DECISION_TEAMS=JSON.stringify({[roomId]:team});
  t.after(()=>delete process.env.ROOM_DECISION_TEAMS);
  const account=store.ensureHumanAccountBinding(roomId,"owner");
  const server=createRoomServer({store});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeStreams();server.closeAllConnections();server.close();});
  const origin="http://127.0.0.1:"+server.address().port,base="/api/rooms/"+roomId;
  function loginAs(session) {
    const slot=store.createAccountSessionSlot();
    const login=store.loginAccountSession(slot.token,store.issueAccountAccessKey(account.id),0);
    roles[session]={memberId:"owner",headers:{cookie:"account_session="+slot.token,"x-project-room-auth":"account",
      "x-session-binding":login.sessionBinding,"x-csrf-token":login.csrf,origin}};
  }
  loginAs("owner");
  async function call(name,path,body) {
    const res=await fetch(origin+path,{method:body ? "POST" : "GET",
      headers:{...roles[name].headers,"content-type":"application/json"},body:body ? JSON.stringify(body) : undefined});
    return {status:res.status,value:await res.json()};
  }
  async function ok(name,path,body) {
    const {status,value}=await call(name,path,body);
    assert.ok(status>=200&&status<300,name+" "+path+" "+status+" "+JSON.stringify(value));
    return value;
  }
  const read=(name,id)=>ok(name,base+"/reply-context?requestMessageId="+encodeURIComponent(id));
  async function answer(name,id,body,key) {
    const selected=await read(name,id);
    const template=selected.responseActions.find(a=>a.arguments.responseOutcome==="answered");
    assert.ok(template,name+" received an actionable registered Ask");
    const command=buildReplyCommand({roomId,memberId:roles[name].memberId},"room_respond_to_request",{...template.arguments,requestId:key,body});
    return ok(name,base+"/commands",command);
  }
  async function act(name,pointer,extra={}) {
    assert.equal(pointer.method,"POST");assert.ok(pointer.path.startsWith(base+"/decision-gates/"));
    return ok(name,pointer.path,{...pointer.body,...extra});
  }
  const primary=new HubClient({origin,roomId,memberId:roles.primary.memberId,token:roles.primary.headers.authorization.slice(7)});
  const errors=[];
  const poll=decisionPoller({client:primary,config:{origin,roomId,memberId:roles.primary.memberId,allowedRequesterIds:["owner"],workItemId:null,followDecisionActions:true},onError:(id,e)=>errors.push(e)});
  const tick=async()=>{await poll.tick();await poll.drain();if(errors.length)throw errors.shift();};
  return {origin,call,ok,read,answer,act,base,roles,loginAs,tick};
}

for (const representation of [undefined,"normalized-current-v1"]) {
  test("one human intake through registered reviewers, independent verification and original answer in "+(representation??"legacy"), async t=>{
    const {origin,call,ok,read,answer,act,base,roles,loginAs,tick}=await setup(t,representation);
    const input={requestId:"journey-intake",goal:"Repair the fixture checkout",settles:"Which reviewed repair to run",
      revision,evidence:{diff:"-old\n+new",testOutput:"The first fixture assertion fails"}};
    const created=await ok("owner",base+"/decision-delegations",input);
    const id=created.askId;
    assert.ok(id,"intake returned the original Ask");
    const replay=await ok("owner",base+"/decision-delegations",input);
    assert.equal(replay.askId,id);
    const gatePath=base+"/decision-gates/"+id;
    const advance={action:"advance",expectedRevision:revision};
    await tick();
    const assignments=await ok("primary",gatePath+"/assignments",advance);
    assert.equal(assignments.assignments.length,3);
    for (const task of assignments.assignments) {
      const name = Object.keys(roles).find(n=>roles[n].memberId === task.memberId);
      assert.ok(["builder","first","second"].includes(name));
      const connection={origin,roomId:"commons",memberId:task.memberId,token:roles[name].headers.authorization.slice(7)};
      const pending=await new AgentWakeClient({connection}).wait({hostId:"review-"+name,cadenceSeconds:10,waitMs:0});
      assert.ok(pending.pendingWakes.some(w=>w.messageId===task.askId),name+" received its own wake after sibling private messages");
      const roleAsk=await read(name,task.askId);
      assert.equal(roleAsk.decisionAssignment.askId,id);
      assert.equal(roleAsk.decisionAssignment.assignmentAskId,task.askId);
      for (const progress of ["accepted","working"]) {
        const latest=await read(name,task.askId);
        const command=buildReplyCommand({roomId:"commons",memberId:roles[name].memberId},"room_progress_request",{
          requestId:progress+"-"+name,requestMessageId:task.askId,expectedRequestRevision:latest.request.revision,
          progress,note:"PRIVATE_ROLE_NOTE_"+name});
        await ok(name,base+"/commands",command);
      }
      await answer(name,task.askId,JSON.stringify({forAsk:id,revision,claim:name+" finding",evidence:name+" observed evidence"}),"submit-"+name);
    }
    await tick();
    loginAs("returnedOwner");
    assert.deepEqual(await ok("returnedOwner",base+"/decision-delegations",input),{askId:id,duplicate:true});
    const needs=await ok("returnedOwner",base+"/decision-gates?focus=needs_you");
    assert.deepEqual(needs.items.map(item=>item.askId),[id]);
    const before=await ok("returnedOwner",gatePath);
    assert.equal(before.reviews.length,2);
    assert.doesNotMatch(JSON.stringify(before),/PRIVATE_ROLE_NOTE_/);
    const choice={requestId:"journey-approval",expectedRevision:revision,choice:"both_hold",rationale:"The findings cover different cases",defect:"Fix the selected case"};
    assert.equal((await call("primary",gatePath,choice)).status,403);
    const approved=await ok("returnedOwner",gatePath,choice);
    assert.equal(approved.status,"approved");
    assert.equal((await ok("returnedOwner",gatePath,choice)).status,"approved");
    const selected=await read("primary",id);
    await tick();
    const dispatch=await act("primary",selected.decisionExecution,{brief:choice.defect});
    assert.equal((await act("primary",selected.decisionExecution,{brief:choice.defect})).assignmentAskId,dispatch.assignmentAskId);
    const fixAsk=await read("fixer",dispatch.assignmentAskId);
    const claim=await act("fixer",fixAsk.decisionExecution,{observedRevision:revision});
    assert.equal(claim.started,true);
    const active=await read("fixer",dispatch.assignmentAskId);
    const fixed=await act("fixer",active.decisionExecution,{fixedRevision,evidence:"Changed the checked fixture"});
    const verifierAsk=await read("verifier",fixed.assignmentAskId);
    const verified=await act("verifier",verifierAsk.decisionExecution,{verdict:"passed",evidence:"Independent fixture check passed"});
    assert.equal(verified.status,"complete");
    const returning=await read("primary",id);
    await tick();
    const terminal=await act("primary",returning.decisionExecution);
    assert.equal((await act("primary",returning.decisionExecution)).messageId,terminal.messageId);
    const result=await read("returnedOwner",id);
    assert.equal(result.request.status,"answered");
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_ROLE_NOTE_/);
    assert.equal(result.request.responseMessageId,terminal.messageId);
    const answers=result.page.items.filter(x=>x.kind==="answered");
    assert.equal(answers.length,1);assert.equal(answers[0].actorId,roles.primary.memberId);
    assert.match(answers[0].message.body,/Independent fixture check passed/);
    assert.equal(result.decisionVerification.revision,fixedRevision);
    assert.deepEqual((await ok("returnedOwner",base+"/decision-gates?focus=needs_you")).items,[]);
  });
}

const nativeRoot=process.env.ROOM_DECISION_NATIVE_FIXTURE;
const claude=process.env.ROOM_DECISION_REVIEW_CLI;
for (const fault of [false,true]) test("one account delegation starts two actual review vendors, runs the repair and answers across separate clones"+(fault ? " with killed reviewer and stale fix" : ""),{skip:!nativeRoot || !claude || fault && process.env.ROOM_DECISION_NATIVE_FAULTS!=="1"},async t=>{
  const root=realpathSync(nativeRoot);
  assert.ok(root.startsWith("/private/tmp/room-decision-qualification.") && existsSync(join(root,".scripted-copy-only")));
  const scratch=mkdtempSync(join(root,"native-delegation-"));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const project=join(scratch,"source"),verifier=join(scratch,"verifier"),hostData=join(root,"host");
  const binary=join(root,"t3-0.1.14-nightly.20261129.5452-darwin-arm64/t3");
  const git=(...args)=>execFileSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init","-b","main",project);git("-C",project,"config","user.name","Fixture");git("-C",project,"config","user.email","fixture@example.invalid");
  writeFileSync(join(project,"fixture.txt"),"before\n");git("-C",project,"add",".");git("-C",project,"commit","-m","base");
  git("clone","--no-local",project,verifier);
  const revision=git("-C",project,"rev-parse","HEAD");
  for(const p of [project,verifier]) execFileSync(binary,["project","add","--base-dir",hostData,p],{stdio:"pipe"});
  const {origin,ok,read,base,roles,loginAs,tick}=await setup(t,undefined,{...vendors,fixer:"openai",standby:"anthropic"});
  const timings={},acceptance={},faultTiming={},stop=new AbortController();
  let killedAsk,staleFixAsk;
  const deadline=AbortSignal.timeout(140000);
  const signal=AbortSignal.any([stop.signal,deadline]);
  t.after(()=>stop.abort());
  const primaryLoop=(async()=>{while(!signal.aborted){await tick();await wait(2000,undefined,{signal});}})();
  primaryLoop.catch(()=>{});
  async function pickup(name,from) {
    const member=roles[name],anthropic=member.vendor==="anthropic";
    const config={origin,roomId:"commons",memberId:member.memberId,workItemId:null,allowedRequesterIds:[roles[from].memberId],
      binary:anthropic ? claude : binary,provider:anthropic ? "claudeCli" : "codex",model:anthropic ? "haiku" : "gpt-6.2-sol",base:"main",hostData,
      project:name==="verifier" ? verifier : project,journal:join(scratch,name+".sqlite"),followDecisionActions:true,
      ...(name==="verifier" ? {decisionObjectSource:project} : {})};
    const connection={...config,token:member.headers.authorization.slice(7)};
    let lostAcceptance=false;
    if(fault && name==="fixer") connection.fetch=async(url,options)=>{
      const res=await fetch(url,options);
      if(!lostAcceptance && res.ok && options.method==="POST" && String(url).endsWith("/commands") && JSON.parse(options.body).data.progress==="accepted") {
        lostAcceptance=true;
        await res.arrayBuffer();
        throw new Error("Synthetic loss after accepted was recorded");
      }
      return res;
    };
    if(fault && name==="first") {
      const worker=fork(new URL("./helpers/decision-review-worker.mjs",import.meta.url),[],{env:{},execArgv:[],stdio:["ignore","ignore","inherit","ipc"]});
      t.after(()=>{if(worker.exitCode===null && !worker.signalCode)worker.kill("SIGKILL");});
      const entered=once(worker,"message",{signal});
      worker.send({connection,config});
      const [notice]=await entered;
      assert.equal(notice.type,"received");
      killedAsk=notice.messageId;
      const exited=once(worker,"exit",{signal});
      worker.kill("SIGKILL");
      assert.equal((await exited)[1],"SIGKILL");
      assert.equal(existsSync(config.journal),false);
      faultTiming.assignmentToKillMs=Date.now()-Date.parse((await read(name,killedAsk)).request.createdAt);
      return;
    }
    const receiver=new AgentWakeClient({connection}),considered=new Set();
    let wake,result;
    while(!result || result.status==="not_selected") {
      signal.throwIfAborted();
      const inbox=await receiver.wait({hostId:"native-"+name,cadenceSeconds:10,waitMs:6000});
      wake=inbox.pendingWakes.find(w=>w.kind==="dm" && w.messageId && !considered.has(w.messageId));
      if(!wake){await wait(750,undefined,{signal});continue;}
      considered.add(wake.messageId);
      const inject=fault && name==="fixer" && !staleFixAsk;
      if(inject) git("-C",project,"commit","--allow-empty","-m","unrelated revision before admission");
      try {
        result=await dispatchScopedWake({connection,config,wake,signal});
      } catch (error) {
        if(!lostAcceptance || faultTiming.acceptanceReplays || error.status!==0) throw error;
        faultTiming.acceptanceReplays=1;
        result=await dispatchScopedWake({connection,config,wake,signal});
      }
      if(inject) {
        assert.equal(result.status,"not_selected");
        staleFixAsk=wake.messageId;
        assert.equal(existsSync(config.journal),false);
      }
    }
    t.diagnostic(name+" "+JSON.stringify(result));
    assert.equal(result.status,"delivered",name+" "+JSON.stringify(result));
    const {request}=await read(name,wake.messageId);
    acceptance[name]=Date.parse(request.acceptedAt)-Date.parse(request.createdAt);
    timings[name]=Date.parse(request.workingAt)-Date.parse(request.createdAt);
    assert.ok(acceptance[name]>=0 && acceptance[name]<timings[name],name+" must commit to the assignment before the provider starts");
    assert.ok(timings[name]>=0 && timings[name]<10000,name+" first provider activity took "+timings[name]+" ms");
  }
  const reviews=Promise.all(["builder","first","second",...(fault ? ["standby"] : [])].map(name=>pickup(name,"primary")));
  const repair=Promise.all([pickup("fixer","primary"),pickup("verifier","fixer")]);
  reviews.catch(()=>{});repair.catch(()=>{});
  const delegated=await ok("owner",base+"/decision-delegations",{requestId:"actual-native-delegation",revision,
    goal:"Make fixture.txt contain exactly after followed by a newline.",settles:"Choose whether to fix the mismatch verified by the two reviews.",
    evidence:{diff:"fixture.txt currently contains before\\n; expected after\\n.",testOutput:"test actual=before expected=after failed"}});
  const gatePath=base+"/decision-gates/"+delegated.askId;
  await Promise.race([reviews,primaryLoop]);
  async function until(read,ready) {
    for(;;) {
      signal.throwIfAborted();
      const value=await read();
      if(ready(value)) return value;
      await Promise.race([wait(200),primaryLoop]);
    }
  }
  await until(()=>ok("owner",base+"/decision-gates?focus=needs_you"),v=>v.items.some(i=>i.askId===delegated.askId));
  loginAs("returnedOwner");
  assert.deepEqual((await ok("returnedOwner",base+"/decision-gates?focus=needs_you")).items.map(x=>x.askId),[delegated.askId]);
  const gate=await ok("returnedOwner",gatePath);
  assert.deepEqual(gate.reviews.map(x=>x.vendor).sort(),["anthropic","openai"]);
  if(fault) {
    const missed=gate.assignments.find(a=>a.askId===killedAsk);
    assert.equal(missed.state,"unresponsive");
    assert.equal(missed.firstActivityAt,null);
    const replacement=gate.assignments.find(a=>a.memberId===roles.standby.memberId);
    faultTiming.deadlineToReplacementMs=Date.parse((await read("standby",replacement.askId)).request.createdAt)-missed.deadlineAt;
    assert.ok(faultTiming.deadlineToReplacementMs>=0 && faultTiming.deadlineToReplacementMs<10000);
    assert.ok(!gate.reviews.some(r=>r.actorId===roles.first.memberId));
    assert.ok(gate.reviews.some(r=>r.actorId===roles.standby.memberId));
    assert.equal((await read("first",killedAsk)).request.workingAt,undefined);
  }
  const approval={requestId:"native-approval",expectedRevision:revision,choice:"both_hold",rationale:"Both report the mismatch",
    defect:"Replace the only line in fixture.txt (before) with after and a newline. Commit the change, verify the exact file contents, and summarize the proof."};
  await ok("returnedOwner",gatePath,approval);
  if(fault) {
    const changed=await until(()=>ok("returnedOwner",gatePath),v=>v.status==="stale");
    assert.equal(changed.revision,git("-C",project,"rev-parse","main"));
    assert.equal((await read("returnedOwner",delegated.askId)).page.items.filter(x=>x.kind==="answered").length,0);
    await ok("returnedOwner",gatePath,{...approval,requestId:"native-reapproval",expectedRevision:changed.revision});
  }
  await Promise.race([repair,primaryLoop]);
  const answer=await until(()=>read("returnedOwner",delegated.askId),v=>v.request.status==="answered");
  assert.equal(answer.page.items.filter(x=>x.kind==="answered").length,1);
  assert.equal(git("-C",verifier,"show",answer.decisionVerification.revision+":fixture.txt"),"after");
  assert.equal(readFileSync(join(verifier,"fixture.txt"),"utf8"),"before\n");
  assert.deepEqual((await ok("returnedOwner",base+"/decision-gates?focus=needs_you")).items,[]);
  if(fault){
    const history=await ok("returnedOwner",gatePath);
    assert.equal(history.status,"complete");
    assert.equal((await read("fixer",staleFixAsk)).request.workingAt,undefined);
    assert.equal(history.decisions.length,2);
    assert.equal(faultTiming.acceptanceReplays,1);
  }
  t.diagnostic(JSON.stringify({acceptedMs:acceptance,faultTiming,killedBeforeAdmission:!!killedAsk,staleBeforeProvider:!!staleFixAsk,humanDecisions:fault ? 2 : 1,nativeFirstWorkMs:timings,reviewVendors:gate.reviews.map(r=>r.vendor),originalAnswers:1,committedFix:answer.decisionVerification.revision}));
});
