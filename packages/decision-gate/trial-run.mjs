import assert from 'node:assert/strict';
import {fork,execFile,execFileSync} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {readFileSync, writeFileSync, realpathSync, existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {assign,ensureAssignments,reassignExpired,submitResult} from './assignments.mjs';
import {openGate,recordReview,readDecision} from './gate.mjs';

const root=process.env.ROOM_TRIAL_ROOT;
assert(root && realpathSync(root).startsWith('/private/tmp/room-decision-'));
assert(existsSync(join(root,'.room-decision-trial')));
const source=process.env.ROOM_TRIAL_SOURCE;
const load=p=>import(pathToFileURL(resolve(source,p)));
const {RoomStore,PILOT_LIMITS}=await load('server/store.mjs');
const {linkWithProof}=await load('tests/helpers/link-with-proof.mjs');
const roomId='commons', database=join(root,'hub-copy/source.sqlite'), repo=join(root,'repository');
const revision=execFileSync('/usr/bin/git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const store=new RoomStore(database,{bodiesAtRest:true,projectionByteLimit:PILOT_LIMITS.legacyProjectionCeilingBytes});
const db=store.db, requesterId='owner', askId=randomUUID(), owner=store.issueAccessKey(roomId,requesterId);
const roles={};
for(const name of ['builder','auth','late','launcher','fixer','verifier']){
 const identity=store.identities.create('Decision '+askId.slice(0,8)+' '+name);
 linkWithProof(store,owner,roomId,identity,{displayName:'Decision '+askId.slice(0,8)+' '+name,permissions:[]});
 roles[name]=identity.identityId;
}
store.dmConsents.request(roomId,requesterId,roles.builder,'Private disposable decision trial');
store.dmConsents.decide(roomId,roles.builder,requesterId,'approve');
const goal='Review the original-Ask permalink launcher and account-authenticated reading. Resolve independently evidenced findings, repair the authorized path, and verify the exact revision.';
store.command(owner,roomId,{id:randomUUID(),type:'message.posted',data:{messageId:askId,body:goal,toMemberId:roles.builder,requestKind:'reply'}});
const reviews=[{actorId:roles.auth,vendor:'anthropic'},{actorId:roles.launcher,vendor:'openai'}];
const basis={authority:"requester",roomId,askId,requesterId,recipientId:roles.builder,decisionOwnerId:requesterId,goal,revision,reviewers:reviews,fixerId:roles.fixer,verifierId:roles.verifier,originalEvidence:{testOutput:readFileSync(join(repo,'evidence/observations.json'),'utf8')},unblocks:'Fix the precise access regression and independently verify the original view.'};
openGate(db,basis);ensureAssignments(db);
const trace={roomId,askId,revision,roles,createdAt:new Date().toISOString(),runs:[],notes:[]};
const save=()=>writeFileSync(join(root,'trace.json'),JSON.stringify(trace,null,2),{mode:0o600});
save();console.log('ASK',askId,'GATE OPEN');

// Resolved once, in this trusted orchestrator process (which still has the
// operator's normal PATH), and handed to each sandboxed Host by env var so the
// Host never needs its own restricted PATH to find it.
function findClaudeCli(){
 try{return execFileSync('/usr/bin/which',['claude'],{encoding:'utf8'}).trim();}catch{return '';}
}
const claudeCliPath=findClaudeCli();

const workers=[];
function host(){
 const worker=fork(fileURLToPath(new URL('./trial-host.mjs',import.meta.url)),[],{env:{ROOM_TRIAL_ROOT:root,ROOM_CLAUDE_CLI:claudeCliPath,ROOM_TRIAL_ANTHROPIC_CLI:process.env.ROOM_TRIAL_ANTHROPIC_CLI ?? '',ROOM_TRIAL_CLI_HOME:process.env.HOME},stdio:['ignore','ignore','inherit','ipc']});
 workers.push(worker);
 const ready=new Promise((ok,fail)=>{worker.once('error',fail);worker.once('message',m=>m.type==='ready'?ok({readyAt:Date.now()}):fail(Error('Host failed startup')));});
 return {worker,ready};
}
async function run(slot,role,provider,prompt,{id,prepared}={}){
 const actor=roles[role], assignment=id||assign(db,{askId,slot,revision,actor,vendor:provider});
 const handle=prepared||host();
 const {readyAt}=await handle.ready;
 let routed=false;
 const completed=new Promise((ok,fail)=>{
  const timer=setTimeout(()=>fail(Error('Timeout waiting for provider '+role)),180000);
  const finish=(fn,v)=>{clearTimeout(timer);handle.worker.removeListener('message',listen);fn(v)};
  function listen(m){
   if(m.type==='review-ready' && m.assignment===assignment && role==='auth' && provider==='claudeAgent' && process.env.ROOM_TRIAL_ANTHROPIC_CLI==='1'){
     if (routed) return;
     routed=true;
     const read=file=>readFileSync(join(repo,file),'utf8');
     const instruction=prompt+'\n'+read('evidence/observations.json')+'\n'+read('apps/web/src/room-ask/main.tsx');
     const child=execFile(claudeCliPath,['-p','--model','haiku','--tools','','--output-format','json','--no-session-persistence'],{cwd:repo,timeout:120000},(error,stdout)=>{
       let data;try{data=JSON.parse(stdout);}catch{}
       const result={status:error?1:0,completed:!error && !data?.is_error && !!data?.result?.trim(),reply:data?.result??'',sessionId:data?.session_id,readyAt:Date.now()};
       if(handle.worker.connected)handle.worker.send({type:'review-finished',assignment,result});
     });
     child.stdin.end(instruction);return;
   }
   if(m.type==='settled'&&m.assignment===assignment)finish(ok,m);if((m.type==='failed'||m.type==='denied')&&m.assignment===assignment)finish(fail,Error(role+': '+(m.error||m.type)));};
  handle.worker.on('message',listen);handle.worker.once('error',e=>finish(fail,e));
 });
 handle.worker.send({database,assignment,actor,revision,provider,model:provider==='codex'?'gpt-6.2-sol':'claude-fable-5-1',prompt:prompt+' Work only on this public synthetic checkout. Do not change files. Give a concise final verdict in under 160 words, cite source lines, and distinguish measured from inferred.'});
 const m=await completed;
 assert.equal(submitResult(db,{assignment,actor,receipt:m.runId,result:m.reply}),'accepted');
 const t=db.prepare('SELECT assigned,first_activity FROM decision_host_assignments WHERE id=?').get(assignment);
 const item={role,slot,actor,provider,assignment,mode:prepared?'warm':'cold',route:m.route,
   assignedAt:new Date(t.assigned).toISOString(),
   // Four independently timed stages, each anchored to the assignment itself
   // rather than to one another, so a missing or broken stage cannot hide
   // behind an earlier stage's number.
   coldWorkerMs:prepared?0:readyAt-t.assigned,
   firstActivityMs:t.first_activity-t.assigned,
   providerOutputMs:m.serviceReadyAt-t.assigned,
   nativeActivityMs:Date.parse(m.nativeStart)-t.assigned,
   attempts:m.attempts,runId:m.runId,reply:m.reply};
 for(const k of ['coldWorkerMs','firstActivityMs','providerOutputMs','nativeActivityMs'])
   assert.ok(Number.isFinite(item[k])&&item[k]>=0, role+': missing or invalid '+k+' ('+item[k]+')');
 assert.ok(item.coldWorkerMs<=item.firstActivityMs && item.firstActivityMs<=item.providerOutputMs && item.firstActivityMs<=item.nativeActivityMs,
   role+': host activity timeline is not monotonic ('+JSON.stringify(item)+')');
 assert.ok(item.route==='t3'||item.route==='claudeCli', role+': missing provider route');
 trace.runs.push(item);save();console.log('COMPLETED',role,'worker='+item.coldWorkerMs+'ms','first-activity='+item.firstActivityMs+'ms','provider-output='+item.providerOutputMs+'ms','native='+item.nativeActivityMs+'ms','route='+item.route);
 if(role==='auth'||role==='launcher'){
   const vendor=role==='auth'?'anthropic':'openai';
   recordReview(db,{roomId,askId,actorId:actor,vendor,revision,claim:m.reply,evidence:{testOutput:m.reply,citations:[{path:'apps/web/src/room-ask/'+(role==='auth'?'main.tsx':'link.ts'),line:1,quote:'See the review for exact cited lines.'}]}});
 }
}
try{
 const warm=host();await warm.ready;
 const victim=host();await victim.ready;
 const cancelled=assign(db,{askId,slot:'review-launcher',revision,actor:roles.late,vendor:'codex'});
 // Prove the fault we're injecting is real: this exact Host must demonstrably
 // receive this exact assignment (an IPC 'received' ack naming it) before we
 // kill it, and it must still be blocked at the admission barrier (never
 // having called firstActivity) when it dies.
 const received=new Promise(ok=>{
  function onMsg(m){if(m.type==='received'&&m.assignment===cancelled){victim.worker.removeListener('message',onMsg);ok();}}
  victim.worker.on('message',onMsg);
 });
 victim.worker.send({database,assignment:cancelled,actor:roles.late,revision,provider:'codex',model:'gpt-6.2-sol',
  prompt:'(unused — this Host is killed immediately after it admits receiving this exact assignment, to prove fault isolation.)',
  holdForAdmission:true});
 await received;
 const exited=new Promise(ok=>victim.worker.once('exit',(code,signal)=>ok({code,signal})));victim.worker.kill('SIGKILL');
 const fallback=(async()=>{
  const death=await exited;assert.equal(death.signal,'SIGKILL');
  const row=db.prepare('SELECT * FROM decision_host_assignments WHERE id=?').get(cancelled);
  assert.equal(row.state,'pending');
  assert.equal(row.first_activity,null);
  await delay(Math.max(0,row.deadline-Date.now()+2));
  const next=reassignExpired(db,{assignment:cancelled,replacement:{actor:roles.launcher,vendor:'codex'},recipients:[roles.builder,roles.auth,roles.launcher]});
  assert(next);trace.notes.push({event:'unresponsive_reassigned',original:cancelled,replacement:next,initialHostSignal:death.signal,firstActivity:row.first_activity,elapsedMs:Date.now()-row.assigned,notified:db.prepare('SELECT audience FROM decision_host_notices WHERE assignment=?').all(cancelled).map(n=>n.audience)});save();
  const observation=readFileSync(join(repo,'evidence/observations.json'),'utf8');
  const receipt=createHash('sha256').update(observation).digest('hex');
  for(let n=0;n<2;n++)assert.equal(submitResult(db,{assignment:cancelled,actor:roles.late,receipt,result:observation}),'superseded');
  trace.notes.push({event:'fault_injected_delayed_delivery',source:'Earlier independent Chromium report replayed after supersession. The killed Host received its assignment but never ran a provider.',receipt,duplicateCount:db.prepare('SELECT count(*) n FROM decision_host_late WHERE assignment=?').get(cancelled).n});save();
  await run('review-launcher','launcher','codex','Replacement for a reviewer with no pickup. Independently test whether the original launcher on a distinct hostname routes to the canonical room before fetching any protected Ask. Run node --test packages/room-ask/link.test.mjs. Cite evidence and scope.',{id:next,prepared:warm});
 })();
 const all=await Promise.allSettled([fallback,run('build','builder','codex','Assess the implementation under review and run the baseline tests for its launcher. Summarize which guarantee these tests establish.'),run('review-auth','auth','claudeAgent','Independently inspect main.tsx and evidence/observations.json. Determine whether the ordinary account-only original requester can read the Ask using this view. Identify the exact cause supported by evidence, scope the verdict to this surface.')]);
 for(const r of all)if(r.status==='rejected')console.error(r.reason.message);
 trace.gate=readDecision(db,{roomId,askId,actorMemberId:requesterId,authenticatedHuman:true}).status;save();console.log('GATE',trace.gate);
 if(all.some(x=>x.status==='rejected'))process.exitCode=1;
}finally{for(const w of workers)if(w.connected)w.disconnect();store.close();}
