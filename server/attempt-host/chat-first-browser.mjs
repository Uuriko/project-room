import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { startChatFirstFixture } from "./chat-first-fixture.mjs";

const requestText = "Fix blank quantities and add a test.";
const correctionText = "Handle a missing quantity as blank and test that case.";
const unsentDraft = "Check the importer smoke test before publishing.";

async function readCurrent(page, origin) {
  const response = await page.request.get(`${origin}/api/chat-first`);
  assert.equal(response.status(), 200);
  return response.json();
}

test("a rebuilt UI cannot remove lazy assets from an open preview", async t => {
  const uiDir = await mkdtemp(join(tmpdir(), "room-preview-build-"));
  t.after(() => rm(uiDir, { recursive: true, force: true }));
  const assets = join(uiDir, "assets");
  await mkdir(assets);
  await writeFile(join(uiDir, "index.html"), '<script type="module" src="./assets/old.js"></script>');
  await writeFile(join(assets, "old.js"), 'import("./find-old.js");');
  const lazy = join(assets, "find-old.js");
  await writeFile(lazy, 'export const title = "Find";');
  const fixture = await startChatFirstFixture({ uiDir });
  t.after(() => fixture.close());

  await rm(lazy);
  await writeFile(join(assets, "find-new.js"), 'export const title = "New Find";');
  await writeFile(join(uiDir, "index.html"), '<script type="module" src="./assets/find-new.js"></script>');
  assert.match(await (await fetch(fixture.origin)).text(), /assets\/old\.js/);
  assert.equal(await (await fetch(`${fixture.origin}/assets/find-old.js`)).text(), 'export const title = "Find";');
  assert.equal((await fetch(`${fixture.origin}/assets/find-new.js`)).status, 404);
});

