import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { readConversation } from "../conversation-sync.mjs";
import { createRoomServer } from "../http.mjs";

const roomId = "commons";
const roomDraft = "@Test producer the public example can use a blank quantity.";
const privateDraft = "Check the private null-input example and report what changed.";

for (const width of [320, 1280]) {
  test(`signed-in composer treats room chat and private requests as different audiences at ${width}px`, { timeout: 45000 }, async t => {
    const { store, keys, directory } = createAcceptanceFixture({ dmConsent: true });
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
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const preview = `${origin}/request-preview/?room=${roomId}`;
    const commands = `${origin}/api/rooms/${roomId}/commands`;
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    const errors = [];
    async function signIn(member) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[member], roomId);
      await page.goto(preview);
      return page;
    }
    function posted(page, body) {
      return page.waitForResponse(response => response.url() === commands && response.request().method() === "POST" &&
        response.request().postDataJSON()?.data?.body === body);
    }
    async function messageCommand(response, duplicate = false) {
      assert.ok(response.ok());
      assert.equal(response.request().headers()["x-project-room-auth"], "account");
      const command = response.request().postDataJSON();
      const { event, duplicate: replayed } = await response.json();
      assert.equal(event.actorId, "owner");
      assert.equal(event.data.messageId, command.data.messageId);
      assert.equal(replayed, duplicate);
      assert.equal(command.type, "message.posted");
      return command.data;
    }
    const outbound = () => store.replyRequests.list(keys.owner, roomId, { direction: "outgoing" }).requests;

    const owner = await signIn("owner");
    const audience = owner.getByRole("group", { name: "Message audience", exact: true });
    const room = audience.getByRole("button", { name: "Room", exact: true });
    const agent = audience.getByRole("button", { name: "Private ask", exact: true });
    const roomEditor = owner.getByRole("textbox", { name: /Message (?:the )?room/i });
    const privateEditor = owner.getByRole("textbox", { name: "Message to Test producer", exact: true });
    const ownerChat = owner.getByRole("list", { name: "Room messages", exact: true });

    // A signed-in room opens in the public audience even when the room has agents.
    await roomEditor.waitFor();
    assert.equal(await room.getAttribute("aria-pressed"), "true");
    assert.equal(await agent.getAttribute("aria-pressed"), "false");
    await roomEditor.fill(roomDraft);
    const postToRoom = owner.getByRole("button", { name: "Post to room", exact: true });
    assert.equal(await postToRoom.innerText(), "Post to room");
    await owner.getByText("In #general", { exact: true }).waitFor();
    const roomButton = await postToRoom.boundingBox();
    await owner.screenshot({ path: `test-results/authenticated-audience-room-${width}.png` });
    await agent.click();
    assert.equal(await room.getAttribute("aria-pressed"), "false");
    assert.equal(await agent.getAttribute("aria-pressed"), "true");
    await owner.getByRole("button", { name: "Choose an agent", exact: true }).click();
    await owner.getByRole("button", { name: "Test producer", exact: true }).click();
    assert.equal(await privateEditor.inputValue(), "");
    await privateEditor.fill(privateDraft);
    const sendToAgent = owner.getByRole("button", { name: "Send to Test producer", exact: true });
    assert.equal(await sendToAgent.innerText(), "Send");
    const agentButton = await sendToAgent.boundingBox();
    assert.ok(roomButton && agentButton);
    assert.ok(Math.abs(roomButton.x + roomButton.width - agentButton.x - agentButton.width) <= 1);
    await owner.screenshot({ path: `test-results/authenticated-audience-private-${width}.png` });
    await room.click();
    await roomEditor.and(owner.locator(":focus")).waitFor();
    assert.equal(await roomEditor.inputValue(), roomDraft);
    assert.equal(await privateEditor.count(), 0);
    assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);

    const publicPosts = [];
    if (width === 320) {
      await owner.route(commands, async route => {
        if (route.request().postDataJSON()?.data?.body !== roomDraft) return route.continue();
        publicPosts.push(route.request().postData());
        const response = await route.fetch();
        assert.ok(response.ok());
        if (publicPosts.length === 1) return route.abort("failed");
        await route.fulfill({ response });
      });
    }
    const publicResponse = width === 1280 ? posted(owner, roomDraft) : null;
    await postToRoom.click();
    let publicMessage;
    if (publicResponse) {
      publicMessage = await messageCommand(await publicResponse);
    } else {
      const retry = owner.getByRole("button", { name: "Retry original message", exact: true });
      await retry.waitFor();
      assert.equal(await agent.isEnabled(), false, "an uncertain room post stays bound to its original audience");
      await owner.reload();
      await retry.waitFor();
      assert.equal(await room.getAttribute("aria-pressed"), "true");
      assert.equal(await agent.isEnabled(), false);
      const repeated = posted(owner, roomDraft);
      await retry.click();
      publicMessage = await messageCommand(await repeated, true);
      assert.deepEqual(publicPosts, [publicPosts[0], publicPosts[0]]);
      await owner.unroute(commands);
    }
    assert.equal(publicMessage.channelId, "general");
    assert.equal(publicMessage.toMemberId ?? null, null);
    assert.equal(publicMessage.requestKind ?? null, null);
    await ownerChat.getByText(roomDraft, { exact: true }).waitFor();
    assert.equal(await ownerChat.getByText(roomDraft, { exact: true }).count(), 1);
    assert.equal(new URL(owner.url()).searchParams.has("request"), false);
    assert.deepEqual(outbound(), [], "a typed agent name in room chat does not create a formal request");

    // Returning to the private mode restores only the selected agent's draft.
    await agent.click();
    await privateEditor.and(owner.locator(":focus")).waitFor();
    assert.equal(await privateEditor.inputValue(), privateDraft);
    await owner.getByText("Private", { exact: true }).waitFor();
    const privateResponse = posted(owner, privateDraft);
    await sendToAgent.click();
    const privateMessage = await messageCommand(await privateResponse);
    assert.equal(privateMessage.toMemberId, "producer");
    assert.equal(privateMessage.requestKind, "reply");
    const selected = owner.getByRole("region", { name: "Private request", exact: true });
    await selected.getByText(privateDraft, { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).searchParams.get("request"), privateMessage.messageId);
    assert.deepEqual(outbound().map(request => [request.id, request.recipientId]), [[privateMessage.messageId, "producer"]]);
    const receiver = readConversation(store, keys.producer, roomId, { messageId: privateMessage.messageId, limit: 1 });
    assert.equal(receiver.messages[0].body, privateDraft);
    assert.throws(() => readConversation(store, keys.guest, roomId, { messageId: privateMessage.messageId, limit: 1 }),
      { code: "message_not_found" });

    await owner.getByRole("button", { name: "Back to room", exact: true }).click();
    await room.click();
    assert.equal(await roomEditor.inputValue(), "");
    assert.equal(await ownerChat.getByText(privateDraft, { exact: true }).count(), 0);
    const guest = await signIn("guest");
    const guestChat = guest.getByRole("list", { name: "Room messages", exact: true });
    await guestChat.getByText(roomDraft, { exact: true }).waitFor();
    assert.equal(await guestChat.getByText(privateDraft, { exact: true }).count(), 0);
    await guest.goto(`${preview}&request=${privateMessage.messageId}`);
    await guest.getByText("Request unavailable.", { exact: true }).waitFor();
    assert.equal(await guest.getByText(privateDraft, { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  });
}
