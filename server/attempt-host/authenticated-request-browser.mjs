import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { createRoomServer } from "../http.mjs";
import { initialRoom } from "../bootstrap.mjs";
import { RoomStore } from "../store.mjs";
import { event } from "../../src/events.js";
import { requestPreviewAssets } from "../request-preview-assets.mjs";

test("the React task card uses the real account and exact Stop route", { timeout: 45000 }, async t => {
  const fixture = createAcceptanceFixture({ dmConsent: true });
  const { store, keys } = fixture;
  const roomId = "commons", requestId = "authenticated-card-request";
  const publicBody = "Disposable test room. Try a reply and a reaction; no real conversation is affected.";
  const privateBody = "Review the private parser notes.";
  const { event: opening, sequence: openingSequence } = store.command(keys.owner, roomId, { id: "open-authenticated-card", type: "message.posted", data: {
    messageId: requestId, toMemberId: "producer", body: privateBody, requestKind: "reply",
  } });
  const report = action => store.requestRuns.apply(keys.producer, roomId, {
    action, requestMessageId: requestId, expectedRequestRevision: 0, contextEventId: opening.id, attemptId: "owning-native-turn",
  });
  for (const action of ["claim", "activity", "interruptible"]) report(action);
  const expectedControl = store.requestRuns.list(keys.owner, roomId, null, [requestId]).runs[requestId].control.id;

  const server = createRoomServer({ store, streamInterval: 60, requestPreviewEnabled: true });
  const browser = await chromium.launch({ ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  t.after(async () => {
    await browser.close();
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close(); await rm(fixture.directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function candidatePage(who, { width = 320, selected = true } = {}) {
    const page = await browser.newPage({ viewport: { width, height: 700 } });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    if (who) {
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[who], roomId);
    }
    const pageResponse = await page.goto(`${origin}/request-preview/?room=${roomId}${selected ? `&request=${requestId}` : ""}`);
    assert.equal(pageResponse.status(), 200);
    const csp = pageResponse.headers()["content-security-policy"];
    assert.match(csp, /default-src 'none'; script-src 'self'; style-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    return page;
  }

  const timeline = page => page.getByRole("list", { name: "Room messages", exact: true });
  const panel = page => page.getByRole("region", { name: "Private request", exact: true });
  const task = page => panel(page).getByRole("article", { name: "Reply request", exact: true });
  const editor = page => page.getByRole("textbox", { name: /^Message room / });
  async function checkRoomMessages(page) {
    await timeline(page).getByText(publicBody, { exact: true }).waitFor();
    assert.equal(await timeline(page).getByText(privateBody, { exact: true }).count(), 0);
  }

  const errors = [];
  const anonymous = await candidatePage();
  await anonymous.getByText("Sign in to open this request.").waitFor();
  assert.equal(await anonymous.getByText(privateBody, { exact: true }).count(), 0);
  for (const width of [320, 1280]) {
    const guest = await candidatePage("guest", { width });
    await guest.getByText("Request unavailable.").waitFor();
    assert.equal(await guest.getByText(privateBody, { exact: true }).count(), 0);
    assert.equal(await guest.getByRole("button", { name: "Stop agent" }).count(), 0);
    await timeline(guest).waitFor({ state: "hidden" });
    await guest.getByRole("button", { name: "Back to room", exact: true }).click();
    await checkRoomMessages(guest);
    await guest.close();
  }

  const desktop = await candidatePage("owner", { width: 1280 });
  await task(desktop).getByText(privateBody, { exact: true }).waitFor();
  await editor(desktop).waitFor({ state: "hidden" });
  await timeline(desktop).waitFor({ state: "hidden" });
  assert.equal(await desktop.locator("header > h1:visible").count(), 1);
  assert.equal(await desktop.getByText(privateBody, { exact: true }).count(), 1);
  await desktop.screenshot({ path: "test-results/authenticated-room-1280.png" });
  await desktop.getByRole("button", { name: "Back to room", exact: true }).click();
  await checkRoomMessages(desktop);
  await desktop.screenshot({ path: "test-results/authenticated-conversation-1280.png" });
  await desktop.close();

  const owner = await candidatePage("owner", { selected: false });
  await checkRoomMessages(owner);
  const draft = "Keep this separate conversation draft.";
  await editor(owner).fill(draft);
  await editor(owner).evaluate(node => node.setSelectionRange(4, 9, "backward"));
  const originalEditor = await editor(owner).elementHandle();
  const open = owner.getByRole("navigation", { name: "Private requests", exact: true })
    .getByRole("button", { name: "Open request to Test producer", exact: true });
  const history = owner.getByText("Requests", { exact: true });
  await history.click();
  await open.click();
  await task(owner).getByText(privateBody, { exact: true }).waitFor();
  await editor(owner).waitFor({ state: "hidden" });
  assert.equal(await originalEditor.evaluate(node => node.isConnected), true, "opening a private request keeps the draft editor mounted");
  assert.equal(await owner.getByText(privateBody, { exact: true }).count(), 1);
  await owner.getByRole("button", { name: "Back to room", exact: true }).click();
  await checkRoomMessages(owner);
  assert.equal(new URL(owner.url()).searchParams.has("request"), false);
  assert.equal(await editor(owner).inputValue(), draft);
  assert.deepEqual(await editor(owner).evaluate(node => [node === globalThis.document.activeElement,
    node.selectionStart, node.selectionEnd, node.selectionDirection]), [true, 4, 9, "backward"]);
  await owner.screenshot({ path: "test-results/authenticated-room-320.png" });
  await history.click();
  await open.click();

  const stop = task(owner).getByRole("button", { name: "Stop agent", exact: true });
  await stop.waitFor({ timeout: 12000 });
  assert.equal(await task(owner).getByRole("status").textContent(), "Agent started · Test producer");
  await owner.screenshot({ path: "test-results/authenticated-task-card-320.png" });
  const posted = owner.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/request-runs"));
  await stop.press("Enter");
  const command = await posted;
  assert.deepEqual(command.postDataJSON(), { action: "stop", requestMessageId: requestId, controlId: expectedControl,
    expectedRequestRevision: 0, contextEventId: opening.id });
  assert.equal(command.headers()["x-project-room-auth"], "account");
  assert.equal((await command.response()).status(), 200);
  const pending = task(owner).getByRole("status").filter({ hasText: "Stop requested" });
  await pending.waitFor();
  assert.equal(await pending.evaluate(node => globalThis.document.activeElement === node), true);
  report("interrupted");
  await task(owner).getByRole("status").filter({ hasText: "Agent turn interrupted" }).waitFor();
  assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
  assert.equal(store.room(roomId).state.replyRequests[requestId].status, "open");

  const answerBody = "The parser notes name the blank-quantity regression and its test.";
  store.command(keys.producer, roomId, { id: "answer-authenticated-card", type: "message.posted", data: {
    messageId: "authenticated-card-answer", body: answerBody, toMemberId: "owner", replyToId: requestId,
    workItemId: null, responseToRequestId: requestId, expectedRequestRevision: 0, responseOutcome: "answered",
    contextEventId: opening.id, contextSequence: openingSequence,
  } });
  await panel(owner).getByRole("region", { name: "Agent reply", exact: true }).getByText(answerBody, { exact: true }).waitFor();
  assert.equal(await owner.getByText(answerBody, { exact: true }).count(), 1);
  await owner.getByRole("button", { name: "Back to room", exact: true }).click();
  await checkRoomMessages(owner);
  assert.equal(await timeline(owner).getByText(answerBody, { exact: true }).count(), 0);
  await history.click();
  await open.click();
  await panel(owner).getByRole("region", { name: "Agent reply", exact: true }).waitFor();

  // Revoke this browser account slot through the same route another tab uses.
  const slot = await (await owner.request.get(`${origin}/api/account-session`)).json();
  const signedOut = await owner.request.delete(`${origin}/api/account-session`, {
    headers: { Origin: origin, "X-CSRF-Token": slot.csrf, "X-Session-Binding": slot.sessionBinding },
    data: { expectedSessionRevision: slot.sessionRevision },
  });
  assert.equal(signedOut.status(), 200);
  await owner.getByText("Sign in to open this request.").waitFor();
  assert.equal(await owner.getByText(privateBody, { exact: true }).count(), 0);
  assert.equal(await owner.getByText(answerBody, { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});

test("the authenticated composer preserves a lost send and retries the exact namesake request", { timeout: 45000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "room-authenticated-compose-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  const roomId = "commons";
  const namesakes = ["review-linux", "review-mac"];
  store.initialize([...initialRoom(), ...namesakes.map(memberId => event({ roomId, actorId: "owner", type: "member.added", data: {
    memberId, displayName: "Review agent", kind: "agent", permissions: [], accountableHumanId: "owner",
  } }))], { representation: "normalized-current-v1" });
  const ownerKey = store.issueAccessKey(roomId, "owner");
  const server = createRoomServer({ store, streamInterval: 60, requestPreviewEnabled: true });
  const browser = await chromium.launch({ ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  t.after(async () => {
    await browser.close(); server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close(); await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.goto(`${origin}/?room=${roomId}`);
  await signInFixtureInPlace(page, store, ownerKey, roomId);
  const cspViolations = [];
  await page.exposeFunction("reportPreviewCspViolation", rule => cspViolations.push(rule));
  await page.addInitScript(() => globalThis.document.addEventListener("securitypolicyviolation", event => {
    globalThis.window.reportPreviewCspViolation(event.violatedDirective);
  }));
  await page.goto(`${origin}/request-preview/?room=${roomId}`);
  const destination = page.getByRole("button", { name: "Message destination", exact: true });
  const audiences = page.getByRole("group", { name: "Message destination", exact: true });
  await destination.click();
  await audiences.getByRole("button", { name: "Private ask", exact: true }).click();
  await audiences.waitFor({ state: "hidden" });
  const editor = page.getByRole("textbox", { name: "Message to an agent" });
  const draft = "Check the exact parser revision and cite what changed.";
  await editor.fill(draft);
  await page.getByRole("button", { name: "Choose an agent", exact: true }).click();
  await page.getByRole("button", { name: "Review agent (review-linux)", exact: true }).click();
  const target = page.getByRole("textbox", { name: "Message to Review agent (review-linux)", exact: true });
  assert.equal(await target.inputValue(), draft);
  assert.equal(await target.evaluate(node => globalThis.document.activeElement === node), true);
  assert.equal(await target.evaluate(node => node.scrollHeight <= node.clientHeight + 1), true);
  assert.equal(await destination.innerText(), "Private");
  const recipient = page.getByRole("button", { name: "Change agent: Review agent (review-linux)", exact: true });
  const privateLabel = await recipient.evaluate(button => {
    const label = button.firstElementChild;
    const range = globalThis.document.createRange();
    range.selectNodeContents(label);
    const lines = Array.from(range.getClientRects());
    const bounds = button.getBoundingClientRect();
    return { lines: lines.length, clipped: lines.some(line => line.left < bounds.left - 1 || line.right > bounds.right + 1
      || line.top < bounds.top - 1 || line.bottom > bounds.bottom + 1), text: label.textContent };
  });
  assert.equal(privateLabel.text, "Review agent (review-linux)");
  assert.equal(privateLabel.clipped, false);
  assert.ok(privateLabel.lines > 0 && privateLabel.lines <= 3, `private recipient fits in 3 lines: ${privateLabel.lines}`);
  const send = page.getByRole("button", { name: "Send privately to Review agent (review-linux)", exact: true });
  const sendBounds = await send.boundingBox();
  assert.ok(sendBounds && sendBounds.x >= 0 && sendBounds.x + sendBounds.width <= 320);
  await send.locator("svg").waitFor();
  assert.equal(await send.innerText(), "");
  assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: "test-results/authenticated-compose-320.png" });
  const posts = [];
  await page.route(`${origin}/api/rooms/${roomId}/commands`, async route => {
    const payload = route.request().postDataJSON();
    if (payload?.data?.requestKind !== "reply") return route.continue();
    posts.push(payload);
    const receipt = await route.fetch();
    assert.equal(receipt.ok(), true);
    if (posts.length === 1) return route.abort("failed");
    assert.equal((await receipt.json()).duplicate, true);
    return route.fulfill({ response: receipt });
  });
  await target.press("Enter");
  const retry = page.getByRole("button", { name: "Retry original request" });
  await retry.waitFor();
  assert.equal(await destination.isEnabled(), false);
  assert.equal(await page.getByRole("textbox").count(), 0, "uncertain send stays pinned to its original draft and recipient");
  assert.equal(posts[0]?.data.toMemberId, namesakes[0]);
  assert.equal(posts[0]?.data.replyToId, null);
  await page.reload();
  await retry.click();
  await page.getByRole("article", { name: "Reply request" }).getByText(draft).waitFor();
  assert.deepEqual(posts, [posts[0], posts[0]]);
  const requestId = posts[0].data.messageId;
  assert.equal(new URL(page.url()).searchParams.get("request"), requestId);
  const records = store.replyRequests.list(ownerKey, roomId, { direction: "outgoing" }).requests;
  assert.deepEqual(records.map(record => [record.id, record.recipientId]), [[requestId, namesakes[0]]]);
  await page.goBack();
  assert.equal(await target.inputValue(), "", "confirmed exact send clears only its recipient's draft");

  await page.unroute(`${origin}/api/rooms/${roomId}/commands`);
  store.dmConsents.block(roomId, namesakes[0], "owner");
  const blockedDraft = "Check the next parser revision.";
  await target.fill(blockedDraft);
  const denied = page.waitForResponse(response => response.url().endsWith("/commands") && response.request().method() === "POST");
  await target.press("Enter");
  assert.equal((await denied).status(), 403);
  await page.getByRole("alert").filter({ hasText: "Your draft is still here" }).waitFor();
  assert.equal(await target.inputValue(), blockedDraft);
  assert.equal(await retry.count(), 0, "a definite consent refusal does not lock an uncertain retry");
  assert.deepEqual(cspViolations, []);
});


test("the serving app exposes only the opted-in request preview assets", { timeout: 10000 }, async t => {
  const fixture = createAcceptanceFixture();
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      server.closeStreams(); server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    fixture.store.close();
    await rm(fixture.directory, { recursive: true, force: true });
  });
  const boot = async requestPreviewEnabled => {
    const server = createRoomServer({ store: fixture.store, requestPreviewEnabled });
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  };
  const enabled = await boot(true), disabled = await boot(false);
  const redirect = await fetch(`${enabled}/request-preview?room=commons`, { redirect: "manual" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), "/request-preview/?room=commons");
  for (const [path, [, type]] of requestPreviewAssets) {
    const [head, asset, hidden] = await Promise.all([
      fetch(`${enabled}${path}`, { method: "HEAD", redirect: "manual" }),
      fetch(`${enabled}${path}`, { redirect: "manual" }), fetch(`${disabled}${path}`, { redirect: "manual" }),
    ]);
    assert.equal(head.status, 200, path);
    assert.equal(await head.text(), "");
    assert.equal(asset.status, 200, path);
    assert.ok(asset.headers.get("content-type")?.startsWith(type), path);
    assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
    assert.equal(hidden.status, 404, path);
    const content = await asset.text();
    assert.ok(content.length > 0, path);
    if (type === "text/html") assert.match(content, /src="\.\/preview\.js"/);
    if (path.endsWith("DEPENDENCY-LICENSES.md")) assert.match(content, /Block Buzz App[\s\S]+Tabler Icons/u);
  }
  for (const path of ["/request-preview/unknown.js", "/web/request-preview/preview.js", "/api/chat-first"]) {
    assert.equal((await fetch(`${enabled}${path}`)).status, 404, path);
  }
  assert.equal((await fetch(`${enabled}/request-preview/`, { method: "POST", headers: { Origin: enabled } })).status, 404);
});
