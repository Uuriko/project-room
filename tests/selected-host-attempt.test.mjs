import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedHostAttempt } from '../server/current-reply-reader.mjs';
import { RoomStore } from '../server/store.mjs';
import { createRoomServer } from '../server/http.mjs';
import { event } from '../src/events.js';
import { initialRoom } from '../server/bootstrap.mjs';
import { linkWithProof } from './helpers/link-with-proof.mjs';

for (const representation of [undefined, 'normalized-current-v1']) {
  test(`selected Ask exposes only its current Host observation in ${representation ?? 'legacy'} storage`, async t => {
    let now = Date.parse('2026-11-29T12:00:00Z');
    const store = new RoomStore(':memory:', { now: () => now });
    t.after(() => store.close());
    const room = 'commons';
    const events = initialRoom(room);
    events.push(event({ roomId: room, actorId: 'owner', type: 'room.history_visibility_set',
      data: { historyVisibility: 'since_join' } }));
    store.initialize(events, { representation });
    const owner = store.issueAccessKey(room, 'owner');
    const join = name => {
      const identity = store.identities.create(name);
      linkWithProof(store, owner, room, identity, { displayName: name, permissions: [] });
      return identity;
    };
    const sender = join('Requester');
    const receiver = join('Recipient');
    const outsider = join('Observer');
    store.dmConsents.request(room, sender.identityId, receiver.identityId, 'Test selected Ask');
    store.dmConsents.decide(room, receiver.identityId, sender.identityId, 'approve');
    for (const messageId of ['original', 'other']) {
      store.command(sender.secret, room, { id: 'send-' + messageId, type: 'message.posted',
        data: { messageId, body: 'Check the result.', toMemberId: receiver.identityId, requestKind: 'reply' } });
    }
    const server = createRoomServer({ store });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      server.closeStreams();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function read(who, requestMessageId, view = 'compact', expectedStatus = 200) {
      const query = new URLSearchParams({ requestMessageId, view });
      const response = await fetch(origin + '/api/rooms/commons/reply-context?' + query,
        { headers: { authorization: 'Bearer ' + who.secret } });
      const value = await response.json();
      assert.equal(response.status, expectedStatus, JSON.stringify(value));
      return value;
    }
    async function mcp(who) {
      const response = await fetch(origin + '/mcp', { method: 'POST',
        headers: { authorization: 'Bearer ' + who.secret, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'room_read_request', arguments: { roomId: room, requestMessageId: 'original', view: 'compact' }
        } }) });
      assert.equal(response.status, 200);
      return (await response.json()).result;
    }
    const before = await read(receiver, 'original');
    assert.equal(Object.hasOwn(before.current, 'hostAttempt'), false);
    const run = { requestMessageId: 'original', attemptId: 'private-native-attempt' };
    store.requestRuns.apply(receiver.secret, room, { ...run, action: 'claim',
      expectedRequestRevision: before.request.revision, contextEventId: before.request.contextEventId });
    const claimedAt = now;
    const prior=process.env.ROOM_HOST_STATUS;
    t.after(()=>{ if(prior===undefined) delete process.env.ROOM_HOST_STATUS; else process.env.ROOM_HOST_STATUS=prior; });
    const list=async()=>await (await fetch(origin+"/api/rooms/commons/request-runs",{headers:{authorization:"Bearer "+sender.secret}})).json();
    for (const disabled of [undefined,"0"]) {
      if(disabled===undefined) delete process.env.ROOM_HOST_STATUS; else process.env.ROOM_HOST_STATUS=disabled;
      assert.deepEqual(selectedHostAttempt({get db(){throw new Error("Unexpected Host database read");}},room,{}),{});
      for(const view of ["full","compact"]) assert.equal(Object.hasOwn((await read(sender,"original",view)).current,"hostAttempt"),false);
      assert.equal(Object.hasOwn((await mcp(receiver)).structuredContent.current,"hostAttempt"),false);
      const old=await list();
      assert.deepEqual(Object.keys(old).sort(),["contractVersion","roomId","runs","viewerId"]);
      assert.deepEqual(old.runs.original,{state:"working",updatedAt:claimedAt});
    }
    process.env.ROOM_HOST_STATUS="1";
    assert.equal((await list()).hostStatus,true);
    assert.deepEqual((await read(sender, 'original')).current.hostAttempt, { state: 'working', updatedAt: claimedAt });
    now += 120_001;
    assert.deepEqual((await read(sender, 'original')).current.hostAttempt, { state: 'unknown', updatedAt: claimedAt });
    store.requestRuns.apply(receiver.secret, room, { ...run, action: 'needs_attention' });
    const expected = { state: 'needs_attention', updatedAt: now };
    for (const who of [sender, receiver]) {
      for (const view of ['compact', 'full']) {
        const selected = await read(who, 'original', view);
        assert.deepEqual(selected.current.hostAttempt, expected);
        assert.equal(selected.request.status, 'open');
        assert.doesNotMatch(JSON.stringify(selected), /private-native-attempt/);
      }
      const answer = await mcp(who);
      assert.notEqual(answer.isError, true, JSON.stringify(answer));
      assert.deepEqual(answer.structuredContent.current.hostAttempt, expected);
    }
    assert.equal(Object.hasOwn((await read(sender, 'other')).current, 'hostAttempt'), false);
    assert.doesNotMatch(JSON.stringify(await read(outsider, 'original', 'full', 404)), /hostAttempt|private-native-attempt|needs_attention/);
    const denied = await mcp(outsider);
    assert.equal(denied.isError, true);
    assert.doesNotMatch(JSON.stringify(denied), /hostAttempt|private-native-attempt|needs_attention/);

    // This is still the same member and request, but its opening is now below the visibility floor.
    now += 1_000;
    const revision = store.authenticate(receiver.secret, room).member.revision ?? 0;
    for (const [index, active] of [false, true].entries()) {
      store.command(owner, room, { id: 'access-' + index, type: 'member.access_changed',
        data: { memberId: receiver.identityId, permissions: [], active, expectedMemberRevision: revision + index } });
    }
    const rejoined = { secret: store.issueAccessKey(room, receiver.identityId) };
    const hidden = await read(rejoined, 'original', 'compact', 404);
    assert.doesNotMatch(JSON.stringify(hidden), /hostAttempt|private-native-attempt|needs_attention/);
  });
}
