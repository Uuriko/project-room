#!/usr/bin/env node
import { validId } from "../src/events.js";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { agentConnectionFromEnvironment } from "../client/agent-connection.mjs";
import { RoomAgentClient } from "../client/room-agent.mjs";
import { openRequestJournal } from "../client/request-runner.mjs";
import { openCodexStdio, validateCodexRuntimeConfig, checkCodexProtocol, checkCodexCredentials, CodexRuntimeSetupError, codexRuntimeSetupFailure, CODEX_RUNTIME_FAILURE_EXITS } from "../client/codex-stdio.mjs";
import { createCodexStatusWriter, readCodexHostStatus, stopCodexHost } from "../client/codex-host-status.mjs";
import { superviseCodexRoom, scopedCodexThreads } from "../client/codex-supervisor.mjs";
import { runCodexSharedAssistant } from "../client/codex-shared-assistant.mjs";
import { superviseCodexRequests } from "../client/codex-request-supervisor.mjs";
import { assertPrivatePath, ensurePrivateDirectory } from "../room-acp/src/private-files.mjs";

const safeCodeFailures = new Set(["patch_scope_invalid", "patch_scope_changed", "patch_request_changed", "patch_work_changed",
  "patch_capture_failed", "patch_publication_unconfirmed"]);

function checkedCodeSelection(workItemId, revision, repositoryUrl) {
  const expectedRevision = Number(revision);
  if (!validId(workItemId) || !/^(0|[1-9][0-9]*)$/.test(revision) || !Number.isSafeInteger(expectedRevision)
    || typeof repositoryUrl !== "string" || repositoryUrl.length > 1024 || !/^https:\/\/[^\s<>]+$/u.test(repositoryUrl))
    throw new Error("Choose a work item, exact decimal work revision, and HTTPS repository URL");
  const repository = new URL(repositoryUrl);
  if (repository.protocol !== "https:" || repository.username || repository.password) throw new Error("Choose an HTTPS repository URL without credentials");
  return { workItemId, expectedRevision, repositoryUrl };
}

