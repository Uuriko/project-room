import { hostReplyBody } from "./host-result.mjs";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, openSync, closeSync, chmodSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { RoomAgentClient } from "./room-agent.mjs";
import { parseReportedPatchAttachment } from "../src/work-packet.js";
import { createWorkBrief } from "./work-brief.mjs";
import { publishManagedPatch } from "./managed-patch-publication.mjs";
import { validId } from "../src/events.js";
import { normalizeClaimRepository } from "../server/work-claims.mjs";

const patchError = (code, message) => Object.assign(new Error(message), { code });

function publicationSelection(option) {
  const { workItemId, expectedRevision, repositoryUrl, journalDirectory, capture } = option;
  if (!validId(workItemId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
    !isAbsolute(journalDirectory ?? "") || typeof repositoryUrl !== "string" || !repositoryUrl.startsWith("https://") ||
    typeof capture?.prepare !== "function" || typeof capture?.capture !== "function")
    throw patchError("patch_scope_invalid", "Choose one explicit coding assignment, work revision and checkout");
  return { workItemId, expectedRevision, repositoryUrl, journalDirectory };
}


// The caller selects a private local file and one configured host. This is not
// a watcher or permission to run arbitrary room messages. SQLite serializes
// concurrent intent claims; a crash after claiming never silently reruns a host.
export function openRequestJournal(filename) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  closeSync(openSync(filename, "a", 0o600)); chmodSync(filename, 0o600);
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS request_runs (id TEXT PRIMARY KEY, response TEXT, delivered INTEGER NOT NULL DEFAULT 0)");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("PRAGMA table_info(request_runs)").all().some(column => column.name === "attempt_id"))
      db.exec("ALTER TABLE request_runs ADD COLUMN attempt_id TEXT");
    if (!db.prepare("PRAGMA table_info(request_runs)").all().some(column => column.name === "delivery_refused"))
      db.exec("ALTER TABLE request_runs ADD COLUMN delivery_refused INTEGER NOT NULL DEFAULT 0");
    // reported tracks the service run report separately from local delivery:
    // 0 pending, 1 reported, 2 terminally refused. Older delivered rows are not
    // proof the service saw the report, so rows with an attempt stay pending and
    // are reconciled by an idempotent report. Rows without an attempt have none.
    if (!db.prepare("PRAGMA table_info(request_runs)").all().some(column => column.name === "reported")) {
      db.exec("ALTER TABLE request_runs ADD COLUMN reported INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE request_runs SET reported=1 WHERE delivered=1 AND attempt_id IS NULL");
    }
    if (!db.prepare("PRAGMA table_info(request_runs)").all().some(column => column.name === "patch_publication"))
      db.exec("ALTER TABLE request_runs ADD COLUMN patch_publication TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS request_runs_retryable_delivery ON request_runs(delivered, delivery_refused) WHERE response IS NOT NULL");
    // The recovery scan's real predicate includes reported=0 rows; the partial
    // index above cannot serve the OR, so give the scan its own matching index.
    db.exec("CREATE INDEX IF NOT EXISTS request_runs_unsettled ON request_runs(delivery_refused) WHERE response IS NOT NULL AND (delivered=0 OR reported=0)");
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  return db;
}

