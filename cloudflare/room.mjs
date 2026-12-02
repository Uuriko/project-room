import { createWorkersMcpEventTransport } from './mcp-event-transport.mjs';
import { createSchedulerDiagnostics, readSchedulerDiagnostics } from "./job-scheduler-diagnostics.mjs";
import { createJobAlarmReconciler } from "./job-alarm-reconciler.mjs";
// JDOT-PUBLIC-CSP-RUM begin: outer-response policy
import { aboutPageCsp, publicPageCsp } from "../server/public-search.mjs";
import { downloadPageCsp } from "../server/download-page.mjs";
// JDOT-PUBLIC-CSP-RUM end
import { GmailSync } from '../server/gmail-sync.mjs';
import { GmailMailbox, gmailConfig } from '../server/gmail-mailbox.mjs';
import { DurableObject } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import { isIP } from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';
import { RoomStore } from '../server/store.mjs';
import { stitchConfigFromEnv } from '../server/inbox-stitch.mjs';
import { createRoomServer } from '../server/http.mjs';
import { vapidFromEnv } from '../server/push-subscriptions.mjs';
import { googleConfig } from '../server/google-oauth.mjs';
import { githubConfig } from '../server/github-oauth.mjs';
import { ChannelWebhookInbox } from '../server/channel-import.mjs';
import { createMagicLinkMailer } from '../server/magic-links.mjs';
import { magicLinkMailerFromEnv } from '../server/resend-mailer.mjs';
import { ChannelDrainer } from '../server/channel-drain.mjs';
import { channelDrainTickShape, CHANNEL_DRAIN_INFLIGHT_KEY } from './channel-drain-tick.mjs';
import { DurableDatabase, durableStorage } from './storage.mjs';
import { SqlCostScopes, sqlCostOperation } from './sql-cost-scope.mjs';
import { bootstrapRoom } from './bootstrap.mjs';
import { maintenanceEnabled, maintenanceResponse } from '../server/maintenance.mjs';
import { isEdgeDoorUrl, EDGE_DOOR_HOSTS, rewriteRoomApiPrefix, isHealthAliasPath } from '../server/agent-discovery.mjs';
// E1 — email inbound (Worker email() handler). These must come after the
// imports above: server/channel-adapters/index.mjs has a module-init order
// constraint and is only safely evaluated after store.mjs/http.mjs.
import { durableInboundEmailConsumer, emailRoutingLimits, emailRoutingRejections } from '../server/email-routing-inbound.mjs';
import { RETENTION_TABLES, runLiveStoreRetention } from '../server/retention-run.mjs';
import { backfillPublicReadModel as fillPublicReadModel } from '../server/public-read-model.mjs';
import { progressEscrowEpochs as runEscrowEpochs } from '../server/bounty-epoch-keeper.mjs';
import { pruneAbuseRateBuckets } from '../server/abuse-rate-buckets.mjs';
import { pruneOAuthProvider } from '../server/oauth-provider-store.mjs';
import { syncClaimPullRequests } from '../server/claim-pr-sync.mjs';
import { CRON_JOB_BUDGET_MS, HEARTBEAT_STORAGE_KEY, applyAttempts, applyOutcomes, jobHealthResponse, jobHealthUnavailable, jobHealthView, runCronJobs, selectWorkerJobs } from './job-heartbeat.mjs';
import { ALARM_RETRY_MS, JOBS, earliestFutureAlarm, jobIsDue, jobRetryCadence, lastRanFrom, scheduledPatrolEnabled } from '../server/jobs.mjs';
import { countOpenPublicReports } from '../server/legal-store.mjs'; // open public-report count on GET /api/health/jobs
import { runPatrolTick } from '../server/patrol.mjs';
import { SOURCE_REVISION, BUILD_ID } from '../server/version.mjs';
import { edgePublicResponse, workerErrorBody, workerErrorResponse } from './edge-public.mjs';
import { edgeAnonymousMcpResponse, edgeMcpApplies } from './edge-mcp.mjs';
import { runtimeTiming, appDurationMs, logRoomRequest, requestPath, withServerTiming } from './request-timing.mjs';
import { HEALTH_PROBE_TIMEOUT_MS, createHealthProbe, healthLivenessResponse, readyProbeResponse, workerLivenessResponse } from './health-probe.mjs';
import { exportNdjsonConsistentStream, operatorExportResponse } from '../server/room-export.mjs';
import { operatorRestoreResponse, operatorRestoreFromBackupResponse } from '../server/restore-ndjson.mjs';
import { flushRoomGuide, installGuideCommandHook } from '../server/room-guide.mjs';
import { createWakeAdapters } from '../server/wake-adapters.mjs';

// One probe per isolate. Concurrent health checks during a cold start share
// it; a finished probe does not cache, so the next check sees a fresh answer.
const durableObjectHealth = createHealthProbe();

// Let a request that arrived while this cron RPC was queued run before the
// job's synchronous work closes the input gate again.
function yieldToQueuedRequests() {
  return new Promise(resolve => setTimeout(resolve, 0));
}
function cronDeadline() {
  return Date.now() + CRON_JOB_BUDGET_MS;
}
// The drain RPC's decision table (channelDrainTickShape,
// CHANNEL_DRAIN_STUCK_MS) lives in ./channel-drain-tick.mjs: this file is
// the Worker entry module, so its export surface is the runtime's
// handler/RPC surface and cannot carry test-only exports — workerd
// rejects a non-function entry at startup.
const RETENTION_CURSOR_KEY = 'retention-table-index';
const WEBHOOK_RETENTION_CURSOR_KEY = 'retention-webhook-cursor';

// The DO transport may erase the original error type. Report availability,
// without exposing backend details or claiming that a mutation rolled back.
function roomUnavailableResponse(request) {
  const pathname = new URL(request.url).pathname;
  const api = pathname.startsWith('/api/') || pathname.startsWith('/room/api/') || pathname === '/mcp' || pathname === '/room/mcp';
  const read = request.method === 'GET' || request.method === 'HEAD';
  const message = 'Project Room is temporarily unavailable. ' + (read
    ? 'Please try again in 30 seconds.'
    : 'The request outcome could not be confirmed. Check its status before repeating it.');
  // #3274: API callers get the standard error envelope for the outage shape
  // (this is the one response agents see exactly when the room is down, so
  // its hint/next matter most); non-API callers keep the plain-text answer.
  return new Response(request.method === 'HEAD' ? null : api
    ? JSON.stringify(workerErrorBody({ httpStatus: 503, code: 'room_unavailable', message })) : message + '\n', {
    status: 503,
    headers: {
      'Content-Type': api ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'Retry-After': '30',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow'
    }
  });
}

function roomOrigin(env) {
  const origin = new URL(env.ROOM_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== env.ROOM_ORIGIN) throw new Error('Exact HTTPS Room origin required');
  return origin;
}

// TM-2: resolve the split backup credentials for the operator export and
// restore doors. Each door's handler reads a missing or sub-16-char value
// as "unconfigured" (404), so the values pass through untouched — except
// when both secrets hold the same usable value: then one credential would
// open both doors, the split would be void, and both doors fail closed
// until the operator sets distinct values.
function splitBackupTokens(env) {
  const exportToken = env.ROOM_EXPORT_TOKEN;
  const restoreToken = env.ROOM_RESTORE_TOKEN;
  if (typeof exportToken === 'string' && exportToken.length >= 16 && exportToken === restoreToken) {
    return { exportToken: undefined, restoreToken: undefined };
  }
  return { exportToken, restoreToken };
}

// One pilot workspace per object, not one object per member. Account/session
// ownership currently spans rooms, so splitting by room would break that contract.
// Reads that carry the job list: refresh the heartbeat snapshot first.
const JOB_LIST_READS = new Set(['/api/owner/overview']);

