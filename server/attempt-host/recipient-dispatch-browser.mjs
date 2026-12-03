import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { scriptedProducer, startChatFirstFixture } from "./chat-first-fixture.mjs";

const api = "/api/chat-first";
const demoSeat = "codex";
const demoLabel = "Codex · Demo";
const namesakeSeat = "codex-namesake";
const namesakeHost = "Linux fixture";
const namesakeLabel = "Codex · " + namesakeHost;
const requestText = "Fix blank quantities and add a test.";

async function openRoom(t) {
  const playwrightModule = process.env.ROOM_TEST_PLAYWRIGHT_MODULE;
  const { chromium } = await import(playwrightModule ? pathToFileURL(playwrightModule).href : "playwright");
  const calls = [];
  const fixture = await startChatFirstFixture({
    additionalRunners: [{
      seatId: namesakeSeat,
      name: "Codex",
      memberName: "Linux Fixture Runner",
      host: namesakeHost,
      produce(args) {
        calls.push({ seatId: args.seatId, variant: args.variant });
        return scriptedProducer(args);
      },
    }],
  });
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
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  await page.goto(fixture.origin);
  await recipientTrigger(page).waitFor();
  return { fixture, page, calls };
}

function recipientTrigger(page, name = "Choose an agent") {
  return page.getByRole("button", { name, exact: true });
}

async function chooseRecipient(page, label, triggerName) {
  const picker = page.getByRole("dialog", { name: "Choose an agent", exact: true });
  await recipientTrigger(page, triggerName).click();
  await picker.getByRole("button", { name: label, exact: true }).click();
  await picker.waitFor({ state: "hidden" });
}

async function state(page, origin) {
  const response = await page.request.get(origin + api);
  assert.equal(response.status(), 200);
  return response.json();
}

function postAssignment(page, origin, data) {
  return page.request.post(origin + api + "/send", { headers: { origin }, data });
}

async function submitFromComposer(page, label) {
  const sent = page.waitForRequest(request => request.method() === "POST" &&
    new URL(request.url()).pathname === api + "/send");
  await page.getByRole("button", { name: label, exact: true }).click();
  const request = await sent;
  const response = await request.response();
  assert.equal(response?.status(), 200);
  return request.postDataJSON();
}

test("removing the selected namesake keeps its draft and requires an explicit new recipient", { timeout: 60_000 }, async t => {
  const { fixture, page, calls } = await openRoom(t);
  await chooseRecipient(page, demoLabel);
  await page.getByRole("textbox", { name: "Message to Codex · Demo", exact: true }).fill(requestText);
  await chooseRecipient(page, namesakeLabel, "Change agent: " + demoLabel);
  await recipientTrigger(page, "Change agent: " + namesakeLabel).waitFor();
  const unavailableDraft = "Check the schema on the Linux checkout.";
  await page.getByRole("textbox", { name: "Message to " + namesakeLabel, exact: true }).fill(unavailableDraft);

  fixture.removeAgent(namesakeSeat);
  await page.getByText(/recipient is unavailable/i).waitFor();
  const unavailableTrigger = "Previous recipient unavailable";
  await recipientTrigger(page, unavailableTrigger).waitFor();
  assert.equal(await page.getByRole("textbox", { name: /^Message to / }).inputValue(), unavailableDraft);
  assert.ok(await page.getByRole("button", { name: /^Send to / }).isDisabled());

  const denied = await postAssignment(page, fixture.origin, {
    seatId: namesakeSeat, message: unavailableDraft, operationId: "removed-recipient-assignment",
  });
  assert.equal(denied.status(), 403);
  const unspecified = await postAssignment(page, fixture.origin, {
    message: unavailableDraft, operationId: "unspecified-recipient-assignment",
  });
  assert.equal(unspecified.status(), 403, "the single remaining seat must not become a server fallback");
  assert.equal((await state(page, fixture.origin)).task, null);
  assert.deepEqual(calls, []);

  await page.reload();
  await page.getByText(/recipient is unavailable/i).waitFor();
  await recipientTrigger(page, unavailableTrigger).waitFor();
  assert.equal(await page.getByRole("textbox", { name: /^Message to / }).inputValue(), unavailableDraft);
  assert.ok(await page.getByRole("button", { name: /^Send to / }).isDisabled());

  await chooseRecipient(page, demoLabel, unavailableTrigger);
  assert.equal(await page.getByRole("textbox", { name: /^Message to Codex(?: · Demo)?$/ }).inputValue(), requestText);
  const sent = await submitFromComposer(page, /^Send to Codex(?: · Demo)?$/);
  assert.equal(sent.seatId, demoSeat);
  assert.equal(sent.message, requestText);
  assert.equal((await state(page, fixture.origin)).task.seatId, demoSeat);
  assert.deepEqual(calls, []);
});

