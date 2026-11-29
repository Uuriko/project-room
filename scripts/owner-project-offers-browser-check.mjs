import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createAcceptanceFixture } from './acceptance-fixture.mjs';
import { signInFixtureInPlace } from './in-place-fixture-signin.mjs';
import { createRoomServer } from '../server/http.mjs';
async function setup(t, { member = 'owner', mobile = false } = {}) {
  const fixture = createAcceptanceFixture();
  const server = createRoomServer({ store: fixture.store, assetRoot: new URL('../', import.meta.url) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: mobile ? 320 : 1280, height: 900 }, isMobile: mobile, hasTouch: mobile }); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await browser.close(); server.closeStreams(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fixture.store.close(); assert.deepEqual(errors, []); });
  await page.goto(`${origin}/?room=commons`); await signInFixtureInPlace(page, fixture.store, fixture.keys[member]);
  return { page, store: fixture.store, origin };
}
async function open(page) {
  await page.locator('#room-more > summary').click();
  await page.locator('#topbar-settings').click();
  await page.locator('#advanced-room-tools > summary').click();
  await page.locator('#owner-offers-open').click();
  await page.locator('#owner-offers-dialog').waitFor({ state: 'visible' });
}

function seedOffer(store, id, { published = true } = {}) {
  store.projectOffers.create('commons', 'owner', { offerId: id, requestId: `create-${id}`, reviewerMemberIds: ['owner'],
    terms: { kind: 'task', title: `Historical terms ${id}`, summary: 'Retain the original public offer',
      acceptanceCriteria: ['Exact evidence'], repositoryUrl: 'https://github.com/example/project',
      reward: { kind: 'unpaid' }, approvalPolicy: { mode: 'human' } } });
  if (published) store.projectOffers.transition('commons', 'owner', id, 'publish', { requestId: `publish-${id}`, expectedRevision: 1 });
}

for (const mobile of [false, true]) test(`saved offers are maintainable without new publication on ${mobile ? 'mobile' : 'desktop'}`, { timeout: 45000 }, async t => {
  const f = await setup(t, { mobile });
  seedOffer(f.store, 'published');
  seedOffer(f.store, 'draft', { published: false });
  await open(f.page);
  await f.page.getByText('Historical terms published').waitFor();
  await f.page.getByText('Historical terms draft').waitFor();
  assert.equal(await f.page.getByRole('button', { name: 'Post work', exact: true }).count(), 0);
  assert.equal(await f.page.locator('[data-publish], [data-enable-claims], #owner-offer-form, #owner-follow-up-form').count(), 0);
  await f.page.locator('[data-withdraw="published"]').click();
  await f.page.locator('#owner-offer-status').filter({ hasText: 'Withdrawn' }).waitFor();
  const offers = f.store.projectOffers.ownerList('commons', 'owner').offers;
  assert.equal(offers.find(offer => offer.id === 'published').status, 'withdrawn');
  assert.equal(offers.find(offer => offer.id === 'draft').status, 'draft');
});

test('a lost withdrawal response retries the same identity without withdrawing twice', { timeout: 45000 }, async t => {
  const f = await setup(t);
  seedOffer(f.store, 'pending-withdrawal');
  const requests = [];
  await f.page.route('**/project-offers/pending-withdrawal/withdraw', async route => {
    requests.push(route.request().postData());
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    if (requests.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  await open(f.page);
  await f.page.locator('[data-withdraw="pending-withdrawal"]').click();
  await f.page.locator('#owner-offer-retry').click();
  await f.page.locator('#owner-offer-status').filter({ hasText: 'Withdrawn' }).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(f.store.projectOffers.ownerList('commons', 'owner').offers[0].revision, 3);
});

test('a nonowner cannot open existing public work administration', { timeout: 45000 }, async t => {
  const f = await setup(t, { member: 'guest' });
  await f.page.locator('#room-more > summary').click();
  await f.page.locator('#topbar-settings').click();
  await f.page.locator('#advanced-room-tools > summary').click();
  assert.equal(await f.page.locator('#owner-offers-open').isVisible(), false);
});
