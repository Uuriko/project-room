import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { publishManagedPatch } from "../../client/managed-patch-publication.mjs";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { EVENT_TYPES as T } from "../../src/events.js";
import { parseReportedPatchAttachment } from "../../src/work-packet.js";
import { createRoomServer } from "../http.mjs";
import { issueSpendGrantRoute } from "../spend-grants.mjs";
import { textVersion } from "../text-results.mjs";

const exec = promisify(execFile);
const roomId = "commons";
const workItemId = "private-attached-parser-patch";
const requestId = "private-attached-parser-request";
const parserFile = "parser.mjs";
const casesFile = "quantities.tsv";
const extras = Array.from({ length: 10 }, (_, index) => `samples/group-${String(index + 1).padStart(2, "0")}/config.txt`);
const targetFile = extras.at(-1);
const secondTargetFile = extras[2];
const adjacentFile = extras.at(-2);
const files = [parserFile, casesFile, ...extras];
const originalLine = 'return Number(value ?? "0");';
const replacementLine = "return value == null ? null : Number(value);";

async function createPatches(directory) {
  const repo = join(directory, "git-attachments");
  await mkdir(repo);
  const git = async (...args) => (await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false",
    "-c", "commit.gpgSign=false", "-c", "user.name=Room Fixture", "-c", "user.email=room@example.invalid", ...args], { cwd: repo })).stdout;
  await git("init", "-q");

  async function commit(line, values, title) {
    const table = Array.from({ length: 130 }, (_, idx) => `${String(idx + 1).padStart(3, "0")}\tParser sample ${idx + 1} – ${values}`);
    await writeFile(join(repo, parserFile), `export function parseQuantity(value) {\n  ${line}\n}\n`);
    await writeFile(join(repo, casesFile), table.join("\n") + "\n");
    for (const [index, path] of extras.entries()) {
      const destination = join(repo, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, `Fixture config ${index + 1}: ${values}\n`);
    }
    await git("add", "--", ...files);
    await git("commit", "-qm", title);
    return (await git("rev-parse", "HEAD")).trim();
  }

  const baseRevision = await commit("return Number(value);", "original input", "Seed parser and sample data");
  async function submission(line, values, title) {
    const revision = await commit(line, values, title);
    const patch = await git("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
      baseRevision, revision, "--", ...files);
    assert.ok(patch.includes(`+  ${line}\n`));
    const bytes = Buffer.from(patch, "utf8");
    assert.ok(bytes.byteLength > 4096 && bytes.byteLength > patch.length);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const result = { body: title, codeResult: { repositoryUrl: "https://example.invalid/room/parser-fixture",
      baseRevision, revision, patch, files, checks: [] } };
    return { line, revision, result, bytes, sha256, values, tail: `Parser sample 130 – ${values}` };
  }
  return { original: await submission(originalLine, "default to zero", "Default blank quantity to zero"),
    replacement: await submission(replacementLine, "report missing value", "Keep missing quantity separate") };
}