// Re-arm the job alarm after a request only when it ran a write statement.
// An unknown counter (a database without writeStatements) keeps the old
// always-arm path.
export function shouldArmAfterRequest(before, after) {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return true;
  return after !== before;
}

// Fixed diagnostic fields only. Runtime clocks advance on I/O: these are
// local elapsed observations, never CPU time or cross-isolate queue latency.
const READINESS_OBSERVATIONS = {
  worker_wait_started: ['pending'], worker_rpc_started: ['pending'],
  do_entered: ['pending'], sql_completed: ['ok', 'error'],
  do_completed: ['ok', 'unready', 'error'],
  worker_rpc_settled: ['ok', 'unready', 'error'],
  worker_response: ['ready', 'timeout', 'error']
};
const isSourceStamp = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const isBuildStamp = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const readinessStamps = Object.freeze({
  sourceRevision: isSourceStamp(SOURCE_REVISION) ? SOURCE_REVISION : null,
  buildId: isBuildStamp(BUILD_ID) ? BUILD_ID : null
});
const observedDuration = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
function authorityObservation(result) {
  const value = result?.readinessObservation;
  if (value === undefined) return { authorityObservation: 'absent' };
  const keys = ['sourceRevision', 'buildId', 'sqlOutcome', 'sqlElapsedMs', 'doElapsedMs'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length
    || !keys.every(key => Object.hasOwn(value, key))
    || !(value.sourceRevision === null || isSourceStamp(value.sourceRevision))
    || !(value.buildId === null || isBuildStamp(value.buildId))
    || !['ok', 'not_run'].includes(value.sqlOutcome)
    || !observedDuration(value.sqlElapsedMs) || !observedDuration(value.doElapsedMs))
    return { authorityObservation: 'invalid' };
  return { authorityObservation: 'present', authoritySourceRevision: value.sourceRevision,
    authorityBuildId: value.buildId, authoritySqlOutcome: value.sqlOutcome,
    authoritySqlElapsedMs: value.sqlElapsedMs, authorityDoElapsedMs: value.doElapsedMs };
}
function logReadinessProbe(stage, outcome, details = {}) {
  try {
    if (!READINESS_OBSERVATIONS[stage]?.includes(outcome)) return;
    const epochMs = Date.now();
    if (!Number.isFinite(epochMs) || epochMs < 0) return;
    const entry = { event: 'room.readiness_probe', ...runtimeTiming, ...readinessStamps, stage, outcome, epochMs };
    if (stage === 'worker_rpc_settled') Object.assign(entry, authorityObservation(details.result));
    for (const key of ['elapsedMs', 'probeWaitMs', 'timeoutMs']) {
      if (Number.isFinite(details[key]) && details[key] >= 0) entry[key] = details[key];
    }
    if (stage === 'worker_response' && ['leader', 'joiner'].includes(details.probeRole)) entry.probeRole = details.probeRole;
    console.info(JSON.stringify(entry));
  } catch { /* Diagnostic failure must not replace the original probe result. */ }
}

