import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { hostReplyBody } from "../../client/host-result.mjs";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { closeSettings, openConversation, openSettings, openWorkFromSearch } from "../../scripts/room-chrome.mjs";
import { event, EVENT_TYPES as T } from "../../src/events.js";
import { initialRoom } from "../bootstrap.mjs";
import { defaultServerArgs } from "../boot-options.mjs";
import { createRoomServer } from "../http.mjs";
import { RoomStore } from "../store.mjs";
import { textVersion } from "../text-results.mjs";

const exec = promisify(execFile);
const roomId = "commons";
const workId = "normal-code-review-work";
const title = "Review private age parser";
const firstLine = "return Number(value ?? 'first-exact');";
const secondLine = "return value == null ? 'second-exact' : Number(value);";
const modulePath = "/room-code-review/review.js";

async function normalizedFixture() {
  const directory = await mkdtemp(join(tmpdir(), "normal-code-review-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  try {
    const members = [
      ["guest", "human", []], ["producer", "agent", ["accept_work", "complete_work"]], ["reviewer", "agent", ["verify"]],
    ];
    store.initialize([...initialRoom(roomId), ...members.map(([memberId, kind, permissions]) => event({
      roomId, actorId: "owner", type: T.MEMBER_ADDED, data: { memberId, kind, permissions, displayName: `Test ${memberId}` },
    }))], { representation: "normalized-current-v1" });
    const keys = Object.fromEntries(["owner", ...members.map(([id]) => id)].map(id => [id, store.issueAccessKey(roomId, id)]));
    return { store, keys, directory };
  } catch (error) {
    store.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function gitResults(directory) {
  const repo = join(directory, "repo");
  await mkdir(repo);
  const files = Array.from({ length: 9 }, (_, i) => `lib${String(i).padStart(2, "0")}/parser.mjs`);
  for (const file of files) await mkdir(join(repo, file, ".."), { recursive: true });
  async function git(...args) {
    return (await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "core.autocrlf=false",
      "-c", "user.name=Room Fixture", "-c", "user.email=room@example.invalid", ...args], { cwd: repo })).stdout;
  }
  async function commit(line, subject) {
    for (const [index, file] of files.entries()) {
      await writeFile(join(repo, file), `export function parseQuantity${index}(value) {\n  ${line}\n}\n`);
    }
    await git("add", "--", ...files);
    await git("commit", "-qm", subject);
    return (await git("rev-parse", "HEAD")).trim();
  }
  await git("init", "-q");
  const baseRevision = await commit("return Number(value);", "Initial parser");
  async function result(line, summary) {
    const revision = await commit(line, summary);
    const patch = await git("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", baseRevision, revision);
    assert.match(patch, /^diff --git /);
    return { revision, body: hostReplyBody({ body: summary, codeResult: {
      repositoryUrl: "https://example.invalid/room/normal-code-review", baseRevision, revision, patch, files, checks: [],
    } }) };
  }
  return [await result(firstLine, "Original age parser"), await result(secondLine, "Corrected age parser")];
}

for (const width of [320, 1280]) {
  test(`ordinary signed-in Room renders the opt-in exact private Git result at ${width}px`, { timeout: 60000 }, async t => {
    const { store, keys, directory } = width === 1280 ? await normalizedFixture() : createAcceptanceFixture({ dmConsent: true });
    const [a, b] = await gitResults(directory);
    let server, browser;
    async function start(enabled, port = 0) {
      const env = enabled ? { ROOM_CODE_REVIEW_ENABLED: "1" } : {};
      const runtime = process.env.ROOM_CODE_REVIEW_PACKAGE_PATH;
      const root = runtime && pathToFileURL(`${runtime}/`);
      const boot = root ? (await import(new URL("server/boot-options.mjs", root))).defaultServerArgs : defaultServerArgs;
      const serve = root ? (await import(new URL("server/http.mjs", root))).createRoomServer : createRoomServer;
      const current = serve(boot({ store, env, streamInterval: 60 }));
      await new Promise((resolve, reject) => current.listen(port, "127.0.0.1", resolve).once("error", reject));
      return current;
    }
    async function stop() {
      if (!server?.listening) return;
      server.closeStreams();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    t.after(async () => {
      await browser?.close();
      await stop();
      store.close();
      await rm(directory, { recursive: true, force: true });
    });
    const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
    const item = () => store.workContext(keys.owner, roomId, workId).work;
    const change = (actor, type, data = {}) => send(actor, type, { ...data, workItemId: workId, expectedRevision: item().revision });
    send("owner", T.WORK_PROPOSED, { workItemId: workId, title, definitionOfDone: "Check exact Git evidence.", mode: "read",
      accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
    change("producer", T.WORK_ACCEPTED);
    change("producer", T.WORK_STARTED);
    function complete(result) {
      const messageId = randomUUID();
      const evidence = send("producer", T.MESSAGE_POSTED, { messageId, workItemId: workId, toMemberId: "owner", body: result.body });
      change("producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: messageId, evidenceMessageEventId: evidence.event.id,
        previousCompletionEventId: item().receipt?.eventId ?? null, evidenceVersion: textVersion(result.body), producerId: "producer",
        summary: "Check exact Git evidence", nextAction: "Inspect the submitted patch." });
      return item().receipt;
    }
    const old = complete(a);
    const plainId = "normal-plain-review-work";
    const plainBody = "A plain text result belongs in the existing reader.\n".repeat(30);
    const plain = (actor, type, data = {}) => {
      const revision = type === T.WORK_PROPOSED ? undefined : store.workContext(keys.owner, roomId, plainId).work.revision;
      return send(actor, type, { ...data, workItemId: plainId, ...(revision ? { expectedRevision: revision } : {}) });
    };
    plain("owner", T.WORK_PROPOSED, { title: "Plain fixture result", definitionOfDone: "Provide text.", mode: "read",
      accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
    plain("producer", T.WORK_ACCEPTED);
    plain("producer", T.WORK_STARTED);
    const text = send("producer", T.MESSAGE_POSTED, { workItemId: plainId, messageId: "plain-result-message", body: plainBody, toMemberId: "owner" });
    plain("producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: "plain-result-message",
      evidenceMessageEventId: text.event.id, previousCompletionEventId: null, evidenceVersion: textVersion(plainBody), producerId: "producer",
      summary: "Plain fixture result", nextAction: "Read the text." });
    const plainReceipt = store.workContext(keys.owner, roomId, plainId).work.receipt;
    server = await start(true);
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    const exact = (receipt, id = workId) => `${origin}/?room=${roomId}#pr-record/result/${id}/${receipt.eventId}`;
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    const pageErrors = [], navigations = [];
    async function enter(who, { worker = false, storageState, assetRequests } = {}) {
      const page = await browser.newPage({ viewport: { width, height: 750 }, storageState });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => pageErrors.push(error.message));
      if (assetRequests) page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/room-code-review/")) assetRequests.push(pathname);
      });
      page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(new URL(frame.url()).pathname); });
      if (worker) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
      await page.goto(origin);
      if (!storageState) await signInFixtureInPlace(page, store, keys[who], roomId);
      await page.locator("#main").waitFor({ state: "visible" });
      return page;
    }
    const codeRequests = [];
    const owner = await enter("owner", { assetRequests: codeRequests });
    assert.deepEqual(codeRequests, [], "starting the usual workspace does not load the code review bundle");
    assert.equal(await owner.request.get(`${origin}/request-preview/`).then(response => response.status()), 404);
    await owner.goto(exact(plainReceipt, plainId));
    await owner.locator("#result-body").getByText("A plain text result", { exact: false }).waitFor();
    assert.deepEqual(codeRequests, [], "plain text stays in the normal reader without requesting review assets");
    await owner.goto(`${origin}/?room=${roomId}#pr-view/conversation`);
    const composer = owner.locator("#message-input");
    await openConversation(owner);
    await composer.fill("Unsent ordinary room draft");
    const card = await openWorkFromSearch(owner, workId, title);
    const read = card.locator("[data-read-result]");
    await read.press("Enter");
    const code = owner.getByRole("region", { name: "Code changes", exact: true });
    function changedLine(region, text) { return region.locator('[data-change="add"] code').filter({ hasText: text }); }
    await changedLine(code, firstLine).first().waitFor();
    assert.equal(await changedLine(code, secondLine).count(), 0);
    assert.equal(await code.getByRole("button", { name: /Comment on/ }).count(), 0);
    assert.equal(await owner.locator("#result-exact-text").evaluate(el => el.open), false);
    assert.equal(await owner.locator("#result-body").textContent(), a.body);
    assert.equal(await owner.locator("#result-dialog").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    const detailsToggle = owner.locator("#result-review-details > summary");
    const criteria = owner.locator("#result-work-criteria");
    assert.equal(await criteria.isVisible(), false);
    await detailsToggle.press("Enter");
    assert.equal(await criteria.isVisible(), true);
    await detailsToggle.press("Space");
    assert.equal(await criteria.isVisible(), false);
    const reportedDetails = owner.locator("#result-code-review").getByText("Reported submission details", { exact: true });
    await reportedDetails.press("Enter");
    await owner.locator("#result-code-review").getByText(a.revision, { exact: true }).waitFor();
    assert.equal(await owner.locator("#result-dialog").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await reportedDetails.press("Enter");
    if (process.env.ROOM_CODE_REVIEW_CAPTURE_DIR) {
      await mkdir(process.env.ROOM_CODE_REVIEW_CAPTURE_DIR, { recursive: true });
      await owner.screenshot({ path: join(process.env.ROOM_CODE_REVIEW_CAPTURE_DIR, `normal-room-code-review-${width}.png`) });
    }
    assert.equal(codeRequests.includes("/room-code-review/ReviewFilePicker.js"), false);
    const pane = owner.locator("#result-dialog");
    const shelf = path => code.locator("details").filter({ has: owner.getByText(path, { exact: true }) });
    const nearby = shelf("lib01/parser.mjs");
    const originalScroll = await pane.evaluate(node => node.scrollTop);
    await nearby.locator("summary").click();
    await nearby.locator('[data-change="delete"]').first().waitFor();
    assert.equal(await pane.evaluate(node => node.scrollTop), originalScroll, "opening an already visible change does not scroll");
    const documentTop = await owner.evaluate(() => globalThis.window.scrollY);
    const composerTop = await composer.evaluate(node => node.getBoundingClientRect().top);
    await code.getByRole("button", { name: "Jump to file" }).click();
    const query = code.getByRole("combobox", { name: "Search changed files" });
    await query.fill("lib03/parser.mjs");
    await query.press("Enter");
    const target = code.locator("details").filter({ has: owner.getByText("lib03/parser.mjs", { exact: true }) });
    await changedLine(target, firstLine).waitFor();
    assert.equal(await target.locator("summary").evaluate(node => globalThis.document.activeElement === node), true);
    assert.equal(await owner.evaluate(() => globalThis.window.scrollY), documentTop);
    assert.equal(await composer.evaluate(node => node.getBoundingClientRect().top), composerTop);
    const previousFile = shelf("lib07/parser.mjs");
    const previous = previousFile.locator("summary");
    const adjacent = shelf("lib08/parser.mjs");
    const adjacentHeader = adjacent.locator("summary");
    await previous.click();
    await previousFile.locator('[data-change="delete"]').first().waitFor();
    await adjacentHeader.evaluate(node => {
      const reader = node.closest("#result-dialog");
      const box = node.getBoundingClientRect();
      const bottom = reader.getBoundingClientRect().top + reader.clientTop + reader.clientHeight;
      reader.scrollTop += box.bottom - (bottom - 2);
    });
    await previous.evaluate(node => node.focus({ preventScroll: true }));
    const beforeReveal = await pane.evaluate(node => node.scrollTop);
    if (width >= 1100) {
      await owner.keyboard.press("Tab");
      assert.equal(await adjacentHeader.evaluate(node => globalThis.document.activeElement === node), true);
      await owner.keyboard.press("Enter");
    } else {
      await adjacentHeader.click();
    }
    const firstChangedRow = adjacent.locator('[data-change="delete"]').first();
    await firstChangedRow.waitFor();
    await owner.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    const position = await firstChangedRow.evaluate(node => {
      const reader = node.closest("#result-dialog");
      return { bottom: node.getBoundingClientRect().bottom, readerBottom: reader.getBoundingClientRect().top + reader.clientTop + reader.clientHeight,
        scrollTop: reader.scrollTop, maxScroll: reader.scrollHeight - reader.clientHeight };
    });
    assert.ok(position.bottom <= position.readerBottom + 1,
      `expanding an adjacent file reveals its first changed row: ${JSON.stringify({ beforeReveal, ...position })}`);
    assert.ok(position.scrollTop > beforeReveal);
    assert.equal(await owner.evaluate(() => globalThis.window.scrollY), documentTop);
    assert.equal(await composer.evaluate(node => node.getBoundingClientRect().top), composerTop);
    assert.equal(await adjacentHeader.evaluate(node => globalThis.document.activeElement === node), true);
    await owner.keyboard.press("Shift+Tab");
    assert.equal(await previous.evaluate(node => globalThis.document.activeElement === node && node.parentElement.open), true);
    const back = owner.locator("#close-result");
    assert.ok(await back.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(globalThis.document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), "the return control remains directly reachable after jumping");
    if (width >= 1100) {
      const handle = owner.locator("#result-resize");
      assert.ok(await handle.evaluate(node => {
        const box = node.getBoundingClientRect();
        return [0.1, 0.9].every(fraction =>
          globalThis.document.elementFromPoint(box.x + box.width / 2, box.top + box.height * fraction) === node);
      }), "the resize handle remains reachable along the dock edge");
    }
    assert.ok(codeRequests.includes("/room-code-review/ReviewFilePicker.js"));
    await owner.locator("#close-result").click();
    assert.equal(await read.evaluate(node => globalThis.document.activeElement === node), true);
    await openConversation(owner);
    assert.equal(await composer.inputValue(), "Unsent ordinary room draft");
    await openSettings(owner);
    await closeSettings(owner);
    await owner.goto(exact(old));
    await changedLine(code, firstLine).first().waitFor();
    change("reviewer", T.VERIFICATION_RECORDED, { result: "fail", completionEventId: old.eventId,
      evidenceVersion: old.evidenceVersion, summary: "Distinguish absent input.", nextAction: "Correct the missing branch." });
    change("producer", T.WORK_BLOCKER_RESOLVED, { resolution: "Updated the missing branch." });
    change("producer", T.WORK_STARTED);
    const newest = complete(b);
    await owner.waitForFunction(() => globalThis.document.querySelector("#result-status").textContent.includes("Earlier result"));
    assert.equal(await changedLine(code, firstLine).first().isVisible(), true);
    assert.equal(await changedLine(code, secondLine).count(), 0);
    const guest = await enter("guest");
    const guestAssets = [];
    guest.on("request", request => { if (new URL(request.url()).pathname === modulePath) guestAssets.push(request.url()); });
    for (const receipt of [old, newest]) {
      await guest.goto(exact(receipt));
      await guest.locator("#result-status").getByText("Exact text unavailable.", { exact: false }).waitFor();
      assert.equal(await guest.locator("#result-body").textContent(), "");
    }
    assert.deepEqual(guestAssets, []);

    if (width === 320) {
      send("producer", T.MESSAGE_DELETED, { messageId: old.nativeText.messageId, expectedMessageRevision: 0 });
      await owner.locator("#result-status").getByText("Text withdrawn", { exact: false }).waitFor();
      assert.equal(await code.count(), 0);
      assert.equal(await owner.locator("#result-body").textContent(), "");
      for (const missingPath of [modulePath, "/room-code-review/review.css"]) {
        const failed = await enter("owner", { storageState: await owner.context().storageState() });
        await failed.route(`**${missingPath}`, route => route.fulfill({ status: 404, body: "Missing asset" }));
        const missing = failed.waitForResponse(response => new URL(response.url()).pathname === missingPath && response.status() === 404);
        await failed.goto(exact(newest));
        await missing;
        await failed.locator("#result-code-review").waitFor({ state: "detached" });
        await failed.locator("#result-body").getByText(secondLine, { exact: false }).waitFor();
        assert.equal(await failed.locator("#result-body").textContent(), b.body);
        assert.equal(await failed.locator("#result-review-details").evaluate(el => el.open), true);
      }
    } else {
      const workerAssets = [];
      const worker = await enter("owner", { worker: true, assetRequests: workerAssets, storageState: await owner.context().storageState() });
      await worker.evaluate(async () => { await globalThis.navigator.serviceWorker.ready; });
      await worker.goto(exact(newest));
      await changedLine(worker.getByRole("region", { name: "Code changes", exact: true }), secondLine).first().waitFor();
      assert.equal(await worker.evaluate(() => Boolean(globalThis.navigator.serviceWorker.controller)), true);
      await stop();
      server = await start(false, port);
      const requestsBeforeRollback = workerAssets.length;
      await worker.reload();
      await worker.locator("#result-body").getByText(secondLine, { exact: false }).waitFor();
      assert.equal(await worker.locator('meta[name="room-code-review"]').count(), 0);
      assert.equal(await worker.locator("#result-code-review").count(), 0);
      assert.equal(workerAssets.length, requestsBeforeRollback);
      assert.equal(await worker.request.get(`${origin}${modulePath}`).then(response => response.status()), 404);
    }
    assert.ok(navigations.every(path => path === "/"));
    assert.deepEqual(pageErrors, []);
  });
}
