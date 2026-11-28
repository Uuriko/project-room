import test from "node:test";
import assert from "node:assert/strict";
import { receiptId, receiptBody, runCiReceipt } from "../scripts/ci-receipt.mjs";

import { REQUIRED_CHECKS } from "../server/head-qualification.mjs";
import { parseReceipt } from "../server/receipts.mjs";

const repo = "Uuriko/project-room", SHA = "f5e8e226aa".padEnd(40, "0");
const run = (over = {}) => ({ id: 77, name: "test", event: "pull_request", conclusion: "success", head_sha: SHA,
  html_url: `https://github.com/${repo}/actions/runs/77`, ...over });
const passing = REQUIRED_CHECKS.map((name, i) => ({ id: i + 1, name, status: "completed", conclusion: "success" }));
test("body is compact and never carries pull request text; id is stable per head and verdict", () => {
  const body = receiptBody({ prNumber: 6162, headSha: SHA, result: { verdict: "FAILED", detail: "Head checks failed." }, runUrl: run().html_url });
  assert.equal(body, `CI #6162 f5e8e226 FAILED Head checks failed. · ${run().html_url}`);
  assert.ok(body.length < 160);
  assert.equal(receiptId(repo, 1, SHA, "PASSED"), receiptId(repo, 1, SHA, "PASSED"));
  assert.notEqual(receiptId(repo, 1, SHA, "PASSED"), receiptId(repo, 1, SHA, "FAILED"));
  assert.match(receiptId(repo, 1, SHA, "PASSED"), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

function fakeFetch({ pulls, jobs = passing, statusBody = { total_count: 0, statuses: [] }, total = jobs.length, current = open(), roomStatus = [201], seen = [] } = {}) {
  let call = 0;
  return Object.assign(async (url, init = {}) => {
    seen.push({ url: String(url), init });
    const u = String(url);
    const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    if (u.endsWith("/pulls/6162")) return json(200, current);
    if (u.includes("/check-runs?")) return json(200, { total_count: total, check_runs: jobs });
    if (u.endsWith("/status")) return json(200, statusBody);
    if (u.includes("/commits/") && u.includes("/pulls")) return json(200, pulls);
    if (u.includes("/api/rooms/")) { const status = roomStatus[Math.min(call++, roomStatus.length - 1)]; return json(status, status < 300 ? { sequence: 1, duplicate: false } : { error: "no" }); }
    throw new Error(`unexpected ${u}`);
  }, { seen });
}
const env = { GITHUB_TOKEN: "gh-token-value", ROOM_RECEIPT_TOKEN: "room-secret-value" };
const open = (over = {}) => ({ number: 6162, state: "open", head: { sha: SHA }, body: "", ...over });

test("posts one receipt to the room, attached to the Room-Work item, with no secret in the body", async () => {
  const f = fakeFetch({ pulls: [open({ body: "Room-Work: wk-digest\nsecret-looking text" })] });
  const out = await runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: f });
  assert.equal(out.posted, true); assert.equal(out.attached, true);
  const post = f.seen.find(c => c.url.includes("/commands"));
  const sent = JSON.parse(post.init.body);
  assert.equal(sent.type, "message.posted"); assert.equal(sent.data.workItemId, "wk-digest");
  assert.equal(sent.id, sent.data.messageId); assert.match(sent.data.body, /^CI #6162 f5e8e226 PASSED Head checks passed\. · https:\/\/github\.com\//);
  assert.ok(!sent.data.body.includes("secret"), "pull request text is not copied");
  assert.ok(!JSON.stringify(sent).includes(env.ROOM_RECEIPT_TOKEN) && !out.body.includes("token"));
  assert.equal(post.init.headers.authorization, `Bearer ${env.ROOM_RECEIPT_TOKEN}`);
});

test("a closed or unknown work item still gets the receipt, unattached; no pull request posts nothing", async () => {
  const f = fakeFetch({ pulls: [open({ body: "Room-Work: gone" })], roomStatus: [422, 201] });
  const out = await runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: f });
  assert.deepEqual([out.posted, out.attached], [true, false]);
  assert.equal(f.seen.filter(c => c.url.includes("/commands")).length, 2);
  assert.equal(JSON.parse(f.seen.filter(c => c.url.includes("/commands"))[1].init.body).data.workItemId, undefined);
  const none = await runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: fakeFetch({ pulls: [open({ state: "closed" })] }) });
  assert.match(none.skipped, /no open pull request/);
  const quiet = await runCiReceipt({ event: { workflow_run: run({ conclusion: "cancelled" }) }, repo, env, fetchImpl: fakeFetch({ pulls: [open()] }) });
  assert.match(quiet.skipped, /no verdict/);
  const noToken = await runCiReceipt({ event: { workflow_run: run() }, repo, env: { GITHUB_TOKEN: "x" }, fetchImpl: fakeFetch({ pulls: [open()] }) });
  assert.match(noToken.skipped, /ROOM_RECEIPT_TOKEN/);
});

test("a hard room failure is loud", async () => {
  const f = fakeFetch({ pulls: [open()], roomStatus: [500] });
  await assert.rejects(runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: f }), /HTTP 500/);
});

test("receipt and Land use exact-head evidence across workflows, including a moving PR", async () => {
  const cases = [
    { jobs: passing.map(r => r.name === "safety-net" ? r : { ...r, conclusion: "skipped" }), expected: "INCOMPLETE Safety net passed." },
    { jobs: passing.filter(r => r.name !== "test"), expected: "INCOMPLETE Required qualification" },
    { jobs: [...passing, { id: 90, name: "aux", status: "in_progress" }], expected: "PENDING" },
    { statusBody: { total_count: 1, statuses: [{ context: "external", state: "failure" }] }, expected: "FAILED" },
    { jobs: [...passing, passing[0]], expected: "INCOMPLETE Head evidence incomplete" },
    { total: null, expected: "INCOMPLETE Head evidence incomplete" },
    { statusBody: {total_count: 0, statuses: {}}, expected: "INCOMPLETE" },
    { total: 300, expected: "INCOMPLETE Head evidence incomplete" }
  ];
  for (const { expected, ...scene } of cases) {
    const out = await runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: fakeFetch({ pulls: [open()], ...scene }) });
    assert.ok(out.body.includes(expected), out.body);
    assert.equal(parseReceipt(out.body).verdict, expected.split(" ")[0].toLowerCase());
  }
  const moved = await runCiReceipt({ event: { workflow_run: run() }, repo, env, fetchImpl: fakeFetch({ pulls: [open()], current: open({ head: { sha: "a".repeat(40) } }) }) });
  assert.match(moved.skipped, /changed/);
});