for (const width of [320, 1280]) {
  test(`authenticated result uses its exact private Git attachment at ${width}px`, { timeout: 45000 }, async t => {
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
    const { original, replacement } = await createPatches(directory);
    const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
    const item = () => store.room(roomId).state.workItems[workItemId];
    const change = (actor, type, data = {}) => send(actor, type, { workItemId, expectedRevision: item().revision, ...data });

    send("owner", T.WORK_PROPOSED, { workItemId, title: "Review the attached private changes", definitionOfDone: "Review exact Git bytes.",
      mode: "read", accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
    send("owner", T.MESSAGE_POSTED, { messageId: requestId, workItemId, toMemberId: "producer", requestKind: "reply",
      body: "Show the exact private parser patch as a Room file." });
    change("producer", T.WORK_ACCEPTED);
    change("producer", T.WORK_STARTED);
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    issueSpendGrantRoute(store, keys.owner, roomId, { agentId: "producer", capCents: "20", perTxCapCents: "5",
      allowlist: ["room_put_file"] });
    const journalDirectory = join(directory, "publication-journal");
    await mkdir(journalDirectory, { mode: 0o700 });
    const connection = { origin, roomId, memberId: "producer", token: keys.producer };
    async function submit(submission) {
      const expectedRevision = item().revision;
      const published = await publishManagedPatch({ connection, requestMessageId: requestId, expectedRevision,
        journalDirectory, result: submission.result });
      assert.equal(published.status, "recorded");
      const completionId = published.completionEventId;
      const packet = store.workResult(keys.producer, roomId, workItemId, { completionEventId: completionId });
      assert.equal(packet.result.kind, "room_text");
      const { body, messageId } = packet.result.text;
      assert.ok(Buffer.byteLength(body) < 4096 && !body.includes("diff --git"));
      const pin = parseReportedPatchAttachment(body);
      assert.equal(pin.byteLength, submission.bytes.byteLength);
      assert.equal(pin.sha256, submission.sha256);
      return { ...submission, body, messageId, completionId, expectedRevision, fileId: pin.id, operationId: published.operationId };
    }
    const first = await submit(original);

    const candidate = `${origin}/request-preview/?room=${roomId}`;
    const requestURL = `${candidate}&request=${requestId}`;
    const exactHash = submission => `#pr-record/result/${workItemId}/${submission.completionId}`;
    const filesURL = `${origin}/api/rooms/${roomId}/files/`;
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    const errors = [];
    async function signIn(who) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce", hasTouch: width === 320 });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", entry => {
        if (entry.type() === "error" && /Content Security Policy/i.test(entry.text())) errors.push(entry.text());
      });
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[who], roomId);
      return page;
    }
    async function checkFileResponse(response, submission) {
      assert.equal(response.status(), 200);
      assert.equal(response.request().headers()["x-project-room-auth"], "account");
      const result = await response.json();
      assert.equal(result.roomId, roomId);
      const { attachment } = result;
      assert.equal(attachment.id, submission.fileId);
      assert.equal(attachment.messageId, submission.messageId);
      assert.equal(attachment.uploaderId, "producer");
      assert.equal(attachment.state, "committed");
      assert.equal(attachment.sha256, submission.sha256);
      assert.equal(attachment.byteLength, submission.bytes.byteLength);
      assert.equal(attachment.encoding, "base64");
      assert.deepEqual(Buffer.from(attachment.data, "base64"), submission.bytes);
    }

    const owner = await signIn("owner");
    const pickerRequests = [];
    owner.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/ReviewFilePicker.js")) pickerRequests.push(request.url());
    });
    await owner.goto(requestURL);
    const linked = owner.getByRole("button", { name: "View linked result", exact: true });
    const latest = owner.getByRole("button", { name: "View latest", exact: true });
    const firstHeading = owner.getByRole("heading", { name: original.result.body, exact: true });
    const replacementHeading = owner.getByRole("heading", { name: replacement.result.body, exact: true });
    const code = owner.getByRole("region", { name: "Code changes", exact: true });
    const cases = code.getByText(casesFile, { exact: true });
    const jump = code.getByRole("button", { name: "Jump to file", exact: true });
    const search = code.getByLabel("Search changed files", { exact: true });
    const summary = path => code.locator("details.room-review-file > summary").filter({
      has: owner.getByText(path, { exact: true }),
    });
    const target = summary(targetFile);
    const secondTarget = summary(secondTargetFile);
    const focused = owner.locator(":focus");
    const toggleFile = locator => width === 320 ? locator.tap() : locator.click();
    const sample = (index, submission) => code.getByText(`Fixture config ${index}: ${submission.values}`, { exact: false });
    async function visiblePoint(locator, label) {
      const point = await locator.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        const hit = globalThis.document.elementFromPoint(x, y);
        return { x, y, hit: hit === node || (hit !== null && node.contains(hit)) };
      });
      assert.equal(point.hit, true, `${label} must be reachable at (${point.x}, ${point.y}) without scrolling`);
      return point;
    }
    async function openScrolledPicker() {
      const point = await visiblePoint(jump, "file picker in the scrolled review");
      if (width === 320) await owner.touchscreen.tap(point.x, point.y);
      else await owner.mouse.click(point.x, point.y);
      await search.and(focused).waitFor();
      await visiblePoint(search, "file search in the scrolled review");
    }
    async function checkRevisionDisclosure(submission) {
      const disclosure = owner.locator("details.room-code-provenance");
      const toggle = disclosure.getByText("Reported submission details", { exact: true });
      const revision = disclosure.getByText(submission.revision, { exact: true });
      await toggle.waitFor();
      assert.equal(await disclosure.getAttribute("open"), null);
      assert.equal(await owner.getByText(submission.revision, { exact: true }).and(owner.locator(":visible")).count(), 0);
      await toggleFile(toggle);
      await revision.waitFor();
      await toggleFile(toggle);
      await revision.waitFor({ state: "hidden" });
    }
    async function checkTail(submission) {
      await toggleFile(cases);
      const tail = code.getByText(submission.tail, { exact: false });
      await tail.waitFor();
      await toggleFile(cases);
      await tail.waitFor({ state: "detached" });
    }
    const receivedFirst = owner.waitForResponse(response => response.url() === filesURL + first.fileId);
    await linked.press("Enter");
    await firstHeading.and(focused).waitFor();
    await checkFileResponse(await receivedFirst, first);
    await code.getByText(originalLine, { exact: false }).waitFor();
    assert.equal(await owner.getByText(original.result.body, { exact: true }).count(), 1);
    assert.equal(await owner.getByRole("heading", { name: "Submitted code changes", exact: true }).count(), 0);
    await checkTail(first);
    assert.equal(new URL(owner.url()).hash, exactHash(first));
    assert.equal(await code.locator("details.room-review-file > summary").count(), files.length);
    assert.deepEqual(await code.locator("details.room-review-file:has([data-review-line]) > summary").allTextContents(), [parserFile]);
    assert.equal(pickerRequests.length, 0);
    await jump.press("Enter");
    await search.and(focused).waitFor();
    assert.equal(pickerRequests.length, 1);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    await search.fill("config.txt");
    await code.getByRole("option", { name: targetFile, exact: true }).waitFor();
    assert.equal(await code.getByRole("option").count(), extras.length);
    await owner.screenshot({ path: `test-results/authenticated-file-jump-search-${width}.png` });
    await search.press("Escape");
    await search.waitFor({ state: "hidden" });
    await jump.and(focused).waitFor();

    // After opening the result, the targeted file takes three actions: open, type, Enter.
    await jump.press("Enter");
    await search.fill("group-10/config.txt");
    await code.getByRole("option", { name: targetFile, exact: true }).waitFor();
    assert.equal(await code.getByRole("option").count(), 1);
    await search.press("Enter");
    await search.waitFor({ state: "hidden" });
    await target.and(focused).waitFor();
    await sample(10, first).waitFor();
    await owner.screenshot({ path: `test-results/authenticated-file-jump-target-${width}.png` });
    assert.equal(pickerRequests.length, 1);
    assert.deepEqual(await code.locator("details.room-review-file:has([data-review-line]) > summary").allTextContents(),
      [parserFile, targetFile]);
    // Move between distant files without relying on Playwright scrolling the control into view.
    await visiblePoint(target, "first selected file");
    const fileBeforeOpening = await target.boundingBox();
    await openScrolledPicker();
    const fileAfterOpening = await target.boundingBox();
    assert.ok(fileBeforeOpening && fileAfterOpening && Math.abs(fileAfterOpening.y - fileBeforeOpening.y) <= 1,
      "opening the picker leaves the selected file in place");
    await search.fill("group-03/config.txt");
    await code.getByRole("option", { name: secondTargetFile, exact: true }).waitFor();
    await search.press("Enter");
    await search.waitFor({ state: "hidden" });
    await secondTarget.and(focused).waitFor();
    await sample(3, first).waitFor();
    await visiblePoint(secondTarget, "second selected file");
    await visiblePoint(jump, "file picker after the second jump");
    assert.equal(new URL(owner.url()).hash, exactHash(first));
    assert.equal(pickerRequests.length, 1);
    await owner.screenshot({ path: `test-results/authenticated-file-jump-second-${width}.png` });

    await openScrolledPicker();
    await search.press("Escape");
    await search.waitFor({ state: "hidden" });
    await jump.and(focused).waitFor();
    await visiblePoint(jump, "focus returned to Jump after Escape");

    await openScrolledPicker();
    await owner.keyboard.press("Tab");
    await search.waitFor({ state: "hidden" });
    assert.equal(await search.and(focused).count(), 0);
    assert.equal(await focused.evaluate(node => node.tabIndex >= 0 && !node.matches(":disabled, [aria-disabled=true]")), true);
    await visiblePoint(focused, "next focus after leaving file search");
    await secondTarget.focus();

    change("reviewer", T.VERIFICATION_RECORDED, { result: "fail", completionEventId: first.completionId,
      evidenceVersion: textVersion(first.body), summary: "Keep missing input distinct.", nextAction: "Revise the patch." });
    change("producer", T.WORK_BLOCKER_RESOLVED, { resolution: "Updated how the parser handles missing input." });
    change("producer", T.WORK_STARTED);
    const second = await submit(replacement);
    assert.ok(second.expectedRevision > first.expectedRevision);
    assert.notEqual(second.operationId, first.operationId);
    assert.notEqual(second.fileId, first.fileId);
    await latest.waitFor();
    await owner.getByText("Earlier submission", { exact: false }).waitFor();
    await secondTarget.and(focused).waitFor();
    assert.equal(await sample(3, first).isVisible(), true);
    assert.equal(await sample(3, replacement).count(), 0);
    assert.equal(new URL(owner.url()).hash, exactHash(first));
    await checkRevisionDisclosure(first);
    assert.equal(await code.getByText(originalLine, { exact: false }).isVisible(), true);
    assert.equal(await code.getByText(replacementLine, { exact: false }).count(), 0);
    await firstHeading.scrollIntoViewIfNeeded();
    await owner.screenshot({ path: `test-results/authenticated-file-code-result-${width}.png` });

    const receivedSecond = owner.waitForResponse(response => response.url() === filesURL + second.fileId);
    if (width === 1280) {
      const exactLatest = url => url.pathname === `/api/rooms/${roomId}/work-result` &&
        url.searchParams.get("workItemId") === workItemId && url.searchParams.get("completionEventId") === second.completionId;
      const release = Promise.withResolvers();
      await owner.route(exactLatest, async route => {
        const response = await route.fetch();
        await release.promise;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await latest.press("Enter");
        await owner.getByText("Opening result…", { exact: true }).and(owner.getByRole("status")).and(focused).waitFor();
        assert.equal(new URL(owner.url()).hash, exactHash(second));
      } finally {
        release.resolve();
      }
      await replacementHeading.and(focused).waitFor();
    } else {
      await latest.press("Enter");
    }
    await checkFileResponse(await receivedSecond, second);
    await code.getByText(replacementLine, { exact: false }).waitFor();
    await replacementHeading.waitFor();
    await checkRevisionDisclosure(second);
    await checkTail(second);
    assert.equal(await sample(10, second).count(), 0);
    await toggleFile(target);
    await sample(10, second).waitFor();
    assert.equal(await summary(adjacentFile).locator("..").locator("[data-review-line]").count(), 0);
    assert.equal(new URL(owner.url()).hash, exactHash(second));
    assert.equal(await code.getByText(originalLine, { exact: false }).count(), 0);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
    await owner.goBack();
    assert.equal(owner.url(), requestURL);
    await linked.and(owner.locator(":focus")).waitFor();

    const guest = await signIn("guest");
    const slot = await (await guest.request.get(`${origin}/api/account-session`)).json();
    assert.equal(slot.authenticated, true);
    const attemptedFiles = [];
    guest.on("request", request => { if (request.url().startsWith(filesURL)) attemptedFiles.push(request.url()); });
    for (const submission of [first, second]) {
      await guest.goto(candidate + exactHash(submission));
      await guest.getByText("Result unavailable.", { exact: true }).waitFor();
      assert.equal(await guest.getByRole("region", { name: "Code changes", exact: true }).count(), 0);
      assert.equal(await guest.getByText(submission.line, { exact: false }).count(), 0);
      const guessed = await guest.request.get(filesURL + submission.fileId, {
        headers: { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding },
      });
      assert.equal(guessed.status(), 404);
      const body = await guessed.json();
      assert.equal(body.error.code, "attachment_not_found");
      assert.equal(body.attachment, undefined);
    }
    assert.deepEqual(attemptedFiles, [], "a denied result does not initiate an attachment read in the canvas");
    assert.deepEqual(errors, []);
  });
}
