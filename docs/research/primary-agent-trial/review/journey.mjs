import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const source = resolve(process.argv[2] || '.');
const { privateWorkFixture } = await import(pathToFileURL(resolve(source,'tests/helpers/private-work-fixture.mjs')));
const sha = execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const expectedHistory = process.env.EXPECT_HISTORY === '1';
const hash = body => 'sha256:' + createHash('sha256').update(body).digest('hex');
for (const representation of ['legacy','normalized-current-v1']) {
  let cleanup;
  const f = await privateWorkFixture({after: fn => cleanup=fn}, representation,{ownerDecisionRequired:true});
  const workItemId = 'secret';
  const observations = {};
  const cmd = async (token,type,data) => {
    const res = await fetch(f.origin+'/api/rooms/commons/commands',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({id:randomUUID(),type,data})});
    return {status:res.status,body:await res.json()};
  };
  const write = async (token,type,data) => {
    const r = await cmd(token,type,{workItemId,expectedRevision:f.rev(workItemId),...data}); assert.equal(r.status,201,JSON.stringify(r));return r.body;
  };
  const call = async (who,tool,args) => {
    const r=await f.mcp(who,tool,{workItemId,...args},'');assert.equal(r.ok,true,r.text);return r.value;
  };
  const read = async completionEventId => {
    const q= new URLSearchParams({workItemId,completionEventId});
    const http = await f.rest(f.producer,'/work-result?'+q);
    assert.equal(http.status,200,http.text);
    const mcp=await call(f.reviewer,'room_read_result',{completionEventId});
    assert.equal(http.json.result.text.body,mcp.result.text.body); assert.equal(http.json.result.text.evidenceVersion,mcp.result.text.evidenceVersion); assert.equal(http.json.result.receipt.eventId,mcp.result.receipt.eventId); assert.equal(http.json.selection.evidencePath,mcp.selection.evidencePath);
    assert.deepEqual(http.json.workThread.historicalApproval,mcp.workThread.historicalApproval);
    assert.equal(mcp.result.receipt.eventId,completionEventId);
    assert.equal(hash(mcp.result.text.body),mcp.result.text.evidenceVersion);
    return mcp;
  };
  const submit = async (id,body) => {
    await call(f.producer,'room_post_message',{id,body});
    const preview=await call(f.producer,'room_read_result',{draftMessageId:id});
    const e=preview.result.text;
    await call(f.producer,'room_submit_text_result',{requestId:id+'-submit',summary:body,nextAction:'Independent check',producerId:f.producer.id,evidenceMessageId:e.messageId,evidenceMessageEventId:e.messageEventId,evidenceVersion:e.evidenceVersion,previousCompletionEventId:preview.current.completionEventId});
    return f.item(workItemId).receipt.eventId;
  };
  const reopen = async () => {
    await call(f.producer,'room_resolve_blocker',{requestId:randomUUID(),resolution:'Reopen after finding contradictory source'});
    await write(f.producer.key,'work.started',{});
  };
  const actions = async (exact,extra={})=>{
    return {workItemId,expectedRevision:f.rev(workItemId),completionEventId:exact.result.receipt.eventId,evidenceVersion:exact.result.text.evidenceVersion,decision:'approved',reason:'Owner initially interpreted the test output as conclusive.',sourceMessageId:'j2-note',...extra};
  };
  try {
    assert.equal((await cmd(f.owner,'message.posted',{messageId:'j2-note',body:'Owner initially interpreted the test output as conclusive.'})).status,201);
    const failed = await read(f.item(workItemId).receipt.eventId);
    assert.equal(failed.workThread.verdict.result,'fail');
    const refused=await cmd(f.owner,'owner.decision_recorded',await actions(failed));
    observations.approveWhileDisputed=refused.status; assert.ok(refused.status>=400);
    await reopen();
    const v1=await read(await submit('j2-v1','The CI job reported both samples passed.'));
    const verify={result:'pass',summary:'CI output says both samples passed',completionEventId:v1.result.receipt.eventId,evidenceVersion:v1.result.text.evidenceVersion};
    await call(f.reviewer,'room_record_verification',verify);
    const stale=await cmd(f.owner,'owner.decision_recorded',await actions(v1,{expectedRevision:v1.current.workRevision}));
    observations.staleApproval=stale.status; assert.equal(stale.status,409);
    const impostor=await cmd(f.reviewer.key,'owner.decision_recorded',await actions(v1));
    observations.agentAsHuman=impostor.status; assert.ok(impostor.status>=400); assert.equal(f.item(workItemId).decision,null);
    const approved=await write(f.owner,'owner.decision_recorded',await actions(v1));
    const current=await read(v1.result.receipt.eventId);
    observations.currentApprovalPointer=Boolean(current.workThread.decisionSource);
    await write(f.producer.key,'work.blocked',{reason:'Dispute: both outputs refer to the same sample',nextAction:'Check the raw input'});
    const during=await read(v1.result.receipt.eventId);
    observations.duringReworkApprovalPointer=Boolean(during.workThread.historicalApproval);
    await reopen();
    const v2=await read(await submit('j2-v2','The CI reports duplicated the first sample; the second sample failed.'));
    assert.equal(v2.current.next.action,'verify');
    assert.equal(v2.workThread.historicalApproval,undefined);
    const apiStart = performance.now();
    const measured = await call(f.reviewer,'room_read_result',{completionEventId:v1.result.receipt.eventId});
    observations.mcpMilliseconds = Math.round(performance.now()-apiStart);
    const after=await read(v1.result.receipt.eventId);
    const groundTruth = '/?room=commons#pr-record/result/secret/'+v1.result.receipt.eventId;
    observations.pathFromReceipt = measured.selection.evidencePath ?? null;
    if (process.env.EXPECT_PATH === '1') {
      assert.equal(observations.pathFromReceipt,groundTruth);
      const raw=await f.mcp(f.reviewer,'room_read_result',{workItemId,completionEventId:v1.result.receipt.eventId},'');
      const rpc=JSON.parse(raw.text);
      assert.ok(rpc.result.content.some(block=>block.type==='text' && block.text.includes(groundTruth)));
      observations.mcpTextIncludesPath=true;
    }
    if (process.env.BROWSER === '1') {
      const {chromium}=createRequire(resolve(source,'package.json'))('playwright');
      const {signInFixture}=await import(pathToFileURL(resolve(source,'scripts/auth-signin.mjs')));
      const {createRoomServer}=await import(pathToFileURL(resolve(source,'server/http.mjs')));
      const {createServer}=await import('node:net');
      const slot=createServer();
      await new Promise(ok=>slot.listen(0,'127.0.0.1',ok)); const port=slot.address().port;
      await new Promise(ok=>slot.close(ok));
      const origin='http://127.0.0.1:'+port;
      const server=createRoomServer({store:f.store,origin});
      await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
      const browser=await chromium.launch({headless:true});
      try {
        const page=await browser.newPage();
        await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        await page.goto(origin); await signInFixture(page,f.owner);
        const openWork=async()=>{
          await page.goto(origin+'/?room=commons');
          const {openWorkFromSearch}=await import(pathToFileURL(resolve(source,'scripts/room-chrome.mjs')));
          await openWorkFromSearch(page,workItemId,'zq-private-title-zq');
          const button=page.locator('[data-work-record-id="secret"] [data-read-result]');
          await button.waitFor({state:'visible',timeout:6000});return button;
        };
        const workButton=await openWork();
        const domStart=performance.now();await workButton.click();
        await page.waitForFunction(body=>document.querySelector('#result-body')?.textContent===body,v2.result.text.body);
        const earlier=page.getByRole('link',{name:'Open earlier result',exact:true});
        const actions=['View result'];
        await earlier.click({timeout:5000});actions.push('Open earlier result');
        await page.waitForFunction(body=>document.querySelector('#result-body')?.textContent===body,v1.result.text.body);
        observations.workThreadDOMMilliseconds=Math.round(performance.now()-domStart);
        observations.workThreadActions=actions;
        await openWork();
        const start=performance.now();
        await page.goto(origin+(observations.pathFromReceipt ?? groundTruth));
        await page.waitForFunction(body=>document.querySelector('#result-body')?.textContent===body,v1.result.text.body,{timeout:10000});
        observations.linkToExactDOMMilliseconds=Math.round(performance.now()-start);
        observations.browserLinkSource=observations.pathFromReceipt?'selected result':'fixture-constructed baseline';
        const human='j2-outsider';
        const added=await cmd(f.owner,'member.added',{memberId:human,displayName:'Outside reader',kind:'human',permissions:[]});
        assert.equal(added.status,201,JSON.stringify(added));
        const guest=await browser.newPage();
        await guest.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
        await guest.goto(origin); await signInFixture(guest,f.store.issueAccessKey('commons',human));
        const denied=guest.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/work-result'));
        await guest.goto(origin+(observations.pathFromReceipt ?? groundTruth));
        observations.copiedLinkOutsiderHTTP=(await denied).status(); assert.equal(observations.copiedLinkOutsiderHTTP,403);
        if(process.env.EXPECT_PATH==='1') await guest.getByText('Ask the sender to share the intended result version somewhere you can read it.',{exact:true}).waitFor({timeout:5000});
        assert.equal(await guest.locator('#result-body').textContent(),'');
      } finally {await browser.close(); server.closeStreams();server.closeAllConnections();await new Promise(ok=>server.close(ok));}
    }
    assert.equal(after.selection.status,'historical');
    observations.historicalApprovalPointer=Boolean(after.workThread.historicalApproval);
    if(expectedHistory) {
      assert.equal(after.workThread.historicalApproval.decisionEventId,approved.event.id);
      assert.equal(after.workThread.historicalApproval.evidenceVersion,v1.result.text.evidenceVersion);
      assert.equal(after.workThread.historicalApproval.source.messageId,'j2-note');
      assert.equal(during.workThread.historicalApproval.decisionEventId,approved.event.id);
    }
    const old=await cmd(f.owner,'owner.decision_recorded',await actions(v1));
    observations.oldArtifactApproval=old.status;assert.ok(old.status>=400);
    const outsider=await f.rest(f.observer,'/work-result?'+new URLSearchParams({workItemId,completionEventId:v1.result.receipt.eventId}));
    observations.outsiderHTTP=outsider.status;assert.equal(outsider.status,403);
    const outside=await f.mcp(f.observer,'room_read_result',{workItemId,completionEventId:v1.result.receipt.eventId},'');
    assert.equal(outside.ok,false);assert.doesNotMatch(outside.text+outsider.text,/both samples passed|j2-note/);
    observations.outsiderMCP='denied'; observations.replacementNext=v2.current.next.action;
    const deletion=await cmd(f.producer.key,'message.deleted',{messageId:'j2-v1',expectedMessageRevision:0});
    assert.equal(deletion.status,201,JSON.stringify(deletion));
    const withdrawn=await call(f.reviewer,'room_read_result',{completionEventId:v1.result.receipt.eventId});
    assert.equal(withdrawn.result.text.body,null);assert.equal(withdrawn.selection.evidencePath,undefined);
    assert.equal(withdrawn.workThread.historicalApproval,undefined);
    observations.withdrawn='no body, path or historical approval';
    observations.firstHash=v1.result.text.evidenceVersion;observations.replacementHash=v2.result.text.evidenceVersion;
    console.log(JSON.stringify({sha,representation,...observations}));
  } finally {await cleanup();}
}