test("chat-first review binds corrections and acceptance to the displayed Git revision", { timeout: 90_000 }, async t => {
  const playwrightModule = process.env.ROOM_TEST_PLAYWRIGHT_MODULE;
  const { chromium } = await import(playwrightModule ? pathToFileURL(playwrightModule).href : "playwright");
  const fixture = await startChatFirstFixture();
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await fixture.close();
    }
  });

  const executablePath = process.env.ROOM_TEST_CHROMIUM_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(fixture.origin);

  const denied = await page.request.post(`${fixture.origin}/api/chat-first/send`, {
    headers: { origin: fixture.origin },
    data: { message: requestText, operationId: "unknown-seat-probe", seatId: "unavailable-agent" },
  });
  assert.equal(denied.status(), 403);
  assert.equal((await readCurrent(page, fixture.origin)).task, null);

  const composer = page.getByRole("textbox", { name: "Message to Codex" });
  await composer.fill(requestText);
  const sentAssignment = page.waitForRequest(req => new URL(req.url()).pathname === "/api/chat-first/send" && req.method() === "POST");
  await page.getByRole("button", { name: "Send to Codex", exact: true }).click();
  const assignment = (await sentAssignment).postDataJSON();
  assert.equal(assignment.message, requestText);
  assert.ok(assignment.operationId, "the assignment carries an idempotency key");
  const reviewChanges = page.getByRole("button", { name: "Review changes", exact: true });
  await reviewChanges.waitFor({ timeout: 20_000 });

  const first = (await readCurrent(page, fixture.origin)).result;
  assert.match(first.revision, /^[0-9a-f]{40}$/);
  assert.ok(first.files.length > 0, "first submission has actual changed files");
  const repeatAssignment = await page.request.post(`${fixture.origin}/api/chat-first/send`, {
    headers: { origin: fixture.origin }, data: assignment,
  });
  assert.equal(repeatAssignment.status(), 200, "retrying the same operation keeps the existing task");
  assert.equal((await readCurrent(page, fixture.origin)).result.revision, first.revision);
  await reviewChanges.click();
  assert.equal(new URL(page.url()).searchParams.get("revision"), first.revision);
  const staleTab = await context.newPage();
  await staleTab.goto(page.url());
  await staleTab.getByRole("button", { name: "Accept revision", exact: true }).waitFor();

  const changedFile = page.getByRole("combobox", { name: "Changed file", exact: true });
  await changedFile.selectOption("quantity.mjs");
  const targetPath = await changedFile.inputValue();
  const diff = page.getByRole("region", { name: "Diff viewport" });
  await diff.getByText("quantity.mjs", { exact: true }).first().waitFor();
  await diff.locator("[data-line]").first().waitFor();
  await mkdir("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/t3-workbench-desktop.png" });
  await page.getByText("Find changed line", { exact: true }).press("Enter");
  const lines = page.getByRole("combobox", { name: "Changed line", exact: true });
  const changedLine = await lines.locator('option[value^="additions:"]').first().getAttribute("value");
  assert.ok(changedLine, "the selected file offers an exact added line");
  await lines.selectOption(changedLine);
  await page.getByRole("button", { name: "Comment on line", exact: true }).press("Enter");
  await page.getByRole("textbox", { name: "Correction", exact: true }).fill(correctionText);
  await page.getByRole("button", { name: "Add comment", exact: true }).click();

  const sentCorrection = page.waitForRequest(req => new URL(req.url()).pathname === "/api/chat-first/decision" && req.method() === "POST");
  await page.getByRole("button", { name: "Request changes", exact: true }).click();
  const correctionRequest = await sentCorrection;
  const decision = correctionRequest.postDataJSON();
  assert.equal(decision.revision, first.revision);
  assert.equal(decision.decision, "request_changes");
  assert.equal(decision.comments.length, 1);
  const [comment] = decision.comments;
  assert.equal(comment.path, targetPath);
  assert.equal(comment.side, "additions");
  assert.equal(comment.startLine, Number(changedLine.split(":")[1]));
  assert.equal(comment.endLine, Number(changedLine.split(":")[1]));
  assert.equal(comment.text, correctionText);
  assert.ok(comment.patch, "the correction includes the selected patch context");
  const correctionResponse = await correctionRequest.response();
  assert.equal(correctionResponse.status(), 200, await correctionResponse.text());

  await staleTab.getByRole("button", { name: "Review latest revision", exact: true }).waitFor({ timeout: 20_000 });
  const second = (await readCurrent(page, fixture.origin)).result;
  assert.match(second.revision, /^[0-9a-f]{40}$/);
  assert.notEqual(second.revision, first.revision);
  assert.match(second.files.find(file => file.path === "quantity.mjs").patch, /if \(value == null\) return null/);
  assert.match(second.testOutput, /ok [0-9]+ - rejects a missing quantity/);

  const historical = await staleTab.request.get(`${fixture.origin}/api/chat-first?revision=${first.revision}`);
  assert.equal(historical.status(), 200);
  const historicalState = await historical.json();
  assert.equal(historicalState.result.revision, first.revision);
  assert.equal(historicalState.currentRevision, second.revision);
  assert.ok(await staleTab.getByRole("button", { name: "Accept revision", exact: true }).isDisabled(), "historical review is read-only");
  const stale = await staleTab.request.post(`${fixture.origin}/api/chat-first/decision`, {
    headers: { origin: fixture.origin },
    data: { revision: first.revision, decision: "accept" },
  });
  assert.equal(stale.status(), 409, "a delayed v1 decision cannot accept v2");
  assert.equal((await readCurrent(page, fixture.origin)).acceptedRevision, null);
  await staleTab.close();

  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await composer.fill(unsentDraft);
  await reviewChanges.click();
  await page.getByRole("button", { name: "Accept revision", exact: true }).waitFor();
  const reviewUrl = page.url();
  assert.equal(new URL(reviewUrl).searchParams.get("revision"), second.revision);
  await page.reload();
  assert.equal(page.url(), reviewUrl, "refresh retains the focused result route");
  const acceptRevision = page.getByRole("button", { name: "Accept revision", exact: true });
  await acceptRevision.waitFor();
  await page.goBack();
  await composer.waitFor();
  assert.equal(await composer.inputValue(), unsentDraft, "browser Back restores the unsent chat draft");

  await page.setViewportSize({ width: 390, height: 844 });
  await reviewChanges.click();
  await acceptRevision.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("revision"), second.revision, "narrow layout opens the same result");
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.window.innerWidth), "review fits a narrow viewport");

  const narrowDiff = page.getByRole("region", { name: "Diff viewport" });
  await narrowDiff.locator("[data-line]").first().waitFor();
  await page.screenshot({ path: "test-results/t3-workbench-narrow.png" });

  const sentAcceptance = page.waitForRequest(req => new URL(req.url()).pathname === "/api/chat-first/decision" && req.method() === "POST");
  await acceptRevision.click();
  const acceptanceRequest = await sentAcceptance;
  assert.equal(acceptanceRequest.postDataJSON().revision, second.revision);
  assert.equal((await acceptanceRequest.response()).status(), 200);
  assert.equal((await readCurrent(page, fixture.origin)).acceptedRevision, second.revision);
  await page.reload();
  await page.getByText("Accepted version 2", { exact: true }).waitFor();
  assert.ok(await acceptRevision.isDisabled(), "refresh preserves the recorded acceptance");

  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await composer.waitFor();
  assert.equal(await composer.inputValue(), unsentDraft, "leaving and reloading review preserves the chat draft");
  assert.deepEqual(pageErrors, []);
});