// execute receives no connection secret: only the selected conversation and
// preparation. It returns { body, codeResult? }, not commands. Room validates the exact
// original answer basis on delivery; no automatic rebase after clarification.
export async function runRequestOnce({ connection, requestMessageId, db, execute, preflight, signal, allowRequest, selectRequest, savedRequestId, patchPublication }) {
  if (typeof execute !== "function" || !connection.memberId) throw new Error("A configured host and pinned member are required");
  if (allowRequest !== undefined && typeof allowRequest !== "function") throw new Error("Request selection must be a function");
  if (selectRequest !== undefined && typeof selectRequest !== "function") throw new Error("Execution selection must be a function");
  const checkExecution = request => {
    if (selectRequest && selectRequest(request) !== true)
      throw Object.assign(new Error("Request is not selected for execution"), { code: "request_not_selected" });
  };
  const checkSelection = request => {
    if (allowRequest && allowRequest(request) !== true)
      throw Object.assign(new Error("Requester is not enabled for this host"), { code: "requester_not_allowed" });
  };
  const publication = patchPublication === undefined ? null : publicationSelection(patchPublication);
  const client = new RoomAgentClient(connection);
  let context = await client.replyContext(requestMessageId, { limit: 50, signal });
  if (context.viewerId !== connection.memberId || context.request.recipientId !== connection.memberId)
    throw new Error("Request must be addressed to the configured member");
  checkSelection(context.request);
  const id = "host-" + createHash("sha256").update(JSON.stringify([
    connection.origin, connection.roomId, connection.memberId, requestMessageId,
    context.roomCreatedEventId, context.request.openingEventId
  ])).digest("hex");
  const report = (attemptId, action, basis = {}, reportSignal = signal) => client.requestRuns({ requestMessageId, attemptId, action,
    ...basis }, { signal: reportSignal });
  const deliver = async record => {
    const input = JSON.parse(record.response);
    const pending = record.patch_publication && JSON.parse(record.patch_publication);
    let published = pending?.receipt;
    if (pending && !published) {
      if (!pending.result) throw patchError("patch_capture_failed", "The original patch was not captured; inspect the saved run");
      try {
        published = await publishManagedPatch({ connection, requestMessageId, expectedRevision: publication.expectedRevision,
          journalDirectory: publication.journalDirectory, result: pending.result, requestBasis: pending.requestBasis,
          fetchImpl: connection.fetchImpl, signal });
      } catch (error) {
        if (["patch_work_changed", "patch_request_changed", "patch_request_mismatch"].includes(error.code))
          await report(record.attempt_id, "needs_attention", {}, AbortSignal.timeout(5000)).catch(() => {});
        throw error;
      }
      if (published?.status !== "recorded")
        throw patchError("patch_publication_unconfirmed", "Patch publication is unconfirmed; retain the original journal");
      const { result, ...basis } = pending;
      db.prepare("UPDATE request_runs SET patch_publication=? WHERE id=?").run(JSON.stringify({ ...basis, receipt: published }), id);
    }
    let receipt;
    try { receipt = await client.replyAction("room_respond_to_request", input, { signal }); }
    catch (error) {
      if ([409, 422].includes(error?.status)) {
        // Closed requests are absent from agentWork: retain a local attention
        // fence across restarts without changing the saved answer or operation.
        db.prepare("UPDATE request_runs SET delivery_refused=1 WHERE id=?").run(id);
        if (record.attempt_id) await report(record.attempt_id, "needs_attention", {}, AbortSignal.timeout(5000)).catch(() => {});
        if (published) return { status: "publication_recorded", requestId: id, publication: published,
          hostExecuted: false, runReported: "refused" };
      }
      throw error;
    }
    if (receipt.status !== "recorded") throw new Error("Reply delivery is unconfirmed; retain the journal and retry unchanged");
    db.prepare("UPDATE request_runs SET delivered=1, delivery_refused=0 WHERE id=?").run(id);
    return reportDelivered(record, { status: "delivered", requestId: id, receipt, hostExecuted: false,
      ...(published && { publication: published }) });
  };
  // The reply is recorded; a lost run report must not be hidden. Retryable
  // failures keep reported=0 and surface to the queue's backoff; a terminal
  // refusal (e.g. 404/409 missing or owned run) is recorded so it stops retrying.
  const reportDelivered = async (record, result) => {
    if (!record.attempt_id) { db.prepare("UPDATE request_runs SET reported=1 WHERE id=?").run(id); return { ...result, runReported: true }; }
    try { await report(record.attempt_id, "delivered"); }
    catch (error) {
      // Only a definite 4xx refusal is terminal. Timeouts (408), throttling, auth,
      // 5xx, transport errors and an unreadable 2xx leave the outcome unconfirmed:
      // keep it pending so the next pass reconciles the same attempt.
      const definite = error?.status >= 400 && error.status < 500 && ![401, 408, 425, 429].includes(error.status)
        && !["TypeError", "TimeoutError", "AbortError"].includes(error?.name);
      if (!definite) throw Object.assign(error, { runReportPending: true, requestId: id });
      db.prepare("UPDATE request_runs SET reported=2 WHERE id=?").run(id);
      return { ...result, runReported: "refused", reportStatus: error.status };
    }
    db.prepare("UPDATE request_runs SET reported=1 WHERE id=?").run(id);
    return { ...result, runReported: true };
  };
  if (savedRequestId !== undefined && savedRequestId !== id)
    throw Object.assign(new Error("Saved reply identity changed; reconcile the original attempt"), { code: "saved_reply_identity_mismatch" });
  const prior = db.prepare("SELECT * FROM request_runs WHERE id=?").get(id);
  if (savedRequestId !== undefined && !prior?.response)
    throw new Error("Saved reply is unavailable; reconcile the original attempt");
  if (prior) {
    const savedPublication = prior.patch_publication && JSON.parse(prior.patch_publication);
    if (Boolean(savedPublication) !== Boolean(publication) ||
      savedPublication && !isDeepStrictEqual(savedPublication.selection, publication))
      throw patchError("patch_scope_changed", "Resume this run with its original publication selection");
    if (!prior.response) throw new Error("Host outcome is unknown; reconcile the original attempt before proceeding");
    // A known local delivery whose run report is pending only reports; the saved
    // reply is not replayed again.
    if (prior.delivered === 1 && prior.reported === 0)
      return reportDelivered(prior, { status: "delivered", requestId: id, hostExecuted: false, reportOnly: true,
        ...(savedPublication?.receipt && { publication: savedPublication.receipt }) });
    // Even an already delivered response is reconciled through the service's
    // idempotent command path, never a stale local assertion of current access.
    return deliver(prior);
  }
  checkExecution(context.request);
  const messages = [...context.page.items];
  const target = context.preparation?.reviewTarget;
  let pages = 1;
  while (context.page.hasMore) {
    if (++pages > 10) throw new Error("Request exceeds the automatic preparation limit; inspect it directly");
    context = await client.replyContext(requestMessageId, { cursor: context.page.nextCursor, limit: 50, signal });
    if (context.viewerId !== connection.memberId || context.request.recipientId !== connection.memberId)
      throw new Error("Request identity changed while preparing");
    const nextTarget = context.preparation?.reviewTarget;
    if (Boolean(target) !== Boolean(nextTarget) ||
      target && Object.entries(target).some(([key, value]) => nextTarget[key] !== value))
      throw new Error("Reviewed result changed while preparing the request");
    messages.push(...context.page.items);
  }
  checkSelection(context.request);
  if (!context.current.answerBasis || !context.preparation) throw new Error("Request is not ready or service lacks prepared context");
  if (target) {
    const opening = messages.find(message => message.eventId === context.request.openingEventId);
    if (opening?.message?.replyToId !== target.evidenceMessageId)
      throw new Error("Reviewed result does not match the request opening");
    const selected = await client.workResult(target.workItemId, { completionEventId: target.completionEventId, signal });
    const { result, selection } = selected;
    const expectedStatus = selected.current.completionEventId === target.completionEventId ? "current" : "historical";
    if (selected.viewerId !== connection.memberId || selection.status !== expectedStatus ||
      result.kind !== "room_text" || result.receipt.eventId !== target.completionEventId ||
      result.receipt.evidenceVersion !== target.evidenceVersion || result.text.evidenceVersion !== target.evidenceVersion ||
      result.text.messageId !== target.evidenceMessageId || result.text.postedById !== connection.memberId ||
      typeof result.text.body !== "string")
      throw new Error("Exact reviewed result is unavailable");
    const pin = parseReportedPatchAttachment(result.text.body);
    let patch;
    if (pin) {
      try { patch = await client.readReviewedPatch(pin, target.evidenceMessageId, { signal }); }
      catch (error) {
        signal?.throwIfAborted();
        throw new Error("Exact reviewed patch is unavailable", { cause: error });
      }
    }
    // The current work projection could describe a later submission. Carry
    // only the work identity and the reviewed completion's verified text.
    const { version, evaluatedThrough, room, instructions, previousExchanges, omitted, externalExecution } = context.preparation;
    context = { ...context, preparation: {
      version, evaluatedThrough, room, instructions, previousExchanges, omitted, externalExecution,
      work: { id: target.workItemId }, reviewTarget: target,
      reviewedResult: { ...target, body: result.text.body, ...(patch !== undefined && { patch }), selectionStatus: selection.status, trust: "untrusted-room-data" },
    } };
  } else if (context.preparation.work && context.request.workItemId) {
    const selected = await client.workContext(context.request.workItemId, { signal });
    if (selected.viewer.id !== connection.memberId || selected.roomId !== connection.roomId
      || selected.work.id !== context.request.workItemId) throw new Error("Linked work context identity changed");
    context = { ...context, preparation: { ...context.preparation, work: selected.work, workBrief: await createWorkBrief(selected),
      workBriefBoundary: "Separately observed linked work context. This conversation does not authorize work transitions; revalidate work before acting." } };
  }
  if (Buffer.byteLength(JSON.stringify({ messages, preparation: context.preparation })) > 262144)
    throw new Error("Request exceeds the automatic preparation limit; inspect it directly");
  const basis = { expectedRequestRevision: context.current.answerBasis.expectedRequestRevision,
    contextEventId: context.current.answerBasis.contextEventId };
  let preparedPatch;
  if (publication) {
    const { workItemId, expectedRevision, repositoryUrl } = publication;
    if (context.request.workItemId !== workItemId)
      throw patchError("patch_scope_invalid", "The addressed request is not linked to the selected work");
    const selected = await client.workContext(workItemId, { signal });
    const work = selected.work, claim = work.claim;
    if (selected.roomId !== connection.roomId || selected.viewer.id !== connection.memberId ||
      work.id !== workItemId || work.revision !== expectedRevision || work.accountableMemberId !== connection.memberId ||
      work.mode !== "write" || selected.next.action !== "in_progress" || selected.next.memberId !== connection.memberId ||
      !selected.suggestedActions.some(action => action.action === "complete") ||
      claim?.holderId !== connection.memberId || !claim.paths?.includes("**") ||
      typeof claim.repository !== "string" || typeof claim.ref !== "string" ||
      normalizeClaimRepository(claim.repository).toLowerCase() !== normalizeClaimRepository(repositoryUrl).toLowerCase())
      throw patchError("patch_scope_invalid", "Coding publication needs in-progress assigned work and its current whole-checkout claim");
    const git = await patchPublication.capture.prepare({ signal });
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(git?.baseRevision ?? "") ||
      claim.ref.replace(/^refs\/heads\//, "") !== git.ref)
      throw patchError("patch_scope_invalid", "The local checkout does not match the claimed Git ref");
    preparedPatch = { selection: publication, requestBasis: { ...basis, workItemId, roomCreatedEventId: context.roomCreatedEventId,
      openingEventId: context.request.openingEventId }, git };
    // No workspace writes are authorized by the conversation text itself.
  }
  // Recovering a saved answer or publication never prepares a new runtime.
  await preflight?.();
  signal?.throwIfAborted();
  checkExecution(context.request);
  if (execute.prepare) await execute.prepare({ signal });
  signal?.throwIfAborted();
  checkExecution(context.request);
  const attemptId = randomUUID();
  const claimed = db.prepare("INSERT OR IGNORE INTO request_runs(id,attempt_id,patch_publication) VALUES (?,?,?)")
    .run(id, attemptId, preparedPatch ? JSON.stringify(preparedPatch) : null).changes;
  if (!claimed) throw new Error("Another runner owns this attempt; reconcile before proceeding");
  // Persist intent first. An ambiguous reservation response never starts a host.
  try { await report(attemptId, "claim", basis); }
  catch (error) {
    // A definite refusal happened before invocation. Network uncertainty keeps
    // the intent: even a retry must not infer that a reservation was absent.
    if (error?.status >= 400 && error.status < 500) db.prepare("DELETE FROM request_runs WHERE id=? AND response IS NULL").run(id);
    throw error;
  }
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let heartbeat = null, activityReport = null, acceptingActivity = true;
  const reportActivity = () => {
    if (!acceptingActivity || controller.signal.aborted) return;
    // Optional telemetry. A rolling upgrade or missed observation must not
    // strand an answer or authorize another invocation.
    activityReport ??= report(attemptId, "activity", basis,
      AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])).catch(() => {});
    return activityReport;
  };
  const timer = setInterval(() => {
    if (heartbeat) return;
    heartbeat = report(attemptId, "working", basis, AbortSignal.timeout(10000))
      .catch(error => {
        // Only a definite service refusal (the request changed, paused or
        // closed) stops the host. A transient report failure — network
        // drop, timeout, 5xx, or throttling (408/429) — must not: aborting
        // here kills healthy work and leaves the journal row without an
        // outcome, which every later run then refuses as unknown. Other
        // report sites tolerate failures the same way.
        if (error?.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429)
          controller.abort(error);
      }).finally(() => { heartbeat = null; });
  }, 30000);
  try {
    controller.signal.throwIfAborted();
    const result = await execute({ requestId: id, request: structuredClone(context.request), messages,
      preparation: context.preparation, signal: controller.signal }, { reportActivity, binding: Object.freeze({
        origin: connection.origin, roomId: connection.roomId, memberId: connection.memberId,
        requestMessageId, requestId: id, attemptId, roomCreatedEventId: context.roomCreatedEventId,
        openingEventId: context.request.openingEventId, ...basis }) });
    acceptingActivity = false;
    controller.signal.throwIfAborted();
    const body = hostReplyBody(preparedPatch ? { body: result.body } : result);
    if (preparedPatch) {
      if (result.attention) throw patchError("patch_capture_failed", "The coding turn requires operator attention");
      let captured;
      try { captured = await patchPublication.capture.capture(preparedPatch.git, body, { signal: controller.signal }); }
      catch (error) { throw Object.assign(patchError("patch_capture_failed", "The exact Git result could not be captured"), { cause: error }); }
      if (captured?.codeResult?.repositoryUrl !== publication.repositoryUrl ||
        captured.codeResult.baseRevision !== preparedPatch.git.baseRevision)
        throw patchError("patch_capture_failed", "The Git result does not match the authorized checkout");
      preparedPatch = { ...preparedPatch, result: captured };
    }
    const response = { requestId: id, responseToRequestId: requestMessageId,
      ...context.current.answerBasis, responseOutcome: "answered", toMemberId: context.request.requesterId,
      workItemId: context.request.workItemId, body };
    const savedPublication = preparedPatch ? JSON.stringify(preparedPatch) : null;
    db.prepare("UPDATE request_runs SET response=?, patch_publication=? WHERE id=?")
      .run(JSON.stringify(response), savedPublication, id);
    clearInterval(timer); await Promise.all([heartbeat, activityReport]);
    try { await report(attemptId, "result_ready"); }
    catch (error) {
      // The answer is already durable. A transient status outage must not
      // prevent its authenticated, revision-checked delivery. Definite
      // refusals still stop here; delivery never rebases or reruns the host.
      if (error?.status !== undefined && error.status !== 408 && error.status !== 429 && error.status < 500) throw error;
    }
    const delivered = await deliver({ response: JSON.stringify(response), attempt_id: attemptId, patch_publication: savedPublication });
    return { ...delivered, hostExecuted: true };
  } catch (error) {
    acceptingActivity = false;
    clearInterval(timer); await Promise.all([heartbeat, activityReport]);
    const saved = db.prepare("SELECT response FROM request_runs WHERE id=?").get(id)?.response;
    const state = saved && ![409, 422].includes(error?.status) &&
      !["patch_work_changed", "patch_request_changed", "patch_request_mismatch"].includes(error?.code) ? "result_ready" : "needs_attention";
    await report(attemptId, state, {}, AbortSignal.timeout(5000)).catch(() => {});
    throw error;
  } finally {
    clearInterval(timer); signal?.removeEventListener("abort", abort);
  }
}

