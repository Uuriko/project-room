import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { RoomStore } from "../store.mjs";
import { initialRoom } from "../bootstrap.mjs";
import { textVersion } from "../text-results.mjs";
import { createFixtureRecords } from "./chat-first-records.mjs";

const run = promisify(execFile);
const roomId = "fixture-chat-first";
const workItemId = "quantity-fix";
const seatId = "codex";
const target = "quantity.mjs";
const testName = "quantity.test.mjs";
const title = "Fix blank quantities in the import parser";
const checkout = { repository: "fixture/parser", ref: "main" };
const seed = "export function parseQuantity(value) {\n  return Number(value);\n}\n";
const testSeed = `import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuantity } from './quantity.mjs';
test('keeps zero and rejects an empty quantity', () => {
  assert.equal(parseQuantity('0'), 0);
  assert.equal(parseQuantity('  '), null);
  assert.equal(parseQuantity('12'), 12);
});
`;
const first = seed.replace("  return Number", "  if (typeof value === 'string' && value.trim() === '') return null;\n  return Number");
const second = first.replace("  if (typeof", "  if (value == null) return null;\n  if (typeof");
const testSecond = testSeed + "test('rejects a missing quantity', () => assert.equal(parseQuantity(null), null));\n";

function fixtureEdit(path, before, after) {
  const lines = (text, prefix) => text.trimEnd().split("\n").map(line => prefix + line);
  return ["*** Update File: " + path, "@@", ...lines(before, "-"), ...lines(after, "+")];
}

export async function scriptedProducer({ repo, variant, onActivity }) {
  onActivity();
  await writeFile(join(repo, target), variant === 1 ? first : second);
  if (variant === 2) await writeFile(join(repo, testName), testSecond);
  return null;
}

function respond(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

async function requestBody(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 65536) return null;
  }
  try { return JSON.parse(body); } catch { return null; }
}