function protectCodeJournal(journal, cwd) {
  const parent = dirname(resolve(journal));
  const insideWorkspace = candidate => {
    const path = relative(cwd, candidate);
    return !path || !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
  };
  // A checkout symlink could put the journal under the model's writable root.
  let ancestor = parent;
  for (;;) {
    try { lstatSync(ancestor); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; ancestor = dirname(ancestor); }
  }
  if (insideWorkspace(parent) || insideWorkspace(resolve(realpathSync(ancestor), relative(ancestor, parent))))
    throw new Error("Choose a private journal directory outside the writable workspace");
  ensurePrivateDirectory(parent, { recursive: true });
  if (insideWorkspace(realpathSync(parent))) throw new Error("Choose a private journal directory outside the writable workspace");
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try { assertPrivatePath(journal + suffix); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && argv[0] === "--capabilities") {
    console.log(JSON.stringify({ version: 1, transport: "room-https", modes: ["watch", "watch-requests", "run-request", "run-code-request"],
      selection: "explicit-requester-and-request", recovery: "durable-intent-and-saved-answer",
      runtimeReadiness: "unverified", preflight: "--preflight", workLifecycle: "unchanged",
      codeRequest: { selection: "exact-assigned-work-and-revision", sandbox: "workspace-write",
        result: "private-patch-submission", recovery: "same-request-and-journal" } }));
    return;
  }
  if (argv[0] === "--help") {
    console.log(`Usage:
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs --list
  node scripts/run-codex-room.mjs --capabilities
  node scripts/run-codex-room.mjs --check /absolute/runtime.json
  node scripts/run-codex-room.mjs --preflight /absolute/runtime.json
  node scripts/run-codex-room.mjs --status-watch /absolute/journal.sqlite
  node scripts/run-codex-room.mjs --stop-watch /absolute/journal.sqlite
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs --watch /absolute/journal.sqlite /absolute/runtime.json
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs --watch-requests /absolute/journal.sqlite /absolute/runtime.json MEMBER_ID[,MEMBER_ID...] [REQUEST_ID[,REQUEST_ID...]]
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs --run-request /absolute/journal.sqlite /absolute/runtime.json MEMBER_ID REQUEST_ID
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs --run-code-request /absolute/private/journal.sqlite /absolute/runtime.json MEMBER_ID REQUEST_ID WORK_ID EXPECTED_REVISION HTTPS_REPOSITORY
  ROOM_AGENT_CONFIG="/path/room" node scripts/run-codex-room.mjs RUN_ID /absolute/journal.sqlite /absolute/runtime.json

Runtime JSON requires command (absolute Codex executable), cwd (real workspace), codexHome (dedicated private directory outside workspace and operator Codex home), policy {approvalPolicy:"never",sandbox:"read-only"|"workspace-write"}; optional model, requestTimeoutMs, turnTimeoutMs.
Authenticate the dedicated Codex home explicitly using Codex login with CODEX_HOME set to that directory and cli_auth_credentials_store="file". No operator credentials or sessions are imported.
--check starts the isolated-home App Server protocol only; it performs no model turn and does not prove provider authentication.
--run-request performs one explicitly selected request and exits after delivery or error. Retry the same IDs and journal after disconnection; unknown outcomes require reconciliation. It does not accept or complete linked work.
--run-code-request uses workspace-write for one explicitly selected private request and assigned work revision. Match the dedicated Git checkout's repository and ref to its Room claim. The claim needs the full-repository glob **. Use a private journal directory outside the checkout. This mode captures a local Git patch for private Room review. File uploads may require a spend grant. After interruption, retry the same arguments and journal to recover without repeating a completed turn.
Optional REQUEST_ID selection limits new execution; omitting it enables all eligible requests from enabled requesters. Saved replies retain their original operation for recovery, and disabling a requester still blocks delivery.
Normal invocation executes one already-created public Room assistant run assigned to this member. --watch-requests instead receives formal requests addressed to this member from the explicitly enabled requester member IDs over Room HTTPS; it does not use Tailscale or consume ordinary messages. Run only one mode per journal and dedicated Codex profile. Keep the private journal and Codex home for exact retries and reconciliation. Interactive approvals/questions are denied with an attention notice. No unsandboxed fallback is used.`);
    return;
  }
  if (argv.length === 1 && argv[0] === "--list") {
    const connection = agentConnectionFromEnvironment();
    const { runs } = await new RoomAgentClient(connection).assistant();
    console.log(JSON.stringify(runs.filter(run => run.coordinatorMemberId === connection.memberId).map(run => ({ runId: run.id, status: run.status, sourceMessageId: run.sourceMessageId }))));
    return;
  }
  if (["--status-watch", "--stop-watch"].includes(argv[0])) {
    if (argv.length !== 2 || !isAbsolute(argv[1])) throw new Error("Absolute journal path required");
    console.log(JSON.stringify(argv[0] === "--stop-watch" ? stopCodexHost(argv[1]) : readCodexHostStatus(argv[1])));
    return;
  }
  const preflight = argv[0] === "--preflight";
  const codeRequest = argv[0] === "--run-code-request";
  const singleRequest = argv[0] === "--run-request" || codeRequest;
  const requestWatch = argv[0] === "--watch-requests" || singleRequest;
  const check = argv[0] === "--check" || preflight, watch = argv[0] === "--watch" || requestWatch;
  const [runId, journalPath, configPath] = check ? [null, null, argv[1]] : argv;
  if (argv.length !== (check ? 2 : codeRequest ? 8 : requestWatch ? (argv.length === 5 ? 5 : 4) : 3) || !isAbsolute(configPath ?? "") || !check && (!runId || !isAbsolute(journalPath ?? "")))
    throw new Error("Invalid arguments; use --help");
  const journal = codeRequest ? resolve(journalPath) : journalPath;
  const allowedRequesterIds = requestWatch ? argv[3].split(",") : undefined;
  if (requestWatch && (allowedRequesterIds.length > 20 || new Set(allowedRequesterIds).size !== allowedRequesterIds.length
    || allowedRequesterIds.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))))
    throw new Error("Choose 1 to 20 distinct requester member IDs");
  const allowedRequestIds = requestWatch && (codeRequest || argv.length === 5) ? argv[4].split(",") : undefined;
  if (allowedRequestIds && (allowedRequestIds.length > 20 || new Set(allowedRequestIds).size !== allowedRequestIds.length
    || !allowedRequestIds.every(validId))) throw new Error("Choose 1 to 20 distinct valid request IDs");
  if (singleRequest && (allowedRequesterIds?.length !== 1 || allowedRequestIds?.length !== 1))
    throw new Error("Single request mode requires exactly one requester and request ID");
  const code = codeRequest ? checkedCodeSelection(argv[5], argv[6], argv[7]) : undefined;
  let settings;
  try { settings = validateCodexRuntimeConfig(JSON.parse(readFileSync(configPath, "utf8"))); }
  catch (error) { throw error instanceof CodexRuntimeSetupError ? error : new CodexRuntimeSetupError("invalid_runtime", error.message); }
  const connection = check ? null : agentConnectionFromEnvironment();
  // Native setup pins the visible room identity. Validate the connection that
  // this child actually loaded, closing the file-replacement race at launch.
  if (connection && process.env.ROOM_HOST_SCOPE !== undefined) {
    let expected;
    try { expected = JSON.parse(process.env.ROOM_HOST_SCOPE); } catch { /* refuse below */ }
    const fields = ["origin", "roomId", "memberId"];
    if (!expected || typeof expected !== "object" || Array.isArray(expected)
      || Object.keys(expected).length !== fields.length
      || fields.some(field => typeof expected[field] !== "string" || !expected[field] || expected[field] !== connection[field]))
      throw new Error("Room connection changed; reconnect the agent in My Mac");
  }
  let codePublication;
  if (code) {
    if (settings.policy.sandbox !== "workspace-write" || settings.macTools)
      throw new Error("Code requests require workspace-write without desktop tools");
    protectCodeJournal(journal, settings.cwd);
    const { workItemId, expectedRevision, repositoryUrl } = code;
    const { createNativeGitResultCapture } = await import("../client/native-git-result.mjs");
    codePublication = { workItemId, expectedRevision, repositoryUrl, capture: createNativeGitResultCapture({ cwd: settings.cwd, repositoryUrl }) };
  }
  const db = check ? null : openRequestJournal(journal);
  const threads = db ? scopedCodexThreads(db, connection) : [];
  let rpc, statusWriter;
  const controller = new AbortController(), stop = () => controller.abort();
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    if (watch) {
      const emit = event => {
        statusWriter ??= createCodexStatusWriter(realpathSync(`${journal}.watch`), connection, { onError: () => controller.abort() });
        statusWriter.event(event); console.log(JSON.stringify(event));
      };
      const supervise = requestWatch ? superviseCodexRequests : superviseCodexRoom;
      await supervise({ connection, db, directory: `${journal}.watch`, cwd: settings.cwd, policy: settings.policy, allowedRequesterIds, allowedRequestIds, singleRequest,
        ...(codePublication && { codePublication }),
        signal: controller.signal, timeoutMs: settings.turnTimeoutMs, connectOnStart: true, emit,
        connect: async allowedThreadIds => {
          let transport;
          try {
            transport = openCodexStdio(settings, { allowedThreadIds, onAttention: event => console.error(JSON.stringify(event)) });
            await checkCodexProtocol(transport, settings, { threadId: allowedThreadIds[0] });
            const readiness = await checkCodexCredentials(transport);
            emit({ type: "host_readiness", ...readiness });
            if (readiness.credentials === "login_required") throw new CodexRuntimeSetupError("login_required", "Dedicated Codex login required");
            return transport;
          }
          catch (error) {
            const failureCode = codexRuntimeSetupFailure(error);
            if (failureCode) emit({ type: "host_status", status: "recovery_pending", failureCode });
            await transport?.close(); throw error;
          }
        } });
      return;
    }
    rpc = openCodexStdio(settings, { allowedThreadIds: threads, onAttention: event => {
      console.error(JSON.stringify({ ...event, message: "Interactive request denied: this host has no connected approval/input UI." }));
    } });
    const qualified = await checkCodexProtocol(rpc, settings, { threadId: threads[0] });
    if (check) {
      console.log(JSON.stringify(preflight ? { ...qualified, protocol: "qualified", ...await checkCodexCredentials(rpc) } : qualified));
    } else {
      const result = await runCodexSharedAssistant({ connection, db, rpc, cwd: settings.cwd, policy: settings.policy,
        runId, signal: controller.signal, timeoutMs: settings.turnTimeoutMs,
        emit: event => console.log(JSON.stringify(event)) });
      console.log(JSON.stringify({ status: result.result.status, runId, resultMessageId: result.result.resultMessageId ?? null }));
    }
  } catch (error) {
    const failureCode = codexRuntimeSetupFailure(error);
    if (failureCode) { try { statusWriter?.event({ type: "host_status", status: "stopped", failureCode }); } catch { /* exit code still carries the closed safe failure */ } }
    throw error;
  } finally {
    statusWriter?.close();
    try { await rpc?.close(); } finally { db?.close(); process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main().catch(error => {
  const failureCode = codexRuntimeSetupFailure(error);
  if (process.argv[2] === "--run-code-request") console.error(JSON.stringify({ status: "stopped", code: failureCode ?? (safeCodeFailures.has(error.code) ? error.code : "code_request_unresolved"),
    hint: "Check --help and retain the original journal. Reconcile or retry with the same request and work revision." }));
  else console.error(error.message);
  process.exitCode = failureCode ? CODEX_RUNTIME_FAILURE_EXITS[failureCode] : 1;
});
