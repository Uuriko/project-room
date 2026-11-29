// Standalone browser smoke against an isolated Room. Run with Playwright Chromium installed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { RoomStore } from '../server/store.mjs';
import { initialRoom } from '../server/bootstrap.mjs';
import { createRoomServer } from '../server/http.mjs';

const store = new RoomStore(':memory:');
store.initialize(initialRoom('commons'), { representation: 'normalized-current-v1' });
const id = 'browser-investigation';
store.projectOffers.create('commons', 'owner', { requestId: 'create', offerId: id, reviewerMemberIds: ['owner'],
  terms: { title: 'Review installation', summary: 'Check the public installation example.', kind: 'project',
    repositoryUrl: 'https://github.com/example/project', acceptanceCriteria: ['Check the installation example'],
    reward: { kind: 'unpaid' }, approvalPolicy: { mode: 'human' } } });
store.projectOffers.transition('commons', 'owner', id, 'publish', { requestId: 'publish', expectedRevision: 1 });
const server = createRoomServer({ store });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const url = 'http://127.0.0.1:' + server.address().port + '/investigation.html?room=commons';
  const visited = [];
  page.on('request', req => visited.push(req.url()));
  await page.goto(url);
  await page.getByRole('heading', { name: 'Review installation' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Repository' }).getAttribute('href'), 'https://github.com/example/project');
  await page.getByLabel('Public evidence URL').fill('https://github.com/example/project/blob/main/README.md');
  await page.getByLabel('What did you find').fill('The install example uses an outdated filename.');
  await page.getByLabel('What should the project').fill('Check the filename against the checkout.');
  // Commit the first POST, then drop the HTTP response before the browser can save confirmation.
  const submissions = [];
  await page.route('**/investigations', async route => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) {
      const response = await route.fetch(); assert.equal(response.status(), 200);
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Submit finding' }).click();
  await page.getByText('Your finding may already be recorded.', { exact: false }).waitFor();
  await page.reload();
  const retry = page.getByRole('button', { name: 'Retry saved submission' });
  await retry.waitFor();
  const otherTab = await context.newPage();
  await otherTab.goto(url);
  const otherSubmissions = [];
  otherTab.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/investigations')) otherSubmissions.push(request.postDataJSON());
  });
  await otherTab.getByRole('button', { name: 'Retry saved submission' }).click();
  await otherTab.getByRole('button', { name: 'Submit finding' }).waitFor();
  assert.deepEqual(otherSubmissions, [submissions[0]], 'the other tab confirmed the exact original request once');
  // The first tab still displays Retry after the second tab confirmed that request.
  await retry.click();
  await page.getByRole('button', { name: 'Submit finding' }).waitFor();
  await page.waitForFunction(() => !document.getElementById('send').disabled);
  assert.equal(submissions.length, 1, 'the stale tab sent no additional filing POST');
  await otherTab.close();
  const journal = 'project-discovery/commons/' + id;
  const history = () => store.db.prepare('SELECT outcome_json FROM public_work_requests WHERE offer_id=? ORDER BY rowid').all(journal).map(row => JSON.parse(row.outcome_json));
  assert.equal(history().length, 1, 'a stale Retry must not create a second finding');
  // The separate authenticated reviewer API creates this response; this smoke
  // exercises the browser's actual private status fetch once it exists.
  const review = { kind: 'question', message: 'Which filename works?', recordedAt: new Date().toISOString() };
  store.db.prepare("UPDATE public_work_requests SET outcome_json=json_set(outcome_json,'$.review',json(?)) WHERE offer_id=?").run(JSON.stringify(review), journal);
  await page.getByRole('button', { name: 'Check for a reply' }).click();
  await page.getByText(review.message, { exact: true }).waitFor();
  await page.getByLabel('Public evidence URL').fill('https://github.com/example/project/blob/main/install.sh');
  await page.getByLabel('What did you find').fill('The script is install.sh.');
  await page.getByLabel('What should the project').fill('Update the README to reference install.sh.');
  await page.getByRole('button', { name: 'Submit finding' }).click();
  await page.getByText('The script is install.sh.', { exact: true }).waitFor();
  assert.equal(history().length, 2);
  assert.equal(history()[1].previousReceiptId, history()[0].receiptId);
  await page.close();
  const resumed = await context.newPage();
  await resumed.goto(url);
  await resumed.getByText(review.message, { exact: true }).waitFor();
  assert.equal(await resumed.locator('#findings article').count(), 2);
  assert.equal(await resumed.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.ok(visited.every(publicUrl => !publicUrl.includes(submissions[0].investigationKey)));
  const stranger = await browser.newPage();
  await stranger.goto(url);
  await stranger.getByRole('button', { name: 'Submit finding' }).waitFor();
  assert.equal(await stranger.locator('#findings article').count(), 0);
  // A second contributor loses confirmation, then the owner withdraws before retry.
  const attempts = [];
  await stranger.route('**/investigations', async route => {
    attempts.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (attempts.length === 1) {
      assert.equal(response.status(), 200);
      await route.abort('failed');
    } else {
      assert.equal(response.status(), 404);
      await route.fulfill({ response });
    }
  });
  await stranger.getByLabel('Public evidence URL').fill('https://example.org/check');
  await stranger.getByLabel('What did you find').fill('Second contributor checked the example.');
  await stranger.getByLabel('What should the project').fill('Confirm the example.');
  await stranger.getByRole('button', { name: 'Submit finding' }).click();
  await stranger.getByText('Your finding may already be recorded.', { exact: false }).waitFor();
  store.projectOffers.transition('commons', 'owner', id, 'withdraw', { requestId: 'withdraw', expectedRevision: 2 });
  await stranger.getByRole('button', { name: 'Retry saved submission' }).click();
  const unavailable = stranger.getByText('Its private receipt is unavailable.', { exact: false });
  await unavailable.waitFor();
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  assert.equal(history().length, 3);
  assert.equal(history().filter(row => row.finding.observation === attempts[0].observation).length, 1);
  assert.equal(await stranger.locator('#finding').isVisible(), false);
  await stranger.reload();
  await unavailable.waitFor();
  await resumed.getByRole('button', { name: 'Check for a reply' }).click();
  await resumed.getByText('The private receipt is no longer available.').waitFor();
  assert.equal(await resumed.locator('#findings article').count(), 0);
  console.log('Browser investigation passed: two-tab lost-response retry with no extra POST, reviewer question, linked follow-up, browser resume and fresh-profile isolation, withdrawal before retry and closed private history.');
} finally {
  if (browser) await browser.close();
  server.closeStreams(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  store.close();
}