export async function startChatFirstFixture({
  uiDir = fileURLToPath(new URL("./chat-first-ui/dist/", import.meta.url)),
  producer = scriptedProducer,
  additionalRunners = [],
} = {}) {
  // A rebuild can replace hashed chunks while an open tab still imports them.
  // Each disposable fixture serves the complete build it started with.
  const names = await readdir(join(uiDir, "assets"));
  const paths = ["index.html", ...names.filter(name => /^[A-Za-z0-9_.-]+$/.test(name)).map(name => `assets/${name}`)];
  const ui = new Map(await Promise.all(paths.map(async path => [path, await readFile(join(uiDir, path))])));
  const repo = await mkdtemp(join(tmpdir(), "room-chat-first-"));
  const store = new RoomStore(":memory:");
  const git = async (...args) => (await run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: repo })).stdout.trim();
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const runFixtureTests = () => run(process.execPath, ["--test", "--test-reporter=tap", testName], { cwd: repo, env: childEnv });
  async function commit(subject) {
    await git("add", "--", target, testName);
    await git("-c", "user.name=Room Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  }

  let server, closing = false;
  let activeRun = Promise.resolve();
  try {
    await git("init", "-q");
    await writeFile(join(repo, target), seed);
    await writeFile(join(repo, testName), testSeed);
    await assert.rejects(runFixtureTests(), error => error.code === 1 && error.stdout.includes("not ok"));
    const base = await commit("Seed quantity parser");
    store.initialize(initialRoom(roomId));
    const owner = store.issueAccessKey(roomId, "owner");
    const command = (key, type, data, id = randomUUID()) => store.command(key, roomId, { id, type, data }).event;
    const runners = new Map();
    const mode = producer === scriptedProducer ? "scripted" : "native";
    for (const entry of [{ seatId, name: "Codex", host: mode === "native" ? "Local test runner" : "Demo",
      produce: producer, mode }, ...additionalRunners]) {
      const { seatId: id, name, memberName = name, host, produce, mode = "scripted" } = entry;
      assert.ok(id && name && host && typeof produce === "function" && !runners.has(id));
      command(owner, "member.added", { memberId: id, displayName: memberName, kind: "agent",
        permissions: ["accept_work", "complete_work"] });
      runners.set(id, { seatId: id, name, host, produce, mode, key: store.issueAccessKey(roomId, id) });
    }
    const member = id => store.room(roomId).state.members[id];
    const agent = runners.get(seatId).key;
    const item = () => store.room(roomId).state.workItems[workItemId];
    const update = (key, type, data = {}) => command(key, type, {
      workItemId, expectedRevision: item().revision, ...data,
    });
    const records = createFixtureRecords({ store, command, roomId, owner, agent, seatId });
    const results = new Map();
    let sendReceipt, activeResult, failure;
    let observedWork = false;

    const projection = revision => {
      const work = item();
      const result = revision ? results.get(revision) : activeResult;
      const acceptedRevision = activeResult && work?.decision?.decision === "approved" &&
        work.decision.completionEventId === activeResult.completionEventId ? activeResult.revision : null;
      const runner = work ? runners.get(work.accountableMemberId) : null;
      return {
        sendContext: { audience: "Room", repository: checkout.repository, baseRef: checkout.ref },
        agents: Array.from(runners.values(), ({ seatId, name, host }) => ({ seatId, name, host }))
          .filter(choice => member(choice.seatId)?.active),
        task: runner ? {
          title, agent: runner.name, host: runner.host, seatId: runner.seatId, message: sendReceipt.message,
          state: failure ? "blocked" : acceptedRevision ? "accepted" : work.state === "completed" ? "ready"
            : work.state === "working" && observedWork ? "working" : "queued",
          activity: failure || (work.state === "working" && observedWork) ? { title: failure ?? "Editing and checking the fixture", input: "", output: "" } : undefined,
        } : null,
        result: result ?? null,
        execution: runner?.mode ?? mode,
        currentRevision: activeResult?.revision ?? null,
        acceptedRevision,
      };
    };

    async function produce(variant, runner) {
      observedWork = false;
      update(runner.key, "work.started");
      const changes = variant === 1 ? fixtureEdit(target, seed, first)
        : [...fixtureEdit(target, first, second), ...fixtureEdit(testName, testSeed, testSecond)];
      const patchText = ["*** Begin Patch", ...changes, "*** End Patch", ""].join("\n");
      const native = await runner.produce({ repo, variant, patchText, target, seatId: runner.seatId, onActivity: () => { observedWork = true; } });
      if (runner.mode === "native") {
        assert.ok(native?.threadId && native?.turnId, "Native session and turn must be identified");
        assert.deepEqual(native.approvalRequests, [], "Routine edits require no native approval");
      }
      const expectedSource = variant === 1 ? first : second;
      const expectedTest = variant === 1 ? testSeed : testSecond;
      assert.equal(await readFile(join(repo, target), "utf8"), expectedSource);
      assert.equal(await readFile(join(repo, testName), "utf8"), expectedTest);
      const revision = await commit(variant === 1 ? "Reject blank quantities" : "Reject missing quantities");
      const tree = await git("rev-parse", revision + "^{tree}");
      const { stdout } = await runFixtureTests();
      assert.equal(await git("status", "--porcelain"), "");
      assert.equal(await git("rev-parse", "HEAD"), revision);
      const paths = (await git("diff", "--name-only", base, revision)).split("\n").filter(Boolean);
      const files = await Promise.all(paths.map(async path => ({
        path, patch: await git("diff", "--no-color", "--no-ext-diff", base, revision, "--", path),
      })));
      const execution = native
        ? "Native Codex test turn: " + native.turnId + " (thread: " + native.threadId + ")"
        : "Scripted fixture";
      const evidence = [execution, "Base: " + base, "Revision: " + revision, "Tree: " + tree,
        "Patch set: " + textVersion(JSON.stringify(files)), stdout.trim()].join("\n");
      const artifact = { kind: "diff", revision, files, testOutput: stdout.trim() };
      const result = store.transaction(() => records.publish(workItemId, variant, title, evidence, artifact, runner));
      records.bind(result);
      activeResult = { ...result, revision, base, tree, files, testOutput: stdout.trim(), native };
      results.set(revision, activeResult);
    }

    function launch(variant, runner) {
      activeRun = new Promise(resolve => setImmediate(resolve)).then(() => produce(variant, runner)).catch(error => {
        failure = "Fixture failed. See the server log.";
        console.error(error);
        if (item()?.state === "working" && member(runner.seatId)?.active) {
          update(runner.key, "work.blocked", { reason: failure, nextAction: "Inspect the test fixture" });
        }
      });
    }

    function submit(body) {
      const { message, operationId, seatId: requestedSeat = runners.size === 1 ? seatId : undefined } = body ?? {};
      const runner = runners.get(requestedSeat);
      if (!runner || !member(requestedSeat)?.active) return 403;
      if (typeof message !== "string" || message.trim().length === 0 || message.length > 4000 ||
          typeof operationId !== "string" || !/^[A-Za-z0-9_-]{8,96}$/.test(operationId)) return 400;
      if (sendReceipt) return sendReceipt.operationId === operationId && sendReceipt.message === message && sendReceipt.seatId === requestedSeat ? 200 : 409;
      store.transaction(() => {
        const source = command(owner, "message.posted", { messageId: randomUUID(), body: message }, operationId);
        command(owner, "work.proposed", { workItemId, title, definitionOfDone: "Parser tests pass and the exact Git result is accepted",
          accountableMemberId: requestedSeat, humanDecisionMakerId: "owner", ownerDecisionRequired: true, mode: "write",
          sourceMessageId: source.data.messageId });
        update(runner.key, "work.accepted");
        update(runner.key, "claim.acquired", { ...checkout, paths: [target, testName],
          expiresAt: new Date(Date.now() + 3600000).toISOString() });
      });
      sendReceipt = { operationId, message, seatId: requestedSeat };
      launch(1, runner);
      return 200;
    }

    function decide(body) {
      const { revision, decision, comments, completionEventId, evidenceVersion, expectedRevision } = body ?? {};
      if (body && ["completionEventId", "evidenceVersion", "expectedRevision"].some(key => Object.hasOwn(body, key)) &&
          (typeof completionEventId !== "string" || !completionEventId || typeof evidenceVersion !== "string" ||
            !evidenceVersion || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) return 400;
      if (completionEventId && records.focus(completionEventId)?.result.workItemId !== workItemId) {
        return records.decideExample(body);
      }
      if (!["accept", "request_changes"].includes(decision)) return 400;
      if (!activeResult || revision !== activeResult.revision || item()?.state !== "completed") return 409;
      const exact = records.focus(activeResult.completionEventId);
      if (completionEventId && (completionEventId !== activeResult.completionEventId ||
          evidenceVersion !== activeResult.evidenceVersion)) return 409;
      if (item().decision) return decision === "accept" && item().decision.decision === "approved" ? 200 : 409;
      if (completionEventId && expectedRevision !== exact.result.expectedRevision) return 409;
      if (decision === "request_changes" && (!Array.isArray(comments) || comments.length === 0 ||
          comments.length > 12 || comments.some(comment => typeof comment?.text !== "string" ||
            !comment.text.trim() || comment.text.length > 1000 ||
            !activeResult.files.some(file => file.path === comment.path) ||
            !["additions", "deletions"].includes(comment.side) ||
            !Number.isInteger(comment.startLine) || comment.startLine < 1 ||
            !Number.isInteger(comment.endLine) || comment.endLine < comment.startLine))) return 400;
      // This fixture scripts one change request, followed by the exact replacement.
      if (decision === "request_changes" && activeResult.version !== 1) return 409;
      const reason = decision === "accept" ? "Accepted the reviewed Git result"
        : comments.map(({ path, side, startLine, endLine, text }) =>
            path + ":" + startLine + "-" + endLine + " (" + side + "): " + text.trim()).join("\n").slice(0, 1800);
      const runner = runners.get(item().accountableMemberId);
      if (decision === "request_changes" && !member(runner.seatId)?.active) return 403;
      store.transaction(() => records.recordDecision(activeResult, decision, reason, runner.key));
      if (decision === "request_changes") launch(2, runner);
      return 200;
    }

    server = createServer(async (request, response) => {
      try {
        const url = new URL(request.url, "http://127.0.0.1");
        if (request.method === "GET" && url.pathname === "/api/chat-first/find") {
          const kind = url.searchParams.get("kind");
          const entries = records.find((url.searchParams.get("q") ?? "").slice(0, 160));
          return respond(response, 200, { entries: kind ? entries.filter(entry => entry.group === kind) : entries });
        }
        if (request.method === "GET" && url.pathname === "/api/chat-first/record") {
          const record = records.readRecord(url.searchParams.get("selector") ?? "");
          return respond(response, record ? 200 : 404, record ?? { error: "Record unavailable" });
        }
        if (request.method === "GET" && url.pathname.startsWith("/api/chat-first/preview/")) {
          const content = records.previewContent(url.pathname.slice("/api/chat-first/preview/".length));
          if (!content) return respond(response, 404, { error: "Preview unavailable" });
          response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          return response.end(content);
        }
        if (request.method === "GET" && url.pathname === "/api/chat-first") {
          const revision = url.searchParams.get("revision");
          if (revision && !results.has(revision)) return respond(response, 404, { error: "Unknown result" });
          const completion = url.searchParams.get("completion");
          const selected = completion ?? (revision ? results.get(revision).completionEventId : null);
          const focusedResult = selected ? records.focus(selected) : null;
          if (completion && !focusedResult) return respond(response, 404, { error: "Result unavailable" });
          return respond(response, 200, { ...projection(revision), focusedResult });
        }
        if (!closing && request.method === "POST" && ["/api/chat-first/send", "/api/chat-first/decision"].includes(url.pathname)) {
          const origin = "http://127.0.0.1:" + server.address().port;
          if (request.headers.origin !== origin || !request.headers["content-type"]?.startsWith("application/json")) {
            return respond(response, 403, { error: "Use the local fixture origin" });
          }
          const body = await requestBody(request);
          const status = url.pathname.endsWith("/send") ? submit(body) : decide(body);
          return respond(response, status, status === 200 ? { ...projection(), focusedResult: null } : {
            error: status === 403 ? "This agent is unavailable for this task." : status === 409
              ? "The task or result changed. Open the current review." : "Invalid fixture request",
          });
        }
        if (request.method !== "GET" || !/^(\/|\/assets\/[A-Za-z0-9_.-]+)$/.test(url.pathname)) {
          return respond(response, 404, { error: "Not found" });
        }
        const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        const content = ui.get(path);
        if (!content) return respond(response, 404, { error: "Asset unavailable in this preview build" });
        response.writeHead(200, { "Content-Type": path.endsWith(".js") ? "text/javascript" :
          path.endsWith(".css") ? "text/css" : "text/html; charset=utf-8" });
        response.end(content);
      } catch (error) {
        console.error(error);
        respond(response, 500, { error: "Fixture error" });
      }
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    return {
      origin: "http://127.0.0.1:" + server.address().port,
      removeAgent(id) {
        const current = member(id);
        if (!runners.has(id) || !current?.active) return;
        command(owner, "member.access_changed", { memberId: id, expectedMemberRevision: current.revision,
          permissions: current.permissions, active: false });
      },
      async close() {
        closing = true;
        await new Promise(resolve => server.close(resolve));
        try { await activeRun; } finally {
          store.close();
          await rm(repo, { force: true, recursive: true });
        }
      },
    };
  } catch (error) {
    server?.close();
    store.close();
    await rm(repo, { force: true, recursive: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, modelSource, delegatedRoot, helper, ...extra] = process.argv.slice(2);
  let producer;
  if (mode !== undefined) {
    if (mode !== "--native" || !modelSource || !delegatedRoot || !helper || extra.length) {
      throw new Error("Usage: npm run preview:attempt-host:chat [-- --native MODEL_SOURCE DELEGATED_ROOT HELPER]");
    }
    const { createNativeProducer } = await import("./chat-first-native-producer.mjs");
    producer = createNativeProducer({ modelSource, delegatedRoot, helper });
  }
  const fixture = await startChatFirstFixture(producer ? { producer } : undefined);
  console.log(fixture.origin);
  process.once("SIGINT", () => void fixture.close());
  process.once("SIGTERM", () => void fixture.close());
}