test("the chosen namesake runs both revisions and exact assignment replay cannot switch seats", { timeout: 60_000 }, async t => {
  const { fixture, page, calls } = await openRoom(t);
  await chooseRecipient(page, demoLabel);
  await chooseRecipient(page, namesakeLabel, "Change agent: " + demoLabel);
  const checkout = page.getByText("Room · main", { exact: true });
  await checkout.click();
  await page.getByText("fixture/parser @ main", { exact: true }).waitFor();
  await checkout.click();
  await page.getByRole("textbox", { name: "Message to " + namesakeLabel, exact: true }).fill(requestText);
  await page.route("**/api/chat-first/send", route => route.fulfill({ status: 403,
    json: { error: "The requested seat is unavailable." },
  }), { times: 1 });
  await recipientTrigger(page, "Change agent: " + namesakeLabel).click();
  await page.getByRole("dialog", { name: "Choose an agent", exact: true }).waitFor();
  await page.getByRole("button", { name: "Send to " + namesakeLabel, exact: true }).evaluate(button =>
    button.form.requestSubmit());
  await page.getByText("Couldn’t send. Your draft is still here.", { exact: true }).waitFor();
  assert.equal(await recipientTrigger(page, "Change agent: " + namesakeLabel).getAttribute("aria-expanded"), "false");
  assert.equal(await page.getByRole("textbox", { name: "Message to " + namesakeLabel, exact: true }).inputValue(), requestText);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route("**/api/chat-first/send", async route => {
    entered.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const submitted = submitFromComposer(page, "Send to " + namesakeLabel);
  try {
    await entered.promise;
    assert.ok(await recipientTrigger(page, "Change agent: " + namesakeLabel).isDisabled(),
      "a pending send locks the selected recipient");
  } finally {
    release.resolve();
  }
  const assignment = await submitted;
  assert.equal(assignment.seatId, namesakeSeat);
  assert.equal(assignment.message, requestText);
  assert.equal(typeof assignment.operationId, "string");

  const review = page.getByRole("button", { name: "Review changes", exact: true });
  await review.waitFor();
  const first = await state(page, fixture.origin);
  assert.equal(first.task.seatId, namesakeSeat);
  assert.equal(first.task.host, namesakeHost);
  assert.equal(first.result.producerId, namesakeSeat);
  await page.getByRole("article").getByText(namesakeHost, { exact: false }).waitFor();
  assert.deepEqual(calls, [{ seatId: namesakeSeat, variant: 1 }]);

  const replay = await postAssignment(page, fixture.origin, assignment);
  assert.equal(replay.status(), 200);
  const crossSeat = await postAssignment(page, fixture.origin, { ...assignment, seatId: demoSeat });
  assert.equal(crossSeat.status(), 409);
  const afterReplay = await state(page, fixture.origin);
  assert.equal(afterReplay.result.completionEventId, first.result.completionEventId);
  assert.equal(afterReplay.task.seatId, namesakeSeat);
  assert.deepEqual(calls, [{ seatId: namesakeSeat, variant: 1 }]);

  await review.click();
  await page.getByRole("combobox", { name: "Changed file", exact: true }).selectOption("quantity.mjs");
  await page.getByText("Find changed line", { exact: true }).press("Enter");
  const changedLines = page.getByRole("combobox", { name: "Changed line", exact: true });
  const firstAddition = await changedLines.locator('option[value^="additions:"]').first().getAttribute("value");
  assert.ok(firstAddition, "the selected file has an added line for the correction");
  await changedLines.selectOption(firstAddition);
  await page.getByRole("button", { name: "Comment on line", exact: true }).press("Enter");
  await page.getByRole("textbox", { name: "Correction", exact: true }).fill("Handle missing quantities and test that case.");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await page.getByRole("button", { name: "Request changes", exact: true }).click();
  await page.getByRole("button", { name: "Review latest revision", exact: true }).waitFor();
  const replacement = await state(page, fixture.origin);
  assert.notEqual(replacement.result.completionEventId, first.result.completionEventId);
  assert.equal(replacement.result.producerId, namesakeSeat);
  assert.equal(replacement.task.seatId, namesakeSeat);
  assert.deepEqual(calls, [{ seatId: namesakeSeat, variant: 1 }, { seatId: namesakeSeat, variant: 2 }]);
});
