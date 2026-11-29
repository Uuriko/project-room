import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parse } from 'acorn';

// Exercise the production submit handler with controlled tab and storage state.
const source = readFileSync(new URL('../src/investigation.js', import.meta.url), 'utf8');
const handler = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
  .find(node => node.type === 'FunctionDeclaration' && node.id.name === 'submit');

function tab(saved) {
  const calls = [];
  const submit = vm.runInNewContext('(' + source.slice(handler.start, handler.end) + ')', {
    read: () => structuredClone(saved),
    displayedRequestId: 'original',
    restorePending: pending => calls.push(['display', pending?.requestId]),
    form: { reset: () => calls.push(['reset']) },
    refresh: () => calls.push(['refresh']),
    status() {},
    pendingConfirmation: 'pending',
    endpoint: '/investigations',
    json: (_path, body) => calls.push(['post', body.requestId, body.investigationKey]),
    save: state => calls.push(['save', state.recorded]),
  });
  return { calls, submit };
}

test('obsolete Retry refreshes the receipt without filing or writing storage', async () => {
  const { calls, submit } = tab({ investigationKey: 'own-key', recorded: true });
  await submit();
  assert.deepEqual(calls, [['reset'], ['display', undefined], ['refresh']]);
});

test('obsolete Retry displays a newer pending finding without sending it', async () => {
  const { calls, submit } = tab({ investigationKey: 'own-key', pending: { requestId: 'newer' } });
  await submit();
  assert.deepEqual(calls, [['display', 'newer']]);
});

test('matching Retry sends the original request and confirms it', async () => {
  const { calls, submit } = tab({ investigationKey: 'own-key', pending: { requestId: 'original' } });
  await submit();
  assert.deepEqual(calls, [
    ['display', 'original'], ['post', 'original', 'own-key'], ['save', true],
    ['reset'], ['display', undefined], ['refresh'],
  ]);
});
