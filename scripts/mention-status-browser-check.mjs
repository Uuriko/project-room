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
  server = createRoomServer({ store, streamInterval: 40, credentialReadBurst: 600, credentialWriteBurst: 600 });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {});
  const page = await browser.newPage();
  page.setDefaultTimeout(7_000);
  const origin = "http://127.0.0.1:" + server.address().port;
  await page.goto(origin);
  await signInFixture(page, owner);
  await openConversation(page);
  const input = page.locator("#message-input");
  const send = async body => { await input.fill(body); await input.press("Enter"); };
  await send("@Receiver please check the first task");
  const statusFor = text => page.locator("[data-message-record-id]").filter({ hasText: text }).locator("[data-mention-status]");
  const first = statusFor("@Receiver please check the first task");
  await first.filter({ hasText: /no activity reported in 10 seconds/i }).waitFor({ timeout: 17_000 });

  // Hold the second mention's initial read. A newer, answered response gets through first.
  // Delivering the older response last must not restore waiting or affect the first message.
  const started = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
  let held = false;
  const firstId = await first.getAttribute("data-mention-status");
  await page.route(url => url.pathname.endsWith("/mentions") && url.searchParams.get("view") === "receipts", async route => {
    const response = await route.fetch();
    const view = await response.json();
    const second = view.receipts.find(row => row.messageId !== firstId);
    if (held || !second) return route.fulfill({ response });
    held = true;
    started.resolve(second.messageId);
    try {
      await release.promise;
      await route.fulfill({ response });
    } finally { finished.resolve(); }
  });
  try {
    await send("@Receiver check the second task");
    const secondId = await started.promise;
    const receiver = store.issueAccessKey("commons", "receiver");
    const reply = await fetch(origin + "/api/rooms/commons/commands", {
      method: "POST",
      headers: { Origin: origin, Authorization: "Bearer " + receiver, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "second-reply", type: "message.posted",
        data: { messageId: "second-answer", body: "Checked", replyToId: secondId } }),
    });
    assert.equal(reply.status, 201);
    const second = statusFor("@Receiver check the second task");
    await second.filter({ hasText: /Replied/i }).waitFor();
    release.resolve();
    await finished.promise;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.match(await second.innerText(), /Replied/i);
    assert.match(await first.innerText(), /no activity reported in 10 seconds/i);
  } finally { release.resolve(); }
});
