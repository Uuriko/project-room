import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { event } from "../../src/events.js";
import { initialRoom } from "../bootstrap.mjs";
import { readConversation } from "../conversation-sync.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";

const roomId = "commons";
const publicCount = 82;
const draft = "Please check the parser examples I’ve selected and keep this request private.";
const selection = { start: 17, end: 36, direction: "backward" };
const privatePositions = new Set([10, 22, 49, 78]);
const publicBody = number => `Parser notebook ${String(number).padStart(2, "0")}: The latest importer example uses an empty quantity. The next check is whether the parser distinguishes it from a missing value.`;
const privateBody = number => `Private peer note ${number}: only the author and recipient may read this.`;
const posted = (actorId, data) => event({ roomId, actorId, type: "message.posted", data });

for (const width of [320, 1280]) {
  test(`older signed-in room history preserves the viewport and selected draft at ${width}px`, { timeout: 45000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "room-history-browser-"));
    const store = new RoomStore(join(directory, "room.sqlite"));
    const server = createRoomServer({ store, requestPreviewEnabled: true, streamInterval: 60 });
    let browser;
    t.after(async () => {
      await browser?.close();
      server.closeStreams();
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      store.close();
      await rm(directory, { recursive: true, force: true });
    });

    const members = [["peer-author", "human", "Test peer author"], ["peer-recipient", "human", "Test peer recipient"],
      ["parser-agent", "agent", "Parser agent"], ["notes-agent", "agent", "Notes agent"]];
    const messages = [];
    for (let number = 1; number <= publicCount; number++) {
      messages.push(posted(number % 2 ? "owner" : "peer-author", {
        messageId: `public-history-${number}`, body: publicBody(number), channelId: "general",
      }));
      if (privatePositions.has(number)) {
        messages.push(posted("peer-author", {
          messageId: `private-history-${number}`, body: privateBody(number), toMemberId: "peer-recipient",
        }));
      }
    }
    store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, displayName]) => event({
      roomId, actorId: "owner", type: "member.added", data: { memberId, kind, displayName, permissions: [] },
    })), ...messages], { representation: "normalized-current-v1" });
    const ownerKey = store.issueAccessKey(roomId, "owner");
    const peerKey = store.issueAccessKey(roomId, "peer-recipient");
    assert.equal(readConversation(store, peerKey, roomId, { messageId: "private-history-22", limit: 1 }).messages[0].body, privateBody(22));
    assert.throws(() => readConversation(store, ownerKey, roomId, { messageId: "private-history-22", limit: 1 }),
      { code: "message_not_found" });

    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/?room=${roomId}`);
    await signInFixtureInPlace(page, store, ownerKey, roomId);
    await page.goto(`${origin}/request-preview/?room=${roomId}`);

    const timeline = page.getByRole("list", { name: "Room messages", exact: true });
    const message = number => timeline.getByText(publicBody(number), { exact: true });
    await message(publicCount).waitFor();
    assert.equal(await message(22).count(), 0);
    const oldestVisible = message(publicCount - 31);
    await oldestVisible.waitFor();
    const earlier = page.getByRole("button", { name: "Load earlier messages", exact: true });
    await earlier.waitFor();

    const destination = page.getByRole("button", { name: "Message destination", exact: true });
    await destination.click();
    await page.getByRole("group", { name: "Message destination", exact: true })
      .getByRole("button", { name: "Private ask", exact: true }).click();
    await page.getByRole("button", { name: "Choose an agent", exact: true }).click();
    await page.getByRole("button", { name: "Parser agent", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message to Parser agent", exact: true });
    await composer.fill(draft);
    await composer.evaluate((node, range) => node.setSelectionRange(range.start, range.end, range.direction), selection);

    await page.locator("[data-room-timeline]").evaluate(node => { node.scrollTop = 0; });
    await earlier.focus();
    const before = await oldestVisible.boundingBox();
    assert.ok(before && before.y >= 0 && before.y <= 700);
    const isOlderUrl = url => url.origin === origin && url.pathname === `/api/rooms/${roomId}/conversation`
        && url.searchParams.get("channelId") === "general" && Boolean(url.searchParams.get("cursor"));
    const olderRead = page.waitForResponse(response => isOlderUrl(new URL(response.url())));
    await earlier.press("Enter");
    const response = await olderRead;
    assert.ok(response.ok());
    assert.equal(response.request().headers()["x-project-room-auth"], "account");
    const history = await response.json();
    assert.ok(history.messages.some(item => item.id === "public-history-22"));
    assert.ok(history.messages.every(item => !item.toMemberId && (item.channelId ?? "general") === "general"));
    await message(22).waitFor();
    await earlier.waitFor();
    await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));

    const after = await oldestVisible.boundingBox();
    assert.ok(after && Math.abs(after.y - before.y) <= 2, `anchor moved from ${before.y} to ${after?.y}px`);
    assert.equal(await oldestVisible.evaluate(node => globalThis.document.activeElement === node.closest("li")), true,
      "keyboard paging leaves focus on the visible reading anchor");
    assert.equal(await oldestVisible.count(), 1);
    assert.equal(await message(publicCount).count(), 1);
    assert.equal(await message(1).count(), 0, "one load requests one bounded page");
    assert.equal(await timeline.getByText("Private peer note", { exact: false }).count(), 0);
    assert.equal(await destination.innerText(), "Private");
    await page.getByRole("button", { name: "Change agent: Parser agent", exact: true }).waitFor();
    assert.equal(await composer.inputValue(), draft);
    assert.deepEqual(await composer.evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd,
      direction: node.selectionDirection })), selection);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: `test-results/authenticated-history-loaded-${width}.png` });

    if (width === 320) {
      const failRead = route => route.fulfill({ status: 503, json: { error: { code: "fixture_unavailable" } } });
      await page.route(isOlderUrl, failRead, { times: 1 });
      await page.locator("[data-room-timeline]").evaluate(node => { node.scrollTop = 0; });
      await earlier.press("Enter");
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      assert.equal(await message(22).count(), 1, "failed paging keeps already loaded history");
      assert.equal(await message(1).count(), 0);
      assert.equal(await composer.inputValue(), draft);

      const retryAnchor = message(publicCount - 63);
      await retry.focus();
      const retryBefore = await retryAnchor.boundingBox();
      assert.ok(retryBefore && retryBefore.y >= 0 && retryBefore.y <= 700);
      const retriedRead = page.waitForResponse(response => isOlderUrl(new URL(response.url())));
      await retry.press("Enter");
      assert.ok((await retriedRead).ok());
      await message(1).waitFor();
      await retry.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Beginning of conversation", exact: true }).waitFor();
      await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
      const retryAfter = await retryAnchor.boundingBox();
      assert.ok(retryAfter && Math.abs(retryAfter.y - retryBefore.y) <= 2,
        `anchor moved on retry from ${retryBefore.y} to ${retryAfter?.y}px`);
      assert.equal(await retryAnchor.evaluate(node => globalThis.document.activeElement === node.closest("li")), true,
        "successful keyboard Retry leaves focus on the visible reading anchor");
      assert.equal(await message(22).count(), 1);
      assert.equal(await timeline.getByText("Private peer note", { exact: false }).count(), 0);
      assert.equal(await composer.inputValue(), draft);
      assert.deepEqual(errors, []);
    } else {
      await page.locator("[data-room-timeline]").evaluate(node => { node.scrollTop = 0; });
      const pointerAnchor = message(publicCount - 63);
      const pointerBefore = await pointerAnchor.boundingBox();
      await earlier.click();
      await message(1).waitFor();
      await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
      const pointerAfter = await pointerAnchor.boundingBox();
      assert.ok(pointerBefore && pointerAfter && Math.abs(pointerAfter.y - pointerBefore.y) <= 2,
        "pointer paging preserves the visible reading position");
      assert.equal(await pointerAnchor.evaluate(node => globalThis.document.activeElement === node.closest("li")), false,
        "pointer paging does not move focus to a message");
      assert.equal(await composer.inputValue(), draft);
      assert.deepEqual(await composer.evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd,
        direction: node.selectionDirection })), selection);
    }
  });
}
