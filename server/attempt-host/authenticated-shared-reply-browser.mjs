import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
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

for (const width of [320, 1280]) {
  test(`a human replies to a shared ask and keeps the room draft at ${width}px`, { timeout: 45000 }, async t => {
    const targetLabel = width === 320 ? `Parser agent (${target})` : "Parser agent";
    const directory = await mkdtemp(join(tmpdir(), "room-shared-reply-browser-"));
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
    const seeded = store.command(slot.token, roomId, { id: randomUUID(), type: "message.posted",
      data: { messageId: askId, body: askBody, channelId: "general", sharedAgentId: target } }, session.sessionBinding);
    assert.equal(seeded.event.data.sharedAgentPolicyVersion, 1);
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const preview = `${origin}/request-preview/?room=${roomId}`;
    const commands = `${origin}/api/rooms/${roomId}/commands`;
    const errors = [];
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    async function signIn(member) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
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
    assert.deepEqual(command.data, { messageId: command.data.messageId, body: humanReply, channelId: "general", replyToId: askId });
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
      await root(page).getByText(bystanderReply, { exact: true }).waitFor();
      await root(page).getByText(selectedReply, { exact: true }).waitFor();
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
    assert.equal(await root(owner).getByRole("button").count(), 1);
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
