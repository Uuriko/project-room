import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import { expect } from "playwright/test";
import { RoomAgentClient } from "../../client/room-agent.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { event } from "../../src/events.js";
import { setTier } from "../autonomy-tiers.mjs";
import { initialRoom } from "../bootstrap.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";

const roomId = "commons";
const askId = "shared-reply-parser-root";
const askBody = "Check what the parser does when a quantity is missing.";
const roomDraft = "A separate room message I want to finish later.";
const humanReply = "Please also check the empty-string case.";
const selectedReply = "The missing and empty-string cases pass.";
const privateReply = "This one example stays between the requester and me.";
const bystanderReply = "I can review the fixture later.";
const followUp = "Please check whitespace-only quantities as well. The note from @(notes-agent) is background.";
const followUpReply = "The whitespace-only case is now covered.";
const target = "parser-agent";
const bystander = "notes-agent";
const selection = { start: 4, end: 14, direction: "backward" };

async function sharedReplyFixture(t, width) {
  const directory = await mkdtemp(join(tmpdir(), "room-shared-reply-browser-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const server = createRoomServer({ store, requestPreviewEnabled: true, streamInterval: 60 });
  t.after(async () => {
    server.closeStreams();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const members = [[target, "agent", "Parser agent"], [bystander, "agent", width === 320 ? "Parser agent" : "Notes agent"],
    ["guest", "human", "Room observer"]];
  store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, displayName]) => event({
    roomId, actorId: "owner", type: "member.added", data: { memberId, kind, displayName, permissions: [] },
  }))], { representation: "normalized-current-v1" });
  const keys = Object.fromEntries(["owner", ...members.map(([id]) => id)].map(id => [id, store.issueAccessKey(roomId, id)]));
  for (const id of [target, bystander]) setTier(store.db, roomId, id, "t2_standard", { updatedBy: "owner", nowMs: store.now() });
  const account = store.accountForMember(roomId, "owner") ?? store.bindHumanAccount(roomId, "owner", "fixture-owner");
  const slot = store.createAccountSessionSlot();
  const session = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
  function postAsOwner(data) {
    return store.command(slot.token, roomId, { id: randomUUID(), type: "message.posted",
      data: { channelId: "general", ...data } }, session.sessionBinding);
  }
  const seeded = postAsOwner({ messageId: askId, body: askBody, sharedAgentId: target });
  assert.equal(seeded.event.data.sharedAgentPolicyVersion, 1);
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const preview = `${origin}/request-preview/?room=${roomId}`;
  const commands = `${origin}/api/rooms/${roomId}/commands`;
  const errors = [];
  const engine = process.env.ROOM_REPLY_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.ROOM_TEST_CHROMIUM_PATH : undefined });
  t.after(() => browser.close());
  async function signIn(member) {
    const context = await browser.newContext({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/?room=${roomId}`);
    await signInFixtureInPlace(page, store, keys[member], roomId);
    await page.goto(preview);
    return page;
  }
  async function agentReply(memberId, body, toMemberId, parentId = askId) {
    const messageId = randomUUID();
    const response = await fetch(commands, { method: "POST",
      headers: { Authorization: `Bearer ${keys[memberId]}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: randomUUID(), type: "message.posted",
        data: { messageId, channelId: "general", body, replyToId: parentId, ...(toMemberId && { toMemberId }) } }) });
    const recorded = await response.json();
    assert.ok(response.ok, JSON.stringify(recorded));
    assert.equal(recorded.event.actorId, memberId);
    return messageId;
  }
  return { store, keys, commands, origin, errors, signIn, agentReply, postAsOwner };
}

