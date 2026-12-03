// Two real native executables, with offline model fixtures only. Claude Code
// reads one typed Room request and cannot reach the Room service or Anthropic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createHostEnvelope } from "../client/host-context-policy.mjs";
import { qualify } from "./formal-native-dispatch.mjs";

const dummyAuth = "disposable-room-fixture-token";
const model = "claude-sonnet-4-6";
const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

async function startMessagesFixture(marker) {
  let calls = 0;
  const id = `msg_room_${marker.replaceAll("-", "")}`;
  const output = `Claude Code fixture answer for ${marker}.`;
  const faults = [];
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (request.method === "HEAD" && pathname === "/api/hello") return response.writeHead(204).end();
    if (request.method !== "POST" || pathname !== "/v1/messages") return response.writeHead(404).end();
    try {
      assert.ok(request.headers.authorization === `Bearer ${dummyAuth}`, "unexpected gateway credential source");
      assert.ok(request.headers["x-api-key"] === undefined, "fixture uses only its dummy bearer");
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        assert.ok(bytes <= 262144, "oversized fixture request");
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model, model);
      assert.equal(body.stream, true);
      assert.equal(body.tools?.length ?? 0, 0, "fixture provider received tools");
      assert.ok(JSON.stringify(body.messages).includes(marker), "gateway received another request");
      assert.equal(++calls, 1, "more than one Messages call");
      const frames = [
        { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: output } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream", "request-id": id });
      response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""));
    } catch (error) {
      faults.push(error instanceof SyntaxError ? "invalid gateway JSON" : error.message);
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Fixture request did not match" } }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: server.address().port, id, output, faults, calls: () => calls,
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections();
      server.close(error => error ? reject(error) : resolve());
    }) };
}

export function restrictedClaudeFactory(executable) {
  assert.equal(process.platform, "darwin", "this adapter requires the exact-port macOS Seatbelt profile");
  assert.ok(isAbsolute(executable), "Claude Code path must be absolute");
  const binary = realpathSync(executable);
  return async ({ directory, marker, beforeTurn, onAdmission }) => {
    const checkout = join(directory, "claude-checkout"), fixtureHome = join(directory, "claude-home");
    mkdirSync(checkout, { mode: 0o700 });
    mkdirSync(fixtureHome, { mode: 0o700 });
    const gateway = await startMessagesFixture(marker);
    const profile = ["(version 1)", "(allow default)", "(deny network*)",
      `(allow network-outbound (remote ip "localhost:${gateway.port}"))`,
      `(deny file-read-data file-write* (subpath ${JSON.stringify(realpathSync(homedir()))}))`,
      `(allow file-read-data (literal ${JSON.stringify(binary)}))`,
      '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.secd"))',
    ].join(" ");
    let observed;
    return {
      async execute({ signal, ...input }, { binding, reportActivity }) {
        await beforeTurn();
        signal?.throwIfAborted();
        const sessionId = randomUUID(), userId = randomUUID();
        const message = { type: "user", uuid: userId, session_id: sessionId, parent_tool_use_id: null,
          message: { role: "user", content: JSON.stringify(createHostEnvelope(input)) } };
        const args = ["-p", profile, binary, "--print", "--input-format", "stream-json", "--output-format", "stream-json",
          "--verbose", "--replay-user-messages", "--include-partial-messages", "--restricted", "--safe-mode", "--tools", "",
          "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--max-turns", "1", "--permission-mode", "dontAsk",
          "--no-chrome", "--no-session-persistence", "--session-id", sessionId, "--model", model];
        const bounded = AbortSignal.timeout(12000);
        const child = spawn("/usr/bin/sandbox-exec", args, { cwd: checkout, signal: signal ? AbortSignal.any([signal, bounded]) : bounded,
          env: { HOME: fixtureHome, CLAUDE_CONFIG_DIR: join(fixtureHome, "config"), PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${gateway.port}`, ANTHROPIC_AUTH_TOKEN: dummyAuth,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", API_TIMEOUT_MS: "8000", MAX_THINKING_TOKENS: "0", CI: "1" },
          stdio: ["pipe", "pipe", "pipe"] });
        const terminal = once(child, "close");
        void terminal.catch(() => {});
        child.stderr.resume();
        child.stdin.on("error", () => {});
        child.stdin.end(JSON.stringify(message) + "\n");
        let acknowledged = false, started = false, reported = false, ended = false, stopped = false;
        let sawTextActivity = false, activityReported = false;
        let output, result, terminalError;
        let bytes = 0;
        try {
          for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
            bytes += Buffer.byteLength(line);
            assert.ok(bytes <= 524288, "bounded Claude output");
            const event = JSON.parse(line);
            if (event.session_id !== sessionId) continue;
            if (event.type === "user" && event.isReplay && event.uuid === userId) acknowledged = true;
            if (event.type === "stream_event") {
              const frame = event.event;
              if (frame?.type === "message_start" && frame.message?.id === gateway.id) started = true;
              if (started && !ended && frame?.type === "content_block_delta" && frame.delta?.type === "text_delta"
                && typeof frame.delta.text === "string" && frame.delta.text.trim()) sawTextActivity = true;
              if (started && frame?.type === "message_delta" && frame.delta?.stop_reason === "end_turn") ended = true;
              if (ended && frame?.type === "message_stop") stopped = true;
            }
            if (event.type === "assistant" && event.message?.id === gateway.id) {
              assert.equal(event.error, undefined);
              output = event.message.content.filter(block => block.type === "text").map(block => block.text).join("");
            }
            if (event.type === "result") result = event;
            if (event.type === "assistant" && typeof event.error === "string") terminalError = event.error;
            if (!reported && acknowledged && started && gateway.calls() === 1) {
              reported = true;
              onAdmission({ memberId: binding.memberId, requestMessageId: binding.requestMessageId,
                triggeringEventId: binding.openingEventId, attemptId: binding.attemptId, threadId: sessionId,
                turnId: gateway.id, source: "claude_cli_message_start" });
            }
            if (!activityReported && reported && sawTextActivity) {
              activityReported = true;
              signal?.throwIfAborted();
              void reportActivity();
            }
          }
          const [code] = await terminal;
          assert.deepEqual(gateway.faults, []);
          assert.equal(code, 0, `Claude CLI did not complete (${terminalError ?? result?.subtype ?? "no result frame"}, ${gateway.calls()} matching model requests)`);
          assert.ok(acknowledged && started && reported, "exact native acknowledgement and message-start required");
          assert.ok(activityReported, "Claude activity requires a non-empty text delta from the matched turn");
          assert.ok(ended && stopped, "native Messages stream must reach end_turn and message_stop");
          assert.equal(result?.subtype, "success");
          assert.equal(result.is_error, false);
          assert.equal(result.result, output);
          assert.equal(output, gateway.output);
          observed = { threadId: sessionId, turnId: gateway.id, output, completed: true };
          return { body: output };
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          await terminal.catch(() => {});
        }
      },
      observe({ threadId, turnId }) {
        if (observed?.threadId !== threadId || observed?.turnId !== turnId) return { completed: false, calls: gateway.calls() };
        return { output: observed.output, completed: observed.completed, calls: gateway.calls() };
      },
      close: gateway.close,
    };
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4) throw new Error("Pass the absolute paths to local Codex and Claude Code executables");
  const result = await qualify(process.argv[2], restrictedClaudeFactory(process.argv[3]));
  console.log(JSON.stringify({ ...result, runtimes: ["native Codex", "native Claude Code"],
    source: "Two native executables, each against a synthetic loopback model. No hosted inference." }, null, 2));
}
