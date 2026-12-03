// Runs the signed-in workspace against a disposable local Room. Requires a built request preview.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "../../scripts/acceptance-fixture.mjs";
import { signInFixtureInPlace } from "../../scripts/in-place-fixture-signin.mjs";
import { notConfiguredTelegram } from "../channel-adapters/telegram-config.mjs";
import { createRoomServer } from "../http.mjs";

const { values: { smoke } } = parseArgs({ options: { smoke: { type: "boolean", default: false } } });

const roomId = "commons";
const rolloutNote = "Release notes are in the draft. Please flag any wording that promises more than the importer supports.";
const threads = [
  {
    id: "preview-quantity",
    agent: "producer",
    question: "Can you check whether a blank quantity and a quantity of zero are handled differently in the CSV importer?",
    replies: [
      "I found that both paths currently call Number(), so a blank is converted to zero.",
      "The smallest fix is to check for whitespace before converting. It leaves explicit zero and valid numbers alone.",
      "The proposed regression cases are blank, whitespace, explicit zero and a normal positive quantity.",
    ],
  },
  {
    id: "preview-headers",
    agent: "reviewer",
    question: "Can you confirm what should happen when a CSV column is missing its header?",
    replies: [
      "Treat a header that is present but blank differently from a missing required column.",
      "The validation message should identify the column name and point the user to the first row.",
    ],
  },
];

function seedConversation({ store, keys }) {
  const account = store.accountForMember(roomId, "owner") ?? store.bindHumanAccount(roomId, "owner", "fixture-owner");
  const slot = store.createAccountSessionSlot();
  const session = store.loginAccountSession(slot.token, store.issueAccountAccessKey(account.id), slot.session.sessionRevision);
  try {
    const post = (key, data, binding) => store.command(key, roomId, {
      id: randomUUID(), type: "message.posted", data: { channelId: "general", ...data },
    }, binding);
    for (const { id, agent, question, replies } of threads) {
      post(slot.token, { messageId: id, body: question, sharedAgentId: agent }, session.sessionBinding);
      for (const [index, body] of replies.entries()) {
        post(keys[agent], { messageId: `${id}-${index + 1}`, replyToId: id, body });
      }
    }
    post(keys.guest, { messageId: "preview-rollout-note", body: rolloutNote });
  } finally {
    store.logoutAccountSession(slot.token, session.sessionRevision);
  }
}

function visibleBrowserPath() {
  if (process.env.ROOM_TEST_CHROMIUM_PATH) return process.env.ROOM_TEST_CHROMIUM_PATH;
  const expected = chromium.executablePath();
  if (smoke || existsSync(expected)) return undefined;

  // A different local Playwright package may already have installed full Chromium.
  const parts = expected.split(sep);
  const revision = parts.findIndex(part => /^chromium-\d+$/.test(part));
  const cache = parts.slice(0, revision).join(sep);
  if (revision < 0 || !existsSync(cache)) return undefined;
  const browser = parts.slice(revision + 1);
  const installed = readdirSync(cache).filter(part => /^chromium-\d+$/.test(part)).sort().reverse();
  return installed.map(part => join(cache, part, ...browser)).find(existsSync);
}

async function run() {
  const fixture = createAcceptanceFixture({ dmConsent: true });
  const { resolve: stop, promise: stopped } = Promise.withResolvers();
  let server, browser;
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    seedConversation(fixture);
    server = createRoomServer({ store: fixture.store, requestPreviewEnabled: true, telegram: notConfiguredTelegram() });
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = `${origin}/request-preview/?room=${roomId}`;
    browser = await chromium.launch({
      headless: smoke,
      executablePath: visibleBrowserPath(),
      handleSIGINT: false,
      handleSIGTERM: false,
    });
    browser.once("disconnected", stop);
    const page = await browser.newPage({ viewport: smoke ? { width: 1280, height: 800 } : null });
    page.once("close", stop);
    await page.goto(`${origin}/?room=${roomId}`);
    await signInFixtureInPlace(page, fixture.store, fixture.keys.owner, roomId);
    const preview = await page.goto(url, { waitUntil: "domcontentloaded" });
    if (preview?.status() !== 200) throw new Error("Run npm run build:attempt-host:preview before opening the workspace preview.");
    await page.getByRole("textbox", { name: /Message (?:the )?room/i }).waitFor();
    const timeline = page.getByRole("list", { name: "Room messages" });
    for (const { id, question, replies } of threads) {
      const thread = timeline.locator(`[data-message-id="${id}"]`);
      await thread.getByText(question, { exact: true }).waitFor();
      await thread.getByText(replies.at(-1), { exact: true }).waitFor();
    }
    await timeline.getByText(rolloutNote, { exact: true }).waitFor();
    if (smoke) {
      console.log("Verified the signed-in composer, two seeded threads and the separate release note.");
    } else {
      await page.bringToFront();
      console.log(`Workspace preview ready in the signed-in Chromium window: ${url}`);
      console.log("Close the preview tab or press Ctrl+C to remove the disposable fixture.");
      await stopped;
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await browser?.close().catch(() => {});
    if (server) {
      server.closeStreams();
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    fixture.store.close();
    await rm(fixture.directory, { recursive: true, force: true });
  }
}

await run();
