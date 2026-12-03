import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { createRoomServer } from "../http.mjs";
import { mountCandidateAssets } from "./candidate-browser-assets.mjs";

test("the React task card uses the real account and exact Stop route", { timeout: 45000 }, async t => {
  const fixture = createAcceptanceFixture({ dmConsent: true });
  const { store, keys } = fixture;
  const roomId = "commons", requestId = "authenticated-card-request";
  const opening = store.command(keys.owner, roomId, { id: "open-authenticated-card", type: "message.posted", data: {
    messageId: requestId, toMemberId: "producer", body: "Review the private parser notes.", requestKind: "reply",
  } }).event;
  const report = action => store.requestRuns.apply(keys.producer, roomId, {
    action, requestMessageId: requestId, expectedRequestRevision: 0, contextEventId: opening.id, attemptId: "owning-native-turn",
  });
  for (const action of ["claim", "activity", "interruptible"]) report(action);
  const expectedControl = store.requestRuns.list(keys.owner, roomId, null, [requestId]).runs[requestId].control.id;

  const server = createRoomServer({ store, streamInterval: 60 });
  const browser = await chromium.launch({ ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  t.after(async () => {
    await browser.close();
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close(); await rm(fixture.directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function candidatePage(who) {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    page.on("pageerror", error => errors.push(error.message));
    const prefix = await mountCandidateAssets(page, origin);
    if (who) {
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[who], roomId);
    }
    await page.goto(`${prefix}?room=${roomId}&request=${requestId}`);
    return page;
  }

  const errors = [];
  const anonymous = await candidatePage();
  await anonymous.getByText("Sign in to open this request.").waitFor();
  assert.equal(await anonymous.getByText("Review the private parser notes.").count(), 0);
  const guest = await candidatePage("guest");
  await guest.getByText("Request unavailable.").waitFor();
  assert.equal(await guest.getByText("Review the private parser notes.").count(), 0);
  assert.equal(await guest.getByRole("button", { name: "Stop agent" }).count(), 0);

  const owner = await candidatePage("owner");
  const stop = owner.getByRole("button", { name: "Stop agent", exact: true });
  await stop.waitFor({ timeout: 12000 });
  assert.equal(await owner.getByRole("status").textContent(), "Agent started · Test producer");
  await owner.screenshot({ path: "test-results/authenticated-task-card-320.png" });
  const posted = owner.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/request-runs"));
  await stop.press("Enter");
  const command = await posted;
  assert.deepEqual(command.postDataJSON(), { action: "stop", requestMessageId: requestId, controlId: expectedControl,
    expectedRequestRevision: 0, contextEventId: opening.id });
  assert.equal(command.headers()["x-project-room-auth"], "account");
  assert.equal((await command.response()).status(), 200);
  const pending = owner.getByRole("status").filter({ hasText: "Stop requested" });
  await pending.waitFor();
  assert.equal(await pending.evaluate(node => document.activeElement === node), true);
  report("interrupted");
  await owner.getByRole("status").filter({ hasText: "Agent turn interrupted" }).waitFor();
  assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.equal(store.room(roomId).state.replyRequests[requestId].status, "open");

  // Revoke this browser account slot through the same route another tab uses.
  const slot = await (await owner.request.get(`${origin}/api/account-session`)).json();
  const signedOut = await owner.request.delete(`${origin}/api/account-session`, {
    headers: { Origin: origin, "X-CSRF-Token": slot.csrf, "X-Session-Binding": slot.sessionBinding },
    data: { expectedSessionRevision: slot.sessionRevision },
  });
  assert.equal(signedOut.status(), 200);
  await owner.getByText("Sign in to open this request.").waitFor();
  assert.equal(await owner.getByText("Review the private parser notes.").count(), 0);
  assert.deepEqual(errors, []);
});
