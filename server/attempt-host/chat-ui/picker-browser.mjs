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
          if (req.url !== "/") return next();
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
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Send to " + linux, exact: true }).press("Enter");
  assert.deepEqual(JSON.parse(await page.getByLabel("Send receipt").textContent()), {
    message: "Draft for Linux",
    seatId: "codex-linux",
  });
  assert.equal(await composer(linux).inputValue(), "");
});
