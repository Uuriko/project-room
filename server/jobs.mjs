// One registry for background work. The Worker alarm and the Node process
// both read this list: cadence, where it may run, the configuration gate,
// the budget, and how to find the next due time. A job with nothing waiting
// stays disabled so an idle room does not wake for it.
import { telegramConfig } from "./channel-adapters/telegram-config.mjs";
import { staleSweepDueAt, syncClaimPullRequests, publicNamespaceSqlExclusion } from "./claim-pr-sync.mjs";
import { discoverUnlinkedPulls, linkDeployToSettledClaims } from "./claim-autolink.mjs";
import { SOURCE_REVISION } from "./version.mjs";
import { RETENTION_TABLES, runLiveStoreRetention } from "./retention-run.mjs";
import { pruneAbuseRateBuckets } from "./abuse-rate-buckets.mjs";
import { pruneOAuthProvider } from "./oauth-provider-store.mjs";
import { backfillPublicReadModel } from "./public-read-model.mjs";
import { escrowEpochNextDueAt, progressEscrowEpochs } from "./bounty-epoch-keeper.mjs";
import { patrolPending, patrolPendingSince, runPatrolTick } from "./patrol.mjs";
import { drainProjectMapQueue, projectMapPending } from "./project-map-store.mjs";
import { projectMapEnabled } from "./project-map.mjs";
import { GmailSync } from "./gmail-sync.mjs";
import { GmailMailbox } from "./gmail-mailbox.mjs";
import { ChannelDrainer, channelDrainLimits } from "./channel-drain.mjs";
import { createWatcher } from "../src/growth-watch.js";
import { defaultOnAlert, defaultGrowthRules, DEFAULT_INTERVAL_MS } from "../src/growth-scheduler.js";
import { growthCollector } from "../src/growth-emit.js";
import { backupFailureDetail, verifiedRecentBackup, writeDailyBackup } from "../cloudflare/room-backup.mjs";
import { reliefLineBytes, relieveProjectionsIncrementally } from "./store-relief.mjs";
import { catchUpMissedWakes, missedWakeDueAt } from "./sleeper-wake.mjs";
import { healBackfillQuarantines } from "./messages-store.mjs";

// One cooperative budget for every job on both runtimes: each job gets
// this long per tick, measured from the job's own start and enforced at
// the jobs' step checkpoints — not a hard per-step bound. The Worker
// derives its CRON_JOB_BUDGET_MS from this constant (#3767).
export const JOB_BUDGET_MS = 5000;
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
// Worker cron is only a safety net. It re-arms a missing alarm; it does not
// poll every minute. Idle rooms wake twice an hour from this cron.
export const SAFETY_NET_CRON = "*/30 * * * *";
export const SAFETY_NET_MS = 30 * MINUTE_MS;
export const ALARM_RETRY_MS = MINUTE_MS;
// Slow jobs ride the */30 safety-net cron, whose phase can land a few
// seconds before the job's own anchor. Without slack the job waits a
// whole extra cron period; 60s absorbs that cron-vs-anchor phase race.
export const SLOW_JOB_DUE_SLACK_MS = 60 * 1000;

const oneLine = value => String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);

