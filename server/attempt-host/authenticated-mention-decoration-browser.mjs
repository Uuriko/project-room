import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { event } from "../../src/events.js";
import { initialRoom } from "../bootstrap.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";

const roomId = "commons";
const sharedName = "Long review agent for parser regressions and compatibility tests";
const selectedName = `${sharedName} (review-linux)`;
const lookalike = `@${selectedName}`;
const intro = `${lookalike} is a literal example.\n${"Earlier context stays visible when scrolling.\n".repeat(24)}`;

test("the native textarea highlights only the selected mention across wrap, scroll and zoom", { timeout: 40000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "room-mention-decoration-"));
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
  store.initialize([...initialRoom(roomId), ...["review-linux", "review-mac"].map(memberId => event({
    roomId, actorId: "owner", type: "member.added", data: { memberId, kind: "agent", displayName: sharedName, permissions: [] }
  }))], { representation: "normalized-current-v1" });
  const ownerKey = store.issueAccessKey(roomId, "owner");
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const preview = `${origin}/request-preview/?room=${roomId}`;
  const engine = process.env.ROOM_MENTION_BROWSER === "webkit" ? webkit : chromium;
  browser = await engine.launch({ executablePath: engine === chromium ? process.env.ROOM_TEST_CHROMIUM_PATH : undefined });
  const page = await browser.newPage({ viewport: { width: 320, height: 790 }, reducedMotion: "reduce" });
  await page.goto(`${origin}/?room=${roomId}`);
  await signInFixtureInPlace(page, store, ownerKey, roomId);
  await page.goto(preview);
  const editor = page.getByRole("textbox", { name: /^Message room / });
  const mark = page.locator("mark[data-bound-mention]");
  const picker = page.getByRole("listbox", { name: "Choose an agent to ask" });
  await editor.fill(intro);
  assert.equal(await mark.count(), 0);
  await editor.press("End");
  await editor.pressSequentially("@long review");
  await picker.waitFor();
  assert.equal(await picker.getByRole("option").count(), 2);
  await picker.getByRole("option", { name: selectedName, exact: true }).click();
  await mark.waitFor();
  assert.equal(await mark.count(), 1);
  assert.equal(await mark.textContent(), lookalike);
  assert.equal(await editor.inputValue(), `${intro}${lookalike} `);
  assert.equal(await editor.getAttribute("aria-describedby") !== null, true);

  async function geometry() {
    return editor.evaluate(input => {
      const selected = input.parentElement.querySelector("mark");
      const mirror = selected.parentElement;
      const viewport = input.getBoundingClientRect();
      const lines = [...selected.getClientRects()].map(rect => ({
        left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      }));
      return {
        native: { w: input.clientWidth, h: input.clientHeight, scroll: input.scrollTop },
        mirror: { w: mirror.clientWidth, h: mirror.clientHeight, scroll: mirror.scrollTop },
        lines,
        visible: lines.find(line => line.top >= viewport.top && line.bottom <= viewport.bottom),
        lastVisible: lines.at(-1)?.bottom <= viewport.bottom + 1,
      };
    });
  }
  async function assertAlignment({ wrap = false, screenshot } = {}) {
    await page.waitForFunction(() => {
      const input = globalThis.document.querySelector(".room-public-composer textarea");
      const mirror = input.parentElement.querySelector(".room-public-mention-mirror");
      return Math.abs(input.clientWidth - mirror.clientWidth) <= 1 && Math.abs(input.clientHeight - mirror.clientHeight) <= 1 &&
        Math.abs(input.scrollTop - mirror.scrollTop) <= 1;
    }, undefined, { timeout: 5000 });
    const positions = await geometry();
    for (const key of ["w", "h", "scroll"]) {
      assert.ok(Math.abs(positions.native[key] - positions.mirror[key]) <= 1, `${key} diverged at ${JSON.stringify(positions)}`);
    }
    assert.ok(positions.native.scroll > 0);
    if (wrap) assert.ok(positions.lines.length > 1);
    assert.ok(positions.lastVisible, "selecting a wrapped mention must reveal the final visual fragment");
    const line = positions.visible;
    assert.ok(line, "at least one decorated fragment must be visible");
    if (screenshot) await page.screenshot({ path: screenshot });
    await page.mouse.click((line.left + line.right) / 2, (line.top + line.bottom) / 2);
    const caret = await editor.evaluate(input => input.selectionStart);
    assert.ok(caret >= intro.length && caret <= intro.length + lookalike.length,
      `decorated point clicked outside the selected textarea range at offset ${caret}`);
  }

  await assertAlignment({ wrap: true, screenshot: process.env.ROOM_MENTION_PHONE_SCREENSHOT });
  // A browser can re-reveal the focused caret after our hit test. Move the caret
  // with the scroll probe so that this check exercises the native scroll position.
  await editor.evaluate(input => {
    input.setSelectionRange(0, 0);
    input.scrollTop = 0;
  });
  await page.waitForFunction(() => {
    const input = globalThis.document.querySelector(".room-public-composer textarea");
    const mirror = input.parentElement.querySelector(".room-public-mention-mirror");
    return input.scrollTop <= 1 && Math.abs(input.scrollTop - mirror.scrollTop) <= 1;
  }, undefined, { timeout: 5000 }).catch(async error => {
    throw new Error(`Scroll did not reach the first draft line: ${JSON.stringify(await geometry())}`, { cause: error });
  });
  assert.equal((await geometry()).visible, undefined, "the exact mark must scroll away from the literal lookalike");
  await page.evaluate(() => { globalThis.document.querySelector(".room-public-composer").style.zoom = "1.35"; });
  await editor.press("Control+End");
  await editor.evaluate(input => { input.scrollTop = input.scrollHeight; });
  await assertAlignment({ wrap: true, screenshot: process.env.ROOM_MENTION_ZOOM_SCREENSHOT });
  await page.evaluate(() => { globalThis.document.querySelector(".room-public-composer").style.zoom = ""; });
  await page.setViewportSize({ width: 1280, height: 790 });
  await editor.evaluate(input => { input.scrollTop = input.scrollHeight; });
  await assertAlignment({ screenshot: process.env.ROOM_MENTION_DESKTOP_SCREENSHOT });
  await page.getByRole("button", { name: "Remove agent mention", exact: true }).click();
  assert.equal(await mark.count(), 0);
  assert.equal(await editor.inputValue(), intro);

  // Replacing a selected character with itself is a real edit even when the
  // native value stays identical. Only the chosen span carried the agent ID.
  await editor.fill("");
  await editor.pressSequentially("@long review");
  await picker.getByRole("option", { name: selectedName, exact: true }).click();
  await mark.waitFor();
  const originalText = await editor.inputValue();
  await editor.evaluate(input => {
    const offset = input.value.indexOf("a");
    input.focus();
    input.setSelectionRange(offset, offset + 1);
  });
  await page.keyboard.type("a");
  assert.equal(await editor.inputValue(), originalText);
  assert.equal(await mark.count(), 0);
  await editor.press("Escape");
  const [response] = await Promise.all([
    page.waitForResponse(reply => reply.request().method() === "POST" && reply.request().postDataJSON()?.type === "message.posted"),
    page.getByRole("button", { name: "Post to room", exact: true }).click(),
  ]);
  assert.ok(response.ok());
  const posted = await response.json();
  assert.equal(posted.event.data.body, originalText.trim());
  assert.equal(posted.event.data.mentionPolicy, "literal");
  assert.equal(posted.event.data.sharedAgentId, undefined);
  assert.deepEqual(posted.wakeDelivery ?? [], []);
});
