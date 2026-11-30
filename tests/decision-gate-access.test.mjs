import test from 'node:test';
import assert from 'node:assert/strict';
process.env.ROOM_DECISION_GATE = '1';
const {RoomStore} = await import('../server/store.mjs');
import {initialRoom} from '../server/bootstrap.mjs';
import {event} from '../src/events.js';
import {linkWithProof} from './helpers/link-with-proof.mjs';
import {openGate,recordReview,claimFix,verifyFix} from '../packages/decision-gate/gate.mjs';

const {createRoomServer} = await import('../server/http.mjs');
for (const representation of [undefined, 'normalized-current-v1']) {
  test('decision routes preserve original Ask visibility in ' + (representation ?? 'legacy'), async t => {
    const store = new RoomStore(':memory:');
    t.after(() => store.close());
    const roomId = 'commons', askId = 'chosen', revision = 'a'.repeat(40);
    store.initialize([...initialRoom(roomId),event({roomId,actorId:'owner',type:'room.history_visibility_set',data:{historyVisibility:'since_join'}})],{representation});
    const owner = store.issueAccessKey(roomId, 'owner');
    function participant(name) {
      const identity = store.identities.create(name);
      linkWithProof(store,owner,roomId,identity,{displayName:name,permissions:[]});
      return identity;
    }
    const recipient = participant('Worker'), outsider = participant('Other');
    store.command(owner,roomId,{id:'create-ask',type:'message.posted',data:{messageId:askId,toMemberId:recipient.identityId,requestKind:'reply',body:'Decide the fix.'}});
    const roles = [{actorId:'first',vendor:'one'},{actorId:'second',vendor:'two'}];
    const ctx = {roomId,askId,revision};
    openGate(store.db,{...ctx,authority:"requester",reviewers:roles,goal:'Decide the fix.',requesterId:'owner',decisionOwnerId:'owner',recipientId:recipient.identityId,unblocks:'repair',fixerId:'fix',verifierId:'verify',originalEvidence:'private-review'});
    for (const role of roles) recordReview(store.db,{...ctx,...role,claim:'Finding',evidence:'private-review'});
    const server = createRoomServer({store});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(async()=>{server.closeStreams();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
    const origin = 'http://127.0.0.1:'+server.address().port, path = '/api/rooms/commons/decision-gates';
    async function rest(suffix,key,data) {
      const res=await fetch(origin+path+suffix,{method:data?'POST':'GET', headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:data?JSON.stringify(data):undefined});
      return {status:res.status,body:await res.json()};
    }
    async function mcp(key,name,args) {
      const res=await fetch(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{roomId,...args}}})});
      const rpc=await res.json(); assert.ok(rpc.result,JSON.stringify(rpc)); return rpc.result;
    }
    const detail=await rest('/chosen',recipient.secret);
    assert.equal(detail.status,200,JSON.stringify(detail));
    assert.equal(detail.body.canDecide,false);
    const selected=await mcp(recipient.secret,'room_read_decision_gate',{askId});
    assert.deepEqual(selected?.structuredContent,detail.body,JSON.stringify(selected));
    assert.equal((await mcp(recipient.secret,'room_list_needs_you',{})).structuredContent.items[0].askId,askId);
    assert.equal((await rest('/chosen',outsider.secret)).status,404);
    assert.deepEqual((await rest('?focus=needs_you',outsider.secret)).body.items,[]);
    const denied=await mcp(outsider.secret,'room_read_decision_gate',{askId});
    assert.ok(denied?.isError);
    assert.doesNotMatch(JSON.stringify(denied),/private-review/);
    const input={choice:'both_hold',rationale:'Different claims',defect:'Shared auth',expectedRevision:revision,requestId:'one'};
    assert.equal((await rest('/chosen',owner,input)).status,403);
    assert.equal((await rest('/chosen',recipient.secret,{...input,authenticatedHuman:true})).status,422);
    assert.ok((await mcp(recipient.secret,'room_record_decision',{askId,...input})).isError);
    const account = store.ensureHumanAccountBinding(roomId,'owner');
    const slot = store.createAccountSessionSlot();
    const login = store.loginAccountSession(slot.token,store.issueAccountAccessKey(account.id),0);
    const headers = {cookie:'account_session='+slot.token, 'x-project-room-auth':'account',
      'x-session-binding':login.sessionBinding,'x-csrf-token':login.csrf,origin,'content-type':'application/json'};
    const humanDetail = await fetch(origin+path+'/chosen',{headers});
    assert.equal(humanDetail.status,200);
    assert.equal((await humanDetail.json()).canDecide,true);
    const delegatedAsk = "engineering";
    store.command(owner,roomId,{id:"open-engineering",type:"message.posted",data:{messageId:delegatedAsk,toMemberId:recipient.identityId,requestKind:"reply",body:"Verify this reader."}});
    openGate(store.db,{...ctx,askId:delegatedAsk,reviewers:roles,goal:"Verify this reader",requesterId:"owner",decisionOwnerId:"owner",recipientId:recipient.identityId,unblocks:"check the revision",fixerId:"fix",verifierId:"verify",originalEvidence:"two sources"});
    for (const r of roles) recordReview(store.db,{...ctx,askId:delegatedAsk,...r,claim:"Scoped finding",evidence:"source"});
    const reply=await mcp(recipient.secret,"room_record_decision",{askId:delegatedAsk,...input,action:"reconcile"});
    assert.equal(reply.structuredContent?.decision?.actorId,recipient.identityId,JSON.stringify(reply));
    assert.equal(reply.structuredContent.decision.authority,"assigned_agent");
    assert.ok((await mcp(recipient.secret,"room_record_decision",{askId,...input,action:"reconcile"})).isError);
    const allWork = await rest('?focus=work',recipient.secret);
    assert.equal(allWork.status,200);
    assert.deepEqual(allWork.body.items.map(item => item.askId),[askId,delegatedAsk]);
    assert.deepEqual((await mcp(recipient.secret,"room_list_needs_you",{focus:"work"})).structuredContent,allWork.body);
    assert.deepEqual((await rest('?focus=work',outsider.secret)).body.items,[]);
    const dispatched=claimFix(store.db,{roomId,askId:delegatedAsk,actorId:"fix",decisionId:input.requestId,expectedRevision:revision,observedRevision:revision});
    assert.equal(dispatched.started,true);
    const verification={actorId:"verify",revision:"b".repeat(40),evidence:{testOutput:"Verified the fixed build."}};
    verifyFix(store.db,{roomId,askId:delegatedAsk,...verification});
    const original=await mcp(recipient.secret,"room_read_request",{requestMessageId:delegatedAsk});
    assert.deepEqual(original.structuredContent.decisionVerification,verification);
    assert.equal(original.structuredContent.request.id,delegatedAsk);
    assert.equal(original.structuredContent.request.status,"open");
    assert.equal((await rest('?focus=work',recipient.secret)).body.items.find(i=>i.askId===delegatedAsk).status,"complete");
    const rev = store.authenticate(recipient.secret,roomId).member.revision ?? 0;
    for(const [i,active] of [false,true].entries()) store.command(owner,roomId,{id:'access-'+i,type:'member.access_changed',data:{memberId:recipient.identityId,expectedMemberRevision:rev+i,active,permissions:[]}});
    const rejoined=store.issueAccessKey(roomId,recipient.identityId);
    assert.deepEqual((await rest('?focus=needs_you',rejoined)).body.items,[]);
    assert.deepEqual((await rest('?focus=work',rejoined)).body.items,[]);
    assert.throws(()=>store.replyRequests.selected(rejoined,roomId,delegatedAsk),{status:404});
    assert.equal((await rest('/chosen',rejoined)).status,404);
    for(let i=0;i<2;i++) {
      const response = await fetch(origin+path+'/chosen',{method:'POST',headers,body:JSON.stringify(input)});
      assert.equal(response.status,200,JSON.stringify(await response.json()));
    }
    const queue = await fetch(origin+path+'?focus=needs_you',{headers});
    assert.deepEqual((await queue.json()).items,[]);
  });
}

test("read-only OAuth grant cannot write through the common decision handler", async () => {
  const {accessDecisionGate} = await import("../server/decision-gate-access.mjs");
  const store = {authenticate: () => ({kind:"oauth-agent",oauthScopes:["rooms:read","chat:read","work:read"]})};
  assert.throws(() => accessDecisionGate(store,"fixture","commons",{askId:"chosen",record:{action:"reconcile"}}),
    {status:403,code:"insufficient_scope"});
});
