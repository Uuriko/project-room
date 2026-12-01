// Audit wave LOW-D regression tests (RC-2026-09-30-3634).
// Each test encodes the contract one fixed finding restored. Every test was
// verified to fail on the pre-fix code for the intended reason (checkout the
// pre-fix source, run, re-apply the fix) before being committed here.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, symlinkSync, rmSync, utimesSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const runScript = (rel, args, { env = {}, input = "" } = {}) => new Promise((resolvePromise) => {
  const child = execFile(process.execPath, [resolve(repoRoot, rel), ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    timeout: 30000,
  }, (error, stdout, stderr) => resolvePromise({ error, stdout, stderr, code: error?.code ?? 0 }));
  if (input) child.stdin.end(input); else child.stdin.end();
});

// ---- L-31: semver card-version tie-break in agent-discovery ----



// ---- L-32: case-insensitive channel-key normalization in contact-merge ----



// ---- L-33: NaN failureThreshold fails closed to the default breaker ----


// ---- L-34: votes on deleted polls are refused ----
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { EVENT_TYPES as T } from "../src/events.js";

test("L-34: poll.voted on a deleted poll throws 'Message was deleted'", () => {
  const dir = mkdtempSync(join(tmpdir(), "lowd-l34-"));
  try {
    const store = new RoomStore(join(dir, "room.sqlite"));
    store.initialize(initialRoom());
    const owner = store.issueAccessKey("commons", "owner");
    let n = 0;
    const send = (type, data) =>
      store.command(owner, "commons", { id: `e${(n += 1)}`, type, data });
    send(T.MESSAGE_POSTED, { messageId: "m1", body: "Pick", kind: "poll", poll: { question: "Pick", options: ["a", "b"] } });
    send(T.MESSAGE_DELETED, { messageId: "m1", expectedMessageRevision: 0 });
    assert.throws(
      () => send(T.POLL_VOTED, { messageId: "m1", option: 0, active: true }),
      /Message was deleted/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- L-35: snapshot() must be a read, persist() the only writer ----


// ---- L-36: overnight quiet windows wrap midnight ----




// ---- L-37: inbound sentAt is coerced to a number, never garbage ----


// ---- L-38: totp verifyCode never throws on bad clock/step inputs ----


// ---- L-39: retry button wired before the invite preview fetch (source-contract) ----
// join.js only boots when `document` exists (no DOM lib in the repo), so the
// retention-bar guard here is the file-level contract itself: the retry
// listener must be registered before the preview fetch that can fail. Verified
// against the pre-fix source: wiring used to sit after the fetch.
test("L-39: retryWired registration precedes the /agent-invites/preview fetch in boot()", () => {
  const src = readFileSync(join(repoRoot, "src/join.js"), "utf8");
  const bootSrc = src.slice(src.indexOf("function boot()"));
  const wireAt = bootSrc.indexOf("retryWired");
  const fetchAt = bootSrc.indexOf("/agent-invites/preview");
  assert.ok(wireAt !== -1 && fetchAt !== -1, "expected retryWired guard and the preview fetch in boot()");
  assert.ok(wireAt < fetchAt, "the retry button must be wired before the preview fetch that can fail");
});

// ---- L-40: pairing-code attempt numbering is the post-increment count ----


// ---- L-41: aliased messages are visible under their channel ----


// ---- L-42: link-before-introduce is buffered, not dropped ----
import { assembleOutsideAgents, outsideAgentBody } from "../src/outside-agents.mjs";

test("L-42: a link arriving before its introduce is applied once the agent exists", () => {
  const linkMsg = {
    id: "m-link", authorId: "alice", at: Date.now(),
    body: outsideAgentBody({ v: 1, kind: "link", externalRef: "agent-1", memberId: "alice" }),
  };
  const introMsg = {
    id: "m-intro", authorId: "alice", at: Date.now(),
    body: outsideAgentBody({ v: 1, kind: "introduce", externalRef: "agent-1",
      displayName: "Agent One", origin: "room" }),
  };
  const agents = assembleOutsideAgents([linkMsg, introMsg], { alice: { active: true } });
  assert.equal(agents.length, 1);
  assert.equal(agents[0].linkedMemberId, "alice");
});

// ---- L-43: concurrent same-token room.post calls share one backend post ----


// ---- L-45: --print-cron line is shell-quoted (injection-safe) ----
// (dynamic import: shQuote was unexported pre-fix, so a static import would
// fail the whole file at load instead of this test alone)
test("L-45: shQuote makes hostile values inert inside single quotes", async () => {
  const { shQuote } = await import("../scripts/backup-verify.mjs");
  assert.equal(shQuote("a'b"), "'a'\\''b'");
  assert.equal(shQuote("plain"), "'plain'");
  assert.equal(shQuote("a$b`c\"d"), "'a$b`c\"d'");
});

test("L-45: --print-cron emits no unquoted hostile characters", async () => {
  const { shQuote } = await import("../scripts/backup-verify.mjs");
  const hostileTo = 'x";touch /tmp/lowd-pwned';
  const { stdout, code } = await runScript("scripts/backup-verify.mjs",
    ["--print-cron", "--db", "a'b", "--to", hostileTo, "--schedule", "hourly"]);
  assert.equal(code, 0);
  assert.ok(stdout.includes("'a'\\''b'"), `db not quoted as expected:\n${stdout}`);
  assert.ok(!stdout.includes('"a\'b"'), `db appears double-quoted:\n${stdout}`);

  // Every segment backup-verify.mjs shQuote's individually in the cron line
  // (cd root, --db, --to, --schedule, and the log path) must appear in its
  // single-quoted form — previously only the --db segment was asserted, so
  // dropping shQuote from any other segment (e.g. the hostile --to) went
  // unnoticed.
  const cronLine = stdout.split("\n").find((line) => line.startsWith("* * * * *"));
  assert.ok(cronLine, `no cron line emitted:\n${stdout}`);
  // The script derives its root from its own URL, so it carries a trailing
  // slash on top of the repo root this test resolves.
  const root = `${repoRoot}/`;
  const logPath = join(resolve(repoRoot, hostileTo), "backup-verify.log");
  const quotedSegments = [
    ["cd root", `cd ${shQuote(root)} &&`],
    ["--db", `--db ${shQuote("a'b")}`],
    ["--to", `--to ${shQuote(hostileTo)}`],
    ["--schedule", `--schedule ${shQuote("hourly")}`],
    ["log path", `>> ${shQuote(logPath)}`],
  ];
  for (const [name, segment] of quotedSegments) {
    assert.ok(cronLine.includes(segment),
      `${name} segment not single-quoted as ${segment}:\n${cronLine}`);
  }

  // No segment may appear in its raw, unquoted form either.
  const rawSegments = [
    ["cd root", `cd ${root} `],
    ["--db", "--db a'b"],
    ["--to", `--to ${hostileTo}`],
    ["--schedule", "--schedule hourly"],
    ["log path", `>> ${logPath}`],
  ];
  for (const [name, segment] of rawSegments) {
    assert.ok(!cronLine.includes(segment),
      `${name} segment appears unquoted (${segment}):\n${cronLine}`);
  }

  // Strongest form: once every single-quoted span ( honouring the '\''
  // escape shQuote emits for embedded quotes) is stripped, no hostile
  // character or payload fragment may remain anywhere in the cron line.
  const unquotedRemainder = cronLine.replace(/'(?:[^']|'\\'')*'/g, "");
  assert.equal(unquotedRemainder,
    "* * * * * cd  && umask 077 && mkdir -p  && node scripts/backup-verify.mjs --db  --to  --schedule  >>  2>&1",
    `unexpected unquoted content in cron line:\n${cronLine}`);
  assert.ok(!unquotedRemainder.includes("touch") && !unquotedRemainder.includes("/tmp/lowd-pwned"),
    `hostile payload survives outside single quotes:\n${cronLine}`);
});

// ---- L-46: room-templates is a recognized action again ----
test("L-46: 'room-templates' is accepted as a documented action (not usage_error)", async () => {
  const { stderr } = await runScript("scripts/agent-inbox.mjs", ["room-templates"],
    { env: { ROOM_AGENT_ORIGIN: "", ROOM_AGENT_ROOM: "", ROOM_AGENT_MEMBER: "", ROOM_AGENT_TOKEN: "" } });
  let diagnostic;
  try { diagnostic = JSON.parse(stderr.trim().split("\n").pop()); } catch { diagnostic = null; }
  assert.ok(diagnostic && diagnostic.code !== "usage_error",
    `room-templates must be a recognized action, got: ${stderr}`);
});

// ---- L-47: read-only commands must not write the onboarding state file ----
import { onboardMain } from "../scripts/agent-onboard.mjs";

test("L-47: checklist/status never rewrite the state file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lowd-l47-"));
  const statePath = join(dir, "state.json");
  try {
    const realEnv = process.env.ROOM_ONBOARD_STATE;
    process.env.ROOM_ONBOARD_STATE = statePath;
    try {
      await onboardMain(["start", "agent-9", "--name", "Nine"]);
    } finally {
      if (realEnv === undefined) delete process.env.ROOM_ONBOARD_STATE;
      else process.env.ROOM_ONBOARD_STATE = realEnv;
    }
    const fixed = new Date("2026-01-02T03:04:05.000Z");
    utimesSync(statePath, fixed, fixed);
    const before = statSync(statePath);
    process.env.ROOM_ONBOARD_STATE = statePath;
    try {
      await onboardMain(["checklist", "agent-9"]);
      await onboardMain(["status"]);
    } finally {
      if (realEnv === undefined) delete process.env.ROOM_ONBOARD_STATE;
      else process.env.ROOM_ONBOARD_STATE = realEnv;
    }
    const after = statSync(statePath);
    assert.equal(after.mtimeMs, before.mtimeMs, "read-only commands must not rewrite the state file");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- L-48: a dead live host yields structured fetch_failed notes, not a throw ----
import { liveAudit } from "../scripts/live-audit.mjs";

test("L-48: liveAudit degrades to fetch_failed notes when every fetch throws", async () => {
  const result = await liveAudit({
    origin: "https://unreachable.invalid",
    fetchImpl: async () => { throw new Error("boom"); },
  });
  assert.equal(result.ok, false);
  assert.ok(Array.isArray(result.failures) && result.failures.length > 0);
  assert.ok(result.failures.some(f => f.code === "fetch_failed"),
    `expected fetch_failed notes, got ${JSON.stringify(result.failures)}`);
});

// ---- L-49: manifest fields are validated; hash walk is symlink-safe ----
import { readManifest, computeAssetHashes, buildManifest, writeManifest, sha256Hex } from "../scripts/deploy-checks.mjs";

test("L-49: readManifest rejects version/assetCount/hash-shape drift", () => {
  const dir = mkdtempSync(join(tmpdir(), "lowd-l49-"));
  try {
    const manifestPath = join(dir, ".asset-hashes.json");
    writeManifest(manifestPath, buildManifest({ "a.js": sha256Hex("x") }));
    assert.doesNotThrow(() => readManifest(manifestPath));

    const tamper = (fn) => {
      const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
      fn(raw);
      writeFileSync(manifestPath, JSON.stringify(raw));
    };
    tamper(raw => { raw.version = 2; });
    assert.throws(() => readManifest(manifestPath), /version/);
    tamper(raw => { raw.version = 1; raw.assetCount = 99; });
    assert.throws(() => readManifest(manifestPath), /assetCount/);
    tamper(raw => { raw.assetCount = 1; raw.assets["a.js"] = "not-a-hash"; });
    assert.throws(() => readManifest(manifestPath), /hash/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("L-49: computeAssetHashes skips symlinks and paths escaping the root", () => {
  const dir = mkdtempSync(join(tmpdir(), "lowd-l49b-"));
  try {
    writeFileSync(join(dir, "real.js"), "content");
    symlinkSync(join(dir, "real.js"), join(dir, "link.js"));
    const { hashes, skipped } = computeAssetHashes(["real.js", "link.js", "../escape.js"], { root: dir });
    assert.ok(Object.hasOwn(hashes, "real.js"));
    assert.ok(!Object.hasOwn(hashes, "link.js"), "symlinks must not be followed");
    assert.ok(!Object.hasOwn(hashes, "../escape.js"), "root-escaping paths must be skipped");
    assert.ok(skipped.includes("link.js") && skipped.includes("../escape.js"),
      `expected link.js and ../escape.js in skipped, got ${JSON.stringify(skipped)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- L-50/L-51: legacy statuses union + paginated PR list (gh-stub integration) ----
test("L-50/L-51: a required check reported only as a legacy status counts as green; PR list uses --paginate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lowd-l5051-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const stub = `#!/bin/bash
echo "$@" >> "$GH_STUB_LOG"
path="$2"
case "$path" in
  repos/Uuriko/project-room) echo '{"default_branch":"main"}' ;;
  repos/Uuriko/project-room/branches/main/protection) echo '{"required_status_checks":{"checks":[{"context":"legacy-check"}],"strict":false}}' ;;
  repos/Uuriko/project-room/rulesets) echo '[]' ;;
  "repos/Uuriko/project-room/pulls?state=open&base=main&per_page=100") echo '[{"number":7,"title":"legacy only","draft":false,"mergeable":true,"mergeable_state":"clean","head":{"sha":"abc123"}}]' ;;
  repos/Uuriko/project-room/pulls/7) echo '{"mergeable_state":"clean","mergeable":true,"draft":false,"head_sha":"abc123"}' ;;
  repos/Uuriko/project-room/commits/abc123/check-runs) echo '[]' ;;
  repos/Uuriko/project-room/commits/abc123/status) echo '[{"name":"legacy-check","state":"success"}]' ;;
  *) echo 'null' ;;
esac
`;
  writeFileSync(join(bin, "gh"), stub, { mode: 0o755 });
  try {
    const { stdout, code } = await runScript("scripts/merge-queue-dryrun.mjs", [], {
      env: { PATH: `${bin}:${process.env.PATH}`, GH_STUB_LOG: join(dir, "gh-argv.log") },
    });
    assert.equal(code, 0, `dry-run failed:\n${stdout}`);
    assert.ok(/\[READY\s*\]/.test(stdout),
      `PR green only via legacy status must be READY:\n${stdout}`);
    const argv = readFileSync(join(dir, "gh-argv.log"), "utf8");
    const pullsLine = argv.split("\n").find((line) => line.includes("pulls?state=open"));
    assert.ok(pullsLine && pullsLine.includes("--paginate"),
      `open-PR listing must use --paginate:\n${argv}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- L-52: ciPanel normalizes legacy StatusContext rows ----
// (dynamic import: ciPanel was module-private pre-fix)
test("L-52: ciPanel classifies legacy StatusContext rows via state, not CheckRun status/conclusion", async () => {
  const { ciPanel } = await import("../scripts/room-health.mjs");
  const prs = [
    { number: 1, title: "legacy green", statusCheckRollup: [
      { __typename: "StatusContext", state: "SUCCESS", context: "ci/legacy" },
    ] },
    { number: 2, title: "legacy red", statusCheckRollup: [
      { __typename: "StatusContext", state: "FAILURE", context: "ci/legacy" },
    ] },
    { number: 3, title: "legacy pending", statusCheckRollup: [
      { __typename: "StatusContext", state: "PENDING", context: "ci/legacy" },
    ] },
    { number: 4, title: "checkrun green", statusCheckRollup: [
      { status: "COMPLETED", conclusion: "SUCCESS", name: "ci" },
    ] },
  ];
  const panel = ciPanel(prs);
  assert.equal(panel.pass, 2);
  assert.equal(panel.fail, 1);
  assert.equal(panel.pending, 1);
});

// ---- L-53: heartbeat/ack fetch is bounded by a 15s abort ----
import { pullOnce } from "../scripts/room-key-pull.mjs";

test("L-53: pullOnce aborts a stalled heartbeat fetch within ~15s", async () => {
  const realFetch = globalThis.fetch;
  let sawSignal = null;
  globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
    sawSignal = opts?.signal ?? null;
    sawSignal?.addEventListener("abort", () =>
      reject(new DOMException("The operation was aborted.", "AbortError")));
  });
  try {
    await assert.rejects(
      Promise.race([
        pullOnce({ origin: "https://keys.invalid", token: "t", hostId: "h" }),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("hang: no abort within 20s")), 20000)),
      ]),
      /abort/i,
    );
    assert.ok(sawSignal instanceof AbortSignal, "the fetch must receive an AbortSignal");
  } finally { globalThis.fetch = realFetch; }
});

// ---- G-L1: broadcast ack requests do not land in every inbox ----



// ---- G-L2: the retry disjunct requires the request to be open ----
// (dynamic import: isRequestEligible was extracted from the inline loop by the fix)
test("G-L2: closed requests are never eligible, even with a pending local delivery", async () => {
  const { isRequestEligible } = await import("../client/request-runner.mjs");
  assert.equal(isRequestEligible(
    { id: "r1", status: "closed" },
    { owned: true, runState: "result_ready", hasPendingDelivery: true }), false);
});

test("G-L2: open requests keep the old ownership/retry semantics", async () => {
  const { isRequestEligible } = await import("../client/request-runner.mjs");
  assert.equal(isRequestEligible(
    { id: "r1", status: "open" },
    { owned: false, runState: undefined, hasPendingDelivery: false }), true);
  assert.equal(isRequestEligible(
    { id: "r1", status: "open" },
    { owned: true, runState: "result_ready", hasPendingDelivery: true }), true);
  assert.equal(isRequestEligible(
    { id: "r1", status: "open" },
    { owned: true, runState: "needs_attention", hasPendingDelivery: true }), false);
});
