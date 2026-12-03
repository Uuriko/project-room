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
const target = "review-linux", namesake = "review-mac";
const targetLabel = "Review agent (review-linux)";
const ask = "Cross-check the parser. The earlier note from @(review-mac) is background.";
const otherReply = "I saw the request, but I am not the selected reviewer.";
const privateReply = "A private aside about one of the test inputs.";
const answer = "The parser now distinguishes an empty string from missing input.";

for (const width of [320, 1280]) {
  test(`a shared ask reaches one named agent and the public reply stays at its root at ${width}px`, { timeout: 45000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "room-shared-ask-browser-"));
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
    const members = [[target, "agent", "Review agent"], [namesake, "agent", "Review agent"], ["guest", "human", "Room observer"]];
    store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, displayName]) => event({
      roomId, actorId: "owner", type: "member.added", data: { memberId, kind, displayName, permissions: [] },
    }))], { representation: "normalized-current-v1" });
    const keys = Object.fromEntries(["owner", ...members.map(([id]) => id)].map(id => [id, store.issueAccessKey(roomId, id)]));
    for (const id of [target, namesake]) setTier(store.db, roomId, id, "t2_standard", { updatedBy: "owner", nowMs: store.now() });
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const commands = `${origin}/api/rooms/${roomId}/commands`;
    const conversation = `${origin}/api/rooms/${roomId}/conversation`;
    const preview = `${origin}/request-preview/?room=${roomId}`;
    const agent = memberId => new RoomAgentClient({ origin, roomId, memberId, token: keys[memberId] });
    const selected = agent(target), other = agent(namesake);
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

    async function reply(memberId, body, replyToId, toMemberId) {
      const messageId = randomUUID();
      const response = await fetch(commands, { method: "POST", headers: {
        Authorization: `Bearer ${keys[memberId]}`, "Content-Type": "application/json",
      }, body: JSON.stringify({ id: randomUUID(), type: "message.posted",
        data: { messageId, channelId: "general", body, replyToId, ...(toMemberId && { toMemberId }) } }) });
      const value = await response.json();
      assert.ok(response.ok, JSON.stringify(value));
      assert.equal(value.event.actorId, memberId);
      assert.equal(value.event.data.replyToId, replyToId);
      return messageId;
    }

    const owner = await signIn("owner");
    const observer = await signIn("guest");
    const audience = owner.getByRole("group", { name: "Message audience", exact: true });
    const timeline = page => page.getByRole("list", { name: "Room messages", exact: true });
    const ownerTimeline = timeline(owner), observerTimeline = timeline(observer);
    await audience.getByRole("button", { name: "Ask in room", exact: true }).click();
    await owner.getByRole("button", { name: "Choose an agent", exact: true }).click();
    await owner.getByRole("button", { name: targetLabel, exact: true }).click();
    await owner.getByRole("textbox", { name: `Message to ${targetLabel}`, exact: true }).fill(ask);
    const send = owner.getByRole("button", { name: `Ask ${targetLabel} in room`, exact: true });
    assert.equal(await send.innerText(), "Ask in room");
    const sent = owner.waitForResponse(response => response.url() === commands && response.request().method() === "POST" &&
      response.request().postDataJSON()?.data?.body === ask);
    await send.click();
    const response = await sent;
    const { event: opening, wakeDelivery } = await response.json();
    assert.ok(response.ok());
    assert.equal(response.request().headers()["x-project-room-auth"], "account");
    const { type, data } = response.request().postDataJSON();
    assert.equal(type, "message.posted");
    const askId = data.messageId;
    assert.deepEqual(data, { messageId: askId, body: ask, channelId: "general", sharedAgentId: target });
    assert.equal(opening.actorId, "owner");
    assert.equal(opening.data.sharedAgentId, target);
    assert.equal(opening.data.sharedAgentPolicyVersion, 1);
    assert.deepEqual(wakeDelivery.map(delivery => delivery.memberId), [target]);
    assert.equal(new URL(owner.url()).searchParams.has("request"), false, "the ask stays in the shared conversation");
    assert.deepEqual(store.replyRequests.list(keys.owner, roomId, { direction: "outgoing" }).requests, []);

    const askRow = page => timeline(page).getByRole("listitem").filter({ has: page.getByText(ask, { exact: true }) });
    const asked = page => askRow(page).getByText(`Asked ${targetLabel}`, { exact: true });
    const replyByTarget = page => askRow(page).getByText(`Reply from ${targetLabel}`, { exact: true });
    for (const page of [owner, observer]) {
      await timeline(page).getByText(ask, { exact: true }).waitFor();
      await asked(page).waitFor();
      assert.equal(await replyByTarget(page).count(), 0, "the server receipt says whom Room asked without claiming a reply");
    }
    await owner.screenshot({ path: `test-results/authenticated-shared-ask-${width}.png` });
    const mentions = async client => (await client.agentInbox()).directMentions.filter(item => item.messageId === askId);
    const addressed = await mentions(selected);
    assert.equal(addressed.length, 1);
    assert.equal(addressed[0].replyToId, askId);
    assert.equal(addressed[0].body, ask);
    assert.equal(addressed[0].private ?? false, false);
    assert.deepEqual(await mentions(other), []);

    await reply(namesake, otherReply, askId);
    await observerTimeline.getByText(otherReply, { exact: true }).waitFor();
    assert.equal(await replyByTarget(observer).count(), 0, "a namesake reply does not fulfill the selected ask");
    assert.equal((await mentions(selected)).length, 1);

    const privateId = await reply(target, privateReply, askId, "owner");
    assert.equal((await mentions(selected)).length, 1, "a private reply does not fulfill a room-visible ask");
    assert.equal(await replyByTarget(observer).count(), 0);
    assert.equal(await ownerTimeline.getByText(privateReply, { exact: true }).count(), 0);
    assert.equal(await observerTimeline.getByText(privateReply, { exact: true }).count(), 0);

    const answerId = await reply(target, answer, askId);
    for (const page of [owner, observer]) {
      await askRow(page).getByText(answer, { exact: true }).waitFor();
      await replyByTarget(page).waitFor();
      assert.equal(await replyByTarget(page).count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    }
    await observer.screenshot({ path: `test-results/authenticated-shared-reply-${width}.png` });
    assert.deepEqual(await mentions(selected), []);
    const slot = await (await observer.request.get(`${origin}/api/account-session`)).json();
    assert.equal(slot.authenticated, true);
    const accountHeaders = { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding };
    const exactRead = messageId => observer.request.get(`${conversation}?${new URLSearchParams({ messageId })}`, { headers: accountHeaders });
    assert.equal((await exactRead(privateId)).status(), 404);
    const read = await exactRead(answerId);
    assert.equal(read.status(), 200);
    const [storedReply] = (await read.json()).messages;
    assert.equal(storedReply.authorId, target);
    assert.equal(storedReply.replyToId, askId);
    assert.equal(storedReply.channelId ?? "general", "general");
    assert.equal(storedReply.toMemberId ?? null, null);
    assert.deepEqual(errors, []);
  });
}
