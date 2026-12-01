import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RoomStore} from '../server/store.mjs';
import {createRoomServer} from '../server/http.mjs';
import {createAccountAgentEnrollment} from '../server/account-agent-enrollment.mjs';
import {seedAccountAgentEnrollment} from './helpers/account-agent-enrollment-source.mjs';
const origin='https://room.example',resource=origin+'/mcp',callback='https://client.example/callback';
function send(url,{method='GET',headers={},body}={}){return new Promise((resolve,reject)=>{const req=request(url,{method,headers:{Host:'room.example',...headers}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));});req.on('error',reject);req.end(body);});}
async function fixture(t,enabled){
 const store=new RoomStore(':memory:'),f=seedAccountAgentEnrollment(store),server=createRoomServer({store,origin,accountAgentEnrollmentEnabled:enabled,mcpOAuthClients:[{clientId:'enrollment-fixture',name:'Enrollment fixture',redirectUris:[callback]}]});
 t.after(async()=>{server.closeStreams();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`,auth=store.authenticateAccountSession(f.slot.token),headers={Cookie:`__Host-account_session=${f.slot.token}`,'X-Project-Room-Auth':'account','X-Session-Binding':f.binding};
 const get=path=>send(base+path,{headers}),post=(path,data,csrf=true)=>send(base+path,{method:'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json',...(csrf?{'X-CSRF-Token':auth.csrf}:{})},body:JSON.stringify(data)});
 return {store,f,base,auth,headers,get,post};
}
test('HTTP enrollment remains off by default, including its choice list',async t=>{
 const q=await fixture(t,false),response=await q.get('/api/rooms/target/agent-connections');assert.equal(response.status,200);assert.deepEqual((await response.json()).existingAgentEnrollment,{available:false,choices:[]});
 const refused=await q.post('/api/rooms/target/agent-connections',q.f.request);assert.equal(refused.status,403);assert.equal(q.store.db.prepare("SELECT count(*) n FROM identity_links WHERE room_id='target'").get().n,0);
});
test('HTTP target account-owned OAuth survives day29/day31 refresh beyond bootstrap expiry after source archive',async t=>{
 const q=await fixture(t,true),response=await q.get('/api/rooms/target/agent-connections');assert.equal(response.status,200);const list=(await response.json()).existingAgentEnrollment;
 assert.equal(list.available,true);assert.equal(list.choices[0].identityId,q.f.identity.identityId);assert.deepEqual(list.profiles.collaborate,['steer','accept_work','complete_work','verify']);
 assert.equal((await q.post('/api/rooms/target/agent-connections',q.f.request,false)).status,403);
 const result=await q.post('/api/rooms/target/agent-connections',q.f.request);assert.equal(result.status,201);assert.equal((await result.json()).enrolledExisting,true);
 const verifier='v'.repeat(43),query={client_id:'enrollment-fixture',redirect_uri:callback,scope:'rooms:read chat:read work:read',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',resource,state:'preserved-oauth-state'};
 const consent=await q.get('/oauth/authorize?'+new URLSearchParams(query));assert.equal(consent.status,200);const html=await consent.text();
 const options=[...html.matchAll(/<option value="([^"]+)">/g)].map(match=>{try{return JSON.parse(match[1].replaceAll('&quot;','"').replaceAll('&amp;','&'));}catch{return null;}}),target=options.find(binding=>binding?.roomId==='target');assert.ok(target);assert.equal(target.identityId,q.f.identity.identityId);assert.equal(target.principalType,'account-owned-agent');
 const approved=await send(q.base+'/oauth/authorize',{method:'POST',headers:{...q.headers,Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...query,decision:'allow',csrf_token:q.auth.csrf,agent_binding:JSON.stringify(target)}).toString()});
 assert.equal(approved.status,302);const location=new URL(approved.headers.get('location'));assert.equal(location.searchParams.get('state'),query.state);
 const exchange=await send(q.base+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code:location.searchParams.get('code'),client_id:query.client_id,redirect_uri:callback,code_verifier:verifier,resource}).toString()});assert.equal(exchange.status,200);const tokens=await exchange.json();
 q.store.command(q.f.slot.token,'source',{id:'http-archive-source',type:'room.archived',data:{reason:'Synthetic cutover'}},q.f.binding);
 const started=q.store.now(),dayMs=86400000,bootstrap=q.store.db.prepare("SELECT credential_hash,expires_at FROM agent_connections WHERE room_id='target' AND member_id='claude'").get();
 const membershipBefore=q.store.roomAuthority('target',{memberId:'claude'}).members.claude;
 const identitiesBefore=q.store.db.prepare('SELECT * FROM agent_identities').all();
 const enrollmentsBefore=q.store.db.prepare("SELECT request_json,receipt_json FROM agent_connection_operations WHERE room_id='target'").all();
 const originalClock=q.store.now;let current=tokens;
 try{
  for(const day of [29,31]){
   q.store.now=()=>started+day*dayMs;
   assert.equal(q.store.now()>bootstrap.expires_at,day===31,'day31 is beyond the actual target bootstrap credential expiry');
   const refreshed=await send(q.base+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:current.refresh_token,client_id:query.client_id,resource}).toString()});assert.equal(refreshed.status,200,`day${day}: ${await refreshed.clone().text()}`);current=await refreshed.json();
   const rpc=await send(q.base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${current.access_token}`},body:JSON.stringify({jsonrpc:'2.0',id:day,method:'tools/call',params:{name:'room_check_access',arguments:{}}})});assert.equal(rpc.status,200);const body=await rpc.json();
   assert.equal(body.result?.structuredContent.roomId,'target');assert.equal(body.result?.structuredContent.memberId,'claude');assert.equal(body.result?.structuredContent.identityId,q.f.identity.identityId);
   assert.deepEqual(body.result?.structuredContent.permissions,membershipBefore.permissions);
   assert.deepEqual(q.store.db.prepare('SELECT * FROM agent_identities').all(),identitiesBefore);
   assert.deepEqual(q.store.db.prepare("SELECT request_json,receipt_json FROM agent_connection_operations WHERE room_id='target'").all(),enrollmentsBefore);
   assert.equal(q.store.db.prepare("SELECT count(*) n FROM identity_links WHERE room_id='target'").get().n,1);
   assert.equal(q.store.db.prepare("SELECT count(*) n FROM operator_actions WHERE action='account_agent_enrollment_v1'").get().n,1);
  }
  assert.equal(q.store.agentConnections.view(q.store.agentConnections.row('target','claude')).status,'expired','bootstrap really is expired while account-owned OAuth remains authorized');
 }finally{q.store.now=originalClock;}
});

