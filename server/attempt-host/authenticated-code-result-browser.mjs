import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { hostReplyBody } from "../../client/host-result.mjs";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { EVENT_TYPES as T } from "../../src/events.js";
import { createRoomServer } from "../http.mjs";
import { textVersion } from "../text-results.mjs";

const exec = promisify(execFile);
const roomId = "commons";
const file = "parser.mjs";
const originalLine = 'return Number(value ?? "0");';
const originalDescription = "The importer should preserve the distinction between empty and missing input.";
const replacementLine = 'return value == null ? null : Number(value);';
const laterLineText = "  return value + 9;";

function parserSource(line, expandPatch) {
  const parser = `export function parseQuantity(value) {\n  ${line}\n}`;
  const helpers = Array.from({ length: 12 }, (_, index) => {
    const offset = index + 1;
    return `export function shift${offset}(value) {\n  return value${expandPatch ? ` + ${offset}` : ""};\n}`;
  });
  // Separate edits by more than two Git context windows, including before the
  // first helper, so every helper contributes its own small hunk.
  return [parser, ...helpers].join("\n".repeat(9)) + "\n";
}

async function createPatchEvidence(directory) {
  const repo = join(directory, "git-fixture");
  await mkdir(repo);
  const git = async (...args) => (await exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false",
    "-c", "commit.gpgSign=false", "-c", "user.name=Room Fixture", "-c", "user.email=room@example.invalid", ...args], { cwd: repo })).stdout;
  await git("init", "-q");
  async function commit(source, subject) {
    await writeFile(join(repo, file), source);
    await git("add", "--", file);
    await git("commit", "-qm", subject);
    return (await git("rev-parse", "HEAD")).trim();
  }
  const baseRevision = await commit(parserSource("return Number(value);", false), "Base parser");
  async function submission(line, subject, expandPatch = false) {
    const source = parserSource(line, expandPatch);
    const revision = await commit(source, subject);
    const patch = await git("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
      baseRevision, revision, "--", file);
    assert.ok(patch.includes(`+  ${line}\n`));
    const description = expandPatch ? subject : `${subject}\n\n${originalDescription}`;
    const body = hostReplyBody({ body: description, codeResult: { repositoryUrl: "https://example.invalid/room/git-fixture",
      baseRevision, revision, patch, files: [file], checks: [] } });
    return { body, patch, revision, line, subject, laterLine: source.split("\n").indexOf(laterLineText) + 1 };
  }
  return { original: await submission(originalLine, "Handle missing input in parser"),
    replacement: await submission(replacementLine, "Distinguish missing input from zero", true) };
}

