import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureAssignments, assign } from './assignments.mjs';

const hostModule = fileURLToPath(new URL('./trial-host.mjs', import.meta.url));
const revision = 'a'.repeat(40);

function fakeBinary(path, shellBody) {
  writeFileSync(path, '#!/bin/sh\n' + shellBody + '\n', { mode: 0o700 });
}

// Fakes stand in for the real t3 binary and a real local Claude CLI. They are
// POSIX shell scripts (not Node scripts) so they run correctly under the
// Host's own restricted PATH (/usr/bin:/bin), exactly like production.
function seedFixture(t, { t3 = 'cat >/dev/null; printf %s \'{"status":"completed"}\'', cli } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trial-host-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 't3-0.1.14-nightly.20261129.5452-darwin-arm64'), { recursive: true });
  mkdirSync(join(root, 'host'), { recursive: true });
  mkdirSync(join(root, 'repository'), { recursive: true });
  fakeBinary(join(root, 't3-0.1.14-nightly.20261129.5452-darwin-arm64/t3'), t3);
  let cliPath = '';
  if (cli) { cliPath = join(root, 'fake-claude'); fakeBinary(cliPath, cli); }
  const database = join(root, 'source.sqlite');
  const db = new DatabaseSync(database);
  ensureAssignments(db);
  t.after(() => db.close());
  return { root, database, db, cliPath };
}

function spawnHost(root, cliPath = '') {
  return fork(hostModule, [], { env: { ROOM_TRIAL_ROOT: root, ROOM_CLAUDE_CLI: cliPath }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
}

function waitFor(worker, predicate, ms = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { worker.removeListener('message', onMsg); reject(Error('Timed out waiting for a host message')); }, ms);
    function onMsg(m) { if (predicate(m)) { clearTimeout(timer); worker.removeListener('message', onMsg); resolve(m); } }
    worker.on('message', onMsg);
  });
}

test('a Host killed right after it admits receiving its own assignment never reaches admission', async t => {
  const { database, root, db } = seedFixture(t);
  const worker = spawnHost(root);
  t.after(() => { if (worker.connected) worker.kill(); });
  await waitFor(worker, m => m.type === 'ready');
  const assignment = assign(db, { askId: 'ask', slot: 'review-launcher', revision, actor: 'late', vendor: 'codex' });
  worker.send({ database, assignment, actor: 'late', revision, provider: 'codex', model: 'gpt-6.2-sol', prompt: 'unused', holdForAdmission: true });
  await waitFor(worker, m => m.type === 'received' && m.assignment === assignment);
  const exited = new Promise(ok => worker.once('exit', (code, signal) => ok(signal)));
  worker.kill('SIGKILL');
  assert.equal(await exited, 'SIGKILL');
  const row = db.prepare('SELECT state,first_activity FROM decision_host_assignments WHERE id=?').get(assignment);
  assert.equal(row.state, 'pending');
  assert.equal(row.first_activity, null);
});

test('a non-quota provider failure is reported as failed and never falls back to the local CLI', async t => {
  const { database, root, db, cliPath } = seedFixture(t, {
    t3: 'cat >/dev/null; printf %s \'{"status":"failed","error":"internal error: invalid worktree state"}\'',
    cli: 'cat >/dev/null; printf %s \'{"result":"should never be invoked"}\'',
  });
  const worker = spawnHost(root, cliPath);
  t.after(() => { if (worker.connected) worker.kill(); });
  await waitFor(worker, m => m.type === 'ready');
  const assignment = assign(db, { askId: 'ask', slot: 'review-auth', revision, actor: 'auth', vendor: 'claudeAgent' });
  worker.send({ database, assignment, actor: 'auth', revision, provider: 'claudeAgent', model: 'claude-fable-5-1', prompt: 'unused' });
  const outcome = await waitFor(worker, m => m.type === 'settled' || m.type === 'failed');
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.error, /did not return completed/);
});

test('a Claude Fable quota failure falls back to the local CLI on the same admission lifecycle', async t => {
  const { database, root, db, cliPath } = seedFixture(t, {
    t3: 'cat >/dev/null; printf %s \'{"status":"failed","error":"quota_exceeded: Claude Fable allotment used"}\'',
    cli: 'cat >/dev/null; printf %s \'{"result":"Independently reviewed via local CLI."}\'',
  });
  const worker = spawnHost(root, cliPath);
  t.after(() => { if (worker.connected) worker.kill(); });
  await waitFor(worker, m => m.type === 'ready');
  const assignment = assign(db, { askId: 'ask', slot: 'review-auth', revision, actor: 'auth', vendor: 'claudeAgent' });
  worker.send({ database, assignment, actor: 'auth', revision, provider: 'claudeAgent', model: 'claude-fable-5-1', prompt: 'A strictly synthetic fixture prompt.' });
  const settled = await waitFor(worker, m => m.type === 'settled' || m.type === 'failed');
  assert.equal(settled.type, 'settled');
  assert.equal(settled.route, 'claudeCli');
  assert.equal(settled.reply, 'Independently reviewed via local CLI.');
  assert.equal(typeof settled.serviceReadyAt, 'number');
  assert.equal(settled.provider, 'claudeAgent');
  const row = db.prepare('SELECT state,first_activity FROM decision_host_assignments WHERE id=?').get(assignment);
  assert.equal(row.state, 'active');
  assert.ok(row.first_activity > 0);
});

test('a failing local CLI fallback is reported as failed, never as a passing retry', async t => {
  const { database, root, db, cliPath } = seedFixture(t, {
    t3: 'cat >/dev/null; printf %s \'{"status":"failed","error":"quota_exceeded"}\'',
    cli: 'exit 1',
  });
  const worker = spawnHost(root, cliPath);
  t.after(() => { if (worker.connected) worker.kill(); });
  await waitFor(worker, m => m.type === 'ready');
  const assignment = assign(db, { askId: 'ask', slot: 'review-auth', revision, actor: 'auth', vendor: 'claudeAgent' });
  worker.send({ database, assignment, actor: 'auth', revision, provider: 'claudeAgent', model: 'claude-fable-5-1', prompt: 'unused' });
  const outcome = await waitFor(worker, m => m.type === 'settled' || m.type === 'failed');
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.error, /Local Claude CLI fallback/);
});

test('a quota failure with no local CLI installed fails rather than silently succeeding', async t => {
  const { database, root, db } = seedFixture(t, {
    t3: 'cat >/dev/null; printf %s \'{"status":"failed","error":"rate_limited: quota"}\'',
  });
  const worker = spawnHost(root, '');
  t.after(() => { if (worker.connected) worker.kill(); });
  await waitFor(worker, m => m.type === 'ready');
  const assignment = assign(db, { askId: 'ask', slot: 'review-auth', revision, actor: 'auth', vendor: 'claudeAgent' });
  worker.send({ database, assignment, actor: 'auth', revision, provider: 'claudeAgent', model: 'claude-fable-5-1', prompt: 'unused' });
  const outcome = await waitFor(worker, m => m.type === 'settled' || m.type === 'failed');
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.error, /no local Claude CLI is installed/);
});
