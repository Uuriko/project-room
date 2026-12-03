import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { EVENT_TYPES as T } from "../src/events.js";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { RoomStore } from "../server/store.mjs";
import { signInFixtureInPlace } from "./in-place-fixture-signin.mjs";

test("a signed-in human returns a point from a sandboxed publication to its original room thread", async t => {
  const store = new RoomStore(":memory:");
  const roomId = "commons";
  store.initialize(initialRoom(roomId));
  const owner = store.issueAccessKey(roomId, "owner");
  const record = (id, type, data) => store.command(owner, roomId, { id, type, data });
  record("add-publisher", T.MEMBER_ADDED, { memberId: "publisher", kind: "agent", displayName: "Preview agent", permissions: ["complete_work"] });
  record("post-root", T.MESSAGE_POSTED, { messageId: "design-root", body: "Inspect the review control.", channelId: "general" });
  record("post-child", T.MESSAGE_POSTED, { messageId: "design-child", body: "The new publication is ready.", channelId: "general", replyToId: "design-root" });
  const server = createRoomServer({ store });
  t.after(async () => {
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const id = "a".repeat(32);
  const head = "c".repeat(40);
  const response = await fetch(`${origin}/api/rooms/${roomId}/workspace-previews`, {
    method: "POST", headers: { Authorization: `Bearer ${store.issueAccessKey(roomId, "publisher")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id, title: "Review control", base: "b".repeat(40), head, expectedRevision: 0,
      html: "<main><h1>Review parser changes</h1><button>Accept revision</button></main>" }),
  });
  assert.ok(response.ok, await response.text());
  const browser = await (process.env.ROOM_PREVIEW_BROWSER === "webkit" ? webkit : chromium).launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: Number(process.env.ROOM_POINT_WIDTH ?? 1280), height: 800 } });
  page.setDefaultTimeout(6000);
  await page.goto(`${origin}/?room=${roomId}`);
  await signInFixtureInPlace(page, store, owner, roomId);
  await page.goto(`${origin}/?room=${roomId}#pr-record/message/design-child`);
  await page.locator("#thread-title").waitFor();
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.locator(`[data-preview-id="${id}"]`).click();
  const frame = page.frameLocator(".workspace-frame-box iframe");
  await frame.getByRole("button", { name: "Accept revision" }).waitFor();
  const directory = process.env.ROOM_POINT_EVIDENCE_DIR;
  if (directory) await mkdir(directory, { recursive: true });
  const shot = name => directory && page.screenshot({ path: join(directory, name + ".png") });
  const viewport = () => page.locator(".workspace-frame-box iframe").evaluate(node => ({ width: node.clientWidth, height: node.clientHeight }));
  const fit = await viewport();
  await shot("fit");
  await page.getByRole("button", { name: "Phone", exact: true }).click();
  const phone = await viewport();
  await shot("phone");
  await page.getByRole("button", { name: "Pin a point" }).click();
  await shot("picking");
  const target = await frame.getByRole("button", { name: "Accept revision" }).boundingBox();
  const surface = page.locator("[data-pin-surface]");
  const bounds = await surface.boundingBox();
  await surface.click({ position: { x: target.x - bounds.x + target.width / 2, y: target.y - bounds.y + target.height / 2 } });
  const point = await page.locator("[data-pin-description]").textContent();
  assert.match(point, /^Preview point: [\d.]+% from left, [\d.]+% from top of the \d+ × \d+ CSS px viewport\.$/u);
  await page.getByLabel("Instruction for this version").fill("Increase the accept button's spacing.");
  await shot("note");
  if (directory) await writeFile(join(directory, "measurements.json"), JSON.stringify({ fit, phone, point }, null, 2));
  if (process.env.ROOM_POINT_SCREENSHOT) await page.screenshot({ path: process.env.ROOM_POINT_SCREENSHOT });
  await page.getByRole("button", { name: "Add to thread draft" }).click();
  await page.locator("#room-project-workspace").waitFor({ state: "hidden" });
  const draft = await page.locator("#message-input").inputValue();
  assert.ok(draft.includes(point) && draft.includes("Increase the accept button's spacing."));
  assert.ok(draft.includes(`#pr-workspace/${id}/1/preview/`) && draft.endsWith("/" + head));
});