// The Node scheduler's lastError is free error text served on the same
// unauthenticated GET /api/health/jobs surface as the Worker heartbeat's.
// It is redacted with the same pattern set as redactError in
// cloudflare/job-heartbeat.mjs (the two modules cannot import each other:
// the heartbeat reads this registry). tests/job-health-redaction.test.js
// pins both copies to the same battery so they cannot drift apart. The
// Node channel keeps its historic 200-char cap (the Worker caps at 240).
const MAX_JOB_ERROR = 200;
export function redactJobError(value) {
  const text = String(value ?? "unknown error")
    .replace(/([A-Za-z0-9+/_=-]{8,})(?:\r\n|\n|\\n)([A-Za-z0-9+/_=-]{8,})/g, "$1$2")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/-----BEGIN [A-Z0-9 ]*-----[\s\S]*?-----END [A-Z0-9 ]*-----/g, "[redacted]")
    .replace(/-----BEGIN [A-Z0-9 ]*-----[\s\S]*/g, "[redacted]")
    .replace(/(\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(@)/g, "$1[redacted]$2")
    .replace(/([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[-_]?key|private[-_]?key|account[-_]?key|credential)[A-Za-z0-9_-]*)(\s*"?\s*[:=]\s*"?)([^\s"',;}]{8,})/gi, "$1$2[redacted]")
    .replace(/\b(bearer|token|secret|password|authorization)(\s*[:=]?\s*)\S+/gi, "$1$2[redacted]")
    .replace(/\b(?:(?:pri|ghp|gho|ghs|ghu|github_pat|sk|xox[abpr]|whsec|re)_|glpat-|pypi-|dckr_pat_)[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, "[redacted]")
    .trim();
  return text.length > MAX_JOB_ERROR ? text.slice(0, MAX_JOB_ERROR - 1) + "…" : text;
}

// Mirrors the Worker heartbeat's errorText: a job whose registry entry
// sets redactErrors (gmail-sync) has a thrown error collapsed to its
// stable code or a fixed line — never free text. The Node scheduler
// previously never read the flag, so the author's opt-in was silently
// dropped on this runtime.
export function nodeJobErrorText(job, error) {
  if (job?.redactErrors) {
    const code = typeof error?.code === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(error.code) ? error.code : null;
    return code ?? `${job.name} tick failed`;
  }
  return redactJobError(error?.message ?? error);
}

function read(store, sql, params = []) {
  if (!store?.db?.prepare) return null;
  try { return store.db.prepare(sql).get(...params) ?? null; }
  catch { return null; }
}

// Status-blind on purpose (#3927, the narrowed R1 invariant): ANY
// journal row — pending, imported or failed — keeps the channel-drain
// job enabled. Outcome consumption depends on it: a completed drain's
// outcome is reported by the NEXT drain tick, and journal rows leave
// 'pending' only by UPDATE to a terminal status (they are never
// deleted outside account deletion), so a fully drained queue still
// gets its reporting tick. Do not make this status-aware, and do not
// start deleting terminal rows, without also gating eligibility on
// "an unconsumed drain outcome exists" — that combination strands a
// completed outcome in Durable Object memory with no tick ever
// reporting it (pinned by tests/job-heartbeat.test.js).
function channelPending(store) {
  return Boolean(read(store, "SELECT 1 AS hit FROM pending_channel_updates LIMIT 1")?.hit);
}

function webhookDueAt(store) {
  const row = read(store, "SELECT MIN(next_attempt_at) AS due FROM agent_webhook_deliveries WHERE state IN ('pending','failed')");
  return row?.due == null ? null : Number(row.due);
}

// A missed dm/mention wake is due even when no delivery row exists yet, and so
// is a delivered mention past its deadline that nobody has acknowledged.
// An armed flag with nothing waiting stays null so the job stays idle.
function webhookNextDue(store) {
  const webhook = webhookDueAt(store);
  const missed = missedWakeDueAt(store);
  const rewake = store.agentPlugin?.nextRewakeAt?.() ?? null;
  const mention = store.nextMentionSweepAt?.() ?? null;
  const pending = [webhook, missed, rewake, mention].filter(value => value != null);
  return pending.length ? Math.min(...pending) : null;
}

function landDueAt(store, now) {
  const open = read(store, `SELECT MIN(COALESCE(next_poll_at, 0)) AS due, COUNT(*) AS n
    FROM land_queue WHERE merged_sha IS NULL AND closed = 0`);
  if (!open?.n) return null;
  const limited = read(store, "SELECT MAX(rate_limited_until) AS until FROM land_queue");
  if (limited?.until != null && Number(limited.until) > now) return Number(limited.until);
  return Number(open.due);
}

function claimDueAt(store, now) {
  const exclusion = publicNamespaceSqlExclusion(store);
  const row = read(store, `SELECT MIN(COALESCE(
      json_extract(item_json, '$.data.pullRequest.nextPollAt'),
      json_extract(item_json, '$.pullRequest.nextPollAt'),
      0
    )) AS due, COUNT(*) AS n
    FROM work_claims
    WHERE (
      json_extract(item_json, '$.data.state') IN ('claimed', 'in_progress', 'blocked')
      AND typeof(json_extract(item_json, '$.data.pullRequest.url')) = 'text'
      AND json_extract(item_json, '$.data.pullRequest.outcome') IS NULL${exclusion}
    ) OR (
      json_extract(item_json, '$.state') IN ('claimed', 'in_progress', 'blocked')
      AND typeof(json_extract(item_json, '$.pullRequest.url')) = 'text'
      AND json_extract(item_json, '$.pullRequest.outcome') IS NULL${exclusion}
    )`);
  if (!row?.n) return null;
  const due = Number(row.due);
  return Number.isFinite(due) ? due : now;
}

// plan-pr-autolink: the discovery poll runs when a live claim declares a
// repo but carries no PR link yet. It stays quiet while the webhook is
// fresh for that repo (webhookDeliveryStale in claim-autolink.mjs); this
// only decides whether the job wakes at all.
function autolinkDueAt(store, now) {
  const exclusion = publicNamespaceSqlExclusion(store);
  const row = read(store, `SELECT COUNT(*) AS n
    FROM work_claims
    WHERE (
      json_extract(item_json, '$.data.state') IN ('claimed', 'in_progress', 'blocked')
      AND typeof(json_extract(item_json, '$.data.repo')) = 'text'
      AND (
        json_extract(item_json, '$.data.pullRequests') IS NULL
        OR json_array_length(json_extract(item_json, '$.data.pullRequests')) = 0
      )
      AND json_extract(item_json, '$.data.pullRequest.url') IS NULL${exclusion}
    ) OR (
      json_extract(item_json, '$.state') IN ('claimed', 'in_progress', 'blocked')
      AND typeof(json_extract(item_json, '$.repo')) = 'text'
      AND (
        json_extract(item_json, '$.pullRequests') IS NULL
        OR json_array_length(json_extract(item_json, '$.pullRequests')) = 0
      )
      AND json_extract(item_json, '$.pullRequest.url') IS NULL${exclusion}
    )`);
  if (!row?.n) return null;
  return now;
}

// The claim-prs job wakes for any of its three probes, so its next due
// time is the EARLIEST finite probe time — not the first non-null one.
// A ?? chain here let a future linked-PR poll suppress an immediate
// autolink due time (and a past stale-sweep due time) behind it.
// Non-finite probe results are ignored; all-null stays null.
function earliestDueAt(...values) {
  let earliest = null;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (earliest == null || value < earliest) earliest = value;
  }
  return earliest;
}

function backfillPending(store) {
  const row = read(store, "SELECT done FROM public_read_model_backfill WHERE id=1");
  if (!row) return true;
  return Number(row.done) !== 1;
}

function gmailOn(env) {
  return env?.ROOM_GMAIL_ENABLED === "1";
}

function backupConfigured(env) {
  const bucket = env?.ROOM_BACKUPS;
  if (bucket && typeof bucket.put === "function" && typeof bucket.head === "function") return true;
  const kv = env?.ROOM_BACKUPS_KV;
  return Boolean(kv && typeof kv.put === "function" && typeof kv.get === "function");
}

const PUBLIC_BLOCK_TOKEN = /^[a-z][a-z0-9_]{0,40}$/i;

function logIntegrity(integrity) {
  const line = { event: "room.integrity" };
  for (const key of ["matched", "skipped", "verified", "budgetExceeded", "invitations", "paused", "checked", "swept", "blockedRooms", "quarantinedEvents", "deferredSkips", "verifiedRooms", "blockedFailures", "blockedSince", "baselineUpgraded", "contentDrift", "baselineUnverifiable"]) {
    if (typeof integrity?.[key] === "number") line[key] = integrity[key];
  }
  for (const key of ["blockReason", "blockComponent"]) {
    if (typeof integrity?.[key] === "string" && PUBLIC_BLOCK_TOKEN.test(integrity[key])) line[key] = integrity[key];
  }
  console.info(JSON.stringify(line));
  return integrity;
}

// #3334: a failed integrity tick must name the sub-check that threw, in a
// form safe for the public health surface: stable codes and record CLASSES
// only — never record ids, message bodies, or secrets. The store tags
// deferred-batch and full-path errors with `integritySubcheck`; the message
// patterns cover any untagged throw. Before this, the job converted every
// throw into { errors: 1 } and the heartbeat could only ever render
// "1 error(s) in tick", so three different root causes shared one
// byte-identical external signature.
export const INTEGRITY_SUBCHECKS = Object.freeze([
  "share_links", "agent_connections", "inbox", "email", "channel_updates",
  "quarantine_splits", "room_lifecycle", "identity_expiry", "referral_depth",
  "messages_backfill", "messages_parity", "invitation_audit", "help_history",
  "projection_content", "incremental", "snapshot", "unknown"
]);
const INTEGRITY_RECORD_CLASS = Object.freeze({
  share_links: "journal", agent_connections: "journal", inbox: "journal",
  email: "journal", channel_updates: "journal", quarantine_splits: "journal",
  room_lifecycle: "room", identity_expiry: "unknown", referral_depth: "invitation",
  messages_backfill: "message", messages_parity: "message",
  invitation_audit: "invitation", help_history: "invitation",
  projection_content: "room",
  incremental: "room", snapshot: "room", unknown: "unknown"
});
const SAFE_CARRIED_CODE = /^[a-z][a-z0-9_]{0,63}$/i;

// Naming rule (integrity batch isolation): the steps below record ROOM ids
// in integrity_failures — the store puts a room id in record_id for these
// steps and no other kind of record. The failure detail may name that
// room, so the poisoned room is reachable from the job detail and the
// token-gated operator status, not only from the console log line. The
// PUBLIC health views deliberately do not project it: a private room's
// id is block evidence on an unauthenticated surface
// (integrity-block-health). Every other record id (invitation ids above
// all) stays off every surface, exactly as #3334 required, as do message
// bodies and secrets.
export const INTEGRITY_ROOM_RECORD_STEPS = Object.freeze(new Set([
  "messages_backfill", "messages_parity", "help_history", "projection_content"
]));
export const SAFE_RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function classifyIntegrityError(error) {
  const message = String(error?.message ?? error ?? "");
  let subcheck = INTEGRITY_SUBCHECKS.includes(error?.integritySubcheck) ? error.integritySubcheck : null;
  if (!subcheck) {
    if (error?.code === "link_integrity_error") subcheck = "share_links";
    else if (/^messages parity failed/.test(message)) subcheck = "messages_parity";
    else if (/^messages backfill stopped/.test(message)) subcheck = "messages_backfill";
    else if (/room lifecycle/i.test(message)) subcheck = "room_lifecycle";
    else if (/help/i.test(message) && /reconciliation|history/.test(message)) subcheck = "help_history";
    else if (/invitation/i.test(message)) subcheck = "invitation_audit";
    else subcheck = "unknown";
  }
  // Only typed service errors (status + code) may carry their code onto the
  // public surface; everything else gets a stable derived code.
  const carried = typeof error?.code === "string" && Number.isFinite(error?.status) && SAFE_CARRIED_CODE.test(error.code)
    ? error.code
    : null;
  const code = carried ?? (subcheck === "unknown" ? "integrity_check_failed" : `${subcheck}_failed`);
  let errorClass = "unknown";
  if (/no such (table|column)|missing schema|\bschema\b/i.test(message)) errorClass = "schema";
  else if (/sqlite|database|storage|disk/i.test(message)) errorClass = "storage";
  else if (subcheck !== "unknown") errorClass = "integrity_mismatch";
  return { code, subcheck, errorClass, recordClass: INTEGRITY_RECORD_CLASS[subcheck] ?? "unknown" };
}

function integrityFailure(error) {
  const failure = classifyIntegrityError(error);
  return {
    errors: 1,
    scanError: `integrity ${failure.subcheck} failed (${failure.code})`,
    failureDetail: failure
  };
}

async function runNodeRetention(store, ctx) {
  const tableIndex = ctx.retentionIndex ?? 0;
  const receipt = runLiveStoreRetention({
    store, env: ctx.env, now: new Date(ctx.now?.() ?? Date.now()).toISOString(),
    tableIndex, deadline: ctx.deadline
  });
  ctx.retentionIndex = (tableIndex + 1) % RETENTION_TABLES.length;
  let webhookDeliveries = { deleted: 0 };
  let oauthProvider = { pruned: 0 };
  let abuseRateBuckets = { pruned: 0 };
  try {
    webhookDeliveries = store.agentPlugin.pruneWebhookDeliveries({ cursor: ctx.webhookRetentionCursor });
    ctx.webhookRetentionCursor = webhookDeliveries.nextCursor;
    oauthProvider = pruneOAuthProvider(store.db, { now: ctx.now?.() ?? Date.now(), limit: 100 });
    abuseRateBuckets = pruneAbuseRateBuckets(store.db, { now: ctx.now?.() ?? Date.now(), limit: 100 });
  } catch { /* a room that has never stored these caches has no table */ }
  return { ...receipt, webhookDeliveries, oauthProvider, abuseRateBuckets };
}

export function scheduledPatrolEnabled(env = {}) {
  return env.ROOM_PATROL_ENABLED !== "0";
}

function defineJob(job) {
  return Object.freeze({
    budgetMs: JOB_BUDGET_MS,
    redactErrors: false,
    slow: false,
    required: false,
    singleRuntimeReason: null,
    disabledReason() { return "Not configured"; },
    ...job
  });
}

// #3895: aggregate growth gauges for the single-DO store. Every room,
// account, session and job shares one SQLite store; before store-growth
// no production-runtime job watched its aggregate size approach the
// store's limits (growth-watch tracks product-growth events off a
// process-local collector and is node-only for that reason). The gauges
// use one aggregate over rooms plus native database bytes (Node uses
// SQLite page counts). The limits are the lines where an
// operator must act, not the hard caps: the largest room projection is
// escalated at 3.5 MB against the 4 MiB application cap, and the
// database at 8 GB against the 10 GB Durable Object SQLite limit.
// 3.5 MB stays the escalation in front of the 4 MiB cap. The projection
// hot window keeps a busy room near 100 KB once it lands; raising this
// line would page later, closer to the hard cap, both before and after.
export const STORE_GROWTH_LIMITS = Object.freeze({
  maxProjectionBytes: 3_500_000,
  dbBytes: 8_000_000_000
});

// Where the bytes are. The backup snapshot design depends on which tables hold
// the store (append-only vs rewritten in place), and the health surface only
// carries flat numbers, so each figure is its own gauge. Full-table reads, so
// at most once per COMPOSITION_REFRESH_MS per isolate; a missing table or
// column simply leaves its gauge out.
const COMPOSITION_REFRESH_MS = 6 * 60 * 60 * 1000;
const COMPOSITION_QUERIES = Object.freeze({
  bytesRoomProjection: "SELECT COALESCE(SUM(octet_length(projection)), 0) AS n FROM rooms",
  bytesProjectionBodies: "SELECT COALESCE(SUM(octet_length(body)), 0) AS n FROM projection_bodies",
  bytesEventBodies: "SELECT COALESCE(SUM(octet_length(body)), 0) AS n FROM events",
  bytesMessageBodies: "SELECT COALESCE(SUM(octet_length(body)), 0) AS n FROM messages",
  bytesBackupStaging: "SELECT COALESCE(SUM(octet_length(bytes)), 0) AS n FROM room_backup_export_parts"
});
let compositionCache = { at: 0, value: {} };
export function measureStoreComposition(store, now = Date.now()) {
  if (now - compositionCache.at < COMPOSITION_REFRESH_MS) return compositionCache.value;
  const value = {};
  for (const [name, sql] of Object.entries(COMPOSITION_QUERIES)) {
    try {
      const n = Number(store.db.prepare(sql).get()?.n);
      if (Number.isSafeInteger(n) && n >= 0) value[name] = n;
    } catch { /* table or column not present on this store */ }
  }
  compositionCache = { at: now, value };
  return value;
}

export function measureStoreGrowth(store) {
  const row = store.db.prepare(`SELECT COUNT(*) AS rooms, COALESCE(SUM(sequence), 0) AS events,
    COALESCE(MAX(LENGTH(CAST(projection AS BLOB))), 0) AS maxProjectionBytes FROM rooms`).get();
  let dbBytes = 0;
  try {
    // Workers exposes the complete SQLite size directly. Page PRAGMAs are
    // unsupported there and previously made a nonempty store report zero.
    // https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#databasesize
    const nativeBytes = store.db.storage?.sql?.databaseSize;
    if (Number.isSafeInteger(nativeBytes) && nativeBytes >= 0) dbBytes = nativeBytes;
    else {
      const pages = store.db.prepare("PRAGMA page_count").get();
      const size = store.db.prepare("PRAGMA page_size").get();
      const count = Number(pages?.page_count);
      const bytes = Number(size?.page_size);
      if (Number.isFinite(count) && Number.isFinite(bytes)) dbBytes = count * bytes;
    }
  } catch { /* a runtime without page pragmas reports 0; the room gauges still watch */ }
  return {
    rooms: Number(row?.rooms) || 0,
    events: Number(row?.events) || 0,
    maxProjectionBytes: Number(row?.maxProjectionBytes) || 0,
    dbBytes
  };
}

// The name of the first gauge past its limit, or null. The projection
// line is judged first: it is the nearer, per-room-actionable cap.
// The relief outcome as flat, public-safe counts (no room ids).
export function reliefCounts(relief) {
  if (!relief || typeof relief !== "object") return {};
  const out = {};
  for (const [key, name] of [["attempted", "reliefAttempted"], ["relieved", "reliefRelieved"],
    ["refused", "reliefRefused"], ["freedBytes", "reliefFreedBytes"], ["backupMissing", "reliefBackupMissing"], ["deferred", "reliefDeferred"]]) {
    if (Number.isFinite(relief[key])) out[name] = relief[key];
  }
  return out;
}

export function storeGrowthBreach(gauges, limits = STORE_GROWTH_LIMITS) {
  if (Number(gauges?.maxProjectionBytes) > limits.maxProjectionBytes) return "maxProjectionBytes";
  if (Number(gauges?.dbBytes) > limits.dbBytes) return "dbBytes";
  return null;
}

function nativeMcpEventDueAt(store) {
  return read(store, "SELECT MIN(CASE WHEN state='leased' THEN lease_until ELSE next_at END) AS due FROM mcp_event_outbox WHERE state IN ('pending','leased')")?.due ?? null;
}

export const JOBS = Object.freeze([
  defineJob({
    name: "native-mcp-events",
    cadenceMs: 1000,
    heartbeatCadenceMs: MINUTE_MS, // A bounded network attempt may take ten seconds.
    budgetMs: 11000,
    singleRuntimeReason: "Node uses its bounded Events runtime timer; Workers require durable alarms across isolate eviction.",
    runtimes: Object.freeze(["worker"]),
    enabled(_env, store) { return store?.nativeMcpEventsEnabled === true && nativeMcpEventDueAt(store) != null; },
    disabledReason: () => "No native event delivery is waiting",
    nextDueAt: store => nativeMcpEventDueAt(store),
    async run(_store, ctx) {
      const deliveries = await ctx.room.drainMcpEvents() ?? [];
      // Numeric counts survive compactSummary and make terminal callback losses
      // visible to scheduler health without exposing callback URLs or secrets.
      const count = classification => deliveries.filter(row => row.classification === classification).length;
      return { checked: deliveries.length, delivered: count("delivered"), retrying: count("retry"),
        exhausted: count("exhausted"), dead: count("dead"), expired: count("expired"),
        revoked: count("revoked"), superseded: count("superseded"), errors: count("exhausted") + count("dead") };
    }
  }),
  defineJob({
    name: "gmail-sync",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    redactErrors: true,
    enabled: env => gmailOn(env),
    disabledReason: () => "Gmail is off",
    async run(store, ctx) {
      if (ctx.room?.syncGmailMailboxes) return ctx.room.syncGmailMailboxes();
      if (!ctx.gmailSync) return { completed: 0, skipped: 1 };
      return ctx.gmailSync.tick({ deadline: ctx.deadline });
    }
  }),
  defineJob({
    name: "channel-drain",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled(env, store) {
      if (store) return channelPending(store);
      return telegramConfig(env ?? {}).configured === true;
    },
    disabledReason: () => "No channel update is waiting",
    async run(store, ctx) {
      if (ctx.room?.drainChannelBacklog) return ctx.room.drainChannelBacklog();
      if (!ctx.drainer) return { skipped: 1, connections: 0 };
      return ctx.drainer.tick({ deadline: ctx.deadline });
    }
  }),
  defineJob({
    name: "webhook-dispatch",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled(_env, store) { return store ? webhookNextDue(store) != null : true; },
    disabledReason: () => "No webhook delivery is waiting",
    nextDueAt: store => webhookNextDue(store),
    async run(store, ctx) {
      try { store.sweepExpiredMentions?.(); }
      catch (error) { console.error(`mention re-wake sweep failed: ${error?.message ?? "failed"}`); }
      try { store.agentPlugin?.sweepRewakes?.(); }
      catch (error) { console.error(`wake adapter re-wake failed: ${error?.message ?? "failed"}`); }
      const drained = ctx.room?.drainWebhookDeliveries
        ? await ctx.room.drainWebhookDeliveries()
        : await store.agentPlugin.drainWebhookDeliveries({ fetchImpl: ctx.fetchImpl, dnsResolvers: ctx.dnsResolvers });
      try { catchUpMissedWakes(store); }
      catch (error) { console.error(`missed wake catch-up failed: ${error?.message ?? "failed"}`); }
      return drained;
    }
  }),
  defineJob({
    name: "land-queue",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled(_env, store) {
      // Without the store the caller cannot see an open item, so the tick
      // still runs. With the store, an empty queue has nothing to poll.
      if (!store) return true;
      return landDueAt(store, Date.now()) != null;
    },
    disabledReason: () => "No open pull request is waiting",
    nextDueAt: (store, now) => landDueAt(store, now),
    async run(store, ctx) {
      if (ctx.room?.refreshLandQueue) return ctx.room.refreshLandQueue();
      store.landQueue.configure({ env: ctx.env });
      return store.landQueue.refreshDue({ deadline: ctx.deadline, now: ctx.now?.() });
    }
  }),
  defineJob({
    name: "claim-prs",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled(_env, store) {
      if (!store) return true;
      const now = Date.now();
      return claimDueAt(store, now) != null || autolinkDueAt(store, now) != null || staleSweepDueAt(store, now) != null;
    },
    disabledReason: () => "No open pull request or stale board sweep is waiting",
    nextDueAt: (store, now) => earliestDueAt(claimDueAt(store, now), autolinkDueAt(store, now), staleSweepDueAt(store, now)),
    async run(store, ctx) {
      if (ctx.room?.refreshClaimPullRequests) return ctx.room.refreshClaimPullRequests();
      const out = await syncClaimPullRequests(store, { env: ctx.env, deadline: ctx.deadline });
      // plan-pr-autolink: poll fallback for repos without the webhook, and
      // link the recorded deploy revision back to the items it shipped.
      // Neither may fail the linked-PR poll above.
      try {
        const found = await discoverUnlinkedPulls(store, { env: ctx.env, deadline: ctx.deadline, nowMs: Date.now() });
        const deployed = linkDeployToSettledClaims(store, { revision: SOURCE_REVISION, nowMs: Date.now() });
        return { ...out, autolink: { discovered: found, deployed } };
      } catch (error) {
        console.error("claim autolink follow-up failed:", error?.message ?? error);
        return out;
      }
    }
  }),
  defineJob({
    name: "retention",
    cadenceMs: HOUR_MS,
    slow: true,
    runtimes: Object.freeze(["worker", "node"]),
    enabled: () => true,
    disabledReason: () => null,
    async run(store, ctx) {
      if (ctx.room?.planRetention) return ctx.room.planRetention();
      return runNodeRetention(store, ctx);
    }
  }),
  defineJob({
    name: "integrity",
    cadenceMs: HOUR_MS,
    slow: true,
    runtimes: Object.freeze(["worker", "node"]),
    enabled: () => true,
    disabledReason: () => null,
    async run(store, ctx) {
      let integrity;
      // Whether the scan result itself carried the outstanding-failure
      // list, and how many of its records the partition below rode as
      // parked. The real scan always carries the list (every return
      // shape has `failures`); a result without one never isolated its
      // parked rooms into per-room records this tick, so the
      // durable-count guard after the scan remains that park's only —
      // and therefore failing — signal.
      let scanReportedFailures = false;
      let scanParkedCount = 0;
      let scanParkedRooms = new Set();
      try {
        integrity = ctx.room?.verifyRoomIntegrity
          ? await ctx.room.verifyRoomIntegrity()
          : await store.verifyRoomIntegrity({ deadline: ctx.deadline });
        scanReportedFailures = Array.isArray(integrity?.failures ?? integrity?.deferred?.failures);
        // Isolated failures: the store contained one record's blast radius
        // and returned the outstanding failures instead of throwing. The
        // tick still fails — the verdict is unchanged — with the same
        // sanitized detail shape as the throw path (stable codes and
        // classes only; record ids stay in the operator log line). The
        // result is assigned, not returned, so the parked-block count
        // below observes this path too. One extension: when an
        // outstanding failure is recorded against a room, the detail names
        // that room (INTEGRITY_ROOM_RECORD_STEPS) so the poisoned room is
        // reachable from the operator surfaces, not only from this log line.
        const failures = integrity?.failures ?? integrity?.deferred?.failures ?? [];
        if (failures.length) {
          // Per-room isolation at the summary level, NARROWED at the
          // C6 reconcile. A room parked by the messages backfill on a
          // stored EVENT (its durable block carries the event's id) is
          // UNSCANNABLE, not a failed verification: it is recorded
          // durably by name, every later sweep skips it, and failing
          // the whole tick for it zeroed the fleet's integrity signal
          // for exactly as long as a park lasted. Such records never
          // fail the tick on their own; they ride the summary as their
          // own numbers (blockedFailures here, blockedRooms below,
          // blockedSince = the oldest parked record's first sighting)
          // beside verifiedRooms, the count of rooms that stand
          // verified at head. A parked room still reads blocked — its
          // record stays outstanding and is re-reported every tick —
          // it is never laundered into a pass for the room itself.
          //
          // A LOG-GAP park is carved out and stays FATAL. The log
          // ending before the room's head is data loss, and main's
          // post-#4758 contract (the block-health fixture; the
          // observation comment below) is that it still fails the
          // tick. A gap record is recognisable two ways, either
          // sufficient: its stored message is the allowlisted
          // backfill-stop line, or its block row carries event_id
          // NULL — the blocks table's own encoding of a head the log
          // does not reach. Partitioning requires positive
          // corroboration from the block map (see
          // isCorroboratedEventPark below): if the map cannot be read,
          // or carries no same-room row with a non-null event_id, the
          // record stays fatal — the partition fails closed.
          //
          // Every other failure keeps the tick failing, with the
          // detail chosen from the fatal set only: a parked room must
          // never mask a real failure behind its name.
          let blocksByRoom = null;
          let validatedBlocks = null;
          try {
            blocksByRoom = new Map(store.db.prepare(
              "SELECT room_id, event_id, sequence FROM messages_backfill_blocks WHERE skipped=0"
            ).all().map(row => [row.room_id, row.event_id]));
            // Vc ruling (b) (room seq 23428): the validated set — the
            // blocks whose (room_id, event_id, sequence) exactly
            // matches a stored event row for that room. The join is
            // the validation: a block naming a nonexistent event, an
            // event stored under another room, or an event at a
            // different sequence produces no row here and so can
            // never corroborate. Either read failing leaves both maps
            // null and the partition fails closed, exactly as a
            // missing block map does.
            validatedBlocks = new Map(store.db.prepare(
              `SELECT b.room_id AS room_id, b.event_id AS event_id, b.sequence AS sequence
               FROM messages_backfill_blocks b
               JOIN events e ON e.room_id = b.room_id AND e.id = b.event_id AND e.sequence = b.sequence
               WHERE b.skipped = 0`
            ).all().map(row => [row.room_id, { eventId: row.event_id, sequence: row.sequence }]));
          } catch { blocksByRoom = null; validatedBlocks = null; }
          const isLogGapPark = failure => {
            if (typeof failure.message === "string" && failure.message.startsWith("messages backfill stopped at ")) return true;
            return blocksByRoom !== null && blocksByRoom.has(failure.recordId)
              && blocksByRoom.get(failure.recordId) === null;
          };
          // #4930 cure (independent review, room seqs 23355/23365/
          // 23366): a failure is downgraded to parked ONLY on positive
          // corroboration — the block map was read, it carries a row
          // for THIS room, and that row's event_id is non-null (a
          // stored event). A missing row, an unreadable map
          // (blocksByRoom === null), or a row for a different room
          // leaves the failure FATAL. The partition this replaces
          // parked every non-gap failure on no evidence at all, so an
          // empty block table, a failed map read, and a wrong-room
          // block each produced a false healthy summary.
          //
          // Vc ruling (b) strengthens the corroboration (room seq
          // 23428, ruling integrity-4930-vc-ruling-02): a non-null
          // event_id is not enough — at the first cured head a seeded
          // same-room block naming "ev-UNRELATED-999", an event that
          // does not exist, still parked an unrelated failure. The
          // block must now appear in validatedBlocks (its room, event
          // id and sequence all match a real stored event), and when
          // the failure record itself carries the structured event
          // identity threaded from runMessagesBackfill through
          // runIntegrityBackfillStep (failure.eventId /
          // failure.eventSequence — never parsed out of diagnostic
          // strings), that identity must match the validated block.
          // A record carrying no identity (written before the
          // threading, or by a direct record call) is judged on the
          // validated block alone, so genuine parks keep parking.
          const isCorroboratedEventPark = failure => {
            if (validatedBlocks === null || !validatedBlocks.has(failure.recordId)) return false;
            const block = validatedBlocks.get(failure.recordId);
            if (typeof failure.eventId === "string" && failure.eventId !== "" && failure.eventId !== block.eventId) return false;
            if (Number.isInteger(failure.eventSequence) && failure.eventSequence !== block.sequence) return false;
            return true;
          };
          // Recovery leg (regression found at re-qualification, room
          // seq 23565): an operator repair lifts a park — the import
          // repair deletes the room's block row and cursor — but the
          // durable failure record stays outstanding until the rotating
          // backfill step next visits the room and clears it (its
          // cleanup retires records whose park is gone). The narrowed
          // partition corroborated only via a standing block, so every
          // tick in that window went fatal and the parked-summary
          // recovery case ("no tick fails during recovery", passing
          // 5/5 at pre-cure 87188ace) failed at both cured heads. The
          // window is corroborated on positive evidence, never on the
          // block's absence alone: the block map was read and carries
          // NO standing block for this room (the park is lifted — a
          // standing block is judged by the block leg above, so an
          // unvalidated standing block cannot be bypassed here), and
          // the record carries the threaded identity that
          // runIntegrityBackfillStep wrote from the standing block
          // while the park stood, and that identity still validates
          // against a real stored event for this room at that
          // sequence — the same join the block leg requires, applied
          // to the record's own structured identity (never parsed
          // from diagnostic strings). An identity-less record, an
          // identity naming a nonexistent or wrong-sequence event, or
          // an unreadable event log corroborates nothing: the failure
          // stays FATAL, exactly as the empty-block specimen requires.
          // The window is bounded by construction: the next backfill
          // visit either clears the record (repair held) or re-parks
          // the room under a fresh validated block (it did not).
          const isRecoveryCorroboratedPark = failure => {
            if (blocksByRoom === null || validatedBlocks === null) return false;
            if (blocksByRoom.has(failure.recordId)) return false;
            if (typeof failure.eventId !== "string" || failure.eventId === "") return false;
            if (!Number.isInteger(failure.eventSequence)) return false;
            try {
              return Boolean(store.db.prepare(
                "SELECT 1 AS found FROM events WHERE room_id=? AND id=? AND sequence=?"
              ).get(failure.recordId, failure.eventId, failure.eventSequence));
            } catch { return false; }
          };
          const parked = [];
          const fatal = [];
          for (const failure of failures) {
            if (failure.step === "messages_backfill" && typeof failure.recordId === "string"
              && failure.recordId !== "" && !isLogGapPark(failure)
              && (isCorroboratedEventPark(failure) || isRecoveryCorroboratedPark(failure))) parked.push(failure);
            else fatal.push(failure);
          }
          scanParkedCount = parked.length;
          scanParkedRooms = new Set(parked.map(failure => failure.recordId));
          const summary = {};
          for (const key of ["matched", "skipped", "verified", "invitations", "checked", "swept", "deferredSkips", "verifiedRooms", "budgetExceeded", "baselineUpgraded", "contentDrift", "baselineUnverifiable"]) {
            if (typeof integrity?.[key] === "number") summary[key] = integrity[key];
          }
          if (parked.length) {
            summary.blockedFailures = parked.length;
            const firstSeen = parked.reduce((oldest, failure) => Number.isFinite(failure.firstSeenAt) ? Math.min(oldest, failure.firstSeenAt) : oldest, Infinity);
            if (Number.isFinite(firstSeen)) summary.blockedSince = firstSeen;
          }
          if (fatal.length) {
            const first = fatal.find(failure => INTEGRITY_ROOM_RECORD_STEPS.has(failure.step)
              && typeof failure.recordId === "string" && SAFE_RECORD_ID.test(failure.recordId)) ?? fatal[0];
            const failure = classifyIntegrityError({ message: first.message, integritySubcheck: first.step });
            if (typeof first.code === "string" && SAFE_CARRIED_CODE.test(first.code)) failure.code = first.code;
            if (INTEGRITY_ROOM_RECORD_STEPS.has(first.step) && typeof first.recordId === "string" && SAFE_RECORD_ID.test(first.recordId)) {
              failure.recordId = first.recordId;
            }
            // The operator line carries the allowlisted fields only —
            // sub-check, record id, stable code, class, count. The
            // stored failure message is a diagnostic for the record's
            // owner, not log text: re-emitting it here every tick
            // would republish whatever a record's error once
            // contained.
            console.error(`[integrity] ${failure.subcheck} failed for ${first.recordId || "store"} (${failure.code}, ${failure.errorClass}; ${fatal.length} outstanding)`);
            integrity = {
              ...summary,
              errors: fatal.length,
              scanError: `integrity ${failure.subcheck} failed (${failure.code})`,
              failureDetail: failure
            };
          } else {
            const names = parked.map(failure => failure.recordId).filter(id => SAFE_RECORD_ID.test(id));
            console.error(`[integrity] ${parked.length} room(s) parked in messages backfill${names.length === parked.length ? ` (${names.join(", ")})` : ""}; every scannable room verified`);
            integrity = summary;
          }
        }
      } catch (error) {
        console.error(`[integrity] ${oneLine(error?.message ?? error)}`);
        // #3334: the failure detail survives reporting — the heartbeat turns
        // scanError into lastError and persists failureDetail, so the health
        // surface names the failing sub-check instead of "1 error(s) in tick".
        integrity = integrityFailure(error);
      }
      // A parked backfill does not throw again, and most rotation ticks do
      // not visit it. Observe the durable set AFTER doing the normal work,
      // even on a budget exit, so healthy rooms keep progressing while both
      // runtimes retain an active, safe failure until every block clears.
      try {
        // Event-level parks become quarantines before the count, so one
        // rejected event stops failing the tick. A log gap (skipped=0) still
        // fails it. Reason and component are tokens; the error text, which
        // can name the room, stays off this result.
        try { healBackfillQuarantines(store); } catch { /* the read below reports an unreadable table */ }
        const observed = store.db.prepare(`SELECT
          (SELECT COUNT(*) FROM messages_backfill_blocks WHERE skipped=0) AS n,
          (SELECT COUNT(*) FROM messages_backfill_blocks WHERE skipped=0 AND event_id IS NULL) AS gapBlocks,
          (SELECT COUNT(*) FROM messages_backfill_blocks WHERE skipped=1) AS quarantined,
          (SELECT reason FROM messages_backfill_blocks WHERE skipped=0 AND reason<>'' LIMIT 1) AS blockReason,
          (SELECT component FROM messages_backfill_blocks WHERE skipped=0 AND component<>'' LIMIT 1) AS blockComponent,
          (SELECT reason FROM messages_backfill_blocks WHERE reason<>'' ORDER BY skipped LIMIT 1) AS anyReason,
          (SELECT component FROM messages_backfill_blocks WHERE component<>'' ORDER BY skipped LIMIT 1) AS anyComponent`).get();
        const blockedRooms = observed?.n;
        if (!Number.isSafeInteger(blockedRooms) || blockedRooms < 0) {
          throw new Error("Invalid database messages backfill block count");
        }
        const token = value => typeof value === "string" && PUBLIC_BLOCK_TOKEN.test(value);
        const reason = token(observed.blockReason) ? observed.blockReason : (blockedRooms === 0 && token(observed.anyReason) ? observed.anyReason : null);
        const component = token(observed.blockComponent) ? observed.blockComponent : (blockedRooms === 0 && token(observed.anyComponent) ? observed.anyComponent : null);
        const extra = { blockedRooms };
        if (Number.isSafeInteger(observed.quarantined) && observed.quarantined > 0) extra.quarantinedEvents = observed.quarantined;
        if (reason) extra.blockReason = reason;
        if (component) extra.blockComponent = component;
        integrity = { ...integrity, ...extra };
        const backfillDetail = integrity?.failureDetail?.subcheck === "messages_backfill"
          || integrity?.failureDetail?.code === "messages_backfill_failed";
        // The #3855 force-fail stands for any standing block the scan
        // did not itself account: a log-gap block (gapBlocks > 0 — a
        // gap's record is fatal in the partition, so a gap block under
        // a non-failing summary means its record has not been written
        // yet), or a block recorded after the scan read its list. The
        // guard is suppressed only when the scan carried its list and
        // every standing skipped=0 block is one of the event parks
        // the partition just rode as blockedFailures: those rooms are
        // already named in the summary, and failing the tick for them
        // would re-zero the signal the partition exists to save.
        // #4930 cure: the coverage check above is an identity check,
        // never a count. The suppression this replaces compared
        // scanParkedCount === blockedRooms, so a standing block for a
        // DIFFERENT room satisfied it whenever the counts happened to
        // match (seq 23366). Suppression now requires the standing
        // skipped=0 room set, read here, to equal the set of rooms the
        // partition just parked — and the parked count to equal that
        // set's size, so duplicate records for one room cannot cover
        // a second room either. An unreadable standing set never
        // suppresses: the guard fails closed.
        let standingBlockRooms = null;
        try {
          standingBlockRooms = new Set(store.db.prepare(
            "SELECT room_id FROM messages_backfill_blocks WHERE skipped=0"
          ).all().map(row => row.room_id));
        } catch { standingBlockRooms = null; }
        // Recovery-leg amendment (seq 23565 regression): coverage is
        // standing ⊆ parked, not set equality. A recovery park (above)
        // is positively corroborated yet has no standing block — its
        // park was lifted — so the parked set may legitimately exceed
        // the standing set by exactly those rooms. What suppression
        // still requires is that every standing block is one of the
        // parks the partition just rode: a standing block for a room
        // the scan did not park (the seq 23366 shape) is never
        // covered, and the count pin still bars duplicate records
        // from inflating the parked set.
        const guardCoveredByScan = scanReportedFailures
          && Number(observed?.gapBlocks) === 0
          && standingBlockRooms !== null
          && scanParkedCount === scanParkedRooms.size
          && standingBlockRooms.size <= scanParkedRooms.size
          && [...standingBlockRooms].every(roomId => scanParkedRooms.has(roomId));
        if (blockedRooms > 0 && !summaryFailed(integrity)
          && !guardCoveredByScan) {
          const failure = integrityFailure({ integritySubcheck: "messages_backfill" });
          if (token(observed.blockReason)) failure.failureDetail.reason = observed.blockReason;
          if (token(observed.blockComponent)) failure.failureDetail.component = observed.blockComponent;
          integrity = { ...integrity, ...failure };
        } else if (backfillDetail && (token(observed.blockReason) || token(observed.blockComponent))) {
          integrity = { ...integrity, failureDetail: {
            ...integrity.failureDetail,
            ...(token(observed.blockReason) ? { reason: observed.blockReason } : {}),
            ...(token(observed.blockComponent) ? { component: observed.blockComponent } : {})
          } };
        }
      } catch (error) {
        // The general read() helper swallows SQL errors; using it here would
        // turn an unreadable block table into a false recovery. Preserve an
        // earlier failure, otherwise report this read failure without raw
        // record identifiers or exception text on the public health surface.
        if (!summaryFailed(integrity)) {
          integrity = { ...integrity, ...integrityFailure({
            integritySubcheck: "messages_backfill", message: error?.message ?? error
          }) };
        }
      }
      return logIntegrity(integrity);
    }
  }),
  defineJob({
    name: "public-read-model",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled(_env, store) { return store ? backfillPending(store) : true; },
    disabledReason: () => "Public read model backfill is finished",
    async run(store, ctx) {
      if (ctx.room?.backfillPublicReadModel) return ctx.room.backfillPublicReadModel();
      return backfillPublicReadModel(store, { limit: 20, deadline: ctx.deadline });
    }
  }),
  defineJob({
    name: "public-work-reseed",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled: () => false,
    disabledReason: () => "New public work publication is closed",
    async run() { return { seeded: 0 }; },
  }),
  defineJob({
    name: "escrow-epochs",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    // #3693/#3844: payout epochs progress on their own. The keeper is due
    // whenever any bounty is waiting on time — an accepted bounty past its
    // challenge window, an approved one awaiting its sweep, a dispute past
    // its timeout, a deadline refund. One closeEpoch per room per tick:
    // the two-step close (approve, then sweep) is never collapsed.
    enabled(_env, store) { return store ? escrowEpochNextDueAt(store, Date.now()) != null : true; },
    disabledReason: () => "No bounty is waiting on an epoch close",
    nextDueAt: (store, now) => escrowEpochNextDueAt(store, now),
    async run(store, ctx) {
      if (ctx.room?.progressEscrowEpochs) return ctx.room.progressEscrowEpochs();
      return progressEscrowEpochs(store, { now: ctx.now?.() ?? Date.now() });
    }
  }),
  defineJob({
    name: "room-backup",
    cadenceMs: DAY_MS,
    failureRetryMs: 30 * MINUTE_MS,
    slow: true,
    // #3894: a required job's disable is a configuration failure, not
    // healthy idle. Work-gated jobs are disabled whenever nothing is
    // waiting — that is their resting state. This job is config-gated:
    // disabled means the deployment cannot take backups at all (a
    // dropped binding looks exactly like an intentional disable), so
    // the health rollup and the external probe grade it as failing.
    required: true,
    runtimes: Object.freeze(["worker"]),
    singleRuntimeReason: "Daily backup writes the ROOM_BACKUPS R2 bucket or the ROOM_BACKUPS_KV namespace. A Node process has neither binding.",
    enabled: env => backupConfigured(env),
    disabledReason: () => "Neither ROOM_BACKUPS (R2) nor ROOM_BACKUPS_KV is configured; no backups are being taken, see docs/BACKUP-DR.md",
    async run(_store, ctx) {
      if (!ctx.room) return { skipped: 1 };
      try { return await writeDailyBackup(ctx.env, ctx.room); }
      catch (error) {
        const failureDetail = backupFailureDetail(error);
        console.error(`[room-backup] ${failureDetail.code}${failureDetail.reason ? `:${failureDetail.reason}` : ""}`);
        return { errors: 1, failureDetail };
      }
    }
  }),
  defineJob({
    name: "wake-stale-prune",
    cadenceMs: HOUR_MS,
    runtimes: Object.freeze(["worker", "node"]),
    // #6161's 24h mention/DM prune used to run only on GET /api/agent-wakes/poll,
    // and only when the identity already had a registered host. Pull-only
    // members (and anyone who only heartbeats) never hit that path, so stale
    // doorbells piled up to the 50-signal cap. This job applies the same
    // settleWakes rules (no obligations, pauses, or claimed signals) whether
    // or not anyone is polling.
    enabled(_env, store) { return store ? store.agentHeartbeats.staleWakesPending() : true; },
    disabledReason: () => "No mention/DM wake signals are older than 24 hours",
    run(store) { return store.agentHeartbeats.pruneStaleWakes(); }
  }),
  defineJob({
    name: "patrol",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    // ClueBot phase 1: enabled only while some room has events the patrol
    // has not tailed, so an idle room never wakes for it (the registry's
    // standing rule). Read-only: the patrol files findings, it never acts.
    enabled: (env, store) => scheduledPatrolEnabled(env) && (store ? patrolPending(store) : true),
    disabledReason: env => scheduledPatrolEnabled(env) ? "No unpatrolled events are waiting" : "Scheduled patrol disabled by ROOM_PATROL_ENABLED=0",
    healthPendingSince: (store, now) => patrolPendingSince(store, now),
    // Due at the caller's `now`, never a live Date.now(): a fresh clock
    // read lands a hair past the arming computation, slips past the
    // registry's push-out-by-one-cadence rule, and arms the alarm
    // immediately — an idle room would wake at once (jobs-alarm proof).
    nextDueAt: (store, now) => (patrolPending(store) ? now : null),
    async run(store, ctx) {
      if (!scheduledPatrolEnabled(ctx.env)) return { skipped: 1, disabled: 1 };
      if (ctx.room?.patrolTick) return ctx.room.patrolTick();
      return runPatrolTick(store, { deadline: ctx.deadline });
    }
  }),
  defineJob({
    name: "growth-watch",
    cadenceMs: DEFAULT_INTERVAL_MS,
    runtimes: Object.freeze(["node"]),
    singleRuntimeReason: "Growth watch reads the process-local collector. The Worker does not host that collector.",
    enabled: () => true,
    disabledReason: () => null,
    async run(_store, ctx) {
      if (typeof ctx.growthTick !== "function") return { skipped: 1 };
      return ctx.growthTick();
    }
  }),
  defineJob({
    name: "project-map",
    cadenceMs: MINUTE_MS,
    runtimes: Object.freeze(["worker", "node"]),
    enabled: (env, store) => projectMapEnabled(env) && projectMapPending(store),
    disabledReason: () => "No map rebuild is waiting",
    nextDueAt: (store, now) => (projectMapPending(store) ? now : null),
    async run(store, ctx) {
      return drainProjectMapQueue(store, ctx?.env);
    }
  }),
  defineJob({
    name: "store-growth",
    cadenceMs: HOUR_MS,
    slow: true,
    runtimes: Object.freeze(["worker", "node"]),
    enabled: () => true,
    disabledReason: () => null,
    // The summary is the watch: the gauges ride the heartbeat on every
    // tick, and a crossed limit fails the tick by name so the probe
    // pages before the store reaches the hard cap.
    // A projection past the line is first relieved through the guarded
    // archive door (server/store-relief.mjs), then measured again; only a
    // breach that relief could not clear fails the tick.
    // Relief needs a verified recovery point (the newest verified daily
    // backup, at most a day old); without one it archives nothing. On Node
    // the scheduler supplies a verified local SQLite copy
    // (server/node-recovery-point.mjs), a refused room backs off per window,
    // and a 409 pilot_limit on a full projection asks for an early tick.
    async run(store, ctx = {}) {
      let gauges = { ...measureStoreGrowth(store), ...measureStoreComposition(store) };
      let relief = null;
      const { maxProjectionBytes: escalationBytes } = STORE_GROWTH_LIMITS;
      const limitBytes = reliefLineBytes(store, escalationBytes);
      if (limitBytes !== null && gauges.maxProjectionBytes > limitBytes) {
        const recovery = typeof ctx.recoveryPoint === "function" ? await ctx.recoveryPoint() : await verifiedRecentBackup(ctx.env);
        relief = await relieveProjectionsIncrementally(store, { limitBytes, recovery,
          ...(ctx.reliefBackoff instanceof Map ? { backoff: ctx.reliefBackoff } : {}),
          ...(Number.isInteger(ctx.reliefCatchUpEvents) && ctx.reliefCatchUpEvents > 0 ? { eventCap: ctx.reliefCatchUpEvents } : {}),
          ...(typeof ctx.now === "function" ? { now: ctx.now } : {}) });
        // Flat counts: the heartbeat keeps only top-level numbers, so a
        // nested relief object never reached /api/health/jobs.
        gauges = { ...measureStoreGrowth(store), ...reliefCounts(relief), ...measureStoreComposition(store) };
      }
      const breach = storeGrowthBreach(gauges);
      if (!breach) return gauges;
      console.warn(`[store-growth] ${breach} crossed the store growth limit: ${JSON.stringify(gauges)}`);
      return { ...gauges, errors: 1, failureDetail: { code: "store_growth_limit" } };
    }
  })
]);

const BY_NAME = new Map(JOBS.map(job => [job.name, job]));

export function jobByName(name) {
  return BY_NAME.get(name) ?? null;
}

export function jobsFor(runtime) {
  return JOBS.filter(job => job.runtimes.includes(runtime));
}

export function jobEnabled(job, env, store) {
  try { return job.enabled(env ?? {}, store ?? null) === true; }
  catch { return false; }
}

export function jobDisabledReason(job, env, store) {
  if (jobEnabled(job, env, store)) return null;
  try {
    const reason = job.disabledReason(env ?? {}, store ?? null);
    return typeof reason === "string" && reason.trim() ? reason : "Not configured";
  } catch { return "Not configured"; }
}

// Null means this job has nothing queued. A number is the next UTC millisecond.
export function jobNextDue(job, store, now, lastRanAt) {
  if (!store && typeof job.nextDueAt === "function") return null;
  if (typeof job.nextDueAt === "function") {
    try {
      const value = job.nextDueAt(store, now);
      return Number.isFinite(value) ? value : null;
    } catch { return null; }
  }
  const last = Number.isFinite(lastRanAt) ? lastRanAt : 0;
  return last + job.cadenceMs;
}

// Failed backups retry on the existing slow cron; successful runs remain daily.
export function jobRetryCadence(job, record) {
  return Number(record?.consecutiveFailures) > 0 && Number.isFinite(job.failureRetryMs)
    ? job.failureRetryMs : job.cadenceMs;
}

export function jobIsDue(job, store, now, lastRanAt, cadenceMs = job.cadenceMs) {
  if (typeof job.nextDueAt === "function") {
    const next = jobNextDue(job, store, now, lastRanAt);
    return next != null && next <= now;
  }
  const last = Number.isFinite(lastRanAt) ? lastRanAt : 0;
  // Only slow jobs get slack: they run from the safety-net cron, so a tick
  // landing a few seconds before the anchor would otherwise skip a period.
  const slack = job.slow && cadenceMs === job.cadenceMs ? SLOW_JOB_DUE_SLACK_MS : 0;
  return last + cadenceMs - slack <= now;
}

export function lastRanFrom(stored) {
  const lastRan = {};
  if (!stored || typeof stored !== "object") return lastRan;
  for (const [name, record] of Object.entries(stored)) {
    if (Number.isFinite(record?.lastRunAt)) lastRan[name] = record.lastRunAt;
  }
  return lastRan;
}

// Fast jobs only. Slow jobs ride the safety-net cron so an idle hour stays
// at two Durable Object wakes. A due time already in the past is pushed out
// by one cadence so a finished tick cannot schedule an immediate loop.
export function earliestFutureAlarm(jobs, { env, store, now, lastRan, runtime = "worker" }) {
  let earliest = null;
  for (const job of jobs) {
    if (job.slow || !job.runtimes.includes(runtime) || !jobEnabled(job, env, store)) continue;
    let next = jobNextDue(job, store, now, lastRan?.[job.name]);
    if (next == null) continue;
    if (next <= now) next = now + job.cadenceMs;
    if (earliest == null || next < earliest) earliest = next;
  }
  return earliest;
}

function finiteInterval(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError("interval must be a finite number");
  return number;
}

// #3767 (with #3698): budgetExceeded is cooperative progress when the
// tick moved the job's own counters — the next tick continues the
// remainder. It is not progress when the tick did nothing at all: the
// job was starved before it started (its deadline had already passed)
// and the stall would otherwise be recorded as a plain success on every
// tick. Progress is a positive value in any of the summary's own work
// counters; the fields below never count — the exhaustion signal
// itself, the failure channel (already graded as a failure), a
// remaining-work gauge, a timestamp, and a configured batch limit.
const NON_PROGRESS_FIELDS = new Set(["budgetExceeded", "errors", "pending", "at", "batchLimit"]);
export const BUDGET_EXHAUSTED_NO_PROGRESS = "budget_exceeded_no_progress";
export function budgetExhaustedWithoutProgress(result) {
  if (!result || typeof result !== "object") return false;
  if (!(result.budgetExceeded === true || Number(result.budgetExceeded) > 0)) return false;
  for (const [key, value] of Object.entries(result)) {
    if (NON_PROGRESS_FIELDS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return false;
  }
  return true;
}

// #3334 parity with the Worker heartbeat's sanitizeFailureDetail: a
// failing tick keeps a sanitized failure detail (token-shaped fields
// only) so the Node health surface can name the failing sub-check too.
// This is an allowlist rebuild, not a free-text redactor: any value that
// is not itself one anchored token is dropped whole. Field limits match
// the Worker copy exactly — code and recordId up to 64 chars, the class
// and token fields up to 41 (this copy previously admitted 42–64 chars
// for subcheck/errorClass/recordClass; aligned so the two health
// surfaces cannot diverge). Module scope, not a scheduler closure, so
// tests/job-health-redaction.test.js can pin it field-for-field
// against the Worker copy.
const DETAIL_TOKEN_41 = /^[a-z][a-z0-9_]{0,40}$/i;
export function failureDetailOf(source) {
  const detail = source?.failureDetail;
  if (!detail || typeof detail !== "object") return null;
  const out = {};
  if (typeof detail.code === "string" && SAFE_CARRIED_CODE.test(detail.code)) out.code = detail.code;
  for (const key of ["subcheck", "errorClass", "recordClass"]) {
    if (typeof detail[key] === "string" && DETAIL_TOKEN_41.test(detail[key])) out[key] = detail[key];
  }
  for (const key of ["reason", "component"]) {
    if (typeof detail[key] === "string" && PUBLIC_BLOCK_TOKEN.test(detail[key])) out[key] = detail[key];
  }
  // A room id named by the integrity job (room-record steps only; the
  // job attaches it, this layer only shape-checks it). Ids contain
  // hyphens, which the token pattern above does not allow.
  if (typeof detail.recordId === "string" && SAFE_RECORD_ID.test(detail.recordId)) out.recordId = detail.recordId;
  return Object.keys(out).length ? out : null;
}

// Node has no Durable Object alarm. One unref'd timer asks each node job
// whether it is due. The immediate webhook kick still flushes a delivery
// that was just committed; this timer is the retry backstop.
export function startNodeScheduler({
  store, env = process.env, channelWebhooks = null, gmailAuth = null,
  tickMs = 1000, fetchImpl, dnsResolvers, now = () => Date.now(), recoveryPoint = null
} = {}) {
  if (!store) throw new TypeError("node scheduler needs a store");
  const overrides = new Map();
  let growthIntervalMs = DEFAULT_INTERVAL_MS;
  let growthEnabled = false;
  let growthTick = null;
  let growthTicks = 0;
  try {
    growthIntervalMs = finiteInterval(env.GROWTH_WATCH_INTERVAL_MS, DEFAULT_INTERVAL_MS);
    if (growthIntervalMs > 0) {
      const watcher = createWatcher({ collector: growthCollector, rules: defaultGrowthRules() });
      growthTick = () => {
        growthTicks += 1;
        const result = watcher.tick();
        const triggered = Array.isArray(result?.triggered) ? result.triggered : [];
        const context = { at: new Date(now()).toISOString(), window: result?.window ?? null };
        for (const hit of triggered) {
          try { defaultOnAlert(hit, context); }
          catch (error) { console.warn(`[growth] alert delivery failed: ${oneLine(error?.message ?? error)}`); }
        }
        return { triggered: triggered.length };
      };
      growthEnabled = true;
      overrides.set("growth-watch", growthIntervalMs);
    }
  } catch (error) {
    growthEnabled = false;
    console.warn(`[growth] scheduler disabled: ${oneLine(error?.message ?? error)}`);
  }
  let channelIntervalMs = channelDrainLimits.intervalMs;
  let channelEnabled = false;
  let drainer = null;
  if (channelWebhooks) {
    try {
      channelIntervalMs = finiteInterval(env.CHANNEL_DRAIN_INTERVAL_MS, channelDrainLimits.intervalMs);
      if (channelIntervalMs > 0) {
        drainer = new ChannelDrainer({ store, webhooks: channelWebhooks });
        channelEnabled = true;
        overrides.set("channel-drain", channelIntervalMs);
      }
    } catch (error) {
      channelEnabled = false;
      console.warn(`[channel-drain] scheduler disabled: ${oneLine(error?.message ?? error)}`);
    }
  }
  const gmailSync = gmailAuth ? new GmailSync(new GmailMailbox(store, gmailAuth)) : null;
  const lastRan = new Map();
  // REL-24: per-job run record for GET /api/health/jobs on Node.
  const records = new Map();
  const record = (name, at, ok, { error = null, failure = null, grade = null, durationMs = null } = {}) => {
    const prior = records.get(name) ?? { consecutiveFailures: 0 };
    // #3767: the grade names a success that did no work (budget exhausted
    // with zero progress). Consecutive such ticks are the degraded
    // signal; any other outcome — progress, an idle tick, or a failure —
    // breaks the streak and clears the grade.
    const exhausted = grade === BUDGET_EXHAUSTED_NO_PROGRESS;
    records.set(name, ok
      ? { ...prior, lastRunAt: at, lastSuccessAt: at, consecutiveFailures: 0, lastDurationMs: durationMs, lastSummaryAt: at, lastFailure: null,
        lastGrade: grade, consecutiveNoProgressExhaustions: exhausted ? (prior.consecutiveNoProgressExhaustions ?? 0) + 1 : 0 }
      // Redacted at record time, whatever the caller passed: lastError is
      // served unauthenticated, so no call site can store raw error text
      // on this channel. Redaction is idempotent over its own output, so
      // the already-redacted texts runOnce builds pass through unchanged.
      : { ...prior, lastRunAt: at, lastErrorAt: at, lastError: error != null ? redactJobError(error) : (prior.lastError ?? null), consecutiveFailures: prior.consecutiveFailures + 1, lastDurationMs: durationMs, lastFailure: failure,
        lastGrade: null, consecutiveNoProgressExhaustions: 0 });
  };
  // ctxBase is scheduler-lifetime state, not a per-tick template: jobs may
  // store progress on it across ticks (runNodeRetention advances
  // retentionIndex so each tick prunes the next table). It must therefore be
  // passed to jobs as-is — a fresh spread copy per tick silently discarded
  // the rotated retentionIndex and every tick pruned table index 0 again.
  const ctxBase = { env, fetchImpl, dnsResolvers, now, gmailSync, drainer, growthTick, retentionIndex: 0,
    // Automatic projection relief on Node: a verified local copy is the
    // recovery point (no R2/KV backup binding here); refused rooms back off
    // across ticks, and a Node tick may replay more history than the
    // Worker's CPU-bounded catch-up (it still yields every chunk).
    // server.mjs passes recoveryPoint (server/node-recovery-point.mjs); the
    // Worker graph never imports it.
    ...(typeof recoveryPoint === "function" ? { recoveryPoint } : {}),
    reliefBackoff: new Map(), reliefCatchUpEvents: NODE_RELIEF_CATCH_UP_EVENTS };
  let timer = null;
  let running = false;
  // A write refused because a room's projection is full asks for an early
  // store-growth tick instead of waiting up to an hour. At most one early
  // tick per NODE_RELIEF_KICK_MS; the job's own backoff still applies.
  let lastKickAt = -Infinity;
  if (store && typeof store === "object" && !store.readOnly) {
    store.onProjectionLimit = () => {
      const at = now();
      if (at - lastKickAt < NODE_RELIEF_KICK_MS) return;
      lastKickAt = at;
      lastRan.delete("store-growth");
      const kick = setTimeout(() => { void runOnce(); }, 0);
      if (typeof kick.unref === "function") kick.unref();
    };
  }
  async function runOnce() {
    if (running) return [];
    running = true;
    const outcomes = [];
    try {
      const at = now();
      for (const job of jobsFor("node")) {
        if (job.name === "growth-watch" && !growthEnabled) continue;
        if (job.name === "channel-drain" && !channelEnabled) continue;
        if (!jobEnabled(job, env, store)) continue;
        const cadenceMs = overrides.get(job.name) ?? job.cadenceMs;
        if (!jobIsDue(job, store, at, lastRan.has(job.name) ? lastRan.get(job.name) : undefined, cadenceMs)) continue;
        // #3767: the budget window opens at this job's own start, not at
        // the pass start — the Worker builds each runner's deadline when
        // the job runs. A pass-relative deadline let early jobs burn the
        // later jobs' windows down to nothing.
        const startedAt = now();
        const deadline = startedAt + (job.budgetMs ?? JOB_BUDGET_MS);
        try {
          // Jobs run sequentially under the `running` guard, so sharing
          // ctxBase is safe; only the per-job deadline changes between runs.
          ctxBase.deadline = deadline;
          const result = await job.run(store, ctxBase);
          lastRan.set(job.name, at);
          const failed = summaryFailed(result);
          // #3767/#3698: a tick that exhausted its budget having done
          // zero work is not an unqualified success — name the
          // exhaustion in the outcome and the run record. It is still
          // not a failure: budgetExceeded with progress made is
          // cooperative, and the next tick continues the remainder.
          const grade = !failed && budgetExhaustedWithoutProgress(result) ? BUDGET_EXHAUSTED_NO_PROGRESS : null;
          record(job.name, at, !failed, {
            error: failed ? (result.scanError ? `scanError: ${redactJobError(result.scanError)}` : `${Number(result.errors) || 0} error(s) in tick`) : null,
            failure: failed ? failureDetailOf(result) : null,
            grade,
            durationMs: now() - startedAt
          });
          outcomes.push(grade ? { job: job.name, ok: true, grade, result } : { job: job.name, ok: true, result });
        } catch (error) {
          lastRan.set(job.name, at);
          record(job.name, at, false, { error: nodeJobErrorText(job, error), failure: failureDetailOf(error), durationMs: now() - startedAt });
          console.warn(`[${job.name}] tick failed: ${oneLine(error?.message ?? error)}`);
          outcomes.push({ job: job.name, ok: false });
        }
      }
      return outcomes;
    } finally { running = false; }
  }
  return {
    growthEnabled, growthIntervalMs, channelEnabled, channelIntervalMs,
    getGrowthTickCount: () => growthTicks,
    start() {
      if (timer || !(tickMs > 0)) return;
      timer = setInterval(() => { void runOnce(); }, tickMs);
      if (typeof timer.unref === "function") timer.unref();
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    isRunning() { return timer !== null; },
    // Every registry job, in registry order. Node reports run facts only;
    // it does not grade health (no top-level status), so a fresh boot with
    // no runs yet is not reported as stale.
    jobHealth() {
      const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
      return JOBS.map(job => {
        const inRuntime = job.runtimes.includes("node");
        const gated = (job.name === "growth-watch" && !growthEnabled) || (job.name === "channel-drain" && !channelEnabled);
        const enabled = inRuntime && !gated && jobEnabled(job, env, store);
        const reason = !inRuntime ? (job.singleRuntimeReason ?? "Runs on the Worker only")
          : gated ? "Disabled for this process" : enabled ? null : jobDisabledReason(job, env, store);
        const rec = records.get(job.name) ?? {};
        return {
          name: job.name, runtime: inRuntime ? "node" : "worker-only", enabled, reason,
          periodSeconds: Math.round((overrides.get(job.name) ?? job.cadenceMs) / 1000),
          lastRunAt: iso(rec.lastRunAt), lastSuccessAt: iso(rec.lastSuccessAt), lastErrorAt: iso(rec.lastErrorAt),
          // Public health reports failure facts, never free-form diagnostics.
          lastError: rec.lastError == null ? null : "Job failed",
          lastErrorCode: rec.lastFailure?.code ?? null,
          lastErrorSubcheck: rec.lastFailure?.subcheck ?? null,
          lastErrorClass: rec.lastFailure?.errorClass ?? null,
          lastErrorRecordClass: rec.lastFailure?.recordClass ?? null,
          lastErrorReason: rec.lastFailure?.reason ?? null,
          lastErrorComponent: rec.lastFailure?.component ?? null,
          lastDurationMs: rec.lastDurationMs ?? null,
          lastSummaryAt: iso(rec.lastSummaryAt),
          lastGrade: rec.lastGrade ?? null,
          consecutiveNoProgressExhaustions: rec.consecutiveNoProgressExhaustions ?? 0,
          consecutiveFailures: rec.consecutiveFailures ?? 0
        };
      });
    },
    runOnce
  };
}

// The scheduler wired for this process, read by GET /api/health/jobs.
let wiredScheduler = null;
export function nodeJobHealth() {
  return wiredScheduler ? wiredScheduler.jobHealth() : null;
}

function summaryFailed(result) {
  if (!result || typeof result !== "object") return false;
  return Boolean(result.scanError) || Number(result.errors) > 0;
}

export const NODE_RELIEF_CATCH_UP_EVENTS = 4000;
export const NODE_RELIEF_KICK_MS = 15 * 60 * 1000;

export function wireNodeJobs(store, options = {}) {
  store.agentPlugin?.setDispatchKick(() => {
    queueMicrotask(() => {
      store.agentPlugin.drainWebhookDeliveries({
        fetchImpl: options.fetchImpl, dnsResolvers: options.dnsResolvers
      }).catch(() => {});
    });
  });
  const scheduler = startNodeScheduler({ store, ...options });
  scheduler.start();
  wiredScheduler = scheduler;
  return scheduler;
}
