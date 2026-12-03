import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { startChatFirstFixture } from "./chat-first-fixture.mjs";

const pendingDraft = "Check the quantity importer before sending the release notes.";
const api = "/api/chat-first";

async function openRoom(t) {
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  await page.goto(fixture.origin);
  await page.getByRole("textbox", { name: "Message to Codex" }).waitFor();
  return { page, origin: fixture.origin, errors };
}

function dialog(page) {
  return page.getByRole("dialog", { name: "Find in this room" });
}

async function find(page, query, shortcut) {
  if (shortcut) await page.keyboard.press(shortcut);
  else await page.getByRole("button", { name: "Find", exact: true }).click();
  const modal = dialog(page);
  const field = modal.getByRole("combobox", { name: "Find in this room" });
  await field.waitFor();
  assert.ok(await field.evaluate(input => globalThis.document.activeElement === input), "Find puts focus in the query");
  await field.fill(query);
  return modal;
}

async function focused(page, origin, completionEventId) {
  const response = await page.request.get(`${origin}${api}?completion=${encodeURIComponent(completionEventId)}`);
  const body = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(body));
  return body.focusedResult;
}

function decisionButton(page) {
  return page.getByRole("button", { name: /^Accept (?:revision|version \d+)$/ });
}

test("Find keeps colliding record types separate and opens exact historical results", { timeout: 75_000 }, async t => {
  const { page, origin, errors } = await openRoom(t);
  const composer = page.getByRole("textbox", { name: "Message to Codex" });
  await composer.fill(pendingDraft);
  await composer.evaluate(editor => editor.setSelectionRange(6, 14));

  let modal = await find(page, "Import guide", "Control+k");
  for (const group of ["Tasks", "Messages", "Results"]) {
    await modal.getByText(group, { exact: true }).waitFor();
  }
  const namedRecords = modal.getByRole("option", { name: "Import guide", exact: true });
  assert.equal(await namedRecords.count(), 2, "the same title is present as both a task and a message");
  for (const group of ["Tasks", "Messages"]) {
    const option = modal.getByRole("group", { name: group, exact: true })
      .getByRole("option", { name: "Import guide", exact: true });
    assert.equal(await option.count(), 1, `the colliding title belongs to the ${group} group`);
  }
  await modal.getByRole("option", { name: "Import guide · Version 2", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await composer.evaluate(editor =>
    [globalThis.document.activeElement === editor, editor.selectionStart, editor.selectionEnd]), [true, 6, 14]);

  modal = await find(page, "Import guide", "Meta+k");
  const historicalRow = modal.getByRole("option", { name: "Import guide · Version 1", exact: true });
  await historicalRow.click();
  await modal.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Result · Version 1", exact: true }).waitFor();
  const historicalId = new URL(page.url()).searchParams.get("result");
  assert.ok(historicalId, "the URL identifies the selected completion");
  const markdown = page.getByRole("region", { name: "Markdown result" });
  await markdown.waitFor();
  assert.ok((await markdown.innerText()).trim().length > 0);
  await markdown.getByRole("heading", { name: "Import guide", exact: true }).waitFor();
  assert.equal(await markdown.locator("strong").innerText(), "Zero");
  await markdown.getByText("Check one row before importing.", { exact: true }).waitFor();
  assert.ok(await decisionButton(page).count() === 0 || await decisionButton(page).isDisabled(),
    "a historical result has no available accept action");

  const previous = await focused(page, origin, historicalId);
  const current = await focused(page, origin, previous.currentCompletionEventId);
  assert.notEqual(current.result.completionEventId, historicalId);
  assert.equal(current.result.evidenceVersion, previous.result.evidenceVersion,
    "identical Markdown bytes may appear on two separate completion receipts");
  const stale = await page.request.post(`${origin}${api}/decision`, {
    headers: { origin },
    data: { completionEventId: historicalId, evidenceVersion: current.result.evidenceVersion,
      expectedRevision: current.result.expectedRevision, decision: "accept" },
  });
  assert.equal(stale.status(), 409, "the exact completion identity matters even when evidence bytes are identical");
  assert.equal((await focused(page, origin, current.result.completionEventId)).accepted, false);
  const wrongKind = await page.request.get(`${origin}${api}/preview/${historicalId}`);
  assert.equal(wrongKind.status(), 404, "an existing Markdown completion does not serve an HTML preview");

  await page.goBack();
  await composer.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("result"), false);
  assert.equal(await composer.inputValue(), pendingDraft);
  assert.deepEqual(await composer.evaluate(editor =>
    [globalThis.document.activeElement === editor, editor.selectionStart, editor.selectionEnd]), [true, 6, 14]);

  await page.setViewportSize({ width: 390, height: 844 });
  modal = await find(page, "Import guide");
  const bounds = await modal.boundingBox();
  assert.ok(bounds && bounds.width >= 350 && bounds.x >= 0 && bounds.x + bounds.width <= 390,
    "Find uses almost the full narrow viewport without spilling outside it");
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.window.innerWidth));
  await modal.getByRole("group", { name: "Messages", exact: true })
    .getByRole("option", { name: "Import guide", exact: true }).click();
  await page.getByRole("heading", { name: "Room message", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("record"), "message:import-guide");
  const inheritedTask = await page.request.get(`${origin}${api}/record?selector=task%3Aconstructor`);
  assert.equal(inheritedTask.status(), 404, "the lookup only recognizes stored task IDs");
  await page.goBack();
  await composer.waitFor();
  assert.equal(await composer.inputValue(), pendingDraft);

  modal = await find(page, "Import guide");
  await modal.getByRole("option", { name: "Import guide · Version 2", exact: true }).click();
  await page.getByRole("heading", { name: "Result · Version 2", exact: true }).waitFor();
  const versionTwoId = current.result.completionEventId;
  assert.equal(new URL(page.url()).searchParams.get("result"), versionTwoId);
  const note = "Clarify what happens when a quantity is missing.";
  const requestChanges = page.getByRole("button", { name: "Request changes", exact: true });
  await requestChanges.click();
  await page.getByRole("textbox", { name: "Correction", exact: true }).fill(note);
  const sent = page.waitForRequest(request => request.method() === "POST" &&
    new URL(request.url()).pathname === api + "/decision");
  await page.getByRole("button", { name: "Send correction", exact: true }).click();
  const correction = await sent;
  assert.deepEqual(correction.postDataJSON(), {
    completionEventId: versionTwoId, evidenceVersion: current.result.evidenceVersion,
    expectedRevision: current.result.expectedRevision, decision: "request_changes", note,
  });
  assert.equal((await correction.response()).status(), 200);
  const latest = page.getByRole("button", { name: "Review latest revision", exact: true });
  await latest.waitFor();
  assert.ok(await decisionButton(page).isDisabled() && await requestChanges.isDisabled());
  const replaced = await focused(page, origin, versionTwoId);
  assert.equal(replaced.canDecide, false);
  await latest.click();
  await page.getByRole("heading", { name: "Result · Version 3", exact: true }).waitFor();
  const versionThreeId = new URL(page.url()).searchParams.get("result");
  assert.ok(versionThreeId && versionThreeId !== versionTwoId);
  assert.equal(versionThreeId, replaced.currentCompletionEventId);
  assert.equal((await focused(page, origin, versionThreeId)).canDecide, true);
  assert.deepEqual(errors, []);
});