// Explicit execution mode, separate from the notify-only watcher. Each scan is
// bounded; work is serialized and every invocation re-reads its eligibility.

/**
 * Whether a reply request is eligible to be (re)run. The second disjunct
 * covers retrying a locally-saved response — it must still require the
 * request to be open, or closed/cancelled requests would be re-run (G-L2).
 * Standing blockers suppress new work only; saved delivery still revalidates
 * through the service and must not be stranded by an execution-only pause.
 */
export function isRequestEligible(request, { owned, runState, hasPendingDelivery, blocked = false }) {
  if (request?.status !== "open") return false;
  if (!owned) return !blocked;
  return runState !== "needs_attention" && hasPendingDelivery;
}

export async function runRequestQueue({ connection, db, execute, preflight, signal, emit = () => {}, intervalMs = 10000, stream = true, allowRequest, selectRequest, onPoll = () => {} }) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000) throw new Error("Invalid polling interval");
  const client = new RoomAgentClient(connection);
  let delay = intervalMs, connectionUnavailable = false, pendingStatement, recoveryRow = 0;
  const pending = request => (pendingStatement ??= db.prepare("SELECT 1 FROM request_runs WHERE (delivered=0 OR reported=0) AND delivery_refused=0 AND patch_publication IS NULL AND json_extract(response,'$.responseToRequestId')=?")).get(request.id);
  while (!signal?.aborted) {
    let cursor = null, reportPending = false;
    try {
      const { requests, evaluatedThrough, runs, blockedBy = {} } = await client.agentWork({ signal });
      await onPoll();
      cursor = evaluatedThrough;
      const owned = request => Object.hasOwn(runs, request.id);
      const recovering = new Set();
      // agentWork deliberately lists open requests only. A reply may already be
      // committed while its acknowledgement was lost, so enumerate local saved
      // deliveries independently. Rotate the bounded scan past refused records.
      const scanSaved = after => db.prepare(`SELECT rowid AS recovery_row, id, response FROM request_runs
        WHERE (delivered=0 OR reported=0) AND delivery_refused=0 AND patch_publication IS NULL AND response IS NOT NULL AND rowid > ?
        ORDER BY rowid LIMIT 50`).all(after);
      let saved = scanSaved(recoveryRow);
      if (!saved.length && recoveryRow) { recoveryRow = 0; saved = scanSaved(0); }
      for (const record of saved) {
        signal?.throwIfAborted();
        recoveryRow = record.recovery_row;
        let requestMessageId;
        try {
          requestMessageId = JSON.parse(record.response).responseToRequestId;
          if (typeof requestMessageId !== "string" || !requestMessageId) throw new Error("Saved reply has no request identity");
          // Preserve explicit attention fences for requests still being worked.
          if (runs[requestMessageId]?.state === "needs_attention") continue;
          emit(await runRequestOnce({ connection, requestMessageId, db, execute, preflight, signal,
            allowRequest, selectRequest, savedRequestId: record.id }));
          recovering.add(requestMessageId);
        } catch (error) {
          if (requestMessageId && error?.code !== "saved_reply_identity_mismatch") recovering.add(requestMessageId);
          // The reply is saved; only its run report is unconfirmed. Report that
          // distinctly, back off, and keep serving unrelated work.
          if (error?.runReportPending) { reportPending = true; emit({ status: "report_pending", requestMessageId }); continue; }
          emit({ status: "needs_attention", ...(requestMessageId ? { requestMessageId } : {}) });
          if ([401, 429].includes(error?.status) || error?.status >= 500
            || ["TypeError", "TimeoutError"].includes(error?.name)) throw error;
        }
      }
      const eligible = requests.filter(request => !recovering.has(request.id) && (!allowRequest || allowRequest(request) === true) && (!selectRequest || selectRequest(request) === true || owned(request) && Boolean(pending(request))) && isRequestEligible(request, {
        owned: owned(request),
        blocked: Object.hasOwn(blockedBy, request.id),
        runState: runs[request.id]?.state,
        hasPendingDelivery: owned(request) && runs[request.id]?.state !== "needs_attention" && Boolean(pending(request)),
      }));
      for (const request of eligible.slice(0, 50)) {
        signal?.throwIfAborted();
        // A saved response may be retried only by its original local journal.
        // Another host's ownership is never a lease that can be stolen.
        if (owned(request) && !pending(request)) continue;
        try { emit(await runRequestOnce({ connection, requestMessageId: request.id, db, execute, preflight, signal, allowRequest, selectRequest })); }
        catch (error) {
          if (error?.code === "host_isolation_unavailable") throw error;
          if (error?.runReportPending) { reportPending = true; emit({ status: "report_pending", requestMessageId: request.id }); continue; }
          emit({ status: "needs_attention", requestMessageId: request.id });
          if ([401, 429].includes(error?.status) || error?.status >= 500
            || ["TypeError", "TimeoutError"].includes(error?.name)) throw error;
        }
      }
      // A pending run report backs off like a transient failure without
      // claiming the connection is unavailable.
      delay = reportPending ? Math.min(delay * 2, 60000) : intervalMs;
      connectionUnavailable = false;
    } catch (error) {
      if (error?.code === "host_isolation_unavailable") throw error;
      if (!signal?.aborted && !connectionUnavailable) emit({ status: "connection_unavailable" });
      connectionUnavailable = true;
      delay = Math.min(delay * 2, 60000);
    }
    const waitingAt = Date.now(); let changed = false;
    if (stream && Number.isSafeInteger(cursor) && !signal?.aborted) {
      try { ({ changed } = await client.waitForChange(cursor, { signal, timeoutMs: delay })); }
      catch { /* Polling remains the bounded fallback for unavailable streams. */ }
    }
    const remaining = Math.max(0, delay - (Date.now() - waitingAt));
    if (!changed && !signal?.aborted && remaining > 0) await new Promise(resolve => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, remaining); signal?.addEventListener("abort", done, { once: true });
    });
  }
}
