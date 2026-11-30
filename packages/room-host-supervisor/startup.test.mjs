import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { waitForHub } from './startup.mjs';

test('a bounded probe recovers after Hub becomes ready, without polling wakes', async t => {
  let ready = false;
  const server = createServer((req, res) => {
    assert.equal(req.url, '/health');
    if (ready) res.end('ready');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/health';
  const log = [];
  await waitForHub({
    initialDelayMs: 5, maximumDelayMs: 20, probeTimeoutMs: 150,
    probe: async signal => { const r = await fetch(url, { signal }); assert.ok(r.ok); await r.text(); },
    report: event => { log.push(event); ready = true; },
  });
  assert.deepEqual(log.map(entry => entry.event), ['hub_unreachable', 'hub_ready']);
  assert.equal(log[0].reason, 'timeout');
  assert.equal(log[1].attempt, 2);
});

test('shutdown interrupts backoff and never announces readiness', async () => {
  const stop = new AbortController();
  const events = [];
  await assert.rejects(waitForHub({
    signal: stop.signal, probe: async () => { throw new Error('offline'); },
    report: event => { events.push(event); stop.abort(); },
  }), { name: 'AbortError' });
  assert.deepEqual(events.map(entry => entry.event), ['hub_unreachable']);
});

test('terminating the launcher during retry releases its pipes and leaves no probe child', async () => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const launcher = fileURLToPath(new URL('./start-host.sh', import.meta.url));
  const child = spawn(launcher, [process.execPath,'--version'], {
    env: {...process.env, ROOM_HUB_ORIGIN:'http://127.0.0.1:1'},
    stdio:['ignore','ignore','pipe'],
  });
  const closed = once(child, 'close', {signal:AbortSignal.timeout(5000)});
  try {
    const [chunk] = await once(child.stderr, 'data',{signal:AbortSignal.timeout(2000)});
    assert.match(String(chunk), /hub_unreachable/);
    child.kill('SIGTERM');
    assert.deepEqual(await closed,[null,'SIGTERM']);
  } finally { child.kill('SIGKILL'); }
});