test("Result routes render scoped previews and accept only the chosen version", { timeout: 75_000 }, async t => {
  const { page, origin, errors } = await openRoom(t);
  let modal = await find(page, "Parser preview");
  await modal.getByRole("option", { name: "Parser preview · Version 1", exact: true }).click();
  await page.getByRole("heading", { name: "Result · Version 1", exact: true }).waitFor();
  const firstId = new URL(page.url()).searchParams.get("result");
  assert.ok(firstId);
  const oldPreview = await focused(page, origin, firstId);
  assert.equal(oldPreview.canDecide, false);

  modal = await find(page, "Parser preview");
  await modal.getByRole("option", { name: "Parser preview · Version 2", exact: true }).click();
  await page.getByRole("heading", { name: "Result · Version 2", exact: true }).waitFor();
  const selectedURL = page.url();
  const selectedId = new URL(selectedURL).searchParams.get("result");
  assert.ok(selectedId && selectedId !== firstId);
  assert.equal(oldPreview.currentCompletionEventId, selectedId);

  const iframe = page.getByTitle("Rendered preview", { exact: true });
  await iframe.waitFor();
  const iframeUrl = new URL(await iframe.getAttribute("src"), origin);
  assert.equal(iframeUrl.origin, origin);
  assert.equal(iframeUrl.pathname, `${api}/preview/${selectedId}`);
  assert.equal(await iframe.getAttribute("sandbox"), "", "the preview frame receives no sandbox permissions");
  await iframe.contentFrame().getByRole("heading", { name: "Parser preview", exact: true }).waitFor();
  await iframe.contentFrame().getByText("Version 2: Sample quantities", { exact: true }).waitFor();
  const rendered = await page.request.get(iframeUrl.href);
  assert.equal(rendered.status(), 200);
  assert.match(rendered.headers()["content-security-policy"], /sandbox; default-src 'none'/);
  assert.equal(rendered.headers()["cache-control"], "no-store");

  const mismatched = await page.context().newPage();
  try {
    await mismatched.route(`${origin}${api}?completion=${selectedId}`, async route => {
      const original = await route.fetch();
      const body = await original.json();
      body.focusedResult.result.artifact.frameUrl = `${api}/preview/${firstId}`;
      await route.fulfill({ response: original, json: body });
    });
    await mismatched.goto(selectedURL);
    await mismatched.getByText("Preview unavailable.", { exact: true }).waitFor();
    assert.equal(await mismatched.getByTitle("Rendered preview", { exact: true }).count(), 0,
      "even a real same-origin frame URL must match the selected completion");
    assert.ok(await decisionButton(mismatched).count() === 0 || await decisionButton(mismatched).isDisabled(),
      "an unavailable preview cannot be accepted from the result view");
  } finally {
    await mismatched.close();
  }

  const invalidId = "00000000-0000-4000-8000-000000000001";
  const unauthorized = await page.request.get(`${origin}${api}/preview/${invalidId}`);
  assert.equal(unauthorized.status(), 404, "a completion without an authorized preview yields no file");
  const noPreview = await page.request.get(`${origin}${api}/preview/${encodeURIComponent(firstId + "-other")}`);
  assert.equal(noPreview.status(), 404);

  const current = await focused(page, origin, selectedId);
  assert.equal(current.canDecide, true);
  assert.equal(current.accepted, false);
  let acceptedIntent;
  let staleStatus;
  await page.route(`${origin}${api}/decision`, async route => {
    acceptedIntent = route.request().postDataJSON();
    try {
      const response = await page.request.post(`${origin}${api}/decision`, {
        headers: { origin },
        data: { ...acceptedIntent, completionEventId: firstId },
      });
      staleStatus = response.status();
    } finally {
      await route.continue();
    }
  }, { times: 1 });

  const acceptedResponse = page.waitForResponse(response => new URL(response.url()).pathname === api + "/decision" &&
    response.request().method() === "POST");
  await decisionButton(page).click();
  assert.equal((await acceptedResponse).status(), 200);
  assert.equal(staleStatus, 409, "an old completion remains stale even with the current decision fields");
  assert.equal(acceptedIntent.completionEventId, selectedId);
  assert.equal(acceptedIntent.decision, "accept");
  assert.ok(acceptedIntent.evidenceVersion);
  assert.ok(Number.isInteger(acceptedIntent.expectedRevision));

  await page.reload();
  assert.equal(page.url(), selectedURL);
  await page.getByText("Accepted version 2", { exact: true }).waitFor();
  assert.equal((await focused(page, origin, selectedId)).accepted, true);
  assert.equal((await focused(page, origin, firstId)).accepted, false);
  assert.ok(await decisionButton(page).count() === 0 || await decisionButton(page).isDisabled());

  // Simulate a permission change after the result has already rendered.
  await page.route(`${origin}${api}?completion=${selectedId}`, route => route.fulfill({
    status: 403, json: { error: "Result unavailable" },
  }));
  await page.getByText("Result unavailable", { exact: true }).waitFor();
  assert.equal(await iframe.count(), 0, "a denied refresh removes the already rendered preview");
  assert.equal(await decisionButton(page).count(), 0);

  await page.goto(`${origin}/?result=${invalidId}`);
  await page.getByText("Result unavailable", { exact: true }).waitFor();
  assert.equal(await iframe.count(), 0);
  assert.equal(await decisionButton(page).count(), 0);
  assert.deepEqual(errors, []);
});