function addManagedAgent(q, memberId, displayName) {
 const identity=q.store.identities.create(displayName);
 const proof=q.store.identities.mintLinkCode(identity.identityId,identity.secret,{roomId:'source'});
 q.store.agentConnections.apply(q.f.slot.token,'source',{
  action:'create',requestId:'managed-'+memberId,memberId,displayName,access:'chat',
  expectedOwnerRevision:0,keyHash:createHash('sha256').update(memberId).digest('hex'),
  expiresAt:q.store.now()+3600000,identityId:identity.identityId,identityLinkCode:proof.linkCode
 },q.f.binding);
 return identity;
}

test('signed-in owner enrolls two existing identities and queues only named work',async t=>{
 const q=await fixture(t,true), grok=addManagedAgent(q,'grok','Existing Grok');
 const lookup=await q.get('/api/account-rooms/agent-choices');
 assert.equal(lookup.status,200);
 const {choices}=await lookup.json();
 const agents=choices.map(({choiceId,identityId})=>({choiceId,identityId,...(identityId===grok.identityId?{assignment:'Read the contribution rules and summarize them.'}:{})}));
 const input={action:'enroll-existing-batch',requestId:'fixture-bulk',agents};
 const path='/api/rooms/target/agent-connections';
 assert.equal((await q.post(path,input,false)).status,403);
 const bad=structuredClone(input);
 bad.agents[1].choiceId='0'.repeat(64);
 assert.equal((await q.post(path,bad)).status,409);
 const counts=()=>q.store.db.prepare("SELECT count(*) n FROM identity_links WHERE room_id='target'").get().n;
 assert.equal(counts(),0);
 const made=await q.post(path,input);
 assert.equal(made.status,201,await made.clone().text());
 const receipt=await made.json();
 assert.equal(receipt.authority,'signed-in-room-owner');
 assert.equal(receipt.agents.filter(agent=>agent.assignment).length,1);
 assert.equal(counts(),2);
 const repeated=await q.post(path,input);
 assert.equal(repeated.status,200);
 assert.deepEqual(await repeated.json(),{...receipt,duplicate:true});
 const changed={...input,agents:[agents[0]]};
 assert.equal((await q.post(path,changed)).status,409);
 assert.equal(counts(),2);
 const repeatedRoster=await q.post(path,{...input,requestId:'fixture-second-bulk',agents:agents.map(({choiceId,identityId})=>({choiceId,identityId}))});
 assert.equal(repeatedRoster.status,201,await repeatedRoster.clone().text());
 assert.ok((await repeatedRoster.json()).agents.every(agent=>agent.membership==='already_member'));
});

