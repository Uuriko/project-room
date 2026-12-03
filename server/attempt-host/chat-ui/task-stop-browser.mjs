import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "../../../vendor/t3/effect-codex-app-server/node_modules/vite/dist/node/index.js";
import viteConfig from "../ui/vite.config.mjs";

test("Stop stays with the exact agent activity and waits for the projected outcome", { timeout: 30_000 }, async t => {
  const entryUrl = "/room-task-stop-test.js";
  const entryId = "\0room-task-stop-test";
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const server = await createServer({
    ...viteConfig, root, configFile: false,
    server: { host: "127.0.0.1", port: 0, strictPort: true, hmr: false },
    plugins: [{
      name: "room-task-stop-test",
      resolveId(id) { if (id === entryUrl) return entryId; },
      load(id) {
        if (id !== entryId) return;
        return `
          import { createElement, useState } from "react";
          import { createRoot } from "react-dom/client";
          import { ChatView } from "/server/attempt-host/chat-ui/ChatView.tsx";

          window.stopCalls = [];
          function Fixture() {
            const [control, setControl] = useState(undefined);
            window.projectControl = setControl;
            return createElement(ChatView, {
              task: { title: "Check quantity parser", agent: "Codex", host: "Linux runner",
                seatId: "linux-seat", message: "Check blank quantities.", state: "working", control },
              onSend() {}, onOpen() {},
              onStop(controlId) {
                window.stopCalls.push(controlId);
                return new Promise((resolve, reject) => {
                  window.completeStop = resolve;
                  window.rejectStop = reject;
                });
              },
            });
          }
          createRoot(document.getElementById("test-root")).render(createElement(Fixture));
        `;
      },
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url !== "/") return next();
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Task Stop fixture</title>
            <main id="test-root"></main><script type="module" src="${entryUrl}"></script></html>`);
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
  const playwrightPath = process.env.ROOM_TEST_PLAYWRIGHT_MODULE;
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : "playwright");
  const executablePath = process.env.ROOM_TEST_CHROMIUM_PATH;
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);

  const card = page.getByRole("article", { name: "Check quantity parser" });
  const stop = card.getByRole("button", { name: "Stop agent" });
  const activity = card.getByRole("status");
  const draft = page.getByRole("textbox", { name: "Message to Codex" });
  const controlId = "linux-turn-control";
  const project = state => page.evaluate(control => globalThis.window.projectControl(control), { id: controlId, state });
  await activity.waitFor();
  assert.equal(await stop.count(), 0);
  await draft.fill("Keep this draft");
  await project("available");
  await stop.waitFor();
  assert.equal(await stop.getAttribute("aria-describedby"), await activity.getAttribute("id"));
  assert.match(await activity.textContent(), /Working · Codex · Linux runner/);
  const buttonBox = await stop.boundingBox();
  assert.ok(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= 320 && buttonBox.height >= 44);

  await stop.press("Enter");
  await stop.press("Enter");
  assert.deepEqual(await page.evaluate(() => globalThis.window.stopCalls), [controlId]);
  assert.equal(await stop.getAttribute("aria-disabled"), "true");
  assert.match(await activity.textContent(), /^Working/);
  await page.evaluate(() => globalThis.window.rejectStop(new Error("Fixture failure")));
  await card.getByRole("alert").waitFor();
  assert.equal(await stop.getAttribute("aria-disabled"), "false");
  await stop.press("Enter");
  await page.evaluate(() => globalThis.window.completeStop());
  await stop.press("Enter");
  assert.deepEqual(await page.evaluate(() => globalThis.window.stopCalls), [controlId, controlId]);
  assert.match(await activity.textContent(), /^Working/);

  await project("requested");
  await activity.filter({ hasText: "Stop requested" }).waitFor();
  await activity.and(page.locator(":focus")).waitFor({ timeout: 2_000 });
  assert.equal(await stop.count(), 0);
  for (const [state, text] of [["unconfirmed", "Stop unconfirmed"], ["interrupted", "Agent turn interrupted"]]) {
    await project(state);
    await activity.filter({ hasText: text }).waitFor();
    assert.equal(await stop.count(), 0);
  }
  assert.equal(await draft.inputValue(), "Keep this draft");
});
