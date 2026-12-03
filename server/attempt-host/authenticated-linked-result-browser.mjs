import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { EVENT_TYPES as T } from "../../src/events.js";
import { createRoomServer } from "../http.mjs";
import { textVersion } from "../text-results.mjs";

for (const width of [320, 1280]) {
  test(`authenticated linked result retains its private exact version at ${width}px`, { timeout: 45000 }, async t => {
    const { store, keys, directory } = createAcceptanceFixture({ dmConsent: true });
    const roomId = "commons", workItemId = "linked-private-parser", requestId = "linked-private-request";
    const firstBody = "The original parser findings omit the blank quantity check.";
    const latestBody = "The revised parser findings include the blank quantity check.";
    const staleNote = "Explain the missing check in the earlier submission.";
    const feedbackNote = "Include the exact boundary case in the revised findings.";
    const server = createRoomServer({ store, streamInterval: 60, requestPreviewEnabled: true });
    let browser;
    t.after(async () => {
      await browser?.close();
      server.closeStreams();
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      store.close();
      await rm(directory, { recursive: true, force: true });
    });

    const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
    const item = () => store.room(roomId).state.workItems[workItemId];
    const change = (actor, type, data = {}) => send(actor, type, { workItemId, expectedRevision: item().revision, ...data });
    function complete(body) {
      const messageId = randomUUID();
      const evidence = send("producer", T.MESSAGE_POSTED, { messageId, workItemId, toMemberId: "owner", body });
      change("producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: messageId,
        evidenceMessageEventId: evidence.event.id, previousCompletionEventId: item().receipt?.eventId ?? null,
        evidenceVersion: textVersion(body), producerId: "producer", summary: "Parser findings", nextAction: "Review the exact findings." });
      return item().receipt;
    }

    send("owner", T.WORK_PROPOSED, { workItemId, title: "Private parser findings", definitionOfDone: "Check blank quantities.",
      mode: "read", accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
    send("owner", T.MESSAGE_POSTED, { messageId: requestId, workItemId, toMemberId: "producer", requestKind: "reply",
      body: "Review the parser findings privately." });
    change("producer", T.WORK_ACCEPTED);
    change("producer", T.WORK_STARTED);
    const first = complete(firstBody);

    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const candidate = `${origin}/request-preview/?room=${roomId}`;
    const requestURL = `${candidate}&request=${requestId}`;
    const exactHash = completionEventId => `#pr-record/result/${workItemId}/${completionEventId}`;
    browser = await chromium.launch({ ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
    const errors = [];
    async function signIn(who) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[who], roomId);
      return page;
    }

    const owner = await signIn("owner");
    const reads = [];
    owner.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname !== `/api/rooms/${roomId}/work-result`) return;
      reads.push([url.searchParams.get("workItemId"), url.searchParams.get("completionEventId"), request.headers()["x-project-room-auth"]]);
    });
    await owner.goto(requestURL);
    const linked = owner.getByRole("button", { name: "View linked result", exact: true });
    const latest = owner.getByRole("button", { name: "View latest", exact: true });
    await linked.press("Enter");
    await owner.getByText(firstBody, { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, exactHash(first.eventId));
    assert.ok(reads.some(([work, completion, auth]) => work === workItemId && completion === first.eventId && auth === "account"));

    const commandURL = `${origin}/api/rooms/${roomId}/commands`;
    const feedback = owner.getByRole("form", { name: "Private result feedback", exact: true });
    const note = feedback.getByRole("textbox", { name: "Feedback on this submission", exact: true });
    const startFeedback = () => owner.getByRole("button", { name: "Send feedback", exact: true }).click();
    const sendFeedback = () => feedback.getByRole("button", { name: "Send feedback", exact: true }).click();
    const feedbackResponse = () => owner.waitForResponse(response => response.url() === commandURL &&
      Boolean(response.request().postDataJSON()?.ifWorkResult));
    function assertFeedbackBasis(command, receipt, workRevision, body) {
      assert.equal(command.type, "message.posted");
      assert.equal(command.causationId, receipt.eventId);
      assert.deepEqual(command.ifWorkResult, { requestMessageId: requestId, expectedRevision: workRevision, evidenceVersion: receipt.evidenceVersion });
      assert.deepEqual(command.data, { messageId: command.data.messageId,
        body: `${body}\n\nReviewed submission: ${origin}/?room=${roomId}${exactHash(receipt.eventId)}`,
        toMemberId: "producer", replyToId: receipt.nativeText.messageId, requestKind: "reply", workItemId });
    }

    let staleAttempt;
    const releaseStale = Promise.withResolvers();
    let staleResponse;
    if (width === 320) {
      const captured = Promise.withResolvers();
      await owner.route(commandURL, async route => {
        const command = route.request().postDataJSON();
        if (!command?.ifWorkResult) return route.continue();
        captured.resolve(command);
        await releaseStale.promise;
        return route.continue();
      });
      const firstRevision = item().revision;
      try {
        await startFeedback();
        await feedback.getByText("Private · You and Test producer", { exact: true }).waitFor();
        await note.and(owner.locator(":focus")).waitFor();
        await note.fill(staleNote);
        staleResponse = feedbackResponse();
        await sendFeedback();
        staleAttempt = await captured.promise;
        assertFeedbackBasis(staleAttempt, first, firstRevision, staleNote);
      } catch (error) {
        releaseStale.resolve();
        throw error;
      }
    }

    let second;
    try {
      change("reviewer", T.VERIFICATION_RECORDED, { result: "fail", completionEventId: first.eventId,
        evidenceVersion: first.evidenceVersion, summary: "The blank quantity check is missing.", nextAction: "Add the check." });
      change("producer", T.WORK_BLOCKER_RESOLVED, { resolution: "Added the blank quantity check." });
      change("producer", T.WORK_STARTED);
      second = complete(latestBody);
    } finally {
      releaseStale.resolve();
    }
    assert.notEqual(second.eventId, first.eventId);
    if (staleResponse) {
      const refused = await staleResponse;
      assert.equal(refused.status(), 409);
      assert.equal((await refused.json()).error.code, "result_feedback_changed");
      await feedback.getByText("The submission changed. Your feedback draft is still here.", { exact: true }).waitFor();
      assert.equal(await note.inputValue(), staleNote);
      assert.equal(store.room(roomId).state.replyRequests[staleAttempt.data.messageId], undefined);
      await owner.unroute(commandURL);
    }
    await latest.waitFor();
    await owner.getByText("Earlier submission", { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, exactHash(first.eventId));
    assert.equal(await owner.getByText(firstBody, { exact: true }).isVisible(), true);
    assert.equal(await owner.getByText(latestBody, { exact: true }).count(), 0);
    await owner.screenshot({ path: `test-results/authenticated-linked-result-${width}.png` });
    await latest.press("Enter");
    await owner.getByText(latestBody, { exact: true }).waitFor();
    await owner.getByText("Current submission", { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, exactHash(second.eventId));
    assert.ok(reads.some(([work, completion, auth]) => work === workItemId && completion === second.eventId && auth === "account"));
    assert.equal(await owner.getByText(firstBody, { exact: true }).count(), 0);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);

    await owner.goBack();
    assert.equal(owner.url(), requestURL);
    await linked.and(owner.locator(":focus")).waitFor();

    let confirmedFeedbackId;
    if (width === 320) {
      await owner.goForward();
      await owner.getByText(latestBody, { exact: true }).waitFor();
      const posts = [];
      const receipts = [];
      const beforeFeedback = structuredClone(item());
      await owner.route(commandURL, async route => {
        const command = route.request().postDataJSON();
        if (!command?.ifWorkResult) return route.continue();
        posts.push(command);
        const response = await route.fetch();
        receipts.push({ status: response.status(), body: await response.json() });
        if (posts.length === 1) return route.abort("failed");
        return route.fulfill({ response });
      });
      await startFeedback();
      await note.fill(feedbackNote);
      await owner.screenshot({ path: "test-results/authenticated-result-feedback-320.png" });
      await sendFeedback();
      const retry = feedback.getByRole("button", { name: "Retry same feedback", exact: true });
      await retry.waitFor();
      assertFeedbackBasis(posts[0], second, beforeFeedback.revision, feedbackNote);
      assert.equal(receipts[0].status, 201);
      assert.equal(receipts[0].body.duplicate, false);
      await owner.reload();
      await retry.waitFor();
      assert.equal(await note.inputValue(), feedbackNote);
      await owner.screenshot({ path: "test-results/authenticated-result-feedback-retained-320.png" });
      await retry.click();
      await owner.getByText("Feedback sent privately to Test producer.", { exact: true }).waitFor();

      assert.deepEqual(posts, [posts[0], posts[0]]);
      assert.equal(receipts[1].status, 200);
      assert.equal(receipts[1].body.duplicate, true);
      assert.equal(receipts[1].body.event.id, receipts[0].body.event.id);
      confirmedFeedbackId = posts[0].data.messageId;
      const state = store.room(roomId).state;
      const requests = Object.values(state.replyRequests).filter(request => request.workItemId === workItemId);
      assert.deepEqual(requests.map(request => [request.id, request.requesterId, request.recipientId]),
        [[requestId, "owner", "producer"], [confirmedFeedbackId, "owner", "producer"]]);
      assert.deepEqual(state.messages.filter(message => message.body?.startsWith(feedbackNote)).map(message =>
        [message.id, message.toMemberId, message.replyToId]), [[confirmedFeedbackId, "producer", second.nativeText.messageId]]);
      const receiver = store.replyRequests.selected(keys.producer, roomId, confirmedFeedbackId, { view: "compact", limit: 1 });
      assert.equal(receiver.page.items[0].message.body, posts[0].data.body);
      assert.equal(item().revision, beforeFeedback.revision);
      assert.deepEqual(item().decision, beforeFeedback.decision);
      await owner.unroute(commandURL);
      await owner.goBack();
      assert.equal(owner.url(), requestURL);
      await linked.and(owner.locator(":focus")).waitFor();
    }

    await owner.goto(candidate + exactHash(first.eventId));
    await owner.getByText(firstBody, { exact: true }).waitFor();
    await owner.getByText("Earlier submission", { exact: true }).waitFor();

    const outsider = await signIn("guest");
    const slot = await (await outsider.request.get(`${origin}/api/account-session`)).json();
    assert.equal(slot.authenticated, true);
    if (confirmedFeedbackId) {
      await outsider.goto(`${candidate}&request=${confirmedFeedbackId}`);
      await outsider.getByText("Request unavailable.", { exact: true }).waitFor();
      assert.equal(await outsider.getByText(feedbackNote, { exact: false }).count(), 0);
    }
    for (const submission of [first, second]) {
      for (const entrance of [candidate, requestURL]) {
        await outsider.goto(entrance + exactHash(submission.eventId));
        await outsider.getByText("Result unavailable.", { exact: true }).waitFor();
        assert.equal(await outsider.getByText(firstBody, { exact: true }).count(), 0);
        assert.equal(await outsider.getByText(latestBody, { exact: true }).count(), 0);
        assert.equal(await outsider.getByRole("button", { name: "View latest", exact: true }).count(), 0);
        assert.equal(await outsider.getByRole("button", { name: "Send feedback", exact: true }).count(), 0);
      }
      const params = new URLSearchParams({ workItemId, completionEventId: submission.eventId });
      const denied = await outsider.request.get(`${origin}/api/rooms/${roomId}/work-result?${params}`, {
        headers: { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding },
      });
      assert.equal(denied.status(), 403);
      const deniedText = await denied.text();
      assert.ok(!deniedText.includes(firstBody) && !deniedText.includes(latestBody));
    }
    assert.deepEqual(errors, []);
  });
}