test('private creation and managed enrollment share one transaction and retry receipt',async t=>{
 const q=await fixture(t,true);
 const {choices:[{choiceId,identityId}]}=await (await q.get('/api/account-rooms/agent-choices')).json();
 const input={roomId:'created-with-agents',title:'Fixture agents',purpose:'Exercise owner creation',kind:'personal',displayName:'Fixture owner',visibility:'private',
  agentEnrollment:{action:'enroll-existing-batch',requestId:'create-bulk',agents:[{choiceId,identityId}]}};
 const bad=structuredClone(input);
 bad.agentEnrollment.agents[0].choiceId='0'.repeat(64);
 assert.equal((await q.post('/api/account-rooms',bad)).status,409);
 assert.equal(q.store.db.prepare('SELECT 1 FROM rooms WHERE id=?').get(input.roomId),undefined);
 const made=await q.post('/api/account-rooms',input);
 assert.equal(made.status,201,await made.clone().text());
 const receipt=await made.json();
 assert.equal(receipt.created,true);
 assert.equal(receipt.agents[0].identityId,identityId);
 const retry=await q.post('/api/account-rooms',input);
 assert.equal(retry.status,200,await retry.clone().text());
 assert.deepEqual(await retry.json(),{...receipt,duplicate:true});
 assert.equal((await q.post('/api/account-rooms',{...input,title:'Changed title'})).status,409);
 const snapshot=await q.get('/api/rooms/'+input.roomId);
 assert.equal(snapshot.status,200);
 assert.equal((await snapshot.json()).state.room.publicPage?.enabled??false,false);
});

