// The landing's served bytes are the contract for strangers and crawlers
// (the server serves index.html verbatim). The sign-in wall does not add
// public-work navigation, and the footer does not advertise a public
// receipt. The /offers page's empty state is the exact string its client
// renders, so it is pinned at the source.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("the sign-in wall does not add public-work and receipt navigation", () => {
  const html = read("../index.html");
  const routes = html.slice(html.indexOf('id="signin-entry-routes"'), html.indexOf("</section>", html.indexOf('id="signin-entry-routes"')));
  assert.doesNotMatch(routes, /href="\/(?:offers|receipts)"/);
});

test("the landing footer does not advertise a public receipt", () => {
  const html = read("../index.html");
  const footer = html.slice(html.indexOf('<footer class="site-footer">'));
  // Public galleries and receipt marketing are retired. The served footer
  // keeps the legal links and must not bring a receipt card back.
  assert.doesNotMatch(footer, /receipts\/pwr_/);
  assert.doesNotMatch(footer, /Docs link sweep/);
  assert.match(footer, /href="\/terms"/);
  assert.match(footer, /href="\/privacy"/);
});

test("the offers empty state points at the gallery (F6)", () => {
  const ui = read("../src/project-offers-ui.js");
  assert.match(ui, /No open tasks right now — <a href="\/receipts">see work already done<\/a>/,
    "empty board renders the honest empty state with a gallery link");
  assert.doesNotMatch(ui, /No open offers yet\. Check back soon\./,
    "the dead-end copy is gone");
});