export class ProjectRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const initializationStarted = performance.now();
    // DurableObject stores the context on this.ctx. Keep this.state and this.env
    // as aliases so existing reads of either name stay valid.
    this.state = ctx;
    this.env = env;
    this.requestSignals = new AsyncLocalStorage();
    this.sqlCosts = env.ROOM_SQL_COST_LOG === '1'
      ? new SqlCostScopes({ emit: row => console.info(JSON.stringify(row)) }) : null;
    const origin = roomOrigin(env);
    this.paused = maintenanceEnabled(env.ROOM_MAINTENANCE);
    if (this.paused) return;
    this.store = new RoomStore(null, { database: new DurableDatabase(ctx.storage, { observeStatement: this.sqlCosts?.observeStatement }), storagePlatform: durableStorage,
      stitch: stitchConfigFromEnv(env), identityHashKey: env.ROOM_IDENTITY_HASH_KEY ?? null, integrity: "deferred",
      // Phase 1a: large message bodies at rest outside the projection row.
      bodiesAtRest: env.ROOM_BODIES_AT_REST === "1" });
    // ACT-1a: one delimited call. Room Guide advances after commands. ACT-4 owns nudges.
    const restoring=this.store.restoreStatus().pending;
    if(!restoring)installGuideCommandHook(this.store);
    // Event-push dispatch: same fire-and-forget flush as the node entry
    // point. The Durable Object may suspend before the microtask drains;
    // the cron tick remains the restart-safe backstop.
    this.store.agentPlugin.setDispatchKick(() => {
      queueMicrotask(() => {
        this.#sqlScope('background', 'webhooks', () => this.store.agentPlugin.drainWebhookDeliveries()).catch(() => {}).finally(() => {
          this.#armJobAlarm().catch(() => {});
        });
      });
    });
    this.store.featureEnv = env;
    this.store.agentPlugin.setWakeAdapters?.(createWakeAdapters({ env }));
    if(!restoring) { bootstrapRoom(this.store, env);this.store.landQueue.configure({ env }); }
    // Google sign-in is optional: unconfigured or misconfigured credentials
    // disable the /api/auth/google routes (503) instead of breaking the room.
    let googleAuth = null;
    try { googleAuth = googleConfig(env, env.ROOM_ORIGIN); }
    catch (error) { console.warn(`room google auth disabled: ${error.message}`); }
    let gmailAuth = null;
    try { gmailAuth = gmailConfig(env, env.ROOM_ORIGIN, googleAuth); }
    catch (error) { console.warn(`room Gmail disabled: ${error.message}`); }
    // GitHub sign-in is optional exactly like Google above: without the
    // GITHUB_OAUTH_* secrets the /api/auth/github routes keep their
    // designed 503 instead of breaking the room.
    let githubAuth = null;
    try { githubAuth = githubConfig(env, env.ROOM_ORIGIN); }
    catch (error) { console.warn(`room github auth disabled: ${error.message}`); }
    this.gmailSync = gmailAuth ? new GmailSync(new GmailMailbox(this.store, gmailAuth)) : null;
    const deployment = env.ROOM_DEPLOYMENT === 'production' || env.ROOM_DEPLOYMENT === 'staging' ? env.ROOM_DEPLOYMENT : undefined;
    // The owner overview's job list reads the heartbeat view, refreshed on
    // each recorded tick and before each overview read (the Node scheduler
    // records are absent in the Durable Object, so the list was empty here).
    this.jobHealthSnapshot = null;
    this.server = createRoomServer({ store: this.store, origin: env.ROOM_ORIGIN, assetRoot: origin, serviceMode: env.ROOM_SERVICE_MODE ?? 'cloudflare-staging',
      hostedDiscovery: true,
      deployment,
      accountAgentEnrollmentEnabled: env.ROOM_ACCOUNT_AGENT_ENROLLMENT_ENABLED === '1',
      mcpOAuthClients: env.ROOM_MCP_OAUTH_CLIENTS ? JSON.parse(env.ROOM_MCP_OAUTH_CLIENTS) : [],
      mcpEventTransport: env.ROOM_MCP_EVENT_CALLBACK_ORIGINS === undefined ? undefined
        : createWorkersMcpEventTransport(JSON.parse(env.ROOM_MCP_EVENT_CALLBACK_ORIGINS)),
      mcpEventExternalScheduler: true,
      jobHealth: () => this.jobHealthSnapshot,
      publicAgentPages: env.ROOM_PUBLIC_AGENT_PAGES === '1',
      push: vapidFromEnv(env),
      googleAuth,
      gmailAuth,
      githubAuth,
      // Magic-link email is optional like Google auth: without RESEND_API_KEY
      // the mailer seam reports mail_not_configured instead of breaking boot.
      magicLinkMailer: (() => {
        const send = magicLinkMailerFromEnv(env);
        return send
          ? createMagicLinkMailer({ send, baseUrl: env.ROOM_ORIGIN })
          : createMagicLinkMailer();
      })(),
      // Verified provider webhook updates are journaled in the Durable Object's
      // SQLite (pending_channel_updates), so they survive eviction and restart.
      channelWebhooks: (this.channelWebhooks = new ChannelWebhookInbox(this.store)),
      operatorAccountId: env.ROOM_OPERATOR_ACCOUNT_ID || "",
      resolveRequestSignal: () => this.requestSignals.getStore(),
      loadAsset: async path => {
        const response = await env.ASSETS.fetch(new Request(new URL('/' + path, env.ROOM_ORIGIN)));
        if (!response.ok) throw new Error('Room asset unavailable');
        return Buffer.from(await response.arrayBuffer());
      },
      resolveClientAddress: req => {
        // 2026-09-30 (phase-3 audit LOW-2): trust model documented explicitly.
        // The Durable Object is NOT reachable from the internet — only the
        // front Worker calls this binding, and the Worker overwrites
        // x-room-visitor-ip from Cloudflare's CF-Connecting-IP (validated
        // with isIP() at the Worker boundary) before forwarding. A direct
        // caller cannot spoof this header because they cannot reach the DO.
        // The isIP() check here is defense-in-depth against a misconfigured
        // Worker, not the primary trust boundary.
        const address = req.headers['x-room-visitor-ip'];
        const kind = typeof address === 'string' && isIP(address);
        if (!kind) throw new Error('Trusted visitor address missing');
        return kind === 6 ? new URL(`http://[${address}]`).hostname : address;
      }
    });
    this.handler = httpServerHandler(this.server);
    // Successful non-maintenance initialization, before the first RPC/fetch.
    // Includes RoomStore, bootstrap, provider configuration and HTTP adapter.
    this.initializationMs = Math.round(performance.now() - initializationStarted);
    console.info(JSON.stringify({ event: 'room.do_initialized', ...runtimeTiming, initializationMs: this.initializationMs,
      storeInitializationMs: this.store.initializationMs }));
  }
  #sqlScope(kind, operation, fn, options) {
    if(kind!=='request' && kind!=='readiness' && !this.paused && this.store)this.store.assertRestoreAdmitted();
    if (!this.sqlCosts) return fn();
    // Flush unattributed counters separately; no subtraction or request ownership
    // inferred for constructor work, legacy RPCs or callbacks after scope close.
    const finish = () => this.sqlCosts.flushUnattributed();
    try {
      const result = this.sqlCosts.run(kind, operation, fn, options);
      if (result && typeof result.then === 'function') return Promise.resolve(result).finally(finish);
      finish(); return result;
    } catch (error) { finish(); throw error; }
  }
  fetch(request) {
    // Response body/stream work may outlive headers; never claim a complete
    // invocation. Subsequent inherited SQL is emitted in the late bucket.
    return this.#sqlScope('request', sqlCostOperation(request.url), () => this.#fetch(request), { partial: true });
  }
  async #fetch(request) {
    const started = Date.now();
    const cold = this.store?.coldStart;
    const respond = response => {
      const appMs = Date.now() - started;
      if (cold && !this.coldStartRequestLogged) {
        this.coldStartRequestLogged = true;
        const line = {
          event: 'room.cold_start', phase: 'first_request', ...runtimeTiming,
          constructMs: cold.durationMs, firstRequestMs: appMs,
          storeInitializationMs: this.store.initializationMs, durableObjectInitializationMs: this.initializationMs,
          rooms: cold.rooms ?? 0, sequences: cold.sequences ?? 0, projectionBytes: cold.projectionBytes ?? 0
        };
        if (cold.phases) line.phases = cold.phases;
        console.info(JSON.stringify(line));
      }
      console.info(JSON.stringify({
        event: 'room.do_request', ...runtimeTiming, method: request.method, path: requestPath(request.url), status: response.status, appMs
      }));
      return withServerTiming(response, 'app', appMs);
    };
    if (this.paused) return respond(maintenanceResponse(request));
    const url = new URL(request.url);

    // TM-2 split: the backup doors no longer share one credential.
    // ROOM_EXPORT_TOKEN opens the read door only and may stay armed standing
    // for the nightly second-home pull; ROOM_RESTORE_TOKEN opens the two
    // restore doors and stays unset outside a restore incident, so they
    // answer 404 in normal operation. The retired ROOM_BACKUP_TOKEN opens
    // nothing. If both secrets are configured to the same usable value the
    // split is void, so both doors fail closed until the values differ.
    const backupTokens = splitBackupTokens(this.env);
    if (url.pathname === '/api/operator/export') {
      return respond(operatorExportResponse(request, backupTokens.exportToken, this.store.db));
    }
    // Disaster recovery: replay a whole-store NDJSON export into this Durable
    // Object's storage. Restore token only; fail-closed on a non-empty store
    // (see server/restore-ndjson.mjs and docs/BACKUP-DR.md).
    if (url.pathname === '/api/operator/restore') {
      return respond(await operatorRestoreResponse(request, backupTokens.restoreToken, this.store, this.env.ROOM_BACKUPS_KV));
    }
    // Same recovery, sourced from the daily backup already sitting in the
    // ROOM_BACKUPS_KV namespace: the request-body path caps at 64 MiB and
    // the current backup is past it (#3409), so the parts are pulled and
    // replayed one at a time instead of uploaded whole.
    if (url.pathname === '/api/operator/restore-from-backup') {
      return respond(await operatorRestoreFromBackupResponse(request, backupTokens.restoreToken, this.store, this.env.ROOM_BACKUPS_KV));
    }
    if(!this.store.restoreStatus().pending && JOB_LIST_READS.has(url.pathname))await this.refreshJobHealthSnapshot();
    try { return respond(await this.requestSignals.run(request.signal, () => this.handler.fetch(request))); }
    finally {
      if(!this.store.restoreStatus().pending) {
      this.ctx.waitUntil(this.#sqlScope('background', 'other', () => this.store.humanPush.flush()));
      // ACT-1a: post-request flush for a Room Guide step the command hook left queued.
      this.ctx.waitUntil(this.#sqlScope('background', 'other', () => Promise.resolve(flushRoomGuide(this.store))));
      // A commit in this request may have queued webhook, land, or claim work.
      // A request that wrote nothing cannot have: job state only changes
      // through writes, alarm() re-arms after every run, and the cron
      // ensureJobAlarm is the backstop. Skipping saves earliestFutureAlarm's
      // ~20 statements (incl. a full work_claims scan) on every read.
      // Acknowledge only successfully reconciled writes. A failed boot or
      // post-write reconciliation must remain owed on the next read. A newer
      // request also prevents an older completion from advancing its watermark.
      const writes = this.store.db?.writeStatements;
      if (!this.alarmArmedSinceBoot || shouldArmAfterRequest(this.requestAlarmWrites, writes)) {
        const generation = this.requestAlarmGeneration = (this.requestAlarmGeneration ?? 0) + 1;
        this.ctx.waitUntil(this.#armJobAlarm().then(() => {
          if (generation !== this.requestAlarmGeneration) return;
          this.alarmArmedSinceBoot = true;
          this.requestAlarmWrites = writes;
        }).catch(() => {}));
      }
      }
    }
  }

  // Readiness probes only fixed control metadata and the storage connection. It does not open the room, replay events, or
  // scan a table. A paused object has no database, so it is not ready.
  probeStorage(observation) {
    const observed = observation === 'readiness-observation-v1';
    const started = performance.now();
    let outcome = 'error';
    logReadinessProbe('do_entered', 'pending');
    try {
      const result = this.#sqlScope('readiness', 'storage-probe', () => this.#probeStorage(observed));
      outcome = result?.ok ? 'ok' : 'unready';
      // Opt-in internal metadata is copied to the caller's existing settle log.
      // Legacy no-argument callers retain their exact result shape.
      return observed ? { ...result, readinessObservation: { ...result.readinessObservation,
        doElapsedMs: Math.max(0, performance.now() - started) } } : result;
    } finally {
      logReadinessProbe('do_completed', outcome, { elapsedMs: Math.max(0, performance.now() - started) });
    }
  }
  #probeStorage(observed) {
    if (this.paused || !this.store) return observed ? { ok: false, readinessObservation: {
      ...readinessStamps, sqlOutcome: 'not_run', sqlElapsedMs: 0 } } : { ok: false };
    try { this.store.assertRestoreAdmitted(); } catch { return {ok:false,reason:'restore_incomplete'}; }
    const started = performance.now();
    let row, sqlElapsedMs, outcome = 'error';
    try {
      row = this.store.db.prepare("SELECT 1 AS ok").get();
      outcome = 'ok';
    } finally {
      sqlElapsedMs = Math.max(0, performance.now() - started);
      logReadinessProbe('sql_completed', outcome, { elapsedMs: sqlElapsedMs });
    }
    return { ok: row?.ok === 1, emailVerification: magicLinkMailerFromEnv(this.env) ? 'enforced' : 'relaxed-no-mailer',
      ...(observed ? { readinessObservation: { ...readinessStamps, sqlOutcome: outcome, sqlElapsedMs } } : {}) };
  }

  async syncGmailMailboxes() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { completed: 0 };
    await yieldToQueuedRequests();
    // The minute cron does not call this when Gmail is off. A direct call still
    // says so, instead of looking like a mailbox that had nothing to sync.
    if (!this.gmailSync) return { completed: 0, configured: false };
    return this.gmailSync.tick({ deadline: cronDeadline() });
  }

  // Cron heartbeat: the Worker records each tick's per-job outcome here after
  // the jobs settle; GET /api/health/jobs reads it back (no secrets stored).
  async recordCronTick(outcomes) {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    // Serialize the entire read/merge/write across alarms and cron RPCs.
    const persist = async () => {
      const previous = await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY);
      const next = applyOutcomes(previous, outcomes);
      // #3927 R4: drainChannelBacklog only PEEKS at the completed drain
      // outcome; it is consumed here, once the heartbeat record reporting
      // it is durable. If the put fails, the report marker is released and
      // the stash stays, so the next drain tick reports the same outcome
      // again instead of it being lost with the failed write.
      const reported = this.channelDrainOutcomeReported ?? null;
      const drainRecorded = reported !== null && Array.isArray(outcomes)
        && outcomes.some(outcome => outcome?.job === 'channel-drain');
      try {
        await this.ctx.storage.put(HEARTBEAT_STORAGE_KEY, next);
      } catch (error) {
        this.channelDrainOutcomeReported = null;
        throw error;
      }
      if (drainRecorded) {
        this.channelDrainOutcomeReported = null;
        if (this.channelDrainOutcome === reported) {
          // Consume exactly once; a completion that queued behind the
          // reported outcome while it awaited this record is promoted.
          this.channelDrainOutcome = this.channelDrainOutcomeHeld ?? null;
          this.channelDrainOutcomeHeld = null;
        }
      }
      this.jobHealthSnapshot = jobHealthView(next, Date.now(), this.env, this.store).jobs;
      return { recorded: Array.isArray(outcomes) ? outcomes.length : 0 };
    };
    const pending = (this.cronTickTail ?? Promise.resolve()).then(persist, persist);
    this.cronTickTail = pending;
    try { return await pending; }
    finally { if (this.cronTickTail === pending) this.cronTickTail = null; }
  }
  // Attempt-before-run: commit that a slow job was invoked BEFORE its body
  // runs, so a run killed inside its own invocation — which never reaches
  // recordCronTick — still leaves the trace the health view grades,
  // instead of the previous success presenting as current. Serialized on
  // the same tail as recordCronTick so attempt and outcome commits can
  // never interleave.
  async recordCronAttempt(jobName) {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    // The attempt ID threads attempt -> run -> outcome: #runDueJobsBody
    // stamps it onto this pass's outcomes, and applyOutcomes resolves
    // the attempt only on an exact match, so a late completion from an
    // older run can never erase a newer attempt's trace.
    const attemptId = crypto.randomUUID();
    const persist = async () => {
      const previous = await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY);
      const next = applyAttempts(previous, [{ job: jobName, at: Date.now(), attemptId }]);
      await this.ctx.storage.put(HEARTBEAT_STORAGE_KEY, next);
      this.jobHealthSnapshot = jobHealthView(next, Date.now(), this.env, this.store).jobs;
      return { attempted: jobName, attemptId };
    };
    const pending = (this.cronTickTail ?? Promise.resolve()).then(persist, persist);
    this.cronTickTail = pending;
    try { return await pending; }
    finally { if (this.cronTickTail === pending) this.cronTickTail = null; }
  }
  async refreshJobHealthSnapshot() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    try { this.jobHealthSnapshot = jobHealthView(await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY), Date.now(), this.env, this.store).jobs; }
    catch (error) { console.warn(`[job-heartbeat] snapshot failed: ${error?.message ?? error}`); }
  }
  async readJobHealth() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    const view = jobHealthView(await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY), Date.now(), this.env, this.store);
    return { ...view, publicReports: countOpenPublicReports(this.store),
      scheduler: await readSchedulerDiagnostics({ storage: this.ctx.storage, store: this.store, diagnostics: this.schedulerDiagnostics,
        requestWriteWatermark: this.requestAlarmWrites, alarmArmedSinceBoot: this.alarmArmedSinceBoot }) };
  }

  // Task 9 — auto-drain RPC for the Worker's cron trigger. Scans the webhook
  // journal and poison-screens pending slices (both session-free, so they run
  // on schedule); the inbox import itself still needs an owner session (B20
  // system import authority), so slices without one are honestly deferred,
  // never imported. Runs in the DO so no connection data leaves it.
  //
  // The drain itself runs in the background (waitUntil), so this RPC cannot
  // report the drain it starts — it reports the last one that COMPLETED,
  // whose outcome #drainChannelsInBackground stashes in channelDrainOutcome
  // (the same summary the drainer keeps as lastTick). Each outcome is
  // consumed exactly once: this call only peeks at it, and recordCronTick
  // consumes it once the heartbeat record reporting it is durable
  // (#3927 R4). A drain still inflight past CHANNEL_DRAIN_STUCK_MS is
  // reported as a failed tick, not a success (bug sweep F-1: previously
  // every return shape recorded success while the real drain's failures
  // went to console only).
  async drainChannelBacklog() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) throw new Error('Room paused');
    await yieldToQueuedRequests();
    const drainer = this.channelDrainer ??= new ChannelDrainer({ store: this.store, webhooks: this.channelWebhooks });
    const gate = drainer.configured();
    if (!gate.configured) return { skipped: 1, configured: false, connections: 0 };
    const completed = this.channelDrainOutcome ?? null;
    if (completed !== null) this.channelDrainOutcomeReported = completed;
    // #3927 R3: the inflight fields are instance memory. An instance
    // evicted mid-drain leaves only the durable start stamp behind; a
    // successor that finds it has a drain outstanding whose background
    // half died with the old instance (orphaned) — the stuck clock runs
    // from the stamped start, not from the eviction.
    let inflight = this.channelDrainInflight === true;
    let inflightSince = this.channelDrainInflightSince;
    let orphaned = false;
    if (!inflight) {
      const stamped = await this.ctx.storage.get(CHANNEL_DRAIN_INFLIGHT_KEY);
      if (Number.isFinite(stamped)) {
        inflight = true;
        inflightSince = stamped;
        orphaned = true;
      }
    }
    const { result, start } = channelDrainTickShape({
      connections: gate.connections, inflight,
      inflightSince, now: Date.now(), completed, orphaned
    });
    if (start) {
      // Stamp the start durably before the background half runs, so the
      // stuck clock is already running if this instance is evicted in
      // between (the background half re-stamps at its own start and
      // deletes the stamp when it ends).
      try { await this.ctx.storage.put(CHANNEL_DRAIN_INFLIGHT_KEY, Date.now()); }
      catch (error) { console.error(`[channel-drain] inflight stamp failed: ${error?.message ?? error}`); }
      this.ctx.waitUntil(this.#drainChannelsInBackground(drainer));
    }
    return result;
  }
  // Runs after the RPC returns. The first await opens the input gate before
  // any journal scan, and tick yields again between connections. Not an RPC.
  async #drainChannelsInBackground(drainer) {
    this.channelDrainInflight = true;
    this.channelDrainInflightSince = Date.now();
    // #3927 R3: stamp the start durably; the finally below deletes it.
    // drainChannelBacklog reads the stamp back when a successor instance
    // finds its own inflight fields cold.
    try { await this.ctx.storage.put(CHANNEL_DRAIN_INFLIGHT_KEY, this.channelDrainInflightSince); }
    catch (error) { console.error(`[channel-drain] inflight stamp failed: ${error?.message ?? error}`); }
    try {
      await yieldToQueuedRequests();
      const summary = await drainer.tick({ deadline: cronDeadline(), yieldBetween: () => yieldToQueuedRequests() });
      console.info(JSON.stringify({
        event: 'room.channel_drain', connections: summary.connections ?? 0, deferred: summary.deferred ?? 0,
        errors: summary.errors ?? 0, budgetExceeded: summary.budgetExceeded ? 1 : 0
      }));
      this.#stashChannelDrainOutcome(summary);
      return summary;
    } catch (error) {
      console.error(`[channel-drain] background tick failed: ${error?.message ?? error}`);
      this.#stashChannelDrainOutcome({ at: Date.now(), errors: 1 });
      return { errors: 1 };
    } finally {
      this.channelDrainInflight = false;
      this.channelDrainInflightSince = null;
      try { await this.ctx.storage.delete(CHANNEL_DRAIN_INFLIGHT_KEY); }
      catch (error) { console.error(`[channel-drain] inflight stamp clear failed: ${error?.message ?? error}`); }
    }
  }
  // #3927 R4: a completion that lands while an earlier outcome is still
  // awaiting its durable heartbeat record (peeked, unconfirmed) queues
  // behind it instead of overwriting an outcome health has not durably
  // seen; recordCronTick promotes the queued one when the head confirms.
  #stashChannelDrainOutcome(summary) {
    if (this.channelDrainOutcome != null && this.channelDrainOutcomeReported === this.channelDrainOutcome) {
      this.channelDrainOutcomeHeld = summary;
    } else {
      this.channelDrainOutcome = summary;
    }
  }
  // Changed rooms update the checksum. One room per tick is reread so a
  // projection that changes without a new event is still caught. A mismatch
  // replays invitations and legacy projections in slices that yield the
  // input gate. Never called from the constructor.
  async verifyRoomIntegrity() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { skipped: 1, paused: 1 };
    await yieldToQueuedRequests();
    return this.store.verifyRoomIntegrity({ yieldBetween: () => yieldToQueuedRequests(), deadline: cronDeadline() });
  }
  // ClueBot phase 1: tail new events and file invariant findings. The
  // patrol is read-only (patrol_* tables only); a paused room skips.
  async patrolTick() {
    if (!scheduledPatrolEnabled(this.env)) return { skipped: 1, disabled: 1 };
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { skipped: 1, paused: 1 };
    await yieldToQueuedRequests();
    return runPatrolTick(this.store, { deadline: cronDeadline() });
  }
  // RC-2026-09-19-064 — signed webhook dispatch RPC for the Worker's cron
  // trigger. Sweeps due deliveries (pending/failed with next_attempt_at <=
  // now), POSTs each with a fresh timestamped HMAC signature, and advances
  // the pending -> delivered | failed -> dead_letter lifecycle with
  // exponential backoff. Runs in the DO so signing secrets never leave it.
  async drainMcpEvents() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused || !this.store) return { skipped: "paused" };
    return this.server.drainMcpEvents();
  }
  async drainWebhookDeliveries() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) throw new Error('Room paused');
    await yieldToQueuedRequests();
    return this.store.agentPlugin.drainWebhookDeliveries();
  }
  // Land queue: gentle GitHub poll on the per-minute cron. Merged and closed
  // items are skipped, unchanged items back off, and a rate-limit response
  // waits until the reset. A missing token is counted, not thrown, and the
  // token itself is never logged.
  async refreshLandQueue() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { checked: 0, updated: 0, unconfigured: 0 };
    await yieldToQueuedRequests();
    this.store.landQueue.configure({ env: this.env });
    return this.store.landQueue.refreshDue({ deadline: cronDeadline() });
  }
  // Linked work claims follow the same tick. There is no GitHub webhook
  // receiver; a merged pull completes the claim and a close releases it.
  // The poll is conditional, capped, and waits out a GitHub 403 or 429.
  async refreshClaimPullRequests() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { checked: 0, updated: 0 };
    await yieldToQueuedRequests();
    // Same 5s budget as the other cron RPCs. The poll itself also stops
    // before the next GitHub call and caps each request to the time left,
    // so a slow pull cannot hold this tick open for the full fetch timeout.
    return syncClaimPullRequests(this.store, {
      env: this.env,
      deadline: cronDeadline(),
      yieldBetween: () => yieldToQueuedRequests()
    });
  }
  // Mechanical escrow keeper (#3693/#3844): closes due payout epochs —
  // challenge-window approvals, approved sweeps, dispute timeouts, deadline
  // refunds — so no bounty waits on a human remembering to close an epoch.
  async progressEscrowEpochs() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { skipped: 1, paused: 1 };
    await yieldToQueuedRequests();
    return runEscrowEpochs(this.store, { now: Date.now() });
  }
  // Copies opted-in rooms into the public read model, a bounded batch per tick.
  // Paused rooms return before the store exists. The constructor does not do this.
  async backfillPublicReadModel() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { done: false, skipped: "paused", rooms: 0, receipts: 0, cards: 0 };
    await yieldToQueuedRequests();
    return fillPublicReadModel(this.store, { limit: 20, deadline: cronDeadline() });
  }
  // Scans only disposable web-fetch/research logs. The deletion flag is
  // explicit; authoritative room and security audit journals are excluded.
  async planRetention() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused) return { dryRun: true, deleted: 0, skipped: "paused" };
    await yieldToQueuedRequests();
    const stored = await this.ctx.storage.get(RETENTION_CURSOR_KEY);
    const tableIndex = Number.isSafeInteger(stored) ? stored : 0;
    const receipt = runLiveStoreRetention({ store: this.store, env: this.env,
      now: new Date().toISOString(), tableIndex, deadline: cronDeadline(),
      record: plan => { this.lastRetentionPlan = plan; } });
    await this.ctx.storage.put(RETENTION_CURSOR_KEY, (tableIndex + 1) % RETENTION_TABLES.length);
    // Delivered and dead-letter webhook rows are a cache. Pending and failed
    // rows stay until dispatch finishes them. Expired OAuth grants and abuse
    // buckets are the same kind of cache: a room that has never saved one
    // has no table.
    let webhookDeliveries = { deleted: 0 };
    let oauthProvider = { pruned: 0 };
    let abuseRateBuckets = { pruned: 0 };
    try {
      const cursor = await this.ctx.storage.get(WEBHOOK_RETENTION_CURSOR_KEY);
      webhookDeliveries = this.store.agentPlugin.pruneWebhookDeliveries({ cursor: cursor ?? null });
      await this.ctx.storage.put(WEBHOOK_RETENTION_CURSOR_KEY, webhookDeliveries.nextCursor);
      oauthProvider = pruneOAuthProvider(this.store.db, { now: Date.now(), limit: 100 });
      abuseRateBuckets = pruneAbuseRateBuckets(this.store.db, { now: Date.now(), limit: 100 });
    } finally {
      console.info(JSON.stringify({
        event: 'room.retention', table: receipt.table, deleted: receipt.deleted,
        dryRun: receipt.dryRun ? 1 : 0, budgetExceeded: receipt.budgetExceeded ? 1 : 0,
        eligible: receipt.categories?.[receipt.table]?.eligible ?? 0,
        webhookDeleted: webhookDeliveries?.deleted ?? 0,
        oauthPruned: oauthProvider?.pruned ?? 0,
        abuseRatePruned: abuseRateBuckets?.pruned ?? 0
      }));
    }
    return { ...receipt, webhookDeliveries, oauthProvider, abuseRateBuckets };
  }
  // Due jobs only. Slow jobs (retention, integrity, backup) run from the
  // safety-net cron. Fast jobs run from the alarm when their nextDueAt arrives.
  #runDueJobs(options) {
    return this.#sqlScope('scheduler', 'job-eligibility', () => this.#runDueJobsBody(options));
  }
  async #runDueJobsBody({ includeSlow, onlyJob = null }) {
    const stored = await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY);
    const lastRan = lastRanFrom(stored);
    const now = Date.now();
    const selected = selectWorkerJobs(this.env, this.store, { onlyJob, includeSlow }).filter(job => {
      return jobIsDue(job, this.store, now, lastRan[job.name], jobRetryCadence(job, stored?.[job.name]));
    });
    const outcomes = [];
    for (const job of selected) {
      // Each runCronJobs call below contains one job, so its own between-job
      // yield never runs. Open the input gate before the next synchronous job.
      if (outcomes.length) await yieldToQueuedRequests();
      // Slow jobs run in their own invocation and can be killed inside it
      // before any outcome reaches recordCronTick. Commit the attempt
      // first, so the kill leaves a trace (attempt-before-run), and
      // thread its ID onto this pass's outcomes so only they can
      // resolve the attempt.
      let attemptId = null;
      if (job.slow) {
        const attempt = await this.recordCronAttempt(job.name);
        attemptId = attempt?.attemptId ?? null;
      }
      const result = await runCronJobs({ [job.name]: () => this.#sqlScope('job', job.name, () => job.run(this.store, {
        deadline: Date.now() + (job.budgetMs ?? CRON_JOB_BUDGET_MS),
        env: this.env, room: this, now: () => Date.now()
      })) });
      if (attemptId) {
        for (const outcome of result) if (outcome.job === job.name) outcome.attemptId = attemptId;
      }
      // A later job may reset the object. Commit completed work before
      // starting it; a failed heartbeat write must not claim a healthy tick.
      await this.recordCronTick(result);
      outcomes.push(...result);
    }
    return outcomes;
  }
  // Set the alarm only when the new time is earlier than the one already set.
  // Nothing queued deletes a leftover alarm so an idle room is not woken.
  #armJobAlarm(options) {
    this.schedulerDiagnostics ??= createSchedulerDiagnostics();
    return this.schedulerDiagnostics.reconcile(() => this.#sqlScope('scheduler', 'job-eligibility', () => this.#armJobAlarmBody(options)));
  }
  async #armJobAlarmBody({ retryDelayMs = 0 } = {}) {
    if (this.paused || !this.store) return { armed: false, alarmAt: null };
    this.jobAlarmReconciler ??= createJobAlarmReconciler({
      storage: this.ctx.storage,
      observeStage: stage => this.schedulerDiagnostics?.observeStage(stage),
      calculate: async () => {
        const stored = await this.ctx.storage.get(HEARTBEAT_STORAGE_KEY);
        return earliestFutureAlarm(JOBS, {
          env: this.env, store: this.store, now: Date.now(), lastRan: lastRanFrom(stored), runtime: "worker"
        });
      }
    });
    return this.jobAlarmReconciler({ retryDelayMs });
  }
  // Fast safety-net RPC. Slow jobs each get their own invocation below.
  // Reading storage wakes the object, so the Worker cron cannot check "is
  // anything due?" without this wake. The cron stays at two hours.
  async ensureJobAlarm() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused || !this.store) return { skipped: "paused", armed: false };
    const outcomes = await this.#runDueJobs({ includeSlow: false });
    const armed = await this.#armJobAlarm();
    const failed = outcomes.filter(outcome => !outcome.ok && !JOBS.find(job => job.name === outcome.job)?.slow);
    if (failed.length) throw new Error(`cron jobs failed: ${failed.map(outcome => outcome.job).join(", ")}`);
    return { ...armed, ran: outcomes.map(outcome => outcome.job) };
  }
  // Separate RPC invocations give each slow job its own CPU budget. A reset
  // cannot erase outcomes already committed by another invocation.
  async runSlowJob(name) {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (!JOBS.some(job => job.name === name && job.slow && job.runtimes.includes("worker"))) {
      throw new Error("Unsupported slow job");
    }
    if (this.paused || !this.store) return { skipped: "paused" };
    await yieldToQueuedRequests();
    return this.#runDueJobs({ includeSlow: true, onlyJob: name });
  }
  // Platform alarm. A throw is rescheduled so a failed tick is not dropped.
  async alarm() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused || !this.store) return;
    let retryDelayMs = 0;
    try {
      const outcomes = await this.#runDueJobs({ includeSlow: false });
      const failed = outcomes.filter(outcome => !outcome.ok);
      if (failed.length) {
        retryDelayMs = ALARM_RETRY_MS;
        throw new Error(`cron jobs failed: ${failed.map(outcome => outcome.job).join(", ")}`);
      }
    } catch (error) {
      if (!retryDelayMs) retryDelayMs = ALARM_RETRY_MS;
      throw error;
    } finally {
      try { await this.#armJobAlarm({ retryDelayMs }); }
      catch (error) { console.error(`[jobs] alarm re-arm failed: ${error?.message ?? error}`); }
    }
  }
  // Operator and cron export. Returns a stream of NDJSON; callers must not log it.
  // The stream is a frozen snapshot: parts are materialized in one write
  // transaction before any await, so a live write that arrives while the
  // backup uploads to KV cannot tear the day's copy.
  exportRoomNdjson() {
    if(!this.paused && this.store)this.store.assertRestoreAdmitted();
    if (this.paused || !this.store) throw new Error('Room paused');
    return exportNdjsonConsistentStream(this.store);
  }
}

