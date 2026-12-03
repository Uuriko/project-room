import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
const files = [parserFile, casesFile];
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
    return { line, revision, result, bytes, sha256, tail: `Parser sample 130 – ${values}` };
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
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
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
    await owner.goto(requestURL);
    const linked = owner.getByRole("button", { name: "View linked result", exact: true });
    const latest = owner.getByRole("button", { name: "View latest", exact: true });
    const code = owner.getByRole("region", { name: "Code changes", exact: true });
    const cases = code.getByText(casesFile, { exact: true });
    async function checkTail(submission) {
      await cases.click();
      await code.getByText(submission.tail, { exact: false }).waitFor();
      await cases.click();
    }
    const receivedFirst = owner.waitForResponse(response => response.url() === filesURL + first.fileId);
    await linked.press("Enter");
    await checkFileResponse(await receivedFirst, first);
    await code.getByText(originalLine, { exact: false }).waitFor();
    await checkTail(first);
    assert.equal(new URL(owner.url()).hash, exactHash(first));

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
    assert.equal(new URL(owner.url()).hash, exactHash(first));
    assert.equal(await code.getByText(first.revision, { exact: true }).isVisible(), true);
    assert.equal(await code.getByText(originalLine, { exact: false }).isVisible(), true);
    assert.equal(await code.getByText(replacementLine, { exact: false }).count(), 0);
    await owner.getByRole("heading", { name: "Submitted code changes", exact: true }).scrollIntoViewIfNeeded();
    await owner.screenshot({ path: `test-results/authenticated-file-code-result-${width}.png` });

    const receivedSecond = owner.waitForResponse(response => response.url() === filesURL + second.fileId);
    await latest.press("Enter");
    await checkFileResponse(await receivedSecond, second);
    await code.getByText(replacementLine, { exact: false }).waitFor();
    await code.getByText(second.revision, { exact: true }).waitFor();
    await checkTail(second);
    assert.equal(new URL(owner.url()).hash, exactHash(second));
    assert.equal(await code.getByText(originalLine, { exact: false }).count(), 0);
    assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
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
