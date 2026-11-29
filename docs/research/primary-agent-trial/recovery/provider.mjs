import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const [source, home] = process.argv.slice(2);
const { createPeer } = await import(pathToFileURL(join(source, 'room-acp/src/jsonrpc.mjs')));
const mark = event => appendFileSync(join(home, 'provider.trace'), event + '\n');
process.stdin.on('end', () => mark('stdin-eof'));
const peer = createPeer({
  input: process.stdin, output: process.stdout,
  onNotification(method) { mark(method); },
  async onRequest(method, params) {
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
    if (method === 'session/new') return { sessionId: 'fixture-session' };
    if (method !== 'session/prompt') throw Error('Unexpected fixture method ' + method);
    mark('handler-start');
    peer.notify('session/update',{sessionId:params.sessionId,update:{sessionUpdate:'tool_call',toolCallId:'disposable',title:'Fixture progress'}});

    while (!existsSync(join(home, 'release-handler'))) await sleep(10);
    mark('handler-finished');
    peer.notify('session/update', { sessionId: params.sessionId, update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: JSON.stringify({ outcome: 'answered', body: 'Fixture answer after release.' }) },
    }});
    return { stopReason: 'end_turn' };
  },
});
