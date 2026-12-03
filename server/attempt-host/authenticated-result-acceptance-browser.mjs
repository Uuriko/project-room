import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { event, EVENT_TYPES as T } from "../../src/events.js";
import { initialRoom } from "../bootstrap.mjs";
import { readConversation } from "../conversation-sync.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";
import { textVersion } from "../text-results.mjs";

const roomId = "commons";
const workItemId = "private-result-acceptance";
const requestId = "private-result-acceptance-request";
const originalBody = "The parser handles blank quantities but does not distinguish null.";
const revisedBody = "The parser distinguishes null from a blank quantity.";
const rejectedReason = "Accept the earlier handling of blank quantities.";
const reason = "The revised findings cover the private null-input case.";

async function normalizedFixture() {
  const directory = await mkdtemp(join(tmpdir(), "room-normalized-result-review-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const members = [
    ["guest", "human", []], ["producer", "agent", ["accept_work", "complete_work"]], ["reviewer", "agent", ["verify"]],
  ];
  try {
    store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, permissions]) => event({
      roomId, actorId: "owner", type: T.MEMBER_ADDED,
      data: { memberId, kind, displayName: `Test ${memberId}`, permissions },
    }))], { representation: "normalized-current-v1" });
    const keys = Object.fromEntries(["owner", ...members.map(([id]) => id)].map(id => [id, store.issueAccessKey(roomId, id)]));
    return { store, keys, directory };
  } catch (error) {
    store.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function setup(t, width) {
  const { store, keys, directory } = width === 1280 ? await normalizedFixture() : createAcceptanceFixture({ dmConsent: true });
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
  const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
  const item = () => store.workContext(keys.owner, roomId, workItemId).work;
  const change = (actor, type, data = {}) => send(actor, type, { workItemId, expectedRevision: item().revision, ...data });
  function complete(body) {
    const messageId = randomUUID();
    const evidence = send("producer", T.MESSAGE_POSTED, { messageId, workItemId, toMemberId: "owner", body });
    change("producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: messageId, producerId: "producer",
      evidenceMessageEventId: evidence.event.id, previousCompletionEventId: item().receipt?.eventId ?? null,
      evidenceVersion: textVersion(body), summary: "Parser findings", nextAction: "Review the exact findings." });
    return item().receipt;
  }
  function check(receipt, result) {
    change("reviewer", T.VERIFICATION_RECORDED, { result, completionEventId: receipt.eventId, evidenceVersion: receipt.evidenceVersion,
      summary: result === "pass" ? "Parser tests passed." : "The null case must be clarified.", nextAction: "Review the exact findings." });
  }
  function replace(first) {
    check(first, "fail");
    change("producer", T.WORK_BLOCKER_RESOLVED, { resolution: "The revised findings distinguish missing input." });
    change("producer", T.WORK_STARTED);
    const second = complete(revisedBody);
    check(second, "pass");
    return second;
  }
  send("owner", T.WORK_PROPOSED, { workItemId, title: "Private parser findings", definitionOfDone: "Check the private examples.",
    mode: "read", accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true,
    humanDecisionMakerId: "owner", ownerDecisionRequired: true });
  send("owner", T.MESSAGE_POSTED, { messageId: requestId, workItemId, toMemberId: "producer", requestKind: "reply",
    body: "Review the parser findings privately." });
  change("producer", T.WORK_ACCEPTED);
  change("producer", T.WORK_STARTED);
  const first = complete(originalBody);

  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const candidate = `${origin}/request-preview/?room=${roomId}`;
  const requestURL = `${candidate}&request=${requestId}`;
  const exactHash = completionEventId => `#pr-record/result/${workItemId}/${completionEventId}`;
  const errors = [];
  browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
  async function signIn(member) {
    const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/?room=${roomId}`);
    await signInFixtureInPlace(page, store, keys[member], roomId);
    return page;
  }
  function decisions() {
    return store.db.prepare("SELECT body FROM events WHERE room_id=? ORDER BY sequence").all(roomId).map(row => JSON.parse(row.body))
      .filter(event => event.type === T.OWNER_DECISION_RECORDED && event.data.workItemId === workItemId);
  }
  const privateNote = messageId => readConversation(store, keys.owner, roomId, { messageId, limit: 1 }).messages[0];
  return { origin, candidate, requestURL, exactHash, item, check, replace, first, signIn, errors, decisions, privateNote };
}

for (const width of [320, 1280]) {
  test(`signed-in acceptance binds a verified private submission at ${width}px`, { timeout: 45000 }, async t => {
    const f = await setup(t, width);
    const owner = await f.signIn("owner");
    await owner.goto(f.requestURL);
    const linked = owner.getByRole("button", { name: "View linked result", exact: true });
    const latest = owner.getByRole("button", { name: "View latest", exact: true });
    const launch = owner.getByRole("button", { name: "Accept revision", exact: true });
    const form = owner.getByRole("form", { name: "Accept revision", exact: true });
    const note = form.getByRole("textbox", { name: "Why are you accepting this revision?", exact: true });
    const submit = form.getByRole("button", { name: "Accept revision", exact: true });
    const accepted = owner.getByText("Accepted", { exact: true });
    const acceptanceURL = `${f.origin}/api/rooms/${roomId}/commands`;
    const isAcceptance = request => request.url() === acceptanceURL && request.method() === "POST" &&
      request.postDataJSON()?.type === T.OWNER_DECISION_RECORDED;

    await linked.press("Enter");
    await owner.getByText(originalBody, { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, f.exactHash(f.first.eventId));
    assert.equal(await launch.count(), 0, "an independent PASS is required first");
    f.check(f.first, "pass");
    await launch.waitFor();

    let second;
    if (width === 320) {
      const release = Promise.withResolvers();
      await owner.route(acceptanceURL, async route => {
        if (!isAcceptance(route.request())) return route.continue();
        await release.promise;
        await route.continue();
      });
      try {
        await launch.click();
        await note.and(owner.locator(":focus")).waitFor();
        await form.getByText("Private · You and Test producer", { exact: true }).waitFor();
        await note.fill(rejectedReason);
        const request = owner.waitForRequest(isAcceptance);
        const response = owner.waitForResponse(response => isAcceptance(response.request()));
        await submit.click();
        const captured = (await request).postDataJSON();
        assert.equal(captured.data.completionEventId, f.first.eventId);
        assert.equal(captured.data.evidenceVersion, f.first.evidenceVersion);
        assert.equal(captured.data.expectedRevision, f.item().revision);
        second = f.replace(f.first);
        release.resolve();
        const refused = await response;
        assert.equal(refused.status(), 409);
        assert.equal((await refused.json()).error.code, "private_decision_changed");
        await form.getByText("The submission changed. Your reason is still here.", { exact: true }).waitFor();
        assert.equal(await note.inputValue(), rejectedReason);
        assert.deepEqual(f.decisions(), []);
        assert.throws(() => f.privateNote(captured.data.sourceMessageId), { code: "message_not_found" });
      } finally {
        release.resolve();
      }
      await owner.unroute(acceptanceURL);
    } else {
      second = f.replace(f.first);
    }

    await latest.waitFor();
    await owner.getByText("Earlier submission", { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, f.exactHash(f.first.eventId));
    assert.equal(await owner.getByText(originalBody, { exact: true }).isVisible(), true);
    assert.equal(await owner.getByText(revisedBody, { exact: true }).count(), 0);
    assert.equal(await accepted.count(), 0);
    await latest.press("Enter");
    await owner.getByText(revisedBody, { exact: true }).waitFor();
    assert.equal(new URL(owner.url()).hash, f.exactHash(second.eventId));
    await launch.click();
    await note.fill(reason);
    if (width === 320) await owner.screenshot({ path: "test-results/authenticated-result-acceptance-form-320.png" });
    const basis = f.item().revision;
    const posts = [], replies = [];
    await owner.route(acceptanceURL, async route => {
      if (!isAcceptance(route.request())) return route.continue();
      posts.push({ raw: route.request().postData(), auth: route.request().headers()["x-project-room-auth"] });
      const response = await route.fetch();
      replies.push({ status: response.status(), value: await response.json() });
      if (width === 320 && posts.length === 1) return route.abort("failed");
      await route.fulfill({ response });
    });
    await submit.click();
    if (width === 320) {
      const retry = form.getByRole("button", { name: "Retry same acceptance", exact: true });
      await retry.waitFor();
      assert.equal(f.decisions().length, 1, "the lost response follows an accepted write");
      await owner.reload();
      await retry.waitFor();
      assert.equal(await note.inputValue(), reason);
      await retry.click();
    }
    await form.waitFor({ state: "hidden" });
    await accepted.waitFor();
    if (width === 1280) await owner.getByRole("status").filter({ has: accepted }).and(owner.locator(":focus")).waitFor();
    assert.equal(await owner.getByText("Acceptance recorded.", { exact: true }).count(), 0);
    assert.equal(posts.length, width === 320 ? 2 : 1);
    assert.ok(posts.every(post => post.auth === "account"));
    assert.deepEqual(posts.at(-1), posts[0]);
    assert.ok(replies.every(reply => reply.status >= 200 && reply.status < 300));
    assert.equal(replies[0].value.duplicate, false);
    if (width === 320) {
      assert.equal(replies[1].value.duplicate, true);
      assert.equal(replies[1].value.event.id, replies[0].value.event.id);
    }
    const sent = JSON.parse(posts[0].raw);
    assert.equal(sent.privateDecisionReason, reason);
    assert.deepEqual(sent.data, { workItemId, completionEventId: second.eventId, evidenceVersion: second.evidenceVersion,
      expectedRevision: basis, sourceMessageId: sent.data.sourceMessageId, decision: "approved", reason: "See the private decision note." });
    assert.equal(f.decisions().length, 1);
    assert.deepEqual(f.item().decision, {
      actorId: "owner", decision: "approved", completionEventId: second.eventId, evidenceVersion: second.evidenceVersion,
      reason: "See the private decision note.", eventId: f.decisions()[0].id,
    });
    const rationale = f.privateNote(sent.data.sourceMessageId);
    assert.deepEqual([rationale.authorId, rationale.toMemberId, rationale.body], ["owner", "producer", reason]);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    await owner.screenshot({ path: `test-results/authenticated-result-acceptance-${width}.png` });

    await owner.goto(f.candidate + f.exactHash(f.first.eventId));
    await owner.getByText(originalBody, { exact: true }).waitFor();
    await owner.getByText("Earlier submission", { exact: true }).waitFor();
    assert.equal(await launch.count(), 0);
    assert.equal(await accepted.count(), 0);

    const outsider = await f.signIn("guest");
    await outsider.goto(f.candidate + f.exactHash(second.eventId));
    await outsider.getByText("Result unavailable.", { exact: true }).waitFor();
    assert.equal(await outsider.getByRole("button", { name: "Accept revision", exact: true }).count(), 0);
    assert.equal(await outsider.getByText(reason, { exact: false }).count(), 0);
    const slot = await (await outsider.request.get(`${f.origin}/api/account-session`)).json();
    assert.equal(slot.authenticated, true);
    const params = new URLSearchParams({ workItemId, completionEventId: second.eventId });
    const denied = await outsider.request.get(`${f.origin}/api/rooms/${roomId}/work-result?${params}`, {
      headers: { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding },
    });
    assert.equal(denied.status(), 403);
    assert.equal((await denied.text()).includes(reason), false);
    assert.deepEqual(f.errors, []);
  });
}
