// Run with the pinned T3 binary path as argv[2]. Uses only loopback and temporary Host state.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const binary = process.argv[2];
assert.ok(binary, 'supply the qualified T3 executable');
const hostHome = await mkdtemp(join(tmpdir(), 't3-room-boot-'));
const hub = createServer((req,res) => {
  assert.equal(req.url, '/api/health');
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({status:'ok'}));
});
async function reserve() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}
const hubPort = await reserve();
let hostPort = await reserve();
while (hostPort === hubPort) hostPort = await reserve();
const launcher = fileURLToPath(new URL('./start-host.sh',import.meta.url));
const child = spawn(launcher, [binary,'serve','--mode','desktop','--no-browser','--host','127.0.0.1','--port',String(hostPort)], {
  env:{...process.env,T3CODE_HOME:hostHome,ROOM_HUB_ORIGIN:'http://127.0.0.1:'+hubPort},
  stdio:['ignore','ignore','pipe'],
});
const exited = once(child, 'exit');
const events = [];
createInterface({input:child.stderr}).on('line',line => {
  let entry;
  try { entry=JSON.parse(line); } catch { return; }
  if (!['hub_ready','hub_unreachable'].includes(entry.event)) return;
  events.push(entry);
  if (entry.event==='hub_unreachable' && entry.attempt===2) hub.listen(hubPort,'127.0.0.1');
});
try {
  const deadline=Date.now()+30000;
  let status;
  let serverVersion;
  while (Date.now()<deadline && child.exitCode===null) {
    try { const r=await fetch('http://127.0.0.1:'+hostPort+'/.well-known/t3/environment', {signal:AbortSignal.timeout(500)});status=r.status;
      if (r.ok) { const descriptor=await r.json(); if (descriptor.environmentId && descriptor.serverVersion) { serverVersion=descriptor.serverVersion; break; } }
      await r.body?.cancel(); await delay(100); }
    catch { await delay(100); }
  }
  assert.deepEqual(events.map(e=>e.event), ['hub_unreachable','hub_unreachable','hub_ready']);
  assert.ok(serverVersion, 'missing T3 descriptor');
  assert.equal(status, 200, 'T3 environment descriptor must be available');
  console.log(JSON.stringify({events,hostHttpStatus:status, serverVersion}));
} finally {
  child.kill('SIGTERM');
  const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
  try { await exited; } finally { clearTimeout(timer); }
  hub.closeAllConnections(); if(hub.listening) await new Promise(resolve=>hub.close(resolve));
  await rm(hostHome,{recursive:true,force:true});
}
