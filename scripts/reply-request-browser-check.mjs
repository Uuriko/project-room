import { ensurePeopleOpen, openComposerOptions, openMemberProfile } from "./room-chrome.mjs";
// Synthetic human journeys against a disposable real service, not participant research.
import { revealRecord } from "./reveal-record.mjs";
import { join } from "node:path";
import { openRequestJournal, runRequestOnce } from "../client/request-runner.mjs";
import { hostReplyBody } from "../client/host-result.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "./acceptance-fixture.mjs";
import { createRoomServer } from "../server/http.mjs";
import { signInFixture } from "./auth-signin.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { RoomStore } from "../server/store.mjs";
import { event } from "../src/events.js";

async function setup(t, viewport = { width: 1280, height: 900 }, fixture = createAcceptanceFixture({ dmConsent: true })) {
  const errors = [];
  const server = createRoomServer({ store: fixture.store, streamInterval: 60 });
  let browser;
  t.after(async () => {
    await browser?.close(); server.closeStreams(); server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fixture.store.close(); rmSync(fixture.directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  browser = await chromium.launch({ headless: true, ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  async function login(who) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000); page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await signInFixture(page, fixture.keys[who]);
    await page.locator("#main").waitFor({ state: "visible" });
    return page;
  }
  const send = (who, type, data) => fixture.store.command(fixture.keys[who], "commons", { id: crypto.randomUUID(), type, data });
  const request = (id, toMemberId = "guest") => send("owner", "message.posted", { messageId: id, body: `Question ${id}?`, toMemberId, requestKind: "reply" });
  return { ...fixture, origin: `http://127.0.0.1:${server.address().port}`, login, errors, send, request, state: () => fixture.store.room("commons").state };
}
const record = revealRecord;
const input = page => page.locator("#message-input");
async function enterConversation(page) {
  const updates = page.locator("#updates-dialog");
  if (await updates.isVisible()) {
    assert.equal(await input(page).isVisible(), false);
    await updates.getByRole("button", { name: "Conversation", exact: true }).click();
    await updates.waitFor({ state: "hidden" });
  }
  await input(page).waitFor({ state: "visible" });
}

const idle = page => page.waitForFunction(() => !document.querySelector("#message-input").disabled);
const failed = page => page.waitForFunction(() => !document.querySelector("#message-input").disabled && document.querySelector("#composer-status").classList.contains("error"));
const saved = page => page.waitForFunction(() => !document.querySelector("#message-input").disabled && document.querySelector("#request-mode-bar").hidden);
async function mode(page, id, kind) {
  await (await record(page, id)).locator(`[data-message-action="request-${kind}"]`).click();
  await page.waitForFunction(() => !document.querySelector("#request-mode-bar").hidden && !document.querySelector("#message-input").disabled);
  assert.equal(await page.locator("#composer-status").textContent(), "");
}

for (const width of [1280, 390, 320]) test(`request journey at ${width}px: request, clarify and answer stay in chat without closing work`, { timeout: 60000 }, async t => {
  const f = await setup(t, { width, height: 900 }), owner = await f.login("owner"), guest = await f.login("guest");
  await enterConversation(owner);
  await enterConversation(guest);
  const before = structuredClone(f.state().workItems);
  await input(owner).fill("Keep my ordinary draft");
  await openComposerOptions(owner); await owner.locator("#request-reply").click();
  await input(owner).fill("Which agenda should we use?");
  await owner.locator("#message-to-select").selectOption("guest");
  await input(owner).press("Enter"); await saved(owner);
  assert.equal(await input(owner).inputValue(), "Keep my ordinary draft");
  const id = Object.keys(f.state().replyRequests)[0];
  assert.equal(f.state().replyRequests[id].recipientId, "guest");
  const clarify = (await record(guest, id)).getByRole("button", { name: "Clarify", exact: true });
  assert.equal(await clarify.getAttribute("title"), "Reply without closing this request");
  assert.equal(await (await record(owner, id)).getByRole("button", { name: "Reply", exact: true }).count(), 1);
  await clarify.focus(); await guest.keyboard.press("Enter");
  await input(guest).fill("Should it include the review?"); await input(guest).press("Enter");
  await guest.waitForFunction(() => !document.querySelector("#message-input").disabled && !document.querySelector("#message-input").value);
  assert.equal(f.state().replyRequests[id].status, "open");
  const clarification = f.state().messages.find(message => message.body === "Should it include the review?");
  assert.equal(await (await record(guest, clarification.id)).getByRole("button", { name: "Reply", exact: true }).count(), 1);
  await (await record(guest, id)).getByRole("button", { name: "Answer request", exact: true }).click();
  await guest.getByRole("button", { name: "Send answer", exact: true }).waitFor();
  await idle(guest);
  assert.equal(await guest.locator("#request-refresh").isVisible(), false, "unchanged context needs no refresh control");
  assert.equal(await guest.locator("#ask-room").isVisible(), false, "private request mode does not offer a public assistant action");
  if (width <= 390) {
    const geometry = await guest.evaluate(() => {
      const bar = document.querySelector('#request-mode-bar').getBoundingClientRect();
      const exit = document.querySelector('#request-exit').getBoundingClientRect();
      const assistant = document.querySelector('#room-assistant').getBoundingClientRect();
      return { barHeight: bar.height, exitHeight: exit.height, assistantHeight: assistant.height, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    assert.ok(geometry.barHeight < 100, JSON.stringify(geometry));
    assert.ok(geometry.exitHeight >= 44, "request exit keeps a touch-sized target");
    assert.ok(geometry.assistantHeight <= 48, JSON.stringify(geometry));
    assert.equal(geometry.overflow, false);
  }
  await input(guest).fill("Use the short agenda, including the review.");
  await guest.screenshot({ path: `test-results/request-answer-${width}.png`, fullPage: true });
  await input(guest).press("Shift+Enter");
  assert.match(await input(guest).inputValue(), /\n$/);
  await input(guest).press("Enter"); await saved(guest);
  // #4260 (7e6f5f96c) removed the separate assistant action; collaboration uses visible mentions and ordinary replies.
  assert.equal(await guest.locator("#ask-room").count(), 0, "no separate assistant action returns after the answer");
  assert.equal(f.state().replyRequests[id].status, "answered");
  assert.deepEqual(f.state().workItems, before);
  await (await record(owner, id)).locator(".request-state").filter({ hasText: "Answered" }).waitFor();
  assert.deepEqual(f.errors, []);
});

function namesakeFixture(original, alternative) {
  const directory = mkdtempSync(join(tmpdir(), "room-reply-namesake-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  try {
    // Replay older membership events without a name-policy stamp. Modern
    // enrollment disallows duplicates, but existing matching names still serve.
    const history = [...initialRoom(), ...[original, alternative].map(memberId => event({
      roomId: "commons", actorId: "owner", type: "member.added",
      data: { memberId, displayName: "Review agent", kind: "agent",
        permissions: ["accept_work", "complete_work"], accountableHumanId: "owner" }
    }))];
    store.initialize(history, { representation: "normalized-current-v1" });
    return { directory, store, keys: { owner: store.issueAccessKey("commons", "owner") } };
  } catch (error) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

test("a formal request to a removed namesake is refused without retargeting", { timeout: 60000 }, async t => {
  const original = "namesake-a", alternative = "namesake-b";
  const f = await setup(t, undefined, namesakeFixture(original, alternative));
  const member = memberId => f.store.roomAuthority("commons", { memberId }).members[memberId];
  const requests = () => f.store.replyRequests.list(f.keys.owner, "commons", { direction: "outgoing" }).requests;
  const matchingPosts = () => [...f.store.exportEvents(f.keys.owner, "commons")].filter(({ event }) =>
    event.type === "message.posted" && event.data.body === draft);

  const sender = await f.login("owner"), remover = await f.login("owner");
  await enterConversation(sender);
  await enterConversation(remover);
  await ensurePeopleOpen(remover);
  await openMemberProfile(remover, original);
  const remove = remover.locator(`[data-member-remove="${original}"]`);
  const recipient = sender.locator("#message-to-select");
  const originalOption = recipient.locator(`option[value="${original}"]`);
  const alternativeOption = recipient.locator(`option[value="${alternative}"]`);
  const draft = "Record which parser rule needs clarification.";
  await openComposerOptions(sender);
  await sender.locator("#request-reply").click();
  assert.match(await originalOption.textContent(), /Review agent.*namesake-a/);
  assert.match(await alternativeOption.textContent(), /Review agent.*namesake-b/);
  await recipient.selectOption(original);
  await input(sender).fill(draft);

  const commands = "**/api/rooms/commons/commands";
  const formal = request => request.method() === "POST"
    && new URL(request.url()).pathname === "/api/rooms/commons/commands"
    && request.postDataJSON()?.data?.requestKind === "reply";
  const deferred = Promise.withResolvers();
  await sender.route(commands, async route => {
    if (formal(route.request())) await deferred.promise;
    await route.continue();
  });

  const selected = sender.waitForRequest(formal);
  let stale;
  try {
    await input(sender).press("Enter");
    stale = await selected;
    assert.equal(stale.postDataJSON().data.toMemberId, original);
    await remove.click();
    assert.equal(await remove.textContent(), "Confirm remove");
    const removed = remover.waitForResponse(response => {
      const request = response.request();
      return request.method() === "POST" && request.postDataJSON()?.type === "member.access_changed"
        && request.postDataJSON().data.memberId === original;
    });
    await remove.click();
    assert.equal((await removed).status(), 201);
    assert.equal(member(original).active, false);
    assert.equal(member(alternative).active, true);
  } finally {
    deferred.resolve();
  }

  const rejected = await stale.response();
  assert.equal(rejected.status(), 422);
  const refusal = (await rejected.json()).error;
  assert.equal(refusal.code, "command_rejected");
  assert.match(refusal.message, /Member access revoked/);
  await failed(sender);
  await sender.waitForFunction(memberId => {
    const option = document.querySelector(`#message-to-select option[value="${memberId}"]`);
    return option?.disabled && /unavailable/i.test(option.textContent);
  }, original);
  assert.equal(await recipient.inputValue(), original, "keep the stale exact selection until the user chooses again");
  assert.equal(await input(sender).inputValue(), draft, "keep the refused draft");
  assert.equal(await input(sender).evaluate(editor => editor.readOnly), false, "a definitive refusal unlocks editing");
  assert.deepEqual(requests(), []);
  assert.deepEqual(matchingPosts(), []);

  await recipient.selectOption(alternative);
  const selectedAgain = sender.waitForRequest(formal);
  await input(sender).press("Enter");
  const accepted = await selectedAgain;
  assert.equal(accepted.postDataJSON().data.toMemberId, alternative);
  assert.notEqual(accepted.postDataJSON().id, stale.postDataJSON().id);
  assert.equal((await accepted.response()).status(), 201);
  await saved(sender);
  assert.deepEqual(requests().map(request => request.recipientId), [alternative]);
  assert.deepEqual(matchingPosts().map(({ event }) => event.data.toMemberId), [alternative]);
  assert.deepEqual(f.errors, []);
});

test("stale answer keeps text, and declining and closing a request are distinct at 320px", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 320, height: 700 });
  f.request("first"); f.request("second"); f.request("third", "producer");
  const open = f.state().replyRequests.third;
  f.store.requestRuns.apply(f.keys.producer, "commons", {
    requestMessageId: open.id, attemptId: "third-host-attempt", action: "claim",
    expectedRequestRevision: open.revision, contextEventId: open.contextEventId,
  });
  const guest = await f.login("guest"), owner = await f.login("owner");
  await mode(guest, "first", "answered"); await input(guest).fill("A considered answer");
  f.send("owner", "message.posted", { messageId: "new-context", body: "Also consider the new deadline.", replyToId: "first" });
  await guest.waitForFunction(() => document.querySelector("#request-mode-label").textContent.includes("Context changed"));
  await input(guest).press("Enter"); await failed(guest);
  assert.equal(await input(guest).inputValue(), "A considered answer");
  assert.equal(await input(guest).evaluate(el => el.readOnly), false);
  await guest.locator("#request-refresh").click(); await idle(guest);
  assert.equal(await input(guest).inputValue(), "A considered answer");
  await input(guest).press("Enter"); await saved(guest);
  assert.equal(f.state().replyRequests.first.status, "answered");
  await guest.locator("#thread-back").click();
  await mode(guest, "second", "declined"); await input(guest).fill("I do not have the relevant context.");
  await guest.screenshot({ path: "test-results/request-decline-mobile.png", fullPage: true });
  assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await guest.locator('#message-form button[type="submit"]').click(); await saved(guest);
  assert.equal(f.state().replyRequests.second.status, "declined");
  const original = await record(owner, open.id);
  const draft = "Keep my ordinary draft for this agent.";
  const reason = "No longer needed.";
  await input(owner).fill(draft);
  await original.locator("[data-request-run]").filter({ hasText: /^Host picked up request$/ }).waitFor();
  await original.getByRole("button", { name: "Close request", exact: true }).waitFor();
  await mode(owner, open.id, "cancelled");
  await owner.getByText("This closes the reply request. The agent may still be working.", { exact: true }).waitFor();
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await input(owner).fill(reason);
  const close = owner.waitForRequest(request => request.method() === "POST"
    && new URL(request.url()).pathname === "/api/rooms/commons/commands"
    && request.postDataJSON()?.type === "reply_request.cancelled");
  await owner.locator("#message-form").getByRole("button", { name: "Close request", exact: true }).click();
  assert.deepEqual((await close).postDataJSON().data, {
    requestMessageId: open.id, expectedRequestRevision: open.revision, reason,
  });
  await saved(owner);
  const closed = f.state().replyRequests[open.id];
  assert.equal(closed.status, "cancelled");
  assert.equal(closed.reason, reason);
  assert.equal(f.state().messages.some(message => message.body === reason), false);
  assert.equal(f.store.requestRuns.list(f.keys.owner, "commons").runs[open.id].state, "working",
    "closing the request does not change its host reservation");
  await (await record(owner, open.id)).locator("[data-request-run]").filter({ hasText: /^Request closed$/ }).waitFor();
  await owner.locator("#thread-back").click();
  assert.equal(await input(owner).inputValue(), draft);
  assert.deepEqual(f.errors, []);
});

test("closing without a note needs a visible confirmation and retries the same close", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 320, height: 700 });
  f.request("empty-close", "producer");
  const owner = await f.login("owner");
  await mode(owner, "empty-close", "cancelled");
  const form = owner.locator("#message-form");
  const confirm = form.getByRole("button", { name: "Close request", exact: true });
  assert.equal(await confirm.textContent(), "Close request");
  assert.equal(await owner.locator("#composer-toolbar").isVisible(), false);
  assert.equal(await owner.locator("#audience-note").isVisible(), false);
  assert.equal(await owner.locator("#composer-options").isVisible(), false);
  assert.equal(await owner.locator("#composer-attach").isVisible(), false);
  assert.equal(await input(owner).inputValue(), "");
  await input(owner).press("Enter");
  assert.equal(f.state().replyRequests["empty-close"].status, "open", "Enter in the empty note does not confirm");
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await owner.screenshot({ path: "test-results/request-close-320.png", fullPage: true });
  const attempts = [];
  await owner.route("**/api/rooms/commons/commands", async route => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) {
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await confirm.click();
  await failed(owner);
  assert.equal(f.state().replyRequests["empty-close"].reason, "Closed from chat.");
  await form.getByRole("button", { name: "Retry original", exact: true }).click();
  await saved(owner);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(f.errors, []);
});

test("lost committed answer remains exact and read-only across reload, then retries once", { timeout: 60000 }, async t => {
  const f = await setup(t); f.request("retry");
  const page = await f.login("guest");
  await mode(page, "retry", "answered"); await input(page).fill("One answer only.");
  const commands = []; let lose = true;
  await page.route("**/api/rooms/commons/commands", async route => {
    commands.push(route.request().postDataJSON());
    if (lose) { lose = false; await route.fetch(); await route.abort("failed"); }
    else await route.continue();
  });
  await input(page).press("Enter"); await failed(page);
  assert.equal(await input(page).evaluate(el => el.readOnly), true);
  assert.equal(await page.locator("#request-refresh").isVisible(), false);
  page.once("dialog", dialog => dialog.accept()); await page.reload();
  await page.locator("#main").waitFor({ state: "visible" }); await idle(page);
  assert.equal(await input(page).inputValue(), "One answer only.");
  assert.equal(await input(page).evaluate(el => el.readOnly), true);
  await page.getByRole("button", { name: "Retry original", exact: true }).click(); await saved(page);
  assert.equal(commands.length, 2); assert.deepEqual(commands[0], commands[1]);
  assert.equal(f.state().messages.filter(message => message.body === "One answer only.").length, 1);
  assert.deepEqual(f.errors, []);
});

test("unconfirmed receipt locks the exact request; ordinary drafts remain separate", { timeout: 60000 }, async t => {
  const f = await setup(t), page = await f.login("owner");
  await enterConversation(page);
  await input(page).fill("Ordinary draft"); await openComposerOptions(page); await page.locator("#request-reply").click();
  await input(page).fill("An explicit question"); await page.locator("#message-to-select").selectOption("guest");
  let alter = true; const commands = [];
  await page.route("**/api/rooms/commons/commands", async route => {
    commands.push(route.request().postDataJSON());
    if (alter) {
      alter = false; const response = await route.fetch(), receipt = await response.json();
      receipt.event.data.body = "A different answer";
      await route.fulfill({ response, json: receipt });
    } else await route.continue();
  });
  await input(page).press("Enter"); await failed(page);
  assert.match(await page.locator("#composer-status").textContent(), /Save not confirmed/);
  assert.equal(await input(page).evaluate(el => el.readOnly), true);
  await page.locator("#request-exit").click(); assert.equal(await input(page).inputValue(), "Ordinary draft");
  await openComposerOptions(page); await page.locator("#request-reply").click();
  assert.equal(await input(page).inputValue(), "An explicit question");
  await page.getByRole("button", { name: "Retry original", exact: true }).click(); await saved(page);
  assert.deepEqual(commands[0], commands[1]);
  assert.equal(Object.keys(f.state().replyRequests).length, 1);
  assert.equal(await input(page).inputValue(), "Ordinary draft"); assert.deepEqual(f.errors, []);
});


test("original conversation distinguishes host pickup from results and recovery", { timeout: 60000 }, async t => {
  const f = await setup(t);
  const claim = requestMessageId => {
    f.request(requestMessageId, "producer");
    const request = f.state().replyRequests[requestMessageId];
    return { requestMessageId, attemptId: `${requestMessageId}-attempt`, action: "claim",
      expectedRequestRevision: request.revision, contextEventId: request.contextEventId };
  };
  const fresh = claim("host-visible"), stale = claim("host-stale"), ready = claim("host-ready");
  const report = (input, action = input.action) => f.store.requestRuns.apply(f.keys.producer, "commons", { ...input, action });
  const now = f.store.now;
  try {
    f.store.now = () => now() - 120001;
    report(stale);
  } finally {
    f.store.now = now;
  }
  report(fresh);
  report(ready);
  report(ready, "result_ready");

  const owner = await f.login("owner");
  const status = async (id, expected) => {
    const row = await record(owner, id);
    await owner.waitForFunction(({ id, expected }) => document.querySelector(`[data-request-run="${id}"]`)?.textContent === expected,
      { id, expected }, { timeout: 15000 });
    return row;
  };
  const row = await status(fresh.requestMessageId, "Host picked up request");
  await status(stale.requestMessageId, "Host stopped reporting · outcome unknown");
  await status(ready.requestMessageId, "Result saved · delivery pending");
  assert.equal(f.state().replyRequests[fresh.requestMessageId].revision, fresh.expectedRequestRevision);
  report(fresh, "needs_attention");
  // The operational poll does not require a new room event or a page reload.
  await status(fresh.requestMessageId, "Host needs attention");
  await row.getByRole("button", { name: "Close request", exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

test("one-click Stop targets the running request and preserves the draft at 320px", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 320, height: 700 });
  const requestMessageId = "stoppable-request";
  f.request(requestMessageId, "producer");
  const request = f.state().replyRequests[requestMessageId];
  const basis = {
    requestMessageId, attemptId: "stoppable-native-turn",
    expectedRequestRevision: request.revision, contextEventId: request.contextEventId,
  };
  const report = action => f.store.requestRuns.apply(f.keys.producer, "commons", { ...basis, action });
  report("claim");
  report("activity");
  report("interruptible");
  const control = f.store.requestRuns.list(f.keys.owner, "commons").runs[requestMessageId].control;
  assert.equal(control.state, "available");

  const owner = await f.login("owner");
  await enterConversation(owner);
  const row = await record(owner, requestMessageId);
  const draft = "Keep this separate conversation draft.";
  await input(owner).fill(draft);
  const runStatus = row.locator("[data-request-run]");
  const stop = row.getByRole("button", { name: "Stop agent", exact: true });
  await stop.waitFor();
  const activity = row.locator("[data-request-activity]");
  const recipient = f.state().members.producer.displayName;
  assert.equal(await activity.locator("[data-request-agent]").textContent(), recipient);
  assert.equal(await activity.getByRole("button", { name: "Close request", exact: true }).count(), 0);
  assert.equal(await stop.getAttribute("aria-describedby"), await activity.locator("[data-request-agent]").getAttribute("id"));
  assert.ok((await stop.boundingBox()).height >= 44);
  assert.equal(await stop.evaluate(node => getComputedStyle(node).opacity), "1");
  await row.getByRole("button", { name: "Close request", exact: true }).waitFor();
  await owner.screenshot({ path: "test-results/request-stop-320.png", fullPage: true });
  const gate = Promise.withResolvers();
  await owner.route("**/api/rooms/commons/request-runs", async route => {
    if (route.request().method() === "POST") await gate.promise;
    await route.continue();
  });
  const posted = owner.waitForRequest(request => request.method() === "POST" &&
    new URL(request.url()).pathname === "/api/rooms/commons/request-runs");
  let command;
  try {
    await stop.press("Enter");
    command = await posted;
    assert.deepEqual(command.postDataJSON(), {
      action: "stop", requestMessageId, controlId: control.id,
      expectedRequestRevision: request.revision, contextEventId: request.contextEventId,
    });
    assert.equal(await stop.getAttribute("aria-disabled"), "true");
    assert.equal(await stop.evaluate(node => document.activeElement === node), true);
    assert.equal(await input(owner).inputValue(), draft);
    assert.doesNotMatch(await runStatus.textContent(), /requested|interrupted/i);
  } finally {
    gate.resolve();
  }
  assert.equal((await command.response()).status(), 200);
  await runStatus.filter({ hasText: /^Stop requested$/ }).waitFor();
  assert.equal(await runStatus.evaluate(node => document.activeElement === node), true);
  await owner.keyboard.press("Tab");
  assert.equal(await row.getByRole("button", { name: "Close request", exact: true })
    .evaluate(node => document.activeElement === node), true);
  assert.equal(await input(owner).inputValue(), draft);
  assert.equal(f.state().replyRequests[requestMessageId].status, "open");

  await input(owner).focus();
  report("interrupted");
  await runStatus.filter({ hasText: /^Agent turn interrupted$/ }).waitFor({ timeout: 15000 });
  assert.equal(await input(owner).evaluate(node => document.activeElement === node), true);
  assert.equal(await input(owner).inputValue(), draft);
  assert.ok(await row.getByRole("button", { name: "Close request", exact: true }).isVisible());
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(f.errors, []);
});

test("a delayed Stop rejection stays with its original request context", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 320, height: 700 });
  const requestMessageId = "revised-stop-request";
  f.request(requestMessageId, "producer");
  const request = f.state().replyRequests[requestMessageId];
  for (const action of ["claim", "interruptible"]) f.store.requestRuns.apply(f.keys.producer, "commons", {
    requestMessageId, action, attemptId: "before-clarification", expectedRequestRevision: request.revision,
    contextEventId: request.contextEventId,
  });
  const owner = await f.login("owner");
  await enterConversation(owner);
  const row = await record(owner, requestMessageId);
  const draft = "Keep the work I typed here.";
  await input(owner).fill(draft);
  const gate = Promise.withResolvers(), received = Promise.withResolvers();
  await owner.route("**/api/rooms/commons/request-runs", async route => {
    if (route.request().method() === "POST") {
      received.resolve();
      await gate.promise;
    }
    await route.continue();
  });
  const response = owner.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/request-runs"));
  const stop = row.getByRole("button", { name: "Stop agent", exact: true });
  try {
    await stop.press("Enter");
    await received.promise;
    f.send("owner", "message.posted", { messageId: "stop-clarification", toMemberId: "producer",
      replyToId: requestMessageId, body: "Please use the revised scope." });
    await stop.waitFor({ state: "detached" });
    assert.equal(await row.locator("[data-request-run]").evaluate(node => document.activeElement === node), true);
    await input(owner).focus();
  } finally {
    gate.resolve();
  }
  assert.equal((await response).status(), 409);
  // Wait for the client's follow-up read after handling the delayed rejection.
  await owner.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/request-runs"));
  assert.doesNotMatch(await owner.locator("#status").textContent(), /Stop could not be confirmed/);
  assert.notEqual(await owner.locator("#connection-status").getAttribute("data-interrupted"), "true");
  assert.equal(await input(owner).inputValue(), draft);
  assert.equal(await input(owner).evaluate(node => document.activeElement === node), true);
  assert.deepEqual(f.errors, []);
});

test("normalized conversation polls the selected request and distinguishes pickup from activity", { timeout: 60000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "room-selected-run-browser-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const requestMessageId = "selected-run-request";
  const opening = event({
    roomId: "commons", actorId: "owner", type: "message.posted",
    data: { messageId: requestMessageId, body: "Check the quantity importer.", toMemberId: "worker", requestKind: "reply", requestPolicyVersion: 1 },
  });
  const worker = event({
    roomId: "commons", actorId: "owner", type: "member.added",
    data: { memberId: "worker", displayName: "Run Worker", kind: "agent", permissions: [] },
  });
  const history = [...initialRoom(), worker];
  for (let index = 0; index < 32; index++) {
    const id = "closed-run-request-" + index;
    history.push(event({
      roomId: "commons", actorId: "owner", type: "message.posted",
      data: { messageId: id, body: "An earlier request.", toMemberId: "worker", requestKind: "reply", requestPolicyVersion: 1 },
    }), event({
      roomId: "commons", actorId: "owner", type: "reply_request.cancelled",
      data: { requestMessageId: id, expectedRequestRevision: 0, reason: "No longer needed." },
    }));
  }
  store.initialize([...history, opening], { representation: "normalized-current-v1" });
  const keys = { owner: store.issueAccessKey("commons", "owner"), worker: store.issueAccessKey("commons", "worker") };
  store.room = () => { throw new Error("Whole-room hydration is unavailable in this browser test"); };
  assert.throws(() => store.requestRuns.list(keys.owner, "commons"), { code: "request_runs_context_unavailable" });
  const report = action => store.requestRuns.apply(keys.worker, "commons", {
    requestMessageId, attemptId: "selected-run-attempt", action, expectedRequestRevision: 0, contextEventId: opening.id,
  });
  report("claim");
  const f = await setup(t, undefined, { directory, store, keys });
  const owner = await f.login("owner");
  await enterConversation(owner);
  const row = await record(owner, requestMessageId);
  const runStatus = row.locator("[data-request-run]");
  await runStatus.filter({ hasText: /^Host picked up request$/ }).waitFor();

  const selectedPoll = () => owner.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/rooms/commons/request-runs", { timeout: 15000 });
  const readRun = async pending => {
    const response = await pending;
    assert.equal(response.status(), 200);
    assert.deepEqual(new URL(response.url()).searchParams.getAll("requestMessageId"), [requestMessageId]);
    const view = await response.json();
    assert.deepEqual(Object.keys(view.runs), [requestMessageId]);
    return view.runs[requestMessageId];
  };
  const head = () => store.db.prepare("SELECT MAX(sequence) AS sequence FROM events WHERE room_id=?").get("commons").sequence;
  const sequence = head();
  let pending = selectedPoll();
  report("working");
  assert.equal((await readRun(pending)).firstActivityAt, undefined, "heartbeat does not prove first activity");
  assert.equal(await runStatus.textContent(), "Host picked up request");

  pending = selectedPoll();
  report("activity");
  assert.ok(Number.isSafeInteger((await readRun(pending)).firstActivityAt));
  await runStatus.filter({ hasText: /^Agent started$/ }).waitFor();
  assert.equal(head(), sequence, "run status changes reach the browser without a new Room event");

  report("interruptible");
  await row.getByRole("button", { name: "Stop agent", exact: true }).click({ timeout: 15000 });
  await runStatus.filter({ hasText: /^Stop requested$/ }).waitFor();
  assert.equal(report("control").stopRequested, true, "the exact host observes the normalized browser command");
  assert.equal(head(), sequence, "recording Stop leaves the request's conversation basis unchanged");

  // Hold the old observation in the cache while the authoritative request
  // event moves forward. Chat must stop displaying first output immediately.
  await owner.route(/\/request-runs(?:\?|$)/, route => route.abort());
  f.send("owner", "message.posted", { messageId: "activity-clarification", toMemberId: "worker",
    replyToId: requestMessageId, body: "Please use the revised scope." });
  await record(owner, "activity-clarification");
  const clarified = await record(owner, requestMessageId);
  await clarified.locator("[data-request-run]").filter({ hasText: /^Host picked up request$/ }).waitFor();
  assert.equal(await clarified.getByRole("button", { name: "Stop agent", exact: true }).count(), 0);
  assert.equal(report("control").stopRequested, true, "the original host still receives its already-issued stop");
  report("interrupted");
  assert.deepEqual(f.errors, []);
});


for (const width of [1280, 390]) test(`coding result stays readable and escaped at ${width}px`, { timeout: 60000 }, async t => {
  const f = await setup(t, { width, height: 900 });
  f.request("inspect-code", "producer");
  const body = hostReplyBody({ body: "Fixed the parser.", codeResult: {
    repositoryUrl: "https://example.com/repo", baseRevision: "a".repeat(40),
    patch: "diff --git a/parser.js b/parser.js\n--- a/parser.js\n+++ b/parser.js\n@@ -1 +1 @@\n-before\n+<img src=x onerror=alert(1)>\n",
    files: ["parser.js"], checks: [{ command: "node --test", outcome: "passed" }]
  } });
  f.send("producer", "message.posted", { messageId: "inspect-result", replyToId: "inspect-code", toMemberId: "owner", body });
  const owner = await f.login("owner");
  await (await record(owner, "inspect-code")).locator('[data-message-action="reply"]').click();
  const content = (await record(owner, "inspect-result")).locator(".message-body");
  await content.waitFor();
  await content.locator('.message-expansion > summary').click();
  await content.locator('.message-full').waitFor({ state: 'visible' });
  assert.equal(await content.locator('.message-full').textContent(), body, "expanded code result preserves exact original bytes");
  assert.match(await (await record(owner, "inspect-result")).locator(".audience-chip").textContent(), /private/);
  assert.equal(await content.locator("img").count(), 0);
  assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(f.errors, []);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`follow-up preserves drafts and retries one new request at ${viewport.width}px`, { timeout: 60000 }, async t => {
    const f = await setup(t, viewport), first = f.request("follow-original");
    f.send("guest", "message.posted", { messageId: "follow-answer", body: "The working first version", responseToRequestId: "follow-original",
      expectedRequestRevision: 0, responseOutcome: "answered", contextEventId: first.event.id, contextSequence: first.sequence,
      replyToId: "follow-original", toMemberId: "owner", workItemId: null });
    const page = await f.login("owner");
    await record(page, "follow-original"); // the ordinary draft belongs to the direct conversation
    await input(page).fill("Keep my normal draft");
    await mode(page, "follow-original", "follow-up");
    assert.equal(await page.locator("#message-to-select").inputValue(), "guest");
    assert.equal(await page.locator("#message-to-select").isDisabled(), true);
    assert.match(await page.locator("#request-mode-label").textContent(), /Earlier exchange included/);
    assert.match(await page.locator("#thread-context").textContent(), /includes private messages/);
    assert.equal(await page.locator("#composer-options").evaluate(node => node.open), false, "secondary composer options start closed");
    assert.doesNotMatch(await page.locator("#message-form").innerText(), /Visible to everyone here/);
    assert.equal(await (await record(page, "follow-answer")).locator('[data-message-action="request-follow-up"]').evaluate(el => getComputedStyle(el).opacity), "1");
    await input(page).fill("Add keyboard support");
    await page.screenshot({ path: `test-results/request-follow-up-${viewport.width}.png`, fullPage: true });
    await page.locator("#request-exit").click();
    await mode(page, "follow-answer", "follow-up");
    assert.equal(await input(page).inputValue(), "Add keyboard support");
    const commands = []; let lose = true;
    await page.route("**/api/rooms/commons/commands", async route => {
      commands.push(route.request().postDataJSON());
      if (lose) { lose = false; await route.fetch(); await route.abort("failed"); }
      else await route.continue();
    });
    await page.locator('#message-form button[type="submit"]').click(); await failed(page);
    assert.equal(await input(page).evaluate(el => el.readOnly), true);
    page.once("dialog", dialog => dialog.accept()); await page.reload();
    await page.locator("#main").waitFor({ state: "visible" }); await idle(page);
    assert.equal(await input(page).inputValue(), "Add keyboard support");
    await page.locator('#message-form button[type="submit"]').click(); await saved(page);
    assert.deepEqual(commands[0], commands[1]);
    assert.equal(Object.keys(f.state().replyRequests).length, 2);
    const posted = f.state().messages.find(message => message.body === "Add keyboard support");
    assert.equal(posted.replyToId, "follow-answer"); assert.equal(posted.toMemberId, "guest");
    assert.equal(f.state().replyRequests["follow-original"].status, "answered");
    await page.locator("#thread-back").click();
    assert.equal(await input(page).inputValue(), "Keep my normal draft");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.deepEqual(f.errors, []);
  });
}


test("host answer survives closing the requester and returning in an independent browser session", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 390, height: 844 });
  const owner = await f.login("owner");
  await enterConversation(owner);
  await openComposerOptions(owner); await owner.locator("#request-reply").click();
  await input(owner).fill("Summarize the local reference task.");
  await owner.locator("#message-to-select").selectOption("producer");
  await input(owner).press("Enter"); await saved(owner);
  const id = Object.keys(f.state().replyRequests)[0];
  assert.ok(id);
  // The real runner, journal and HTTP delivery are exercised. Model/tool output
  // is deterministic here; native broker execution has its own acceptance suite.
  const db = openRequestJournal(join(f.directory, "return-host.sqlite"));
  t.after(() => db.close());
  let executions = 0;
  const args = { connection: { version: 1, origin: f.origin, roomId: "commons", memberId: "producer", token: f.keys.producer },
    requestMessageId: id, db, execute: async prepared => {
      executions++;
      assert.equal(prepared.request.id, id);
      return { body: "Reference task complete. One shared answer survives return." };
    } };
  const result = await runRequestOnce(args);
  assert.equal(result.status, "delivered");
  const answer = f.state().messages.find(message => message.id === f.state().replyRequests[id].responseMessageId);
  assert.ok(answer);
  await (await record(owner, id)).locator('[data-message-action="reply"]').click();
  await (await record(owner, answer.id)).waitFor();
  await owner.context().close();
  const returning = await f.login("owner");
  await (await record(returning, id)).locator('[data-message-action="reply"]').click();
  await (await record(returning, answer.id)).waitFor();
  assert.match(await (await record(returning, answer.id)).textContent(), /One shared answer survives return/);
  assert.equal(f.state().replyRequests[id].status, "answered");
  const completed = await record(returning, id);
  assert.equal(await completed.locator("[data-request-run]").textContent(), "Answered");
  assert.equal(await completed.getByText("Answered", { exact: true }).count(), 1);
  const retry = await runRequestOnce(args);
  assert.equal(retry.hostExecuted, false);
  assert.equal(executions, 1);
  assert.equal(f.state().messages.filter(message => message.id === answer.id).length, 1);
  assert.deepEqual(f.errors, []);
});