test('delivery without agent activity does not verify access and removal stops work',async t=>{
 const q=await fixture(t,true), grok=addManagedAgent(q,'grok','Existing Grok');
 const choices=(await (await q.get('/api/account-rooms/agent-choices')).json()).choices;
 const {choiceId,identityId}=choices.find(choice=>choice.identityId===grok.identityId);
 const path='/api/rooms/target/agent-connections';
 const input={action:'enroll-existing-batch',requestId:'task-status',agents:[{choiceId,identityId,assignment:'Summarize the source.'}]};
 const made=await q.post(path,input);
 assert.equal(made.status,201,await made.clone().text());
 const [agent]=(await made.json()).agents;
 const {requestMessageId,recordedAt}=agent.assignment;
 const issued=scopes=>'rak_'+q.store.agentPlugin.issueApiKey({identityId,scopes}).secret;
 const source=issued(['rooms:read','rooms:write','mcp:wake','mcp:room:source']);
 const target=issued(['rooms:read','rooms:write','mcp:wake','mcp:room:target']);
 const rpc=async(secret,name,args)=>{
  const response=await send(q.base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  return (await response.json()).result;
 };
 assert.equal((await rpc(source,'room_check_access',{roomId:'target'})).structuredContent.code,'insufficient_scope');
 q.store.agentHeartbeats.heartbeat({agentId:identityId,hostId:'fixture-host',mode:'pull-only'});
 const signal=q.store.agentHeartbeats.enqueueWake({agentId:identityId,kind:'mention',roomId:'target',messageId:requestMessageId}).signal;
 const wake=await rpc(target,'heartbeat_ack',{signalIds:[signal.signalId??signal.id??signal]});
 assert.equal(wake.structuredContent.acknowledged.length,1);
 const start=Date.parse(recordedAt), realNow=q.store.now;
 const status=async()=>{const res=await q.get(path+'?enrollmentRequestId='+input.requestId);assert.equal(res.status,200,await res.clone().text());return (await res.json()).agents[0];};
 try {
  q.store.now=()=>start+10001;
  const silent=await status();
  assert.equal(silent.access,'unverified');
  assert.equal(silent.assignment.responsiveness,'unresponsive_at_10_seconds');
  assert.equal((await rpc(target,'room_check_access',{roomId:'target'})).structuredContent.identityId,identityId);
  const acknowledged=await rpc(target,'room_progress_request',{roomId:'target',requestId:'fixture-ack',requestMessageId,expectedRequestRevision:0,progress:'acknowledged'});
  assert.equal(acknowledged.isError??false,false,JSON.stringify(acknowledged));
  const recovered=await status();
  assert.equal(recovered.access,'verified_by_task_activity');
  assert.equal(recovered.assignment.responsiveness,'late');
  const selected=(await rpc(target,'room_read_request',{roomId:'target',requestMessageId})).structuredContent;
  const beforeRemoval={
   roomId:'target',requestId:'stale-answer',responseToRequestId:requestMessageId,expectedRequestRevision:selected.request.revision,
   responseOutcome:'answered',contextEventId:selected.current.contextEventId,contextSequence:selected.current.contextSequence,
   toMemberId:selected.request.requesterId,workItemId:null,body:'Delayed result'
  };
  const member=q.store.roomAuthority('target',{memberId:'grok'}).members.grok;
  q.store.command(q.f.slot.token,'target',{id:'fixture-remove-mid-task',type:'member.access_changed',
   data:{memberId:'grok',expectedMemberRevision:member.revision,permissions:member.permissions,active:false}},q.f.binding);
  const removed=await status();
  assert.equal(removed.access,'ended');
  assert.equal(removed.assignment.status,'stopped');
  assert.equal((await rpc(target,'room_check_access',{roomId:'target'})).isError,true);
  assert.equal((await rpc(target,'room_progress_request',{roomId:'target',requestId:'stale-ack',requestMessageId,expectedRequestRevision:0,progress:'working'})).isError,true);
  assert.equal((await rpc(target,'room_respond_to_request',beforeRemoval)).isError,true);
  assert.equal((await status()).assignment.resultMessageId,null);
 } finally {q.store.now=realNow;}
});

test('reopened SQLite store returns the original batch and assignment without a new write',t=>{
 const directory=mkdtempSync(join(tmpdir(),'room-enrollment-restart-')),dbPath=join(directory,'room.sqlite');
 let store=new RoomStore(dbPath);
 t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
 const seed=seedAccountAgentEnrollment(store);
 const service=()=>createAccountAgentEnrollment({store,resource,enabled:true});
 const {choiceId,identityId}=service().list(seed.slot.token,'target',seed.binding).choices[0];
 const input={action:'enroll-existing-batch',requestId:'restart-original',agents:[{choiceId,identityId,assignment:'Inspect the stored receipt.'}]};
 const before=service().applyBatch(seed.slot.token,'target',input,seed.binding);
 const sequence=store.headSequence('target');
 store.close();
 store=new RoomStore(dbPath);
 assert.deepEqual(service().applyBatch(seed.slot.token,'target',input,seed.binding),{...before,duplicate:true});
 assert.equal(store.headSequence('target'),sequence);
 assert.equal(service().batchStatus(seed.slot.token,'target',input.requestId,seed.binding).agents[0].assignment.requestMessageId,before.agents[0].assignment.requestMessageId);
});