for (const width of [320, 1280]) {
  test(`authenticated result renders exact private Git changes at ${width}px`, { timeout: 45000 }, async t => {
    const { store, keys, directory } = createAcceptanceFixture({ dmConsent: true });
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
    const { original, replacement } = await createPatchEvidence(directory);
    const workItemId = "private-parser-patch", requestId = "private-parser-patch-request", malformedWorkId = "private-malformed-patch";
    const send = (actor, type, data) => store.command(keys[actor], roomId, { id: randomUUID(), type, data });
    const item = id => store.room(roomId).state.workItems[id];
    const change = (id, actor, type, data = {}) => send(actor, type, { workItemId: id, expectedRevision: item(id).revision, ...data });
    function openWork(id, linkedRequest) {
      send("owner", T.WORK_PROPOSED, { workItemId: id, title: "Review parser changes", definitionOfDone: "Check exact Git evidence.",
        mode: "read", accountableMemberId: "producer", verifierMemberId: "reviewer", independentVerificationRequired: true });
      if (linkedRequest) send("owner", T.MESSAGE_POSTED, { messageId: linkedRequest, workItemId: id,
        toMemberId: "producer", requestKind: "reply", body: "Show the private Git patch for the parser." });
      change(id, "producer", T.WORK_ACCEPTED);
      change(id, "producer", T.WORK_STARTED);
    }
    function complete(id, body) {
      const messageId = randomUUID();
      const evidence = send("producer", T.MESSAGE_POSTED, { messageId, workItemId: id, toMemberId: "owner", body });
      change(id, "producer", T.WORK_COMPLETED, { evidenceKind: "room_text", evidenceMessageId: messageId,
        evidenceMessageEventId: evidence.event.id, previousCompletionEventId: item(id).receipt?.eventId ?? null,
        evidenceVersion: textVersion(body), producerId: "producer", summary: "Parser changes", nextAction: "Inspect the submitted patch." });
      return item(id).receipt;
    }
    openWork(workItemId, requestId);
    const first = complete(workItemId, original.body);

    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const candidate = `${origin}/request-preview/?room=${roomId}`;
    const requestURL = `${candidate}&request=${requestId}`;
    const exactHash = (id, receipt) => `#pr-record/result/${id}/${receipt.eventId}`;
    browser = await chromium.launch({ executablePath: process.env.ROOM_TEST_CHROMIUM_PATH });
    const errors = [];
    async function signIn(who) {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${origin}/?room=${roomId}`);
      await signInFixtureInPlace(page, store, keys[who], roomId);
      return page;
    }
    async function exactRead(page, id, receipt) {
      const slot = await (await page.request.get(`${origin}/api/account-session`)).json();
      assert.equal(slot.authenticated, true);
      const query = new URLSearchParams({ workItemId: id, completionEventId: receipt.eventId });
      return page.request.get(`${origin}/api/rooms/${roomId}/work-result?${query}`, {
        headers: { "X-Project-Room-Auth": "account", "X-Session-Binding": slot.sessionBinding },
      });
    }

    const owner = await signIn("owner");
    const repositoryReads = [];
    await owner.route("https://example.invalid/**", async route => {
      repositoryReads.push(route.request().url());
      await route.abort();
    });
    await owner.goto(requestURL);
    const linked = owner.getByRole("button", { name: "View linked result", exact: true });
    const latest = owner.getByRole("button", { name: "View latest", exact: true });
    async function checkRevision(revision) {
      const provenance = owner.getByText("Reported submission details", { exact: true });
      await provenance.press("Enter");
      await owner.getByText(revision, { exact: true }).waitFor();
      await provenance.press("Enter");
    }
    const code = owner.getByRole("region", { name: "Code changes", exact: true });
    const comment = code.getByRole("button", { name: `Comment on added line 2 in ${file}`, exact: true });
    const feedback = owner.getByRole("form", { name: "Private result feedback", exact: true });
    const feedbackField = feedback.getByRole("textbox", { name: "Feedback on this submission", exact: true });
    await linked.press("Enter");
    const originalHeading = owner.getByRole("heading", { name: original.subject, exact: true });
    await originalHeading.and(owner.locator(":focus")).waitFor();
    await code.getByText(original.line, { exact: false }).waitFor();
    assert.equal(await owner.getByText(original.subject, { exact: true }).count(), 1);
    await owner.getByText(originalDescription, { exact: true }).waitFor();
    assert.equal(await owner.getByRole("heading", { name: "Parser changes", exact: true }).count(), 0);
    await code.getByText(file, { exact: true }).waitFor();
    await checkRevision(original.revision);
    assert.equal(new URL(owner.url()).hash, exactHash(workItemId, first));
    assert.equal(await comment.isEnabled(), true);
    let reviewedMessageId;
    if (width === 320) {
      await comment.press("Enter");
      await feedback.getByText(`${file} · added line 2`, { exact: false }).waitFor();
      await feedbackField.and(owner.locator(":focus")).waitFor();
      await feedbackField.fill("Explain the default zero on this line.");
      const sent = owner.waitForResponse(response => response.url() === `${origin}/api/rooms/${roomId}/commands` &&
        Boolean(response.request().postDataJSON()?.ifWorkResult));
      const workRevision = item(workItemId).revision;
      await feedback.getByRole("button", { name: "Send feedback", exact: true }).press("Enter");
      const response = await sent;
      assert.equal(response.status(), 201);
      const posted = response.request().postDataJSON();
      assert.deepEqual(posted.ifWorkResult, { requestMessageId: requestId, expectedRevision: workRevision, evidenceVersion: first.evidenceVersion });
      assert.equal(posted.causationId, first.eventId);
      assert.equal(posted.data.replyToId, first.nativeText.messageId);
      assert.equal(posted.data.toMemberId, "producer");
      assert.ok(posted.data.body.includes(`Selected change: ${file} · added line 2`));
      assert.ok(posted.data.body.includes(original.line));
      assert.ok(!posted.data.body.includes(replacement.line));
      await owner.getByText("Feedback sent privately to Test producer.", { exact: true }).waitFor();
      reviewedMessageId = posted.data.messageId;
    }

    change(workItemId, "reviewer", T.VERIFICATION_RECORDED, { result: "fail", completionEventId: first.eventId,
      evidenceVersion: first.evidenceVersion, summary: "Missing input should remain distinct.", nextAction: "Separate missing input from zero." });
    change(workItemId, "producer", T.WORK_BLOCKER_RESOLVED, { resolution: "Updated the missing-input branch." });
    change(workItemId, "producer", T.WORK_STARTED);
    const second = complete(workItemId, replacement.body);
    if (reviewedMessageId) {
      const received = store.replyRequests.selected(keys.producer, roomId, reviewedMessageId, { view: "compact", limit: 1 });
      assert.equal(received.preparation.reviewTarget.completionEventId, first.eventId);
      assert.equal(received.preparation.reviewTarget.evidenceMessageId, first.nativeText.messageId);
    }
    await latest.waitFor();
    assert.equal(new URL(owner.url()).hash, exactHash(workItemId, first));
    assert.equal(await code.getByText(original.line, { exact: false }).isVisible(), true);
    assert.equal(await code.getByText(replacement.line, { exact: false }).count(), 0);
    assert.equal(await comment.count() > 0 && await comment.isEnabled(), false);
    await originalHeading.scrollIntoViewIfNeeded();
    await owner.screenshot({ path: `test-results/authenticated-code-result-${width}.png` });

    await latest.press("Enter");
    await owner.getByRole("heading", { name: replacement.subject, exact: true }).and(owner.locator(":focus")).waitFor();
    await code.getByText(replacement.line, { exact: false }).waitFor();
    await checkRevision(replacement.revision);
    assert.equal(new URL(owner.url()).hash, exactHash(workItemId, second));
    assert.equal(await code.getByText(original.line, { exact: false }).count(), 0);
    assert.equal(await owner.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);

    assert.equal(replacement.patch.match(/^@@ /gm)?.length, 13, "the replacement contains distinct, navigable hunks");
    const laterComment = code.getByRole("button", { name: `Comment on added line ${replacement.laterLine} in ${file}`, exact: true });
    const resultScroll = owner.getByRole("region", { name: "Selected result", exact: true });
    await laterComment.evaluate(button => button.scrollIntoView({ block: "center" }));
    await laterComment.focus();
    const originalScroll = await resultScroll.evaluate(node => node.scrollTop);
    assert.ok(originalScroll > 100, "the selected line is sufficiently far down the result to exercise scroll restoration");
    const originalLineTop = await laterComment.evaluate(button => button.getBoundingClientRect().top);

    async function assertLineReturn() {
      await feedback.waitFor({ state: "hidden" });
      await laterComment.and(owner.locator(":focus")).waitFor();
      const scrollTop = await resultScroll.evaluate(node => node.scrollTop);
      const lineTop = await laterComment.evaluate(button => button.getBoundingClientRect().top);
      assert.ok(Math.abs(scrollTop - originalScroll) <= 1, `expected result scroll ${originalScroll}, got ${scrollTop}`);
      assert.ok(Math.abs(lineTop - originalLineTop) <= 1, `expected selected line at ${originalLineTop}, got ${lineTop}`);
    }

    const laterNote = "Explain why this later helper needs a fixed offset.";
    await laterComment.press("Enter");
    await feedback.getByText(`${file} · added line ${replacement.laterLine}`, { exact: false }).waitFor();
    await feedbackField.and(owner.locator(":focus")).waitFor();
    await feedbackField.fill(laterNote);
    await feedbackField.press("Escape");
    await assertLineReturn();
    await laterComment.press("Enter");
    await feedbackField.and(owner.locator(":focus")).waitFor();
    assert.equal(await feedbackField.inputValue(), laterNote);
    await feedback.getByRole("button", { name: "Cancel", exact: true }).click();
    await assertLineReturn();
    await laterComment.press("Enter");
    await feedbackField.and(owner.locator(":focus")).waitFor();
    assert.equal(await feedbackField.inputValue(), laterNote);
    await feedbackField.press("Escape");
    await assertLineReturn();

    await comment.press("Enter");
    await feedback.getByText(`${file} · added line 2`, { exact: false }).waitFor();
    await feedbackField.and(owner.locator(":focus")).waitFor();
    await owner.goBack();
    assert.equal(owner.url(), requestURL);
    await linked.and(owner.locator(":focus")).waitFor();

    for (const [receipt, submission, status] of [[first, original, "historical"], [second, replacement, "current"]]) {
      const response = await exactRead(owner, workItemId, receipt);
      assert.equal(response.status(), 200);
      const selected = await response.json();
      assert.equal(selected.selection.status, status);
      assert.equal(selected.result.receipt.eventId, receipt.eventId);
      assert.equal(selected.result.text.body, submission.body);
    }

    const digest = createHash("sha256").update(original.patch).digest("hex");
    const malformed = original.body.replace(`Patch SHA-256: ${digest}`, `Patch SHA-256: ${"f".repeat(64)}`);
    assert.notEqual(malformed, original.body);
    openWork(malformedWorkId);
    const invalid = complete(malformedWorkId, malformed);
    const invalidRead = await exactRead(owner, malformedWorkId, invalid);
    assert.equal(invalidRead.status(), 200);
    assert.equal((await invalidRead.json()).result.text.body, malformed);
    await owner.goto(candidate + exactHash(malformedWorkId, invalid));
    await owner.getByText("This submission could not be displayed as a diff.", { exact: true }).waitFor();
    await originalHeading.waitFor();
    assert.equal(await owner.getByText(original.subject, { exact: true }).count(), 1);
    assert.equal(await code.count(), 0);
    await owner.getByText(`Patch SHA-256: ${"f".repeat(64)}`, { exact: false }).waitFor();
    assert.equal(await owner.getByRole("button", { name: /Comment on .* line/ }).count(), 0);

    const guest = await signIn("guest");
    for (const receipt of [first, second]) {
      await guest.goto(candidate + exactHash(workItemId, receipt));
      await guest.getByText("Result unavailable.", { exact: true }).waitFor();
      assert.equal(await guest.getByRole("region", { name: "Code changes", exact: true }).count(), 0);
      assert.equal(await guest.getByText(original.line, { exact: false }).count(), 0);
      assert.equal(await guest.getByText(replacement.line, { exact: false }).count(), 0);
      const denied = await exactRead(guest, workItemId, receipt);
      assert.equal(denied.status(), 403);
      assert.doesNotMatch(await denied.text(), /parseQuantity/);
    }
    assert.deepEqual(repositoryReads, [], "viewing stored evidence never visits the reported repository");
    assert.deepEqual(errors, []);
  });
}