test("restored cancellation draft does not submit by keyboard after another session closes the request", { timeout: 60000 }, async t => {
  const f = await setup(t); f.request("cancel-history");
  const first = await f.login("owner"), second = await f.login("owner");
  await mode(first, "cancel-history", "cancelled");
  await input(first).fill("My unsent cancellation reason");
  await first.goto(`${f.origin}/privacy`);
  await mode(second, "cancel-history", "cancelled");
  await input(second).fill("The winning cancellation reason");
  await input(second).press("Enter"); await saved(second);
  await first.goBack(); await first.locator("#main").waitFor({ state: "visible" });
  await first.goForward(); await first.goBack();
  await first.locator("#main").waitFor({ state: "visible" }); await idle(first);
  await first.waitForFunction(() => document.querySelector('#message-form button[type=submit]').disabled
    && document.querySelector('#request-mode-label').textContent.includes('Context changed'));
  assert.equal(await input(first).inputValue(), "My unsent cancellation reason");
  const commands = [];
  await first.route("**/api/rooms/commons/commands", async route => { commands.push(route.request().postDataJSON()); await route.continue(); });
  await input(first).press("Enter");
  // Allow the event/HTTP path to settle: this must be no command, not a server refusal.
  await first.waitForTimeout(300);
  assert.equal(commands.length, 0, "a disabled terminal cancellation cannot be submitted with Enter");
  assert.equal(await input(first).inputValue(), "My unsent cancellation reason");
  assert.equal(f.state().replyRequests['cancel-history'].reason, "The winning cancellation reason");
  assert.deepEqual(f.errors, []);
});
