import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { heartbeatWithListener } from "../server/agent-listener-contract.mjs";
import { linkWithProof } from "../tests/helpers/link-with-proof.mjs";
import { openConversation } from "./room-chrome.mjs";
import { signInFixture } from "./auth-signin.mjs";

test("the sender sees mention silence and a delayed receipt cannot replace a newer send", { timeout: 45_000 }, async t => {
  const store = new RoomStore(":memory:");
  let browser, server;
  t.after(async () => {
    await browser?.close();
    if (server) {
      server.closeStreams();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    store.close();
  });
  store.initialize(initialRoom("commons"));
  const owner = store.issueAccessKey("commons", "owner");
  const identity = store.identities.create("Receiver");
  linkWithProof(store, owner, "commons", identity, { memberId: "receiver", displayName: "Receiver", permissions: [] });
  store.transaction(() => heartbeatWithListener(store, { identityId: identity.identityId }, {
    hostId: "browser-fixture", mode: "wakeable", cadenceSeconds: 60, listenerLease: { roomId: "commons" },
  }));
  server = createRoomServer({ store, credentialReadBurst: 600, credentialWriteBurst: 600 });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {});
  const page = await browser.newPage();
  page.setDefaultTimeout(7_000);
  await page.goto("http://127.0.0.1:" + server.address().port);
  await signInFixture(page, owner);
  await openConversation(page);
  const input = page.locator("#message-input");
  const send = async body => { await input.fill(body); await input.press("Enter"); };
  await send("@Receiver please check the first task");
  const delivery = page.locator("#message-delivery");
  const status = delivery.locator("[data-mention-status]");
  await status.filter({ hasText: /no (?:visible |recorded )?(?:activity|response)|not responding|silent/i }).waitFor({ timeout: 17_000 });
  assert.equal(await delivery.locator("a").count(), 1, "the original message link is preserved");

  // Hold an actual authenticated receipt response from the fixture server, then deliver it
  // after the sender has another saved message. Any stale DOM write is observable.
  const started = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
  await page.route(url => url.pathname.endsWith("/mentions") && url.searchParams.get("view") === "receipts", async route => {
    try {
      const response = await route.fetch();
      started.resolve();
      await release.promise;
      await route.fulfill({ response });
    } finally { finished.resolve(); }
  });
  try {
    await send("@Receiver check the second task");
    await started.promise;
    await send("A separate message");
    await page.waitForFunction(() => document.querySelector("#message-input").value === ""
      && document.querySelector("#message-delivery a"));
    const currentLink = await delivery.locator("a").getAttribute("href");
    release.resolve();
    await finished.promise;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await delivery.locator("a").getAttribute("href"), currentLink);
    assert.equal(await status.count(), 0, "late receipt stayed attached to its original message");
  } finally { release.resolve(); }
});
