import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { AgentWakeClient } from "../../client/agent-wake.mjs";
import { RoomAgentClient } from "../../client/room-agent.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { event } from "../../src/events.js";
import { linkWithProof } from "../../tests/helpers/link-with-proof.mjs";
import { setTier } from "../autonomy-tiers.mjs";
import { initialRoom } from "../bootstrap.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";

const roomId = "commons";
const target = "review-linux", namesake = "review-mac";
const ask = "Cross-check the parser. The earlier note from @(review-mac) is background.";
const otherReply = "I saw the request, but I am not the selected reviewer.";
const privateReply = "A private aside about one of the test inputs.";
const answer = "The parser now distinguishes an empty string from missing input.";

for (const width of [320, 1280]) {
  test(`a shared ask reaches one named agent and the public reply stays at its root at ${width}px`, { timeout: 45000 }, async t => {
    const targetLabel = width === 320 ? "Linux review agent" : "Review agent (review-linux)";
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
    const startingMembers = width === 320 ? members.filter(([, kind]) => kind === "human") : members;
    store.initialize([...initialRoom(roomId), ...startingMembers.map(([memberId, kind, displayName]) => event({
      roomId, actorId: "owner", type: "member.added", data: { memberId, kind, displayName, permissions: [] },
    }))], { representation: "normalized-current-v1" });
    const keys = { owner: store.issueAccessKey(roomId, "owner") };
    const identities = new Map();
    if (width === 320) {
      for (const [memberId, displayName] of [[target, targetLabel], [namesake, "Mac review agent"]]) {
        const identity = store.identities.create(displayName);
        linkWithProof(store, keys.owner, roomId, identity, { memberId, displayName, permissions: [] });
        store.agentHeartbeats.heartbeat({ agentId: identity.identityId, hostId: `${memberId}-fixture-host`, mode: "pull-only", cadenceSeconds: 60 });
        identities.set(memberId, identity);
      }
    }
    const wakes = memberId => store.agentHeartbeats.pendingWakes(identities.get(memberId).identityId);
    for (const [id] of members) keys[id] = store.issueAccessKey(roomId, id);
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

    async function accountHeaders(page) {
      const slot = await (await page.request.get(`${origin}/api/account-session`)).json();
      assert.equal(slot.authenticated, true);
      return { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding };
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
    const destination = owner.getByRole("button", { name: "Message destination", exact: true });
    const audience = owner.getByRole("group", { name: "Message destination", exact: true });
    const timeline = page => page.getByRole("list", { name: "Room messages", exact: true });
    const ownerTimeline = timeline(owner), observerTimeline = timeline(observer);
    assert.equal(await destination.innerText(), "In #general");
    const editor = owner.getByRole("textbox", { name: /^Message room / });
    const choices = owner.getByRole("listbox", { name: "Choose an agent to ask", exact: true });
    const option = choices.getByRole("option", { name: targetLabel, exact: true });
    const remove = owner.getByRole("button", { name: "Remove agent mention", exact: true });
    await editor.pressSequentially("@review");
    await choices.waitFor();
    assert.equal(await choices.getByRole("option").count(), 2);
    assert.equal(await owner.getByRole("button", { name: "Post to room", exact: true }).isDisabled(), true);
    await editor.press("Escape");
    await choices.waitFor({ state: "hidden" });
    assert.equal(await editor.inputValue(), "@review");
    await editor.and(owner.locator(":focus")).waitFor();
    assert.equal(await remove.count(), 0);

    async function chooseAgent() {
      await editor.fill("");
      await editor.pressSequentially("@review");
      await option.click();
      await choices.waitFor({ state: "hidden" });
      await remove.waitFor();
      await editor.and(owner.locator(":focus")).waitFor();
      assert.equal((await editor.inputValue()).trim(), `@${targetLabel}`);
    }
    await chooseAgent();
    await owner.keyboard.insertText(ask);
    await remove.click();
    await remove.waitFor({ state: "hidden" });
    assert.equal((await editor.inputValue()).trim(), ask);
    await owner.getByRole("button", { name: "Post to room", exact: true }).waitFor();
    await chooseAgent();
    await owner.keyboard.insertText(ask);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    const send = owner.getByRole("button", { name: `Ask ${targetLabel} in room`, exact: true });
    const sendBounds = await send.boundingBox();
    const icon = await send.locator("svg").boundingBox();
    assert.ok(sendBounds && icon && sendBounds.x >= 0 && sendBounds.x + sendBounds.width <= width + 1);
    assert.ok(icon.x >= sendBounds.x && icon.x + icon.width <= sendBounds.x + sendBounds.width + 1);
    assert.equal(await remove.getAttribute("title"), `Remove ${targetLabel}`);
    assert.ok((await editor.inputValue()).startsWith(`@${targetLabel}`));
    assert.equal(await editor.evaluate(input => input.scrollWidth <= input.clientWidth + 1
      && input.scrollHeight <= input.clientHeight + 1), true, "the full mention and draft fit in the composer");
    await owner.screenshot({ path: `test-results/authenticated-inline-shared-agent-${width}.png` });
    const isAsk = request => request.url() === commands && request.method() === "POST" &&
      request.postDataJSON()?.data?.body === ask;
    const observed = [];
    if (identities.size) {
      await owner.route(commands, async route => {
        if (!isAsk(route.request())) return route.continue();
        const response = await route.fetch();
        observed.push({ raw: route.request().postData(), receipt: await response.json() });
        assert.ok(response.ok());
        if (observed.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
    }
    const sent = identities.size ? null : owner.waitForResponse(response => isAsk(response.request()));
    await send.click();
    let response, original;
    if (sent) {
      response = await sent;
      original = await response.json();
    } else {
      const pending = owner.getByRole("region", { name: "Unconfirmed room message", exact: true });
      const retry = pending.getByRole("button", { name: "Retry original message", exact: true });
      const verifyPinned = async () => {
        await retry.waitFor();
        await pending.getByText(`Your room ask for ${targetLabel} may have been posted.`, { exact: true }).waitFor();
        await pending.getByText(ask, { exact: true }).waitFor();
        assert.equal(await destination.isEnabled(), false);
        assert.equal(await destination.innerText(), "In #general");
        assert.equal(await audience.count(), 0);
      };
      await verifyPinned();
      original = observed[0].receipt;
      const before = wakes(target);
      assert.deepEqual(before.map(({ kind, messageId }) => [kind, messageId]), [["mention", original.event.data.messageId]]);
      assert.deepEqual(wakes(namesake), []);
      await owner.reload();
      await verifyPinned();
      const repeated = owner.waitForResponse(response => isAsk(response.request()));
      await retry.click();
      response = await repeated;
      const replay = await response.json();
      assert.equal(replay.duplicate, true);
      assert.equal(replay.sequence, original.sequence);
      assert.deepEqual(replay.event, original.event);
      assert.deepEqual(observed.map(entry => entry.raw), [observed[0].raw, observed[0].raw]);
      assert.deepEqual(wakes(target), before, "exact retry does not enqueue another wake");
      assert.deepEqual(wakes(namesake), []);
      await owner.unroute(commands);
    }
    const { event: opening, wakeDelivery } = original;
    assert.equal(original.duplicate, false);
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
    if (identities.size) assert.equal(wakeDelivery[0].status, "queued");
    assert.equal(new URL(owner.url()).searchParams.has("request"), false, "the ask stays in the shared conversation");
    assert.deepEqual(store.replyRequests.list(keys.owner, roomId, { direction: "outgoing" }).requests, []);

    const askRow = page => timeline(page).getByRole("listitem").filter({ has: page.getByText(ask, { exact: true }) });
    const asked = page => askRow(page).getByText(`Asked ${targetLabel}`, { exact: true });
    const acknowledged = page => askRow(page).getByText("Acknowledged", { exact: true });
    const replyByTarget = page => askRow(page).getByText(`Reply from ${targetLabel}`, { exact: true });
    for (const page of [owner, observer]) {
      await timeline(page).getByText(ask, { exact: true }).waitFor();
      assert.equal(await askRow(page).count(), 1);
      await asked(page).waitFor();
      assert.equal(await acknowledged(page).count(), 0, "the queued wake is not an acknowledgment");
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

    if (width === 320) {
      const acknowledgmentUrl = `${origin}/api/rooms/${roomId}/mentions?${new URLSearchParams({
        view: "shared-acknowledgments", messageIds: askId,
      })}`;
      const readAcknowledgment = async page => {
        const response = await page.request.get(acknowledgmentUrl, { headers: await accountHeaders(page) });
        assert.equal(response.status(), 200);
        return response.json();
      };
      const wake = new AgentWakeClient({ connection: { origin, roomId, memberId: target, token: identities.get(target).secret } });
      const received = await wake.wait({ hostId: `${target}-fixture-host`, cadenceSeconds: 60, waitMs: 0 });
      const hints = received.pendingWakes.filter(signal => signal.messageId === askId);
      assert.equal(hints.length, 1);
      const [hint] = hints;
      const consumed = await wake.ack({ signalIds: [hint.signalId] });
      assert.deepEqual(consumed.acknowledged, [hint.signalId]);
      assert.deepEqual((await readAcknowledgment(owner)).acknowledgments, []);
      assert.equal(await acknowledged(owner).count(), 0, "consuming the wake has no effect on the ask receipt");
      const ack = seatId => fetch(`${origin}/api/rooms/${roomId}/mentions/${opening.id}/ack`, {
        method: "POST", headers: { Authorization: `Bearer ${keys[seatId]}` },
      });
      assert.equal((await ack(namesake)).status, 403);
      assert.equal(await acknowledged(owner).count(), 0, "reading the inbox, a namesake reply, and a private aside leave the shared ask unacknowledged");
      const receipt = await ack(target);
      assert.equal(receipt.status, 200);
      const { messageEventId, memberId, state } = await receipt.json();
      assert.deepEqual({ messageEventId, memberId, state }, { messageEventId: opening.id, memberId: target, state: "acknowledged" });
      const namesakeView = await fetch(`${origin}/api/rooms/${roomId}/events?view=browser&eventId=${opening.id}`, {
        headers: { Authorization: `Bearer ${keys[namesake]}` },
      });
      assert.equal(namesakeView.status, 200);
      const [{ event: publicAsk }] = (await namesakeView.json()).events;
      assert.equal(publicAsk.id, opening.id);
      assert.equal(publicAsk.data.sharedAgentId, target);
      assert.equal(publicAsk.mentions?.some(mention => mention.memberId === target && mention.state != null) ?? false, false);
      const senderRead = await readAcknowledgment(owner);
      assert.equal(senderRead.viewerId, "owner");
      assert.equal(senderRead.acknowledgments.length, 1);
      const [{ messageId, memberId: receiverId, acknowledgedAt }] = senderRead.acknowledgments;
      assert.deepEqual({ messageId, receiverId }, { messageId: askId, receiverId: target });
      assert.ok(Number.isFinite(Date.parse(acknowledgedAt)));
      const observerRead = await readAcknowledgment(observer);
      assert.equal(observerRead.viewerId, "guest");
      assert.deepEqual(observerRead.acknowledgments, []);
      await acknowledged(owner).waitFor();
      await asked(owner).waitFor();
      assert.equal(await replyByTarget(owner).count(), 0, "explicit acknowledgment does not prove a reply");
      await owner.reload();
      await acknowledged(owner).waitFor();
      await asked(owner).waitFor();
      await observer.reload();
      await asked(observer).waitFor();
      assert.equal(await acknowledged(observer).count(), 0, "a room observer sees the public ask without the sender's acknowledgment");
      assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
      const replyTextLines = await askRow(owner).getByRole("button", { name: "Reply", exact: true }).evaluate(button => {
        const label = globalThis.document.createRange();
        label.selectNodeContents(button);
        return label.getClientRects().length;
      });
      assert.equal(replyTextLines, 1, "the acknowledgment leaves the Reply label on one line at phone width");
      await owner.screenshot({ path: "test-results/authenticated-shared-ask-acknowledged-320.png" });
      await observer.screenshot({ path: "test-results/authenticated-shared-ask-observer-320.png" });
    }

    const answerId = await reply(target, answer, askId);
    for (const page of [owner, observer]) {
      await askRow(page).getByText(answer, { exact: true }).waitFor();
      await replyByTarget(page).waitFor();
      assert.equal(await replyByTarget(page).count(), 1);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    }
    await observer.screenshot({ path: `test-results/authenticated-shared-reply-${width}.png` });
    assert.deepEqual(await mentions(selected), []);
    const observerHeaders = await accountHeaders(observer);
    const exactRead = messageId => observer.request.get(`${conversation}?${new URLSearchParams({ messageId })}`, { headers: observerHeaders });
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
