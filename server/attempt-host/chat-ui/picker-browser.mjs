import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "../../../vendor/t3/effect-codex-app-server/node_modules/vite/dist/node/index.js";
import viteConfig from "../ui/vite.config.mjs";

test("keyboard selects a namesake and preserves the exact recipient and draft", { timeout: 30_000 }, async t => {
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
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await page.goto(`http://127.0.0.1:${port}/`);

  const composer = page.getByRole("textbox", { name: "Message to Codex" });
  const search = page.getByRole("searchbox", { name: "Find an agent" });
  const recipient = page.getByRole("listbox", { name: "Recipient" });
  await composer.fill("Draft for the Mac");
  assert.equal(await recipient.inputValue(), "codex-mac");
  await search.fill("linux");
  assert.deepEqual(await recipient.locator("option").allTextContents(), [
    "Codex · MacBook Air (current)",
    "Codex · Linux fixture",
  ]);
  await search.press("Tab");
  assert.equal(await recipient.evaluate(node => node === document.activeElement), true);
  await recipient.press("ArrowDown");
  assert.equal(await recipient.inputValue(), "codex-linux");
  assert.equal(await recipient.evaluate(node => node === document.activeElement), true);
  assert.equal(await composer.inputValue(), "");
  await composer.fill("Draft for Linux");

  await page.reload();
  assert.equal(await recipient.inputValue(), "codex-linux");
  assert.equal(await composer.inputValue(), "Draft for Linux");
  await recipient.press("ArrowUp");
  assert.equal(await composer.inputValue(), "Draft for the Mac");
  await recipient.press("ArrowDown");
  assert.equal(await composer.inputValue(), "Draft for Linux");
  await page.getByRole("button", { name: "Send to Codex" }).press("Enter");
  assert.deepEqual(JSON.parse(await page.getByLabel("Send receipt").textContent()), {
    message: "Draft for Linux",
    seatId: "codex-linux",
  });
  assert.equal(await composer.inputValue(), "");
});
