import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
  const request = "The Union Coffee purchase was a client meeting. Check the amount in the statement and ask for the category to be changed to Client meals before we import.";
  record("post-root", T.MESSAGE_POSTED, { messageId: "design-root", body: request, channelId: "general" });
  const publisher = store.issueAccessKey(roomId, "publisher");
  store.command(publisher, roomId, { id: "post-child", type: T.MESSAGE_POSTED, data: { messageId: "design-child",
    body: "Statement import is ready in Workspace. The preview shows the proposed category for each transaction.",
    channelId: "general", replyToId: "design-root" } });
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
    method: "POST", headers: { Authorization: `Bearer ${publisher}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id, title: "Statement import", base: "b".repeat(40), head, expectedRevision: 0,
      html: await readFile(new URL("../tests/fixtures/workspace/import-review.html", import.meta.url), "utf8") }),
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
  await page.getByText(request, { exact: true }).first().waitFor();
  const directory = process.env.ROOM_POINT_EVIDENCE_DIR;
  if (directory) await mkdir(directory, { recursive: true });
  const shot = name => directory && page.screenshot({ path: join(directory, name + ".png") });
  await shot("discussion");
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.getByRole("heading", { name: "Statement import", exact: true }).waitFor();
  assert.equal(await page.getByLabel("Instruction for this version").isVisible(), false);
  assert.equal(await page.getByRole("tablist", { name: "Attempt views" }).count(), 0);
  await page.getByRole("region", { name: "Preview", exact: true }).waitFor();
  const frame = page.frameLocator(".workspace-frame-box iframe");
  const coffee = frame.getByRole("row").filter({ hasText: "Union Coffee" });
  const amount = await coffee.getByRole("cell").last().innerText();
  const category = await coffee.locator("small").innerText();
  assert.equal(amount, "−$8.50");
  assert.equal(category, "Dining");
  const instruction = `Union Coffee (${amount}): change ${category} to Client meals before importing.`;
  const viewport = () => page.locator(".workspace-frame-box iframe").evaluate(node => ({ width: node.clientWidth, height: node.clientHeight, left: node.getBoundingClientRect().left, top: node.getBoundingClientRect().top }));
  const fit = await viewport();
  assert.ok(fit.top < 150, `preview starts ${fit.top}px below the viewport top`);
  assert.ok(fit.width > page.viewportSize().width * .85);
  await shot("fit");
  const phoneControl = page.getByRole("button", { name: "Phone", exact: true });
  if (fit.width > 384) await phoneControl.click();
  else assert.equal(await phoneControl.isVisible(), false);
  const phone = await viewport();
  await shot("phone");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByRole("button", { name: "Pin a point" }).click();
  await shot("picking");
  const target = await coffee.locator("small").boundingBox();
  const surface = page.locator("[data-pin-surface]");
  const bounds = await surface.boundingBox();
  await surface.click({ position: { x: target.x - bounds.x + target.width / 2, y: target.y - bounds.y + target.height / 2 } });
  const point = await page.locator("[data-pin-geometry]").textContent();
  assert.match(point, /^Preview point: [\d.]+% from left, [\d.]+% from top of the \d+ × \d+ CSS px viewport\.$/u);
  assert.equal(await page.getByRole("button", { name: "Pin a point" }).count(), 0);
  assert.equal(await page.locator("[data-pin-summary]").textContent(), `Point attached · ${phone.width} × ${phone.height}`);
  await page.getByLabel("Instruction for this version").fill(instruction);
  await shot("note");
  if (process.env.ROOM_POINT_SCREENSHOT) await page.screenshot({ path: process.env.ROOM_POINT_SCREENSHOT });
  await page.getByRole("button", { name: "Add to thread draft" }).click();
  await page.locator("#room-project-workspace").waitFor({ state: "hidden" });
  const draft = await page.locator("#message-input").inputValue();
  assert.ok(draft.includes(point) && draft.includes(instruction));
  assert.ok(draft.includes(`#pr-workspace/${id}/1/preview/`) && draft.endsWith("/" + head));
  await shot("returned-draft");
  const linkLength = draft.split("\n").at(-1).length;
  const [sent] = await Promise.all([
    page.waitForResponse(reply => reply.request().method() === "POST" && reply.request().postDataJSON()?.data?.body === draft),
    page.locator("#message-form button[type=submit]").click(),
  ]);
  const receipt = await sent.json();
  assert.ok(sent.ok(), JSON.stringify(receipt));
  assert.equal(receipt.event.data.body, draft);
  assert.equal(receipt.event.data.replyToId, "design-root");
  await page.waitForFunction(() => !globalThis.document.querySelector("#message-input").value);
  await shot("posted");
  if (directory) await writeFile(join(directory, "measurements.json"), JSON.stringify({ fit, phone, point, amount, category,
    draftLength: draft.length, linkLength, returnedTo: receipt.event.data.replyToId }, null, 2));
});
