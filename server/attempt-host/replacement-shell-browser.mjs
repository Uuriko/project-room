import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { startChatFirstFixture } from "./chat-first-fixture.mjs";

const draft = "Keep the importer notes in this unsent draft.";
const range = [5, 17, "backward"];

function control(scope, name) {
  return scope.getByRole("button", { name, exact: true });
}

async function route(page, params) {
  const expected = new URLSearchParams(params).toString();
  await page.waitForURL(url => url.searchParams.toString() === expected);
}

for (const width of [1280, 390, 320]) {
  test(`one Room shell navigates Chat, Tasks and exact history at ${width}px`, { timeout: 60_000 }, async t => {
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
    const phone = width < 640;
    const height = width === 320 ? 690 : phone ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height },
      ...(phone ? { isMobile: true, hasTouch: true } : {}), reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const documents = [], errors = [];
    page.on("request", request => { if (request.resourceType() === "document") documents.push(request.url()); });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(fixture.origin);

    const header = page.getByRole("banner");
    const navigation = header.getByRole("navigation", { name: "Room navigation", exact: true });
    const chat = control(header, "Chat"), tasks = control(navigation, "Tasks");
    const main = page.getByRole("main");
    const composer = page.getByRole("textbox", { name: "Message to Codex", exact: true });
    const send = control(page, "Send to Codex");
    await composer.waitFor();
    assert.ok(await send.isDisabled(), "the borrowed composer keeps empty-send disabled");
    const form = composer.locator("xpath=ancestor::form");
    const frame = await form.boundingBox();
    const stage = await main.boundingBox();
    const editor = await composer.boundingBox();
    const button = await send.boundingBox();
    assert.ok(frame && stage && editor && button);
    assert.equal(await control(form, "Send to Codex").count(), 1, "Send stays inside the composer form");
    assert.ok(button.y >= editor.y + editor.height, "Send stays beneath the editor");
    assert.ok(Math.abs((frame.y + frame.height / 2) - (stage.y + stage.height / 2)) < 2,
      "the empty conversation centers the composer");
    await composer.fill(draft);
    assert.ok(await send.isEnabled());
    await composer.evaluate((editor, selection) => editor.setSelectionRange(...selection), range);
    assert.equal(await navigation.count(), 1);
    assert.equal(await chat.count(), 0);
    assert.equal(await tasks.count(), 1);
    await header.getByText("Parser", { exact: true }).waitFor();
    const mountedNavigation = await navigation.elementHandle();

    await tasks.click();
    await route(page, { page: "tasks" });
    await page.getByRole("heading", { name: "Tasks", exact: true }).waitFor();
    assert.equal(await tasks.getAttribute("aria-current"), "page");
    assert.equal(await chat.count(), 1);
    for (const item of [chat, tasks]) {
      const rect = await item.boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width, "room navigation stays in the viewport");
    }
    await control(page.getByRole("main"), "Import guide").click();
    await route(page, { record: "task:import-guide" });
    await page.getByRole("heading", { name: "Import guide", exact: true }).waitFor();
    await control(page.getByRole("main"), "Review result").waitFor();
    assert.equal(await tasks.getAttribute("aria-current"), "page");

    await control(page, "Find").click();
    const find = page.getByRole("dialog", { name: "Find in this room", exact: true });
    await find.getByRole("combobox", { name: "Find in this room", exact: true }).fill("Import guide");
    const result = find.getByRole("group", { name: "Results", exact: true })
      .getByRole("option", { name: "Import guide · Version 1", exact: true });
    const lookup = await page.request.get(`${fixture.origin}/api/chat-first/find?q=Import%20guide`);
    assert.equal(lookup.status(), 200);
    const entries = (await lookup.json()).entries;
    const earlier = entries.find(entry => entry.group === "Results" && entry.label === "Import guide · Version 1");
    assert.ok(earlier?.id.startsWith("result:"));
    const expected = earlier.id.slice("result:".length);
    await result.click();
    await route(page, { result: expected });
    await page.getByRole("heading", { name: "Result · Version 1", exact: true }).waitFor();
    await page.getByRole("region", { name: "Markdown result", exact: true }).waitFor();
    assert.ok(await control(page, "Accept revision").isDisabled());

    await page.goBack();
    await route(page, { record: "task:import-guide" });
    await page.getByRole("heading", { name: "Import guide", exact: true }).waitFor();
    await page.goBack();
    await route(page, { page: "tasks" });
    await page.getByRole("heading", { name: "Tasks", exact: true }).waitFor();
    assert.equal(await tasks.getAttribute("aria-current"), "page");
    await page.goBack();
    await route(page, {});
    await composer.waitFor();
    assert.equal(await composer.inputValue(), draft);
    assert.equal(await chat.count(), 0);
    await header.getByText("Parser", { exact: true }).waitFor();
    assert.deepEqual(await composer.evaluate(editor =>
      [globalThis.document.activeElement === editor, editor.selectionStart, editor.selectionEnd, editor.selectionDirection]),
    [true, ...range]);

    assert.equal(await navigation.evaluate((node, original) => node === original, mountedNavigation), true,
      "navigation stayed mounted across Tasks and Result");
    assert.equal(await main.count(), 1);
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.window.innerWidth), true);
    assert.deepEqual(documents, [fixture.origin + "/"], "one document serves the round trip");
    assert.deepEqual(errors, []);
  });
}
