// Exercise the shipped UI modules without a live Room, agent, or external network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const browser = await (process.env.ROOM_PREVIEW_BROWSER === "webkit" ? webkit : chromium).launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/src/styles.css"><nav></nav>' });
    if (path === "/src/styles.css") return route.fulfill({
      contentType: "text/css", body: await readFile(new URL("../src/styles.css", import.meta.url)),
    });
    if (path === "/workspace-previews") return route.fulfill({ contentType: "text/html",
      body: '<button onclick="this.textContent=Number(this.textContent)+1" style="width:100%;height:90vh">0</button><div style="height:130vh"></div>' });
    if (/^\/(src|strings)\/[a-z-]+\.js$/.test(path)) return route.fulfill({
      contentType: "text/javascript", body: await readFile(new URL(".." + path, import.meta.url)),
    });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("http://localhost/");
  await page.evaluate(async () => {
    const { installWorkspacePreviews } = await import("/src/workspace-previews-ui.js");
    const items = ["a", "b"].map(c => ({ id: c.repeat(32), revision: 1, publisherId: c, head: c.repeat(40),
      base: "0".repeat(40), digest: c.repeat(64), patchDigest: c.repeat(64), title: "Version " + c }));
    window.items = items;
    const client = { path: path => path, session: { roomId: "commons" }, roomRead: async path => {
      const query = new URL(path, location.href).searchParams;
      if (query.has("changes")) return { changes: { files: [] } };
      if (query.has("id")) return { item: items.find(item => item.id === query.get("id")) };
      return { items: structuredClone(items) };
    }};
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw Error("manual"); } } });
    window.workspace = installWorkspacePreviews({ client, toolbar: document.querySelector("nav"), memberLabel: id => id,
      captureThreadDraft: () => ({
        discussion: () => ({ link: "http://localhost/?room=commons#pr-record/message/design",
          messages: [{ author: "Designer", excerpt: "Keep the navigation." }] }),
        append: (link, note) => { window.draft = { link, note }; return true; },
      }) });
  });
  const comment = page.getByRole("button", { name: "Comment", exact: true });
  const options = page.locator("[data-preview-options] > summary");
  async function copyForAgent() {
    await options.click();
    await page.getByRole("button", { name: "Copy for agent" }).click();
  }
  async function compare() {
    await page.getByRole("button", { name: "Workspace", exact: true }).click();
    await page.locator("[data-preview-id]").first().click();
    await page.getByRole("tab", { name: "Changes" }).click();
    await page.locator("[data-workspace-compare]").selectOption("b".repeat(32));
    await page.locator("[data-workspace-peer] button").first().waitFor();
  }
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.locator("[data-preview-id]").first().click();
  const iframe = page.locator(".workspace-frame-box iframe");
  const frameButton = page.frameLocator(".workspace-frame-box iframe").getByRole("button");
  await frameButton.click();
  assert.equal(await frameButton.textContent(), "1");
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  const fit = await iframe.boundingBox();
  const phone = page.getByRole("button", { name: "Phone", exact: true });
  await phone.click();
  assert.equal(await phone.getAttribute("aria-pressed"), "true");
  const sized = await iframe.boundingBox();
  assert.ok(sized.width < fit.width);
  assert.equal(await frameButton.textContent(), "1", "resizing keeps the same interactive document");
  await comment.press("Enter");
  const pin = page.getByRole("button", { name: "Pin a point" });
  await pin.press("Enter");
  await page.keyboard.press("Escape");
  assert.equal(await pin.getAttribute("aria-pressed"), "false");
  assert.ok(await page.locator("dialog").isVisible());
  await pin.click();
  const surface = page.locator("[data-pin-surface]");
  const position = await surface.boundingBox();
  await surface.click({ position: { x: Math.round(position.width / 4), y: Math.round(position.height / 2) } });
  const pointText = await page.locator("[data-pin-geometry]").innerText();
  const [x, y, width, height] = pointText.match(/\d+(?:\.\d+)?/g).map(Number);
  assert.ok(Math.abs(x - 25) <= .5 && Math.abs(y - 50) <= .5);
  assert.equal(width, Math.round(sized.width));
  assert.equal(height, Math.round(sized.height));
  assert.equal(await frameButton.textContent(), "1", "pinning cannot operate a preview control");
  const scrolled = await frameButton.evaluate(button => {
    const page = button.ownerDocument.defaultView;
    page.scrollTo(0, 150);
    return page.scrollY;
  });
  assert.ok(scrolled > 0);
  assert.equal(await surface.isVisible(), false);
  assert.equal(await page.locator("[data-pin-geometry]").textContent(), pointText);
  await frameButton.click();
  assert.equal(await frameButton.textContent(), "2", "placing the point restores normal interaction");
  const instruction = page.getByLabel("Instruction for this version");
  await instruction.fill("Align this button.");
  await copyForAgent();
  await page.locator("[data-workspace-link-fallback]").waitFor();
  const packet = await page.locator("[data-workspace-link-fallback]").inputValue();
  assert.ok(packet.includes(pointText) && packet.includes("Align this button.") && packet.includes("#pr-workspace/"));
  await page.getByRole("button", { name: "Add to thread draft" }).click();
  assert.deepEqual(await page.evaluate(() => window.draft.note), pointText + "\nAlign this button.");
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.locator("[data-preview-id]").first().click();
  await frameButton.waitFor();
  await comment.click();
  assert.equal(await page.getByRole("button", { name: "Remove point" }).isVisible(), false);
  await pin.click();
  await surface.click({ position: { x: 20, y: 30 } });
  await page.evaluate(() => { window.items[0].revision++; window.workspace.refresh(); });
  await page.waitForFunction(() => globalThis.document.querySelector("[data-remove-pin]").hidden);
  assert.equal(await page.locator("[data-pin-geometry]").textContent(), "");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Workspace", exact: true }).press("Enter");
  await page.locator("[data-preview-id]").first().press("Enter");
  await comment.press("Enter");
  await instruction.focus();
  await page.keyboard.type("Move the heading.");
  await page.getByRole("button", { name: "Add to thread draft" }).press("Enter");
  await page.locator("#room-project-workspace").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.draft.note), "Move the heading.");
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  const choices = page.locator("[data-preview-id]");
  await choices.first().press("Enter");
  await comment.press("Enter");
  await instruction.fill("Only for version A.");
  await page.getByRole("button", { name: "All previews", exact: true }).press("Enter");
  assert.ok(await choices.first().evaluate(node => node === globalThis.document.activeElement));
  await choices.last().press("Enter");
  await comment.press("Enter");
  assert.equal(await instruction.inputValue(), "");
  await page.getByRole("button", { name: "All previews", exact: true }).press("Enter");
  await choices.first().press("Enter");
  await comment.press("Enter");
  assert.equal(await instruction.inputValue(), "Only for version A.");
  await page.getByRole("button", { name: "Close", exact: true }).press("Enter");
  // Restore the independent comparison fixture below.
  await page.evaluate(() => { window.items[0].revision--; });
  for (const side of ["a", "b"]) {
    await compare();
    await page.getByRole("button", { name: "Continue this version: Version " + side }).click();
    await page.getByRole("heading", { name: "Version " + side, exact: true }).first().waitFor();
    const note = page.getByLabel("Instruction for this version");
    await note.fill("Use the existing navigation.");
    await copyForAgent();
    const fallback = page.locator("[data-workspace-link-fallback]");
    await fallback.waitFor();
    const packet = await fallback.inputValue();
    assert.ok(packet.includes(side.repeat(40)) && packet.includes("Use the existing navigation.") && packet.includes("#pr-record/message/design"));
    await page.getByRole("button", { name: "Add to thread draft" }).click();
    await page.locator("dialog").waitFor({ state: "hidden" });
    const draft = await page.evaluate(() => window.draft);
    assert.ok(draft.link.includes(side.repeat(32)) && draft.note === "Use the existing navigation.");
  }
  const returned = await page.evaluate(() => {
    const source = { discussion: () => ({ link: "http://localhost/?room=commons#pr-record/message/revision",
      messages: [{ author: "Reviewer", excerpt: "Here is the revision." }] }),
      append: (link, note) => { window.followUp = { link, note }; return true; } };
    return window.workspace.openLink(new URL(window.draft.link).hash, source);
  });
  assert.equal(returned, true);
  assert.equal(await page.getByText("Open full discussion").getAttribute("href"),
    "http://localhost/?room=commons#pr-record/message/revision");
  await comment.click();
  await page.getByLabel("Instruction for this version").fill("Keep the revised navigation.");
  await page.getByRole("button", { name: "Add to thread draft" }).click();
  await page.locator("dialog").waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.followUp),
    { link: await page.evaluate(() => window.draft.link), note: "Keep the revised navigation." });
  await page.evaluate(() => window.workspace.openLink(new URL(window.draft.link).hash, {
    discussion: () => ({ link: "http://localhost/?room=commons#pr-record/message/revision", messages: [] }),
    append: () => { throw Error("A changed publication must not be drafted"); },
  }));
  const add = page.getByRole("button", { name: "Add to thread draft" });
  await comment.click();
  await add.waitFor();
  await page.evaluate(() => { window.items[1].revision++; });
  await add.click();
  await page.getByText(/This preview revision changed/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Copy for agent" }).count(), 0);
  assert.equal(await add.count(), 0);
  assert.equal(await page.getByRole("link", { name: "Open original discussion" }).getAttribute("href"),
    "http://localhost/?room=commons#pr-record/message/revision");
  await page.getByRole("button", { name: "Open current revision" }).click();
  await options.click();
  await page.getByText(/revision 2/i).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => {
    window.items[1].revision++;
    window.originalReplyVisible = true;
    const destination = {
      discussion: () => window.originalReplyVisible ? {
        link: "http://localhost/?room=commons#pr-record/message/revision",
        messages: [{ author: "Reviewer", excerpt: "Here is the revision." }],
      } : null,
      append: () => { throw Error("A stale publication must not be drafted"); },
    };
    window.workspace.openLink(new URL(window.draft.link).hash, destination);
  });
  await page.getByText(/This preview revision changed/).waitFor();
  const original = page.getByRole("link", { name: "Open original discussion" });
  await original.waitFor();
  assert.equal(await page.locator("[data-discussion-messages]").innerText(), "");
  assert.equal(await original.getAttribute("href"), "http://localhost/?room=commons#pr-record/message/revision");
  assert.equal(await page.getByRole("button", { name: "Add to thread draft" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Copy for agent" }).count(), 0);
  const removed = await page.evaluate(() => {
    const item = window.items.pop();
    window.workspace.refresh();
    return item;
  });
  await page.getByText("This shared artifact is unavailable.").waitFor();
  assert.equal(await original.getAttribute("href"), "http://localhost/?room=commons#pr-record/message/revision");
  assert.equal(await page.getByRole("button", { name: "Open current revision" }).count(), 0);
  await page.evaluate(() => { window.originalReplyVisible = false; window.workspace.refreshDiscussion(); });
  await original.waitFor({ state: "hidden" });
  assert.equal(await page.locator("[data-discussion-link]").getAttribute("href"), null);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(item => window.items.push(item), removed);
  await compare();
  await page.evaluate(() => { window.items[1].revision++; });
  await page.getByRole("button", { name: "Continue this version: Version b" }).click();
  await page.getByText(/This preview revision changed/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Copy for agent" }).count(), 0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => { window.items[1].recipientId = "friend"; });
  await compare();
  await page.getByRole("button", { name: "Continue this version: Version b" }).click();
  await page.getByLabel("Instruction for this version").waitFor();
  assert.equal(await page.getByRole("button", { name: "Add to thread draft" }).count(), 0);
  await page.locator("#workspace-comment").getByRole("button", { name: "Copy for agent" }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => { window.items.pop(); });
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await comment.click();
  await page.getByRole("tab", { name: "Changes" }).click();
  await page.getByLabel("Instruction for this version").waitFor();
  assert.equal(await page.locator("[data-workspace-compare]").isVisible(), false);
  assert.equal(await page.getByRole("button", { name: "Add to thread draft" }).isVisible(), true);
  assert.deepEqual(errors, []);
  console.log("Single publication, both optional comparison columns, manual copy, return drafts, unavailable previews, discussion revocation and directed publication passed.");
} finally { await browser.close(); }
