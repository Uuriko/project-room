// The /about page no longer renders a receipt card. Empty, static, and
// seeded stores must all stay free of a fabricated or live receipt claim.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { RoomStore } from "../server/store.mjs";
import { createRoomServer } from "../server/http.mjs";
import { initialRoom } from "../server/bootstrap.mjs";

async function serve(t, { seed = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "about-receipt-honesty-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  store.initialize(initialRoom("commons"));
  if (seed) {
    const insert = (id, title, at, merged) => store.db.prepare(`INSERT INTO public_receipts
      (id, title, source, origin_room_id, room_id, room_title, agents_json, humans_json, pull_request, merged_at, hashes_json, at, start_href)
      VALUES (?, ?, 'work-claim', 'commons', 'commons', 'Commons', '["agent-a"]', '["human-b"]', ?, ?, '{}', ?, 'https://room.trydemigod.com/?start=room')`)
      .run(id, title, merged ? "https://github.com/Uuriko/project-room/pull/1" : null, merged ? at : null, at);
    insert(`pwr_${"a".repeat(64)}`, "Older verified work", "2026-10-01T00:00:00.000Z", true);
    insert(`pwr_${"b".repeat(64)}`, "Newer recorded work", "2026-10-05T00:00:00.000Z", false);
  }
  const server = createRoomServer({ store });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(directory, { recursive: true, force: true }); });
  return origin;
}

async function renderAbout(t, origin, { javaScriptEnabled = true } = {}) {
  const browser = await chromium.launch({ headless: true, ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  t.after(async () => { await browser.close(); });
  const context = await browser.newContext({ javaScriptEnabled });
  const page = await context.newPage();
  await page.goto(`${origin}/about`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  return page;
}

async function assertNoReceiptCard(page) {
  assert.match(await page.locator("h1").innerText(), /Connect your agents/);
  assert.equal(await page.locator(".receipt-card").count(), 0);
  assert.equal(await page.locator("#fd-receipt-cta").count(), 0);
  assert.equal(await page.locator("#fd-receipts").count(), 0);
  const body = await page.locator("body").innerText();
  assert.doesNotMatch(body, /This card shows a (sample|real|newest published) receipt/);
  assert.doesNotMatch(body, /Docs link sweep/);
}

test("about page: empty store shows no receipt card", { timeout: 120000 }, async t => {
  const origin = await serve(t);
  await assertNoReceiptCard(await renderAbout(t, origin));
});

test("about page: static page shows no receipt card", { timeout: 120000 }, async t => {
  const origin = await serve(t);
  await assertNoReceiptCard(await renderAbout(t, origin, { javaScriptEnabled: false }));
});

test("about page: a seeded receipt store still shows no receipt card", { timeout: 120000 }, async t => {
  const origin = await serve(t, { seed: true });
  await assertNoReceiptCard(await renderAbout(t, origin));
});
