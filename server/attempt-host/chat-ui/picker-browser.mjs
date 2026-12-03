import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "../../../vendor/t3/effect-codex-app-server/node_modules/vite/dist/node/index.js";
import viteConfig from "../ui/vite.config.mjs";

test("the anchored picker keeps keyboard navigation separate from selection and preserves drafts", { timeout: 30_000 }, async t => {
  const playwright = process.env.ROOM_TEST_PLAYWRIGHT_MODULE;
  const { chromium } = await import(playwright ? pathToFileURL(playwright).href : "playwright");
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const server = await createServer({
    ...viteConfig, configFile: false, root,
    server: { host: "127.0.0.1", port: 0, strictPort: true, hmr: false },
    plugins: [{
      name: "room-agent-picker-fixture",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url?.split("?", 1)[0] !== "/") return next();
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(`<!doctype html><html lang="en"><title>Room agent picker fixture</title>
            <main id="root"></main><script type="module" src="/server/attempt-host/chat-ui/picker-browser-entry.tsx"></script></html>`);
        });
      },
    }],
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await server.close(); }
  });
  await server.listen();
  const port = server.httpServer.address().port;
  const executablePath = process.env.ROOM_TEST_CHROMIUM_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.goto(`http://127.0.0.1:${port}/`);

  const mac = "Codex · MacBook Air";
  const linux = "Codex · Linux fixture";
  const trigger = label => page.getByRole("button", { name: "Change agent: " + label, exact: true });
  const composer = label => page.getByRole("textbox", { name: "Message to " + label, exact: true });
  const dialog = page.getByRole("dialog", { name: "Choose an agent", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Find an agent", exact: true });
  const row = label => dialog.getByRole("button", { name: label, exact: true });
  const focused = locator => locator.and(page.locator(":focus")).waitFor();

  await composer(mac).fill("Draft for the Mac");
  assert.equal(await trigger(mac).evaluate(node => Boolean(node.closest("[data-composer-surface]"))), true);
  await trigger(mac).press("Enter");
  await focused(search);
  assert.notEqual(await dialog.getAttribute("aria-modal"), "true");

  await search.fill("linux");
  await row(linux).waitFor();
  for (const key of ["Enter", "Escape"]) {
    await search.dispatchEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
    assert.equal(await dialog.isVisible(), true, `IME ${key} must not commit or dismiss the popup`);
    assert.equal(await composer(mac).inputValue(), "Draft for the Mac");
  }
  await page.keyboard.press("ArrowDown");
  await focused(row(linux));
  assert.equal(await composer(mac).inputValue(), "Draft for the Mac", "focusing another agent never switches drafts");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await focused(composer(mac));
  assert.equal(await composer(mac).inputValue(), "Draft for the Mac");

  await trigger(mac).click();
  await focused(search);
  await search.fill("");
  await page.keyboard.press("ArrowDown");
  await focused(row(mac));
  await page.keyboard.press("ArrowDown");
  await focused(row(linux));
  assert.equal(await composer(mac).inputValue(), "Draft for the Mac");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await focused(composer(linux));
  assert.equal(await composer(linux).inputValue(), "");
  await composer(linux).fill("Draft for Linux");

  await page.reload();
  await trigger(linux).waitFor();
  assert.equal(await composer(linux).inputValue(), "Draft for Linux");
  await composer(linux).evaluate(node => node.setSelectionRange(4, 9, "backward"));
  await trigger(linux).click();
  await row(mac).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await composer(mac).inputValue(), "Draft for the Mac");
  await trigger(mac).click();
  await row(linux).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await composer(linux).inputValue(), "Draft for Linux");
  assert.deepEqual(await composer(linux).evaluate(node =>
    [node.selectionStart, node.selectionEnd, node.selectionDirection]), [4, 9, "backward"]);

  await trigger(linux).click();
  await focused(search);
  const bounds = await dialog.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320 &&
    bounds.y >= 0 && bounds.y + bounds.height <= 700, `popup outside the 320px viewport: ${JSON.stringify(bounds)}`);
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Send to " + linux, exact: true }).press("Enter");
  assert.deepEqual(JSON.parse(await page.getByLabel("Send receipt").textContent()), {
    message: "Draft for Linux",
    seatId: "codex-linux",
  });
  assert.equal(await composer(linux).inputValue(), "");

  const firstChoice = await browser.newPage({ viewport: { width: 390, height: 700 } });
  await firstChoice.goto(`http://127.0.0.1:${port}/?unselected`);
  const untargeted = firstChoice.getByRole("textbox", { name: "Message to an agent", exact: true });
  const linuxEditor = firstChoice.getByRole("textbox", { name: `Message to ${linux}`, exact: true });
  const chooseAgent = async () => {
    await firstChoice.getByRole("button", { name: "Choose an agent", exact: true }).press("Enter");
    const findAgent = firstChoice.getByRole("searchbox", { name: "Find an agent", exact: true });
    await findAgent.fill("linux");
    await findAgent.press("ArrowDown");
    await firstChoice.getByRole("button", { name: linux, exact: true }).and(firstChoice.locator(":focus")).waitFor();
    await firstChoice.keyboard.press("Enter");
    await linuxEditor.and(firstChoice.locator(":focus")).waitFor();
  };

  await untargeted.fill("Draft before choosing an agent");
  await untargeted.evaluate(node => node.setSelectionRange(2, 11, "backward"));
  await firstChoice.getByRole("button", { name: "Choose an agent", exact: true }).press("Enter");
  await firstChoice.getByRole("searchbox", { name: "Find an agent", exact: true }).waitFor();
  await firstChoice.keyboard.press("Escape");
  await untargeted.and(firstChoice.locator(":focus")).waitFor();
  assert.equal(await untargeted.inputValue(), "Draft before choosing an agent");
  await chooseAgent();
  assert.equal(await linuxEditor.inputValue(), "Draft before choosing an agent");
  assert.deepEqual(await linuxEditor.evaluate(node =>
    [node.selectionStart, node.selectionEnd, node.selectionDirection]), [2, 11, "backward"]);
  await firstChoice.getByRole("button", { name: `Send to ${linux}`, exact: true }).press("Enter");
  assert.deepEqual(JSON.parse(await firstChoice.getByLabel("Send receipt").textContent()), {
    message: "Draft before choosing an agent", seatId: "codex-linux",
  });

  await linuxEditor.fill("Existing draft for Linux");
  await firstChoice.evaluate(() => sessionStorage.removeItem(JSON.stringify(["room-chat-recipient", "isolated-picker"])));
  await firstChoice.reload();
  assert.equal(await untargeted.inputValue(), "", "the moved draft is not copied into the unassigned composer");
  await untargeted.fill("A separate untargeted draft");
  await chooseAgent();
  assert.equal(await linuxEditor.inputValue(), "Existing draft for Linux");
  await firstChoice.evaluate(() => sessionStorage.removeItem(JSON.stringify(["room-chat-recipient", "isolated-picker"])));
  await firstChoice.reload();
  assert.equal(await untargeted.inputValue(), "A separate untargeted draft");
});