export default {
  async fetch(request, env, ctx) {
    const started = Date.now();
    // JDOT-PUBLIC-CSP-RUM begin: outer-response policy
    const browserOrigin = new URL(request.url).origin;
    let internalPublicPolicy = null, browserPublicPolicy = null, internalDownloadPolicy = null, browserDownloadPolicy = null;
    let internalAboutPolicy = null, browserAboutPolicy = null;
    // JDOT-PUBLIC-CSP-RUM end
    const finish = (response, servedBy) => {
      // JDOT-PUBLIC-CSP-RUM begin: outer-response policy
      // Door routing rewrites to ROOM_ORIGIN before the edge/DO handles it.
      // Rebase only our known public-page policy, and only after that request
      // passed the existing configured-origin/edge-door guard below.
      if (browserPublicPolicy && response.headers.get('Content-Security-Policy') === internalPublicPolicy) {
        const headers = new Headers(response.headers);
        headers.set('Content-Security-Policy', browserPublicPolicy);
        response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      } else if (browserDownloadPolicy && response.headers.get('Content-Security-Policy') === internalDownloadPolicy) {
        // /download adds one hashed copy script to the public policy.
        const headers = new Headers(response.headers);
        headers.set('Content-Security-Policy', browserDownloadPolicy);
        response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      } else if (browserAboutPolicy && response.headers.get('Content-Security-Policy') === internalAboutPolicy) {
        // /about carries its own path-pinned policy (see aboutPageCsp);
        // header equality identifies it, so it rebases the same way.
        const headers = new Headers(response.headers);
        headers.set('Content-Security-Policy', browserAboutPolicy);
        response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }
      // JDOT-PUBLIC-CSP-RUM end
      const totalMs = Date.now() - started;
      const appMs = appDurationMs(response.headers);
      logRoomRequest({ method: request.method, path: requestPath(request.url), status: response.status, totalMs, servedBy, appMs });
      return withServerTiming(response, 'total', totalMs);
    };
    // getdasha edge doors: rewrite onto the Room origin BEFORE the origin
    // check so the worker Host reaches the guard, not the browser Host - the
    // guard 403s anything that is not ROOM_ORIGIN. Packets keep /room;
    // /room/api/* becomes /api/* so identity-create, agent-rooms, and
    // invite redeem hit the same handlers as origin (www /api/* is Webflow).
    if (isEdgeDoorUrl(request.url)) {
      const inbound = new URL(request.url);
      // These public lobby pages must navigate on the canonical host: relative
      // links on getdasha otherwise leave /room and enter the unrelated site.
      const lobbyPage=inbound.pathname==='/room/watch'
        ||inbound.pathname==='/room/docs/agents/paste'&&inbound.searchParams.get('room')==='project-room-lobby';
      if(request.method==='GET'&&lobbyPage){
        const canonical=new URL(inbound.pathname.slice('/room'.length)+inbound.search,roomOrigin(env).origin);
        return finish(new Response(null,{status:302,headers:{Location:canonical.href,'Cache-Control':'no-store'}}),'worker');
      }
      const pathname = rewriteRoomApiPrefix(inbound.pathname);
      const target = new URL(pathname + inbound.search, roomOrigin(env).origin);
      // OAuth state is bound to a host-only account cookie. Start on the
      // canonical callback host before creating either the slot or state;
      // an internal rewrite would set the cookie on the public entry host.
      if (request.method === 'GET' && pathname === '/api/auth/google/start') {
        return finish(new Response(null, { status: 302, headers: {
          Location: target.href, 'Cache-Control': 'no-store'
        } }), 'worker');
      }
      request = new Request(target, request);
    } else if (EDGE_DOOR_HOSTS.includes(new URL(request.url).hostname)) {
      // The /room* route also catches /rooms, /roommates and similar lookalikes
      // (an exact pattern would drop /room?ref= query strings). Those are simply
      // not pages here: answer 404, not the 403 meant for a spoofed Host.
      return finish(new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } }), 'worker');
    }
    const url = new URL(request.url);
    // Never derive the trusted origin from a caller-controlled Host header.
    // #3274: same rejection the Node host guard makes (403 host_denied,
    // "Unexpected host") — as the standard JSON envelope, not plain text.
    if (url.origin !== roomOrigin(env).origin) return finish(workerErrorResponse({ httpStatus: 403, code: 'host_denied', message: 'Unexpected host' }), 'worker');
    // JDOT-PUBLIC-CSP-RUM begin: outer-response policy
    internalPublicPolicy = publicPageCsp(url.origin);
    browserPublicPolicy = publicPageCsp(browserOrigin);
    internalAboutPolicy = aboutPageCsp(url.origin);
    browserAboutPolicy = aboutPageCsp(browserOrigin);
    internalDownloadPolicy = downloadPageCsp(url.origin);
    browserDownloadPolicy = downloadPageCsp(browserOrigin);
    // JDOT-PUBLIC-CSP-RUM end
    // Storage/DO-independent version signal: answered entirely from module
    // scope and env, never touching the Durable Object, so deploy
    // verification stays available when the DO is down (2026-09-25 outage:
    // /api/version 1101'd with everything else, hiding what was deployed).
    // The durable-object id is derived with idFromName - it names the object
    // this Worker WOULD route to, which is what a door-split check compares;
    // it says nothing about room health. Placed before the maintenance gate
    // and the visitor-address guard so plain monitors always get an answer.
    if ((url.pathname === '/api/version/worker' || url.pathname === '/api/version/worker/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const deployment = env.ROOM_DEPLOYMENT === 'production' || env.ROOM_DEPLOYMENT === 'staging' ? { deployment: env.ROOM_DEPLOYMENT } : {};
      const body = JSON.stringify({
        status: 'ok', servedBy: 'worker', sourceRevision: SOURCE_REVISION, buildId: BUILD_ID, ...deployment,
        durableObject: { name: 'invite-only-pilot', id: env.ROOM.idFromName('invite-only-pilot').toString() }
      });
      return finish(new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }), 'worker');
    }
    // Public version is the same module stamp. It used to enter the Durable
    // Object (and its SQLite) on every monitor poll. The worker door remains
    // /api/version/worker and still names the object id.
    if ((url.pathname === '/api/version' || url.pathname === '/api/version/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const deployment = env.ROOM_DEPLOYMENT === 'production' || env.ROOM_DEPLOYMENT === 'staging' ? { deployment: env.ROOM_DEPLOYMENT } : {};
      const mode = env.ROOM_SERVICE_MODE ?? 'cloudflare-staging';
      const body = JSON.stringify({ status: 'ok', mode, sourceRevision: SOURCE_REVISION, buildId: BUILD_ID, ...deployment });
      return finish(new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'
      } }), 'worker');
    }
    if (maintenanceEnabled(env.ROOM_MAINTENANCE)) return finish(maintenanceResponse(request), 'worker');
    // HTML, script, and discovery documents are static. Answering them here
    // keeps a cold or busy Durable Object from blanking the page.
    const edge = await edgePublicResponse(request, env, url);
    if (edge) return finish(edge, 'edge');
    // Anonymous MCP is a pure function of deploy-static data (zero store
    // queries), so the store-free surface is answered here and never
    // queues behind the single Durable Object. The edge handler decides
    // eligibility with the dispatch's own predicates; anything else
    // (presented credential, store-backed public-work / identity-mint
    // calls) returns null and the ORIGINAL request — body unread, the
    // edge read a clone — continues to the object exactly as before.
    if (edgeMcpApplies(url)) {
      const edgeMcp = await edgeAnonymousMcpResponse(request.clone(), url);
      if (edgeMcp) return finish(edgeMcp, 'edge');
    }
    // Read-only cron heartbeat (per-job lastSuccessAt / lastError). 503 when a
    // job is stale or failing, so a plain status check catches dead crons.
    if ((url.pathname === '/api/health/jobs' || url.pathname === '/api/health/jobs/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const head = request.method === 'HEAD';
      try { return finish(jobHealthResponse(await env.ROOM.getByName('invite-only-pilot').readJobHealth(), { head }), 'durable-object'); }
      catch (error) { console.error(`[job-heartbeat] read failed: ${error?.message ?? error}`); return finish(jobHealthUnavailable({ head }), 'durable-object'); }
    }
    const address = request.headers.get('CF-Connecting-IP');
    if (!address || !isIP(address)) return finish(new Response('Visitor address unavailable', { status: 403 }), 'worker');
    const headers = new Headers(request.headers);
    // Worker Request.url is the external authority. The Node bridge needs it
    // explicitly; a local runtime's transport Host can be a loopback address.
    headers.set('Host', url.host);
    headers.set('X-Room-Visitor-IP', address);
    headers.delete('X-Real-IP');
    headers.delete('X-Forwarded-For');
    const healthPath = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    const deployment = env.ROOM_DEPLOYMENT === 'production' || env.ROOM_DEPLOYMENT === 'staging' ? env.ROOM_DEPLOYMENT : undefined;
    const mode = env.ROOM_SERVICE_MODE ?? 'cloudflare-staging';
    const operationalGet = (request.method === 'GET' || request.method === 'HEAD')
      && (healthPath === '/api/health' || healthPath === '/api/ready' || isHealthAliasPath(url.pathname));
    // These answers never enter the Node origin check. A browser Origin that
    // is not this room is still refused, same as every other /api route.
    if (operationalGet) {
      const originHeader = request.headers.get('Origin');
      if (originHeader && originHeader !== url.origin) {
        // #3274: standard error envelope, same as the handler's origin guard.
        return finish(workerErrorResponse({ httpStatus: 403, code: 'origin_denied', message: 'Request origin is not allowed', headers: { 'Cache-Control': 'no-store' } }), 'worker');
      }
    }
    // HTTP200 describes Worker liveness; bounded job health grades service health.
    if ((healthPath === '/api/health' || isHealthAliasPath(url.pathname)) && (request.method === 'GET' || request.method === 'HEAD')) {
      // Liveness is this Worker. Job health stays on /api/health/jobs, and
      // storage readiness stays on /api/ready. Neither fact is required to
      // answer "the process is up", and reading them woke the only Durable
      // Object on every monitor poll.
      const emailVerification = magicLinkMailerFromEnv(env) ? 'enforced' : 'relaxed-no-mailer';
      return finish(workerLivenessResponse(request, { mode, deployment, emailVerification, probed: false }), 'worker');
    }
    // Readiness is SELECT 1 on invite-only-pilot, bounded by the probe budget.
    // A cold constructor must not turn this check into room_unavailable.
    if (healthPath === '/api/ready' && (request.method === 'GET' || request.method === 'HEAD')) {
      const started = performance.now();
      let startedRpc = false;
      logReadinessProbe('worker_wait_started', 'pending');
      const observeResponse = (outcome, timing) => logReadinessProbe('worker_response', outcome, {
        elapsedMs: Math.max(0, performance.now() - started), probeWaitMs: timing.elapsedMs,
        timeoutMs: HEALTH_PROBE_TIMEOUT_MS, probeRole: startedRpc ? 'leader' : 'joiner'
      });
      const probed = await durableObjectHealth({
        timeoutMs: HEALTH_PROBE_TIMEOUT_MS,
        start: async () => {
          startedRpc = true;
          const rpcStarted = performance.now();
          logReadinessProbe('worker_rpc_started', 'pending');
          let result;
          try { result = await env.ROOM.getByName('invite-only-pilot').probeStorage('readiness-observation-v1'); }
          catch (error) {
            logReadinessProbe('worker_rpc_settled', 'error', { elapsedMs: Math.max(0, performance.now() - rpcStarted) });
            throw error;
          }
          logReadinessProbe('worker_rpc_settled', result?.ok ? 'ok' : 'unready', { result, elapsedMs: Math.max(0, performance.now() - rpcStarted) });
          if (!result?.ok) throw new Error('storage probe failed');
          return new Response(JSON.stringify({ status: 'ok', emailVerification: result.emailVerification }), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
        },
        waitUntil: ctx?.waitUntil?.bind(ctx),
        onSnapshot: (snapshot, timing) => {
          observeResponse('ready', timing);
          return { response: readyProbeResponse(snapshot, request, { mode, deployment, elapsedMs: timing.elapsedMs }), servedBy: 'durable-object' };
        },
        onUnready: (readiness, timing) => {
          observeResponse(readiness, timing);
          return { response: healthLivenessResponse(request, { mode, deployment, readiness, ...timing }), servedBy: 'worker' };
        }
      });
      return finish(probed.response, probed.servedBy);
    }
    let response;
    try {
      response = await env.ROOM.getByName('invite-only-pilot').fetch(new Request(request, { headers }));
    } catch {
      // DO construction can fail before its fetch handler exists. Contain that
      // failure here; never retry a request whose write outcome may be unknown.
      console.error('[room] request failed at Durable Object boundary');
      return finish(roomUnavailableResponse(request), 'durable-object');
    }
    const authFailure = response.headers.get('X-Room-Auth-Failure');
    if (authFailure && /^[a-z][a-z0-9_]{0,63}$/.test(authFailure)) console.warn(`room authentication failed: ${authFailure}`);
    return finish(response, 'durable-object');
  },

  // E1 — Cloudflare Email Routing calls this for every message a routing rule
  // sends to the Worker. message.from / message.to are the SMTP envelope
  // addresses; message.raw is a ReadableStream of the RFC 5322 bytes;
  // message.rawSize is its length; setReject() answers a permanent SMTP error
  // with the reason.
  async email(message, env, ctx) {
    if (maintenanceEnabled(env.ROOM_MAINTENANCE)) { message.setReject(emailRoutingRejections.unavailable); return; }
    // Refuse before reading the stream: the size cap is the first defence.
    if (message.rawSize > emailRoutingLimits.rawBytes) { message.setReject(emailRoutingRejections.tooLarge); return; }
    // Inbox is shelved. Accepting here used to park the message in memory and
    // drop it on eviction. Reject unless a consumer that persists the message
    // is actually wired. A throw from that consumer is still a reject: SMTP
    // must not accept mail we failed to store.
    const consume = durableInboundEmailConsumer();
    if (typeof consume !== "function") { message.setReject(emailRoutingRejections.notAccepted); return; }
    try { await consume(message, env, ctx); }
    catch { message.setReject(emailRoutingRejections.unavailable); }
  },

  // Safety-net cron (wrangler production trigger is every two hours).
  // Reading Durable Object storage always wakes it, so this handler cannot
  // ask "is anything due?" from the Worker. Fast work re-arms its alarm;
  // each slow job then runs in a separate RPC, with due checks in the object.
  // Continue after an RPC failure so one reset cannot starve later jobs.
  // Webhook retries,
  // land-queue polls, and claim polls run from ProjectRoom.alarm() at the
  // next due time. A failed fast job fails this invocation so Cron Events
  // show the exception.
  async scheduled(event, env, ctx) {
    if (maintenanceEnabled(env.ROOM_MAINTENANCE)) return;
    let room = env.ROOM.getByName('invite-only-pilot');
    const failures = [];
    try { await room.ensureJobAlarm(); }
    catch { failures.push("fast jobs"); room = env.ROOM.getByName('invite-only-pilot'); }
    for (const job of JOBS.filter(job => job.slow && job.runtimes.includes("worker"))) {
      try { await room.runSlowJob(job.name); }
      catch { failures.push(job.name); room = env.ROOM.getByName('invite-only-pilot'); }
    }
    if (failures.length) throw new Error(`Scheduled job RPC failed: ${failures.join(", ")}`);
  }
};

// Per-room objects stay classified and unwired. Fetch still names
// invite-only-pilot. This re-export keeps the classification on the worker
// import graph; it does not open a second Durable Object.
export { tableHome } from '../server/room-shard.mjs';
export { RoomShard } from './room-shard.mjs';