test("an expanded reply stays at the same reading position through fresh activity and older history", { timeout: 45000 }, async t => {
  const { origin, postAsOwner, signIn, agentReply, errors } = await sharedReplyFixture(t, 390);
  for (let index = 0; index < 23; index++) {
    postAsOwner({ messageId: `reading-history-${index}`, body: `Earlier release note ${index}.` });
  }
  const threadId = "reading-anchor-ask";
  postAsOwner({ messageId: threadId, sharedAgentId: target, body: "Compare the fixture inputs for the importer." });
  const replies = [];
  for (let index = 0; index < 10; index++) {
    const body = `Importer observation ${index}.\nThe fixture isolates an individual CSV input.\nThe report remains in this thread.`;
    replies.push({ body, id: await agentReply(target, body, undefined, threadId) });
  }
  const releaseBody = "Separate release note to review before publishing.";
  postAsOwner({ messageId: "reading-release-note", body: releaseBody });
  for (let index = 0; index < 4; index++) {
    postAsOwner({ messageId: `reading-tail-${index}`, body: `Later release note ${index}.` });
  }

  const observer = await signIn("guest");
  const timeline = observer.locator("[data-room-timeline]");
  const thread = timeline.locator(`[data-message-id="${threadId}"]`);
  await thread.locator("details > summary").click();
  const selected = replies[7];
  const reply = thread.getByText(selected.body);
  const release = timeline.getByText(releaseBody, { exact: true });
  const measure = () => reply.evaluate(node => {
    const row = node.closest(".room-shared-reply");
    const scroller = node.closest("[data-room-timeline]");
    return { id: row.dataset.messageId ?? null, y: row.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      tail: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight };
  });
  async function positionReader() {
    await reply.evaluate(node => {
      const row = node.closest(".room-shared-reply");
      const scroller = node.closest("[data-room-timeline]");
      scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 18;
    });
    await observer.waitForFunction(() => {
      const scroller = globalThis.document.querySelector("[data-room-timeline]");
      return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >= 60;
    });
    // Let the timeline consume the native scroll event before updating its data.
    await observer.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    const position = await measure();
    assert.ok(Math.abs(position.y - 18) <= 2);
    assert.ok(position.tail >= 60);
    return position;
  }
  function assertSameReadingPosition(before, after, operation) {
    const delta = after.y - before.y;
    assert.ok(Math.abs(delta) <= 2, `${operation} moved the expanded reply by ${delta}px`);
    assert.equal(before.id, selected.id);
    assert.equal(after.id, selected.id);
    t.diagnostic(`${operation} preserved the same reply with ${delta.toFixed(2)}px offset change.`);
  }

  const beforeActivity = await positionReader();
  assert.equal(await release.evaluate(node => {
    const paragraph = node.getBoundingClientRect();
    const viewport = node.closest("[data-room-timeline]").getBoundingClientRect();
    return paragraph.top >= viewport.top && paragraph.bottom <= viewport.bottom;
  }), true);
  const lateReply = "Fresh observation after the reply the reader is looking at.\nThe fixture still keeps each branch separate.";
  await agentReply(target, lateReply, undefined, threadId);
  await thread.getByText(lateReply).waitFor();
  assertSameReadingPosition(beforeActivity, await measure(), "Fresh activity");

  const olderUrl = url => url.origin === origin && url.pathname === `/api/rooms/${roomId}/conversation` &&
    url.searchParams.get("channelId") === "general" && url.searchParams.has("cursor");
  const olderStarted = Promise.withResolvers();
  const allowOlder = Promise.withResolvers();
  await observer.route(olderUrl, async route => {
    olderStarted.resolve();
    await allowOlder.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await observer.getByRole("button", { name: "Load earlier messages" }).click();
    await olderStarted.promise;
    const beforeOlder = await positionReader();
    allowOlder.resolve();
    await timeline.getByText("Earlier release note 0.", { exact: true }).waitFor();
    assertSameReadingPosition(beforeOlder, await measure(), "Older history");
  } finally {
    allowOlder.resolve();
  }
  assert.deepEqual(errors, []);
});

for (const width of [390, 1280]) {
  test(`crowded shared asks compact earlier replies at ${width}px`, { timeout: 45000 }, async t => {
    const { errors, postAsOwner, signIn, agentReply } = await sharedReplyFixture(t, width);
    const secondAskId = "shared-reply-pager-root";
    const questionId = "separate-release-question";
    const questionBody = "Who can verify the release notes?";
    const secondAskBody = "Check pagination after an empty page.";
    const firstReplies = Array.from({ length: 5 }, (_, index) => `Parser fixture update ${index + 1}.`);
    const secondReplies = Array.from({ length: 5 }, (_, index) => `Pagination fixture update ${index + 1}.`);
    for (const body of firstReplies) await agentReply(target, body);
    postAsOwner({ messageId: secondAskId, body: secondAskBody, sharedAgentId: bystander });
    for (const body of secondReplies) await agentReply(bystander, body, undefined, secondAskId);
    postAsOwner({ messageId: questionId, body: questionBody });

    const observer = await signIn("guest");
    const first = observer.locator(`[data-message-id="${askId}"]`);
    const second = observer.locator(`[data-message-id="${secondAskId}"]`);
    const question = observer.locator(`[data-message-id="${questionId}"]`).getByText(questionBody, { exact: true });
    const desktop = width === 1280;
    const firstSummary = first.locator("[data-thread-trigger]");
    const secondSummary = second.locator("[data-thread-trigger]");
    await expect(firstSummary).toHaveAccessibleDescription(askBody);
    await expect(secondSummary).toHaveAccessibleDescription(secondAskBody);
    for (const [thread, replies, summary] of [[first, firstReplies, firstSummary], [second, secondReplies, secondSummary]]) {
      await thread.getByText(replies.at(-1), { exact: true }).waitFor();
      assert.equal(await summary.innerText(), "4 earlier replies");
      assert.equal(await summary.evaluate(node => node.parentElement.open ?? node.getAttribute("aria-expanded")), desktop ? "false" : false);
      for (const body of replies.slice(0, -1)) {
        const earlier = thread.getByText(body, { exact: true });
        assert.equal(await earlier.count(), desktop ? 0 : 1);
        assert.equal(await earlier.isVisible(), false);
      }
    }
    const inTimelineViewport = message => message.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const timeline = node.closest("[data-room-timeline]").getBoundingClientRect();
      return bounds.top >= timeline.top && bounds.bottom <= timeline.bottom;
    });
    assert.equal(await inTimelineViewport(question), true);
    await observer.screenshot({ path: `test-results/authenticated-shared-replies-compact-${width}.png` });

    const roomEditor = observer.getByRole("textbox", { name: /Message (?:the )?room/i });
    await roomEditor.fill(roomDraft);
    await roomEditor.evaluate((node, range) => node.setSelectionRange(range.start, range.end, range.direction), selection);
    // Safari on macOS uses Option-Tab to visit every focusable control.
    const nextControl = process.platform === "darwin" && process.env.ROOM_REPLY_BROWSER === "webkit" ? "Alt+Tab" : "Tab";
    const firstReply = first.getByRole("button", { name: "Reply", exact: true });
    await firstReply.focus();
    await observer.keyboard.press(nextControl);
    await firstSummary.and(observer.locator(":focus")).waitFor();
    await observer.keyboard.press("Enter");
    if (desktop) {
      const panel = observer.getByRole("complementary", { name: "Thread", exact: true });
      const close = panel.getByRole("button", { name: "Close thread", exact: true });
      const thread = panel.getByRole("region", { name: "Thread messages", exact: true });
      await close.and(observer.locator(":focus")).waitFor();
      assert.equal(await firstSummary.getAttribute("aria-expanded"), "true");
      assert.equal(await firstSummary.getAttribute("aria-controls"), await panel.getAttribute("id"));
      assert.equal(await secondSummary.getAttribute("aria-expanded"), "false");
      for (const body of firstReplies) {
        await thread.getByText(body, { exact: true }).waitFor();
        assert.equal(await observer.getByText(body, { exact: true }).count(), 1);
      }
      assert.deepEqual(await thread.locator(".room-shared-reply p").allTextContents(), firstReplies);
      assert.equal(await thread.getByText(firstReplies[0], { exact: true }).evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const body = node.closest(".room-thread-content").getBoundingClientRect();
        return bounds.top >= body.top && bounds.bottom <= body.bottom;
      }), true);
      assert.equal(await inTimelineViewport(question), true);
      assert.equal(await roomEditor.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const owner = node.ownerDocument;
        return owner.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2) === node;
      }), true);
      const axe = await new AxeBuilder({ page: observer }).include(".room-thread-pane")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      assert.deepEqual(axe.violations.map(violation => violation.id), []);
      await observer.screenshot({ path: "test-results/authenticated-shared-replies-pane-1280.png" });

      await observer.keyboard.press(nextControl);
      await thread.and(observer.locator(":focus")).waitFor();
      await observer.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await firstSummary.and(observer.locator(":focus")).waitFor();
      assert.equal(await inTimelineViewport(question), true);

      await firstSummary.press("Enter");
      const lateReply = "Parser fixture update 6.";
      postAsOwner({ messageId: randomUUID(), body: humanReply, replyToId: askId });
      await agentReply(bystander, bystanderReply);
      await agentReply(target, lateReply);
      await thread.getByText(lateReply, { exact: true }).waitFor();
      assert.deepEqual(await thread.locator(".room-shared-reply p").allTextContents(),
        [...firstReplies, humanReply, bystanderReply, lateReply]);
      await secondSummary.press("Enter");
      await close.and(observer.locator(":focus")).waitFor();
      assert.deepEqual(await thread.locator(".room-shared-reply p").allTextContents(), secondReplies);
      assert.equal(await firstSummary.getAttribute("aria-expanded"), "false");
      await observer.setViewportSize({ width: 390, height: 700 });
      await panel.waitFor({ state: "hidden" });
      await second.locator("summary").and(observer.locator(":focus")).waitFor();
      assert.equal(await roomEditor.inputValue(), roomDraft);
      assert.deepEqual(await roomEditor.evaluate(node => ({
        start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection,
      })), selection);

      await observer.setViewportSize({ width, height: 700 });
      for (let index = 0; index < 10; index++) {
        postAsOwner({ messageId: `pane-reading-note-${index}`, body: `Later release note ${index}.` });
      }
      await observer.getByText("Later release note 9.", { exact: true }).waitFor();
      const anchorReply = first.getByText(lateReply, { exact: true });
      const readingOffset = () => anchorReply.evaluate(node => {
        const row = node.closest("[data-message-id]");
        const scroller = node.closest("[data-room-timeline]");
        return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      });
      await anchorReply.evaluate(node => {
        const row = node.closest("[data-message-id]");
        const scroller = node.closest("[data-room-timeline]");
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 18;
      });
      await observer.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
      const originalOffset = await readingOffset();
      assert.ok(Math.abs(originalOffset - 18) <= 2);
      await secondSummary.press("Enter");
      await close.and(observer.locator(":focus")).waitFor();
      const openedOffset = await readingOffset();
      assert.ok(Math.abs(openedOffset - originalOffset) <= 2);
      await close.press("Escape");
      await secondSummary.and(observer.locator(":focus")).waitFor();
      const closedOffset = await readingOffset();
      assert.ok(Math.abs(closedOffset - originalOffset) <= 2);
      assert.deepEqual(errors, []);
      t.diagnostic(JSON.stringify({ width, earlierImmediatelyInViewport: true, questionWhileOpen: true,
        questionOnReturn: true, controlActivations: 2, appSwitches: 0, scopedAxeViolations: 0,
        readingOffsetOpenDelta: openedOffset - originalOffset, readingOffsetCloseDelta: closedOffset - originalOffset }));
      return;
    }
    for (const body of firstReplies) await first.getByText(body, { exact: true }).waitFor();
    assert.deepEqual(await first.locator(".room-shared-reply p").allTextContents(), firstReplies);
    assert.equal(await firstSummary.evaluate(node => node.parentElement.open), true);
    assert.equal(await secondSummary.evaluate(node => node.parentElement.open), false);
    await observer.screenshot({ path: `test-results/authenticated-shared-replies-expanded-${width}.png` });
    const earlierImmediatelyInViewport = await inTimelineViewport(first.getByText(firstReplies[0], { exact: true }));
    const questionWhileOpen = await inTimelineViewport(question);
    await observer.keyboard.press("Enter");
    await first.getByText(firstReplies[0], { exact: true }).waitFor({ state: "hidden" });
    const questionOnReturn = await inTimelineViewport(question);
    t.diagnostic(JSON.stringify({ width, earlierImmediatelyInViewport, questionWhileOpen, questionOnReturn }));
    await observer.keyboard.press("Enter");

    const lateReply = "Parser fixture update 6.";
    await agentReply(target, lateReply);
    await first.getByText(lateReply, { exact: true }).waitFor();
    assert.equal(await firstSummary.innerText(), "5 earlier replies");
    assert.equal(await firstSummary.evaluate(node => node.parentElement.open), true);
    assert.deepEqual(await first.locator(".room-shared-reply p").allTextContents(), [...firstReplies, lateReply]);
    await firstSummary.and(observer.locator(":focus")).waitFor();
    await observer.keyboard.press("Enter");
    await first.getByText(firstReplies.at(-1), { exact: true }).waitFor({ state: "hidden" });
    await first.getByText(lateReply, { exact: true }).waitFor();

    await secondSummary.press("Enter");
    assert.equal(await secondSummary.evaluate(node => node.parentElement.open), true);
    assert.equal(await firstSummary.evaluate(node => node.parentElement.open), false);
    assert.deepEqual(await second.locator(".room-shared-reply p").allTextContents(), secondReplies);
    await secondSummary.press("Enter");
    assert.equal(await secondSummary.evaluate(node => node.parentElement.open), false);
    assert.equal(await roomEditor.inputValue(), roomDraft);
    assert.deepEqual(await roomEditor.evaluate(node => ({
      start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection,
    })), selection);

    const nextRun = ["Parser fixture update 7.", "Parser fixture update 8.", "Parser fixture update 9."];
    const shortRun = ["Parser fixture update 10.", "Parser fixture update 11."];
    postAsOwner({ messageId: randomUUID(), body: humanReply, replyToId: askId });
    for (const body of nextRun) await agentReply(target, body);
    await agentReply(bystander, bystanderReply);
    for (const body of shortRun) await agentReply(target, body);
    await first.getByText(shortRun.at(-1), { exact: true }).waitFor();
    assert.deepEqual(await firstSummary.allTextContents(), ["5 earlier replies", "2 earlier replies"]);
    assert.deepEqual(await first.locator(".room-shared-reply p").allTextContents(),
      [...firstReplies, lateReply, humanReply, ...nextRun, bystanderReply, ...shortRun]);
    assert.deepEqual(await first.locator(".room-shared-reply p:visible").allTextContents(),
      [lateReply, humanReply, nextRun.at(-1), bystanderReply, ...shortRun]);
    assert.deepEqual(errors, []);
  });
}

