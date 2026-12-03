import { validId } from "../src/events.js";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { WatchJournal } from "./watch-journal.mjs";
import { runRequestQueue, runRequestOnce } from "./request-runner.mjs";
import { roomCodexHost } from "./codex-runtime.mjs";
import { scopedCodexThreads } from "./codex-supervisor.mjs";

// Explicit alternative to the shared-assistant supervisor, never a parallel
// consumer of its dedicated runtime. connect owns the existing profile lock.
// Room delivery is HTTPS; this supervisor needs no inbound port or VPN.
export async function superviseCodexRequests({ connection, db, directory, connect, cwd, policy,
  allowedRequesterIds, allowedRequestIds, signal, emit = () => {}, pollMs = 2000, timeoutMs = 300000,
  connectOnStart = false, singleRequest = false, codePublication }) {
  if (!Array.isArray(allowedRequesterIds) || !allowedRequesterIds.length || allowedRequesterIds.length > 20
    || new Set(allowedRequesterIds).size !== allowedRequesterIds.length
    || !allowedRequesterIds.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)))
    throw new Error("Explicit requester member allowlist required");
  if (allowedRequestIds !== undefined && (!Array.isArray(allowedRequestIds) || !allowedRequestIds.length || allowedRequestIds.length > 20
    || new Set(allowedRequestIds).size !== allowedRequestIds.length || !allowedRequestIds.every(validId)))
    throw new Error("Choose 1 to 20 distinct valid request IDs");
  if (singleRequest && (allowedRequesterIds.length !== 1 || allowedRequestIds?.length !== 1))
    throw new Error("Single request mode requires exactly one requester and request ID");
  if (codePublication && (!singleRequest || policy?.sandbox !== "workspace-write" || !validId(codePublication.workItemId)
    || !Number.isSafeInteger(codePublication.expectedRevision) || codePublication.expectedRevision < 0 || !codePublication.capture))
    throw new Error("Code publication requires a single workspace-write request and exact work revision");
  const selected = allowedRequestIds === undefined ? null : new Set(allowedRequestIds);
  if (typeof connect !== "function" || !Number.isInteger(pollMs) || pollMs < 1000 || pollMs > 60000
    || policy?.approvalPolicy !== "never" || !["read-only", "workspace-write"].includes(policy?.sandbox))
    throw new Error("Explicit unattended runtime policy and polling interval required");
  const allowed = new Set(allowedRequesterIds), owner = new WatchJournal(directory), controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let rpc, host, monitorError, control, lastStatus;
  const state = (status, extra = {}) => {
    const event = { type: "host_status", status, ...extra }, key = JSON.stringify(event);
    if (key !== lastStatus) { lastStatus = key; emit(event); }
  };
  // An ambiguous prior invocation owns this workspace until reconciled. Do not
  // confuse server queue eligibility with permission to start a successor.
  const unresolved = () => {
    if (db.prepare("SELECT 1 FROM request_runs WHERE response IS NULL LIMIT 1").get()) return true;
    // Switching from shared asks must not abandon that mode's owned outcome.
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_shared_runs'").get()) return false;
    const shared = db.prepare("SELECT attempt_id FROM codex_shared_runs WHERE publish IS NULL").all();
    if (!shared.length) return false;
    const runtime = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_runtime_attempts'").get()
      ? db.prepare("SELECT binding,state FROM codex_runtime_attempts").all() : [];
    return shared.some(record => {
      const attempts = runtime.filter(row => JSON.parse(row.binding).attemptId === record.attempt_id);
      return !attempts.length || attempts.some(row => !["completed", "interrupted", "failed"].includes(row.state));
    });
  };
  // A saved reply whose run report is refused or still unconfirmed needs
  // reconciliation. It is attention, not the unknown-execution fence above,
  // so it never blocks unrelated requests.
  const reportAttention = () => Boolean(db.prepare("SELECT 1 FROM request_runs WHERE delivered=1 AND reported IN (0,2) AND attempt_id IS NOT NULL LIMIT 1").get());
  const idleStatus = () => unresolved() ? "recovery_pending" : reportAttention() ? "report_reconciliation_pending" : "watching_room";
  const requesterAllowed = request => allowed.has(request.requesterId) && request.recipientId === connection.memberId;
  const selectRequest = request => (!selected || selected.has(request.id)) && !unresolved();
  const executionAllowed = request => requesterAllowed(request) && (!selected || selected.has(request.id));
  const prepare = async () => {
    controller.signal.throwIfAborted();
    if (host) return;
    rpc = await connect(scopedCodexThreads(db, connection));
    controller.signal.throwIfAborted();
    const runtimeEmit = codePublication ? event => {
      if (event.type !== "answer_delta") emit(event);
    } : emit;
    host = roomCodexHost({ connection, db, rpc, cwd, policy, timeoutMs, emit: runtimeEmit, allowRequest: executionAllowed });
    state("protocol_qualified", { providerAuthentication: "unverified" });
  };
  const execute = Object.assign(async (input, options) => {
    controller.signal.throwIfAborted();
    // runRequestOnce rechecks the allowlist before claiming and invokes prepare
    // before persisting a new attempt. Its own signal also tracks Room controls.
    state("running", { runId: input.request.id });
    return host(input, options);
  }, { prepare });
  try {
    control = setInterval(() => {
      try { if (owner.shouldStop()) abort(); }
      catch (error) { monitorError = error; abort(); }
    }, Math.min(pollMs, 1000));
    state(idleStatus(), { providerAuthentication: "unverified" });
    if (singleRequest) {
      const requestMessageId = allowedRequestIds[0];
      const patchPublication = codePublication && { ...codePublication, journalDirectory: join(realpathSync(directory), "patch-publication") };
      // runRequestOnce revalidates the selection before it starts a turn.
      emit({ type: "request_selection", requestMessageId, requesterId: allowedRequesterIds[0], execution: "not_started",
        ...(patchPublication ? { workLifecycle: "explicit_patch_submission", workItemId: patchPublication.workItemId,
          expectedRevision: patchPublication.expectedRevision } : { workLifecycle: "unchanged" }) });
      try {
        const result = await runRequestOnce({ connection, db, requestMessageId, execute,
          allowRequest: requesterAllowed, selectRequest, signal: controller.signal, ...(patchPublication && { patchPublication }) });
        // A refused run report is not settled: the reply is saved but the
        // service never accepted the outcome, so it needs reconciliation.
        const refused = result?.runReported === "refused";
        state(refused ? "recovery_pending" : "settled", { runId: requestMessageId });
        const publication = result?.publication;
        const receipt = patchPublication ? { status: result.status, requestMessageId, hostExecuted: result.hostExecuted,
          runReported: result.runReported, ...(publication?.status === "recorded" && { publication: { status: "recorded",
            operationId: publication.operationId, completionEventId: publication.completionEventId, sequence: publication.sequence } }) }
          : { ...result, requestMessageId };
        if (refused) Object.assign(receipt, { reply: "saved", report: "needs_reconciliation" });
        emit(receipt);
        return receipt;
      } catch (error) {
        state("recovery_pending", { runId: requestMessageId });
        // No retry with a new ID or empty journal: saved answers replay exactly;
        // an intent without an answer remains fenced by the existing runner.
        emit({ type: "request_interrupted", requestMessageId, delivery: "unconfirmed",
          recovery: "retain_journal_and_reconcile_or_retry_same_request" });
        throw error;
      }
    }
    if (connectOnStart && !unresolved() && !controller.signal.aborted) await prepare();
    if (!controller.signal.aborted) await runRequestQueue({ connection, db, execute, allowRequest: requesterAllowed, selectRequest,
      signal: controller.signal, intervalMs: pollMs, onPoll: () => {
        owner.health("watching"); state(idleStatus());
      }, emit: event => {
        if (event.status === "connection_unavailable") { owner.health("retrying"); state("retrying_room"); }
        else if (event.status === "delivered") {
          const refused = event.runReported === "refused";
          state(refused ? "recovery_pending" : "settled", { runId: event.requestId });
          emit(refused ? { ...event, reply: "saved", report: "needs_reconciliation" } : event);
        } else if (event.status === "report_pending") {
          state("report_reconciliation_pending", { runId: event.requestMessageId }); emit(event);
        } else if (event.status === "needs_attention") {
          state("recovery_pending", { runId: event.requestMessageId }); emit(event);
        }
      } });
  } finally {
    clearInterval(control); signal?.removeEventListener("abort", abort);
    try { await rpc?.close(); } finally {
      try { owner.health("stopped"); } finally { owner.close(); }
      state("stopped");
    }
  }
  if (monitorError) throw monitorError;
}
