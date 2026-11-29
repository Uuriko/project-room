// Run against the separate #6658 checkout. Fetches one pinned public source file.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const checkout = process.argv[2];
assert.ok(checkout, 'Pass the path to the #6658 checkout');
const { privateWorkFixture } = await import(pathToFileURL(resolve(checkout, 'tests/helpers/private-work-fixture.mjs')));
test('evergreen link to reviewer-accepted evidence after a dropped response', async t => {
  const f = await privateWorkFixture(t, 'normalized-current-v1');
  const revision = '9b414066f530aec0e2ff6485156a0fd7d74d6dec';
  const repositoryUrl = 'https://github.com/Uuriko/project-room';
  const offerId = 'public-accessibility';
  f.store.projectOffers.create('commons', 'owner', {
    offerId, requestId: 'create', reviewerMemberIds: ['owner', f.triage.id],
    terms: { kind: 'project', title: 'Investigate contribution errors', summary: 'Check field recovery at revision ' + revision,
      repositoryUrl, acceptanceCriteria: ['A rejected finding moves keyboard focus to the relevant control.'],
      reward: { kind: 'unpaid' }, approvalPolicy: { mode: 'human' } }
  });
  f.store.projectOffers.transition('commons','owner',offerId,'publish',{ requestId: 'publish', expectedRevision: 1 });
  const begin = performance.now();
  const brief = await fetch(f.origin + '/join.txt?room=commons');
  const pickup = (await brief.text()).match(/GET (https?:\/\/\S+\/api\/public-work\/tasks\?[^\s]*view=pickup[^\s]*)/)[1];
  const { tasks, nextAction } = await (await fetch(pickup)).json();
  assert.deepEqual(tasks, []);
  const { project, openInvestigation } = nextAction;
  const sha = project.summary.match(/[a-f0-9]{40}/)[0];
  const sourceUrl = project.repositoryUrl + '/blob/' + sha + '/src/investigation.js';
  const raw = sourceUrl.replace('github.com/', 'raw.githubusercontent.com/').replace('/blob/', '/');
  const response = await fetch(raw); assert.equal(response.status, 200);
  const source = await response.text();
  const rejection = source.slice(source.indexOf('if (error.status === 422'), source.indexOf("else if (error.code === 'investigation_closed')"));
  assert.match(rejection, /status\(error.message/); assert.doesNotMatch(rejection, /\.focus\(/);
  const post = (url, data) => fetch(url, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data) });
  const key = randomBytes(32).toString('base64url');
  const input = { ...openInvestigation.body, requestId: 'one', investigationKey: key, criterion: project.acceptanceCriteria[0], sourceUrl,
    observation: 'The 422 branch restores the form and displays a status message without directing focus to a field.',
    nextAction: 'Check keyboard focus after a syntactically valid but rejected URL in a real browser.' };
  const target = new URL(openInvestigation.path, f.origin);
  let committed;
  const relay = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const upstream = await post(target, JSON.parse(Buffer.concat(chunks)));
    committed = await upstream.json(); res.destroy();
  });
  await new Promise(r => relay.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => relay.close(r)));
  await assert.rejects(post('http://127.0.0.1:' + relay.address().port, input));
  const retry = await post(target,input); assert.equal(retry.status,200);
  const receipt = await retry.json(); assert.equal(receipt.receiptId, committed.receiptId);
  const next = await f.mcp(f.triage,'room_next',{view:'pickup'});
  const read = next.value.ifIdle.discoveryReview.nextRead;
  const inbox = await f.mcp(f.triage,read.tool,read.arguments);
  const entry = inbox.value.findings.find(row=>row.receiptId===receipt.receiptId);
  assert.equal(entry.finding.sourceUrl,sourceUrl);
  const decision = await f.mcp(f.triage,entry.replyAction.tool,{...entry.replyAction.arguments,kind:'close',
    message:'Accepted as a source-level finding. The next check is a browser focus trial.'});
  assert.ok(decision.ok,decision.text);
  const own = await (await post(new URL(openInvestigation.returnTo.path,f.origin),{investigationKey:key})).json();
  assert.equal(own.findings.length,1); assert.match(own.findings[0].review.message,/^Accepted/);
  console.log(JSON.stringify({millisecondsFromJoinToPrivateAcceptedRead:Math.round(performance.now()-begin),
    relays:0,routineBrowserVisits:0,receiptCount:own.findings.length,acceptance:'designated fixture reviewer closed with explicit acceptance'}));
});