for (const width of [320, 1280]) {
  test(`ordinary public posts accept literal threaded replies at ${width}px`, { timeout: 30000 }, async t => {
    const { commands, signIn, postAsOwner } = await sharedReplyFixture(t, width);
    const rootId = "ordinary-design-note";
    const body = "This is a quoted agent name: <@parser-agent>.";
    postAsOwner({ messageId: rootId, body: "Design note for the whole room." });
    const page = await signIn("guest");
    const thread = page.locator(`[data-message-id="${rootId}"]`);
    const reply = thread.getByRole("button", { name: "Reply", exact: true });
    const draft = page.getByRole("textbox", { name: /Message (?:the )?room/i });
    await draft.fill(roomDraft);
    await reply.focus();
    await reply.press("Enter");
    const composer = page.getByRole("region", { name: "Reply in #general" });
    const editor = composer.getByRole("textbox");
    await editor.fill(body);
    await editor.press("Escape");
    assert.ok(await reply.evaluate(button => button === globalThis.document.activeElement));
    assert.equal(await draft.inputValue(), roomDraft);
    await reply.press("Enter");
    assert.equal(await editor.inputValue(), body);
    assert.equal(await composer.getByRole("combobox").count(), 0);
    await page.screenshot({ path: `test-results/ordinary-room-reply-editor-${width}.png` });
    const [sent] = await Promise.all([
      page.waitForResponse(response => response.url() === commands && response.request().postDataJSON()?.data?.body === body),
      composer.getByRole("button", { name: "Send reply in #general" }).click(),
    ]);
    const receipt = await sent.json();
    assert.ok(sent.ok(), JSON.stringify(receipt));
    assert.equal(receipt.event.data.replyToId, rootId);
    assert.equal(receipt.event.data.mentionPolicy, "literal");
    assert.deepEqual(receipt.wakeDelivery ?? [], []);
    await thread.getByText(body, { exact: true }).waitFor();
    assert.equal(await page.getByText(body, { exact: true }).count(), 1);
    assert.equal(await draft.inputValue(), roomDraft);
    await page.screenshot({ path: `test-results/ordinary-room-reply-posted-${width}.png` });
  });

  test(`a different human asks a chosen agent in an ordinary public thread at ${width}px`, { timeout: 45000 }, async t => {
    const { commands, keys, origin, signIn, postAsOwner, agentReply } = await sharedReplyFixture(t, width);
    const rootId = "ordinary-layout-question";
    const rootText = "Which parser branch handles empty imports?";
    const ask = "Check the default for an empty import.";
    const answer = "The empty-import branch returns an empty list.";
    const targetLabel = width === 320 ? `Parser agent (${target})` : "Parser agent";
    postAsOwner({ messageId: rootId, body: rootText, mentionPolicy: "literal" });
    const [guest, owner] = await Promise.all([signIn("guest"), signIn("owner")]);
    const root = page => page.locator(`[data-message-id="${rootId}"]`);
    const reply = root(guest).getByRole("button", { name: "Reply", exact: true });
    const roomEditor = guest.getByRole("textbox", { name: /Message (?:the )?room/i });
    await roomEditor.fill(roomDraft);
    await reply.press("Enter");
    const composer = guest.getByRole("region", { name: "Reply in #general" });
    const editor = composer.getByRole("textbox", { name: "Message reply in room" });
    await editor.pressSequentially("@parser");
    const picker = composer.getByRole("listbox");
    if (width === 320) assert.equal(await picker.getByRole("option").count(), 2);
    await picker.getByRole("option", { name: targetLabel, exact: true }).click();
    await guest.keyboard.insertText(ask);
    const send = composer.getByRole("button", { name: `Ask ${targetLabel} in thread`, exact: true });
    await send.waitFor();
    await editor.press("Escape");
    assert.equal(await roomEditor.inputValue(), roomDraft);
    await reply.press("Enter");
    await expect(editor).toHaveAccessibleDescription(`Replying to Room owner Asking ${targetLabel} in #general.`);
    await guest.screenshot({ path: `test-results/ordinary-thread-ask-${width}.png` });

    // Lose the first receipt on the narrow client, reload, and retry the same
    // command. The server already wrote the public ask and woke its exact seat.
    const isAsk = request => request.url() === commands && request.postDataJSON()?.data?.body === ask;
    const writes = [];
    await guest.route(commands, async route => {
      if (!isAsk(route.request())) return route.continue();
      const response = await route.fetch();
      writes.push({ raw: route.request().postData(), receipt: await response.json() });
      if (width === 320 && writes.length === 1) return route.abort("failed");
      return route.fulfill({ response });
    });
    await send.click();
    if (width === 320) {
      const retry = guest.getByRole("button", { name: "Retry original message" });
      await retry.waitFor();
      await guest.reload();
      await retry.click();
    }
    await root(guest).getByText(ask, { exact: true }).waitFor();
    await expect(roomEditor).toBeVisible();
    const receipt = writes[0].receipt;
    const askId = receipt.event.data.messageId;
    assert.equal(receipt.event.actorId, "guest");
    assert.equal(receipt.event.data.sharedAgentId, target);
    assert.equal(receipt.event.data.replyToId, rootId);
    assert.deepEqual(receipt.wakeDelivery.map(wake => wake.memberId), [target]);
    if (width === 320) {
      assert.equal(writes.length, 2);
      assert.equal(writes[1].raw, writes[0].raw);
      assert.equal(writes[1].receipt.duplicate, true);
    }
    const inbox = memberId => new RoomAgentClient({ origin, roomId, memberId, token: keys[memberId] }).agentInbox();
    const addressed = (await inbox(target)).directMentions.find(item => item.messageId === askId);
    assert.equal(addressed?.body, ask);
    assert.equal((await inbox(bystander)).directMentions.some(item => item.messageId === askId), false);
    const acknowledged = root(guest).getByText("Acknowledged", { exact: true });
    assert.equal(await acknowledged.count(), 0);
    const ack = await fetch(`${origin}/api/rooms/${roomId}/mentions/${receipt.event.id}/ack`, {
      method: "POST", headers: { Authorization: `Bearer ${keys[target]}` },
    });
    assert.equal(ack.status, 200);
    await acknowledged.waitFor();
    await agentReply(target, answer, undefined, addressed.replyToId);
    for (const page of [guest, owner]) {
      await root(page).getByText(answer, { exact: true }).waitFor();
      await root(page).getByText(`Reply from ${targetLabel}`, { exact: true }).waitFor();
      assert.equal(await page.getByText(ask, { exact: true }).count(), 1);
    }
    await guest.screenshot({ path: `test-results/ordinary-thread-answer-${width}.png` });
    assert.equal(await roomEditor.inputValue(), roomDraft);
    await reply.press("Enter");
    assert.equal(await editor.inputValue(), "");

  });

  test(`a human replies to a shared ask and keeps the room draft at ${width}px`, { timeout: 45000 }, async t => {
    const targetLabel = width === 320 ? `Parser agent (${target})` : "Parser agent";
    const { store, keys, commands, origin, errors, signIn, agentReply } = await sharedReplyFixture(t, width);
    const owner = await signIn("owner");
    const observer = await signIn("guest");
    const timeline = page => page.getByRole("list", { name: "Room messages", exact: true });
    const root = page => timeline(page).getByRole("listitem").filter({ has: page.getByText(askBody, { exact: true }) });
    await root(owner).getByText(`Asked ${targetLabel}`, { exact: true }).waitFor();
    await root(observer).getByText(`Asked ${targetLabel}`, { exact: true }).waitFor();
    const reply = root(observer).getByRole("button", { name: /^Reply(?: to .*)?$/i });
    const roomEditor = observer.getByRole("textbox", { name: /Message (?:the )?room/i });
    const composer = observer.getByRole("region", { name: "Reply in #general", exact: true });
    const editor = composer.getByRole("textbox", { name: "Message reply in room", exact: true });
    const focus = observer.locator(":focus");
    const postReply = composer.getByRole("button", { name: "Send reply in #general", exact: true });
    await roomEditor.fill(roomDraft);
    await roomEditor.evaluate((node, range) => node.setSelectionRange(range.start, range.end, range.direction), selection);
    async function verifyRoomReturn({ restoreFocus = true, checkSelection = true } = {}) {
      await editor.waitFor({ state: "hidden" });
      if (restoreFocus) await reply.and(focus).waitFor();
      assert.equal(await roomEditor.inputValue(), roomDraft);
      if (checkSelection) assert.deepEqual(await roomEditor.evaluate(node => ({
        start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection,
      })), selection);
    }

    await reply.press("Enter");
    await editor.and(focus).waitFor();
    await composer.getByText(askBody, { exact: true }).waitFor();
    await composer.getByText("Replying to Room owner", { exact: true }).waitFor();
    assert.equal(await roomEditor.count(), 0);
    await postReply.locator("svg").waitFor();
    assert.equal(await postReply.innerText(), "");
    await editor.press("Escape");
    await verifyRoomReturn();
    await reply.press("Enter");
    await editor.and(focus).waitFor();
    await composer.getByRole("button", { name: "Cancel", exact: true }).click();
    await verifyRoomReturn();

    await reply.press("Enter");
    await editor.and(focus).waitFor();
    await editor.fill(humanReply);
    await observer.screenshot({ path: `test-results/authenticated-shared-reply-editor-${width}.png` });
    const isReply = request => request.url() === commands && request.method() === "POST" &&
      request.postDataJSON()?.data?.body === humanReply;
    const observed = [];
    if (width === 320) {
      await observer.route(commands, async route => {
        if (!isReply(route.request())) return route.continue();
        const response = await route.fetch();
        observed.push({ raw: route.request().postData(), result: await response.json() });
        assert.ok(response.ok());
        if (observed.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
    }
    const writing = width === 1280 ? observer.waitForResponse(response => isReply(response.request())) : null;
    await postReply.click();
    let sent;
    if (writing) {
      sent = await writing;
    } else {
      const pending = observer.getByRole("region", { name: "Unconfirmed room message", exact: true });
      const retry = pending.getByRole("button", { name: "Retry original message", exact: true });
      async function verifyPending() {
        await retry.waitFor();
        await pending.getByText("Your room reply may have been posted.", { exact: true }).waitFor();
        await pending.getByText(humanReply, { exact: true }).waitFor();
        assert.equal(await pending.getByText(roomDraft, { exact: true }).count(), 0);
      }
      await verifyPending();
      assert.equal(observed[0].result.duplicate, false);
      await observer.reload();
      await verifyPending();
      const repeated = observer.waitForResponse(response => isReply(response.request()));
      await retry.click();
      sent = await repeated;
      const result = await sent.json();
      assert.equal(result.duplicate, true);
      assert.deepEqual(result.event, observed[0].result.event);
      assert.deepEqual(observed.map(entry => entry.raw), [observed[0].raw, observed[0].raw]);
      await observer.unroute(commands);
    }
    const command = sent.request().postDataJSON();
    assert.ok(sent.ok());
    assert.equal(sent.request().headers()["x-project-room-auth"], "account");
    assert.equal(command.type, "message.posted");
    assert.deepEqual(command.data, { messageId: command.data.messageId, body: humanReply, channelId: "general", replyToId: askId, mentionPolicy: "literal" });
    const { event: recorded } = await sent.json();
    assert.equal(recorded.actorId, "guest");
    await verifyRoomReturn({ restoreFocus: false, checkSelection: width === 1280 });
    for (const page of [owner, observer]) {
      await root(page).getByText(humanReply, { exact: true }).waitFor();
      assert.equal(await timeline(page).getByText(humanReply, { exact: true }).count(), 1);
      assert.equal(await timeline(page).getByText(roomDraft, { exact: true }).count(), 0);
      assert.equal(await root(page).getByText(/^Reply from /).count(), 0);
    }

    await agentReply(bystander, bystanderReply);
    const hiddenId = await agentReply(target, privateReply, "owner");
    const responseId = await agentReply(target, selectedReply);
    for (const page of [owner, observer]) {
      await root(page).getByText(selectedReply, { exact: true }).waitFor();
      await root(page).getByText(bystanderReply, { exact: true }).waitFor();
      await root(page).getByText(humanReply, { exact: true }).waitFor();
      assert.equal(await root(page).locator("details > summary").count(), 0);
      await root(page).getByText(`Reply from ${targetLabel}`, { exact: true }).waitFor();
      assert.equal(await root(page).getByText(/^Reply from /).count(), 1);
      assert.equal(await timeline(page).getByText(privateReply, { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    }
    const observedSession = await (await observer.request.get(`${origin}/api/account-session`)).json();
    assert.equal(observedSession.authenticated, true);
    const headers = { "X-Project-Room-Auth": "account", "X-Session-Binding": observedSession.sessionBinding };
    const exact = id => observer.request.get(`${origin}/api/rooms/${roomId}/conversation?messageId=${id}`, { headers });
    assert.equal((await exact(hiddenId)).status(), 404);
    for (const [id, authorId] of [[recorded.data.messageId, "guest"], [responseId, target]]) {
      const response = await exact(id);
      assert.equal(response.status(), 200);
      const [message] = (await response.json()).messages;
      assert.equal(message.authorId, authorId);
      assert.equal(message.replyToId, askId);
      assert.equal(message.toMemberId ?? null, null);
    }

    const ownerDraft = "This is a different room draft that I have not posted.";
    const ownerEditor = owner.getByRole("textbox", { name: /Message (?:the )?room/i });
    assert.equal(await root(owner).getByRole("button", { name: "Reply", exact: true }).count(), 1);
    await ownerEditor.fill(ownerDraft);
    await root(owner).getByRole("button", { name: "Reply", exact: true }).press("Enter");
    const recipientControl = owner.getByRole("combobox", { name: "Reply recipient in #general" });
    assert.equal(await recipientControl.inputValue(), target);
    await recipientControl.selectOption("");
    const roomOnly = owner.getByRole("textbox", { name: "Message reply in room" });
    await roomOnly.fill("A public note draft");
    await recipientControl.selectOption(target);
    const sendFollowUp = owner.getByRole("button", { name: `Send to ${targetLabel} in #general`, exact: true });
    const followUpEditor = owner.locator("form").filter({ has: sendFollowUp }).getByRole("textbox");
    await followUpEditor.and(owner.locator(":focus")).waitFor();
    assert.equal(await followUpEditor.evaluate(input =>
      input.ownerDocument.getElementById(input.getAttribute("aria-describedby"))?.textContent),
    `Asking ${targetLabel} in #general`);
    await followUpEditor.fill(followUp);
    assert.equal(await recipientControl.locator("option:checked").textContent(), `${targetLabel} · #general`);
    await sendFollowUp.locator("svg").waitFor();
    assert.equal(await sendFollowUp.innerText(), "");
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    const isFollowUp = request => request.url() === commands && request.method() === "POST" &&
      request.postDataJSON()?.data?.body === followUp;
    const followUpWrites = [];
    if (width === 320) {
      await owner.route(commands, async route => {
        if (!isFollowUp(route.request())) return route.continue();
        const response = await route.fetch();
        followUpWrites.push({ raw: route.request().postData(), receipt: await response.json() });
        assert.ok(response.ok());
        if (followUpWrites.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
    }
    await owner.screenshot({ path: `test-results/authenticated-shared-follow-up-editor-${width}.png` });
    const ordinaryReceipt = width === 1280 ? owner.waitForResponse(response => isFollowUp(response.request())) : null;
    await sendFollowUp.click();
    let followUpResponse;
    if (ordinaryReceipt) {
      followUpResponse = await ordinaryReceipt;
    } else {
      const pending = owner.getByRole("region", { name: "Unconfirmed room message", exact: true });
      const retry = pending.getByRole("button", { name: "Retry original message", exact: true });
      await pending.getByText(followUp, { exact: true }).waitFor();
      await owner.reload();
      await pending.getByText(followUp, { exact: true }).waitFor();
      assert.equal(await pending.getByText(ownerDraft, { exact: true }).count(), 0);
      const replayed = owner.waitForResponse(response => isFollowUp(response.request()));
      await retry.click();
      followUpResponse = await replayed;
      assert.deepEqual(followUpWrites.map(entry => entry.raw), [followUpWrites[0].raw, followUpWrites[0].raw]);
      assert.equal(followUpWrites[1].receipt.duplicate, true);
      assert.deepEqual(followUpWrites[1].receipt.event, followUpWrites[0].receipt.event);
      await owner.unroute(commands);
    }
    assert.ok(followUpResponse.ok());
    assert.equal(followUpResponse.request().headers()["x-project-room-auth"], "account");
    const { type: followUpType, data: followUpData } = followUpResponse.request().postDataJSON();
    assert.equal(followUpType, "message.posted");
    assert.deepEqual(followUpData, { messageId: followUpData.messageId, body: followUp, channelId: "general",
      replyToId: askId, sharedAgentId: target });
    const followUpId = followUpData.messageId;
    const storedFollowUp = width === 320 ? followUpWrites[0].receipt : await followUpResponse.json();
    assert.equal(storedFollowUp.duplicate, false);
    assert.equal(storedFollowUp.event.actorId, "owner");
    assert.deepEqual(storedFollowUp.event.data, { ...followUpData, sharedAgentPolicyVersion: 1 });
    assert.deepEqual(storedFollowUp.wakeDelivery.map(item => item.memberId), [target]);
    for (const page of [owner, observer]) {
      await root(page).getByText(followUp, { exact: true }).waitFor();
      assert.equal(await timeline(page).getByText(followUp, { exact: true }).count(), 1);
    }
    assert.equal(await ownerEditor.inputValue(), ownerDraft);
    const followUpRead = await exact(followUpId);
    assert.equal(followUpRead.status(), 200);
    const [publicFollowUp] = (await followUpRead.json()).messages;
    assert.equal(publicFollowUp.authorId, "owner");
    assert.equal(publicFollowUp.replyToId, askId);
    assert.equal(publicFollowUp.channelId, "general");
    assert.equal(publicFollowUp.sharedAgentId, target);
    assert.equal(publicFollowUp.toMemberId ?? null, null);

    const inboxFor = async memberId => new RoomAgentClient({ origin, roomId, memberId, token: keys[memberId] }).agentInbox();
    const addressed = (await inboxFor(target)).directMentions.filter(item => item.messageId === followUpId);
    assert.equal(addressed.length, 1);
    assert.equal(addressed[0].body, followUp);
    assert.equal(addressed[0].replyToId, followUpId);
    assert.equal(addressed[0].private ?? false, false);
    assert.equal((await inboxFor(bystander)).directMentions.some(item => item.messageId === followUpId), false);
    const followUpAnswerId = await agentReply(target, followUpReply, undefined, followUpId);
    for (const page of [owner, observer]) {
      await root(page).getByText(followUpReply, { exact: true }).waitFor();
      assert.equal(await timeline(page).getByText(followUpReply, { exact: true }).count(), 1);
    }
    const [publicAnswer] = (await (await exact(followUpAnswerId)).json()).messages;
    assert.equal(publicAnswer.authorId, target);
    assert.equal(publicAnswer.replyToId, followUpId);
    assert.equal(publicAnswer.toMemberId ?? null, null);
    assert.deepEqual(store.replyRequests.list(keys.owner, roomId, { direction: "outgoing" }).requests, []);
    assert.deepEqual(store.replyRequests.list(keys.guest, roomId, { direction: "outgoing" }).requests, []);
    assert.deepEqual(errors, []);
  });
}
