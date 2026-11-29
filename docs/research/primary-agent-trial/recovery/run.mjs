import assert from 'node:assert/strict';

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { setTimeout as sleep } from 'node:timers/promises';

const source = resolve(process.argv[2] ?? process.cwd());
const head = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const candidatePin=head.startsWith('1fcc8a3');
const load = rel => import(pathToFileURL(join(source, rel)));

const { Bridge } = await load('room-acp/src/bridge.mjs');

const { RoomStore } = await load('server/store.mjs');
const { createRoomServer } = await load('server/http.mjs');
const { linkWithProof } = await load('tests/helpers/link-with-proof.mjs');
const { seedScopedInbox } = await load('tests/helpers/scoped-inbox-source.mjs');

async function waitFor(check, label) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw Error('Fixture timeout: ' + label);
    await sleep(10);
  }
}
async function trial(mode) {
  const home = mkdtempSync(join(tmpdir(), 'room-disconnect-'));
  const store = new RoomStore(':memory:');
  const seeded = seedScopedInbox(store), server = createRoomServer({ store });
  const requester = store.identities.create('Fixture requester');
  linkWithProof(store,seeded.owner,'commons',requester,{memberId:'requester',permissions:[]});
  store.dmConsents.request('commons','requester','worker','Disposable recovery trial');
  store.dmConsents.decide('commons','worker','requester','approve');
  const stale=store.agentHeartbeats.heartbeat({agentId:seeded.identityId,hostId:'fixture-host',mode:'pull-only'}).pendingWakes;
  store.agentHeartbeats.ackWakes({agentId:seeded.identityId,signalIds:stale.map(w=>w.signalId)});
  store.command(requester.secret,'commons',{id:'journey-ask',type:'message.posted',
    data:{messageId:'journey',body:'@Worker check the fixture',requestKind:'reply',toMemberId:'worker'}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const connection = { apiBase: 'http://127.0.0.1:' + server.address().port,
    roomId: 'commons', memberId: 'worker', identityId: seeded.identityId,
    credential: seeded.token, hostId: 'fixture-host' };
  const candidate = { id: 'fixture', label: 'fixture', command: process.execPath,
    args: [fileURLToPath(new URL('./provider.mjs', import.meta.url)), source, home] };

  const logs = [];
  const make = () => new Bridge({ connection, candidate, cwd: home, env: { ROOM_ACP_HOME: home },
    log: message => logs.push(message), restartDelayMs: 60000, formalOnly:true, waitMs:0, minPollIntervalMs:0 });
  const first = make();
  let second;
  let wake;
  const tracePath = join(home, 'provider.trace');
  const trace = () => existsSync(tracePath) ? readFileSync(tracePath, 'utf8').trim().split('\n') : [];
  const ready = async bridge => { await bridge.host.start(); await bridge.refreshRoom(); await bridge.lease(); };
  const receiptPhase = bridge => bridge.chatReceipts.read(bridge.chatReceipts.key(wake.signalId)).phase;

  const snapshot = async bridge => {
    const response = await fetch(connection.apiBase + '/api/rooms/commons/reply-context?requestMessageId=journey',
      {headers:{Authorization:'Bearer '+requester.secret}});
    assert.equal(response.status,200);
    const ctx=await response.json();
    assert.equal(ctx.viewerId,'requester');
    return { status: ctx.request.status, progress: ctx.request.progressState ?? null,
      note:ctx.request.progressNote ?? null, progressEvent:ctx.request.progressEventId ?? null, eventKinds: ctx.page.items.map(item => item.kind), answers: ctx.page.items.filter(item => item.kind === 'answered').length,
      localPhase: receiptPhase(bridge) };
  };
  try {
    // Participant begins with an authenticated selected evidence link and follows its request ID.
    const link = new URL('/api/rooms/commons/reply-context?requestMessageId=journey', connection.apiBase);
    const readLink = async token => {
      const response = await fetch(link, {headers:{Authorization:'Bearer '+token}});
      const data = await response.json();
      return { status:response.status, id:data.request?.id, state:data.request?.status, note:data.request?.progressNote };
    };
    const readMcp=async token=>{
      const response=await fetch(new URL('/mcp',link),{method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify({jsonrpc:'2.0',id:'read',method:'tools/call',params:{name:'room_read_request',
          arguments:{roomId:connection.roomId,requestMessageId:link.searchParams.get('requestMessageId'),view:'compact'}}})});
      const data=await response.json();
      return {status:response.status,isError:data.result?.isError===true,id:data.result?.structuredContent?.request?.id,
        progress:data.result?.structuredContent?.request?.progressState, note:data.result?.structuredContent?.request?.progressNote, error:data.error?.code ?? data.result?.structuredContent?.error?.code ?? null};
    };
    const lookup = await readLink(seeded.token);
    assert.equal(lookup.id, link.searchParams.get('requestMessageId'));
    await ready(first);
    const available = await first.room.poll({hostId:connection.hostId,waitMs:0});
    wake = available.pendingWakes.find(item=>item.messageId===lookup.id);
    assert.ok(wake);
    await first.pollOnce();
    const turn=first.queue.idle();
    await waitFor(() => trace().includes('handler-start'),'provider invocation');
    if (candidatePin) await waitFor(() => first.chatReceipts.read(first.chatReceipts.key(wake.signalId)).outputObserved,'persisted provider output');
    const mcpRequesterBefore=await readMcp(requester.secret);
    store.agentPlugin.revokeApiKey({identityId:seeded.identityId,keyId:seeded.keyId});
    const mcpRevoked=await readMcp(seeded.token);
    const revoked = await readLink(seeded.token);
    assert.ok([401,403].includes(revoked.status));
    const senderWhileRevoked = await readLink(requester.secret);
    const child = first.host.process.child;
    first.stop();
    await waitFor(() => child.exitCode !== null || child.signalCode !== null,'stopped provider');
    await turn;
    const beforeRestore=await snapshot(first);
    // A host stop is a modeled external instruction. No restart occurs here until the fixture
    // operator explicitly authorizes a replacement key and starts the same journal.
    const startsBeforeOwnerRestore=trace().filter(event=>event==='handler-start').length;
    const issued=store.agentPlugin.issueApiKey({identityId:seeded.identityId,
      scopes:['inbox:read','rooms:read','rooms:write','heartbeats:report','heartbeats:read'],expiresAt:store.now()+3600000});
    connection.credential='rak_'+issued.secret;
    const mcpRestored=await readMcp(connection.credential);
    const restored = await readLink(connection.credential);
    assert.equal(restored.id, lookup.id);
    assert.equal((await readLink(seeded.token)).status, revoked.status);
    second=make();
    await ready(second);
    await second.pollOnce(); await second.queue.idle();
    const afterRestore=await snapshot(second);
    await second.turn(lookup.id,[wake]);
    await second.turn(lookup.id,[wake]);
    const afterReplays=await snapshot(second);
    const startsAfterReplays=trace().filter(event=>event==='handler-start').length;
    assert.deepEqual(afterReplays,afterRestore);
    assert.equal(startsBeforeOwnerRestore,1);
    assert.equal(startsAfterReplays,1);
    assert.equal(afterReplays.answers,0);
    if (candidatePin) assert.equal(afterReplays.progress,'error');
    if (candidatePin) assert.match(afterReplays.note,/produced output/i);
    const mcpRequesterAfter=await readMcp(requester.secret);
    assert.equal(mcpRequesterBefore.id,lookup.id);
    assert.equal(mcpRequesterAfter.id,lookup.id);
    assert.equal(mcpRevoked.status,401);
    assert.equal(mcpRestored.id,lookup.id);
    return {mcpRequesterAfter,head,node:process.version,logins:'ephemeral same-identity fixture',lookup,revoked,
      mcpRequesterBefore,mcpRevoked,mcpRestored,senderWhileRevoked,beforeRestore,restored,afterRestore,afterReplays,startsBeforeOwnerRestore,startsAfterReplays,
      operatorStopSignal:child.signalCode,forcedReplays:2};
  } finally {
    first.stop(); second?.stop(); server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); store.close(); rmSync(home, { recursive: true, force: true });
  }
}
console.log(JSON.stringify(await trial(),null,2));
