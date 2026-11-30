// Durable work-claim registry.
//
// Production RoomStore owns this registry; HTTP and next-actions share it.
// Claims, leases and review attestations survive Worker eviction and deployment.
// The Map registry remains a fixture for isolated state-machine tests.
//
// Items are stored whole as JSON. The work-claims state machine validates
// every item it reads (workOf), so a row is never trusted without passing
// through it first.

import { roomWorkClaimConfig, MAX_CLAIM_HISTORY } from "./work-claims.mjs";
import { encodeRow, decodeRow } from "./persisted-row.mjs";

// Replay-safe row kind for claim items (RC-2026-09-27-2730). The fields mirror
// the workOf() output shape in work-claims.mjs; unknown fields are dropped on
// read and missing fields take these defaults, so rows written by older code
// (plain JSON, no envelope) still load.
export const WORK_CLAIM_ROW_KIND = "work-claim";
export const WORK_CLAIM_FIELDS = ["id", "title", "state", "owner", "history", "claimedAt",
  "leaseStartAt", "leaseExpiresAt", "deliveryMode", "reviewPolicy", "reviewedBy",
  "attestations", "tags", "files", "fileBlocks", "blobs", "dependsOn", "parentClaimId", "evidenceRefs",
  "premiseFlag", "pullRequest", "pullRequests", "updatedAt",
  "repo", "branch", "chain", "supersededBy", "workItemId", "squadId",
  "kind", "revision", "ci", "reviews", "historyOmitted", "readingAcks", "deploy",
  "requestOutcomes", "acceptanceCriteria", "delivery", "verification", "deliveryGeneration", "claimRound", "delegate", "approvalHold", "planning"];
const WORK_CLAIM_DEFAULTS = { title: null, state: "unclaimed", owner: null, history: [],
  claimedAt: null, leaseStartAt: null, leaseExpiresAt: null, deliveryMode: null,
  reviewPolicy: null, reviewedBy: null, attestations: [], tags: [], files: [], fileBlocks: {}, blobs: [],
  dependsOn: [], parentClaimId: null, evidenceRefs: [], premiseFlag: null,
  pullRequest: null, pullRequests: [], updatedAt: null,
  repo: null, branch: null, chain: [], supersededBy: null, workItemId: null, squadId: null,
  kind: "work", revision: null, ci: null, reviews: [], readingAcks: {}, deploy: null, requestOutcomes: {},
  acceptanceCriteria: [], delivery: null, verification: null, deliveryGeneration: 0, claimRound: 0, delegate: null, approvalHold: null, planning: null };
const decodeItem = text => {
  const item = decodeRow(text, { kind: WORK_CLAIM_ROW_KIND, fields: WORK_CLAIM_FIELDS, defaults: WORK_CLAIM_DEFAULTS });
  if (item.title == null) item.title = item.id; // workOf: title ?? id
  // SEC-2 history cap: only claims that dropped history carry the counter.
  if (item.historyOmitted == null) delete item.historyOmitted;
  // plan-pr-autolink: deploy links are sparse; absent means never deployed.
  if (item.deploy == null) delete item.deploy;
  // Linear-parity delegate: sparse; absent means no delegate.
  if (item.delegate == null) delete item.delegate;
  if (item.approvalHold == null) delete item.approvalHold;
  // Board planning fields are sparse too (server/board-planning.mjs).
  if (item.planning == null) delete item.planning;
  // PRODUCT-200 A4: idempotency records are sparse; absent means none seen.
  if (item.requestOutcomes == null || Object.keys(item.requestOutcomes).length === 0) delete item.requestOutcomes;
  return item;
};

export const workClaimSchema = `
  CREATE TABLE IF NOT EXISTS work_claims (
    room_id TEXT NOT NULL,
    claim_id TEXT NOT NULL,
    item_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, claim_id)
  );
  CREATE TABLE IF NOT EXISTS work_claim_config (
    room_id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS work_claim_history (
    room_id TEXT NOT NULL,
    claim_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    stamp_json TEXT NOT NULL,
    PRIMARY KEY (room_id, claim_id, seq)
  );
`;

// Inbox discovery reads metadata, never claim histories or artifact bodies.
// Keep these expressions shared with the index: SQLite expression indexes
// require the query expression to match the indexed expression.
const inboxData = `(CASE WHEN json_type(item_json, '$.v') IN ('integer','real')
  THEN json_extract(item_json, '$.data') ELSE item_json END)`;
const inboxOwner = `json_extract(${inboxData}, '$.owner')`;
const inboxState = `json_extract(${inboxData}, '$.state')`;
const inboxReviewCandidate = `COALESCE(${inboxState}, 'unclaimed') NOT IN ('done','closed')
  AND json_array_length(json_extract(${inboxData}, '$.tags')) > 0`;
// Hot schedulers used to OR these two stored shapes in one statement. SQLite
// then scanned every historical claim, and every scanned row counts toward
// the Durable Object rows_read budget. Each predicate matches one partial
// index exactly; callers query the shapes separately.
export const DATA_ACTIVE_CLAIM = `json_extract(item_json, '$.data.state') IN ('claimed', 'in_progress', 'blocked')`;
export const LEGACY_ACTIVE_CLAIM = `json_type(item_json, '$.v') IS NULL AND json_extract(item_json, '$.state') IN ('claimed', 'in_progress', 'blocked')`;
export const DATA_OPEN_PULL = `${DATA_ACTIVE_CLAIM}
  AND typeof(json_extract(item_json, '$.data.pullRequest.url')) = 'text'
  AND json_extract(item_json, '$.data.pullRequest.outcome') IS NULL`;
export const LEGACY_OPEN_PULL = `${LEGACY_ACTIVE_CLAIM}
  AND typeof(json_extract(item_json, '$.pullRequest.url')) = 'text'
  AND json_extract(item_json, '$.pullRequest.outcome') IS NULL`;
export const DATA_PULL_DUE = `COALESCE(json_extract(item_json, '$.data.pullRequest.nextPollAt'), 0)`;
export const LEGACY_PULL_DUE = `COALESCE(json_extract(item_json, '$.pullRequest.nextPollAt'), 0)`;
export const DATA_UNLINKED_CLAIM = `${DATA_ACTIVE_CLAIM}
  AND typeof(json_extract(item_json, '$.data.repo')) = 'text'
  AND (json_extract(item_json, '$.data.pullRequests') IS NULL OR json_array_length(json_extract(item_json, '$.data.pullRequests')) = 0)
  AND json_extract(item_json, '$.data.pullRequest.url') IS NULL`;
export const LEGACY_UNLINKED_CLAIM = `${LEGACY_ACTIVE_CLAIM}
  AND typeof(json_extract(item_json, '$.repo')) = 'text'
  AND (json_extract(item_json, '$.pullRequests') IS NULL OR json_array_length(json_extract(item_json, '$.pullRequests')) = 0)
  AND json_extract(item_json, '$.pullRequest.url') IS NULL`;
export const DATA_OPEN_LAND = `COALESCE(json_extract(item_json, '$.data.kind'), 'work') IN ('land', 'deploy')
  AND COALESCE(json_extract(item_json, '$.data.state'), 'unclaimed') NOT IN ('done', 'closed')`;
export const LEGACY_OPEN_LAND = `json_type(item_json, '$.v') IS NULL
  AND COALESCE(json_extract(item_json, '$.kind'), 'work') IN ('land', 'deploy')
  AND COALESCE(json_extract(item_json, '$.state'), 'unclaimed') NOT IN ('done', 'closed')`;
export const DATA_DONE = `json_extract(item_json, '$.data.state') = 'done'`;
export const LEGACY_DONE = `json_type(item_json, '$.v') IS NULL AND json_extract(item_json, '$.state') = 'done'`;
export const DATA_DONE_REVISION = `json_extract(item_json, '$.data.revision')`;
export const LEGACY_DONE_REVISION = `json_extract(item_json, '$.revision')`;
export const DATA_VERIFY_PULL = `json_extract(item_json, '$.data.state') = 'done'
  AND json_extract(item_json, '$.data.deliveryMode') = 'merged'
  AND typeof(json_extract(item_json, '$.data.pullRequest.url')) = 'text'
  AND json_extract(item_json, '$.data.pullRequest.outcome') IS NULL`;
export const LEGACY_VERIFY_PULL = `json_type(item_json, '$.v') IS NULL
  AND json_extract(item_json, '$.state') = 'done'
  AND json_extract(item_json, '$.deliveryMode') = 'merged'
  AND typeof(json_extract(item_json, '$.pullRequest.url')) = 'text'
  AND json_extract(item_json, '$.pullRequest.outcome') IS NULL`;

export function bumpClaimDueCache(db) {
  if (db) db.claimDueGeneration = (db.claimDueGeneration ?? 0) + 1;
}

export const workClaimInboxIndexSchema = `
  CREATE INDEX IF NOT EXISTS work_claim_inbox_owner ON work_claims(room_id, ${inboxOwner});
  CREATE INDEX IF NOT EXISTS work_claim_inbox_review ON work_claims(room_id) WHERE ${inboxReviewCandidate};
  CREATE INDEX IF NOT EXISTS work_claims_data_open_pr ON work_claims(${DATA_PULL_DUE}) WHERE ${DATA_OPEN_PULL};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_open_pr ON work_claims(${LEGACY_PULL_DUE}) WHERE ${LEGACY_OPEN_PULL};
  CREATE INDEX IF NOT EXISTS work_claims_data_unlinked ON work_claims(room_id, claim_id) WHERE ${DATA_UNLINKED_CLAIM};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_unlinked ON work_claims(room_id, claim_id) WHERE ${LEGACY_UNLINKED_CLAIM};
  CREATE INDEX IF NOT EXISTS work_claims_data_active ON work_claims(room_id, claim_id) WHERE ${DATA_ACTIVE_CLAIM};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_active ON work_claims(room_id, claim_id) WHERE ${LEGACY_ACTIVE_CLAIM};
  CREATE INDEX IF NOT EXISTS work_claims_data_open_land ON work_claims(room_id, claim_id) WHERE ${DATA_OPEN_LAND};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_open_land ON work_claims(room_id, claim_id) WHERE ${LEGACY_OPEN_LAND};
  CREATE INDEX IF NOT EXISTS work_claims_data_verify_pull ON work_claims(${DATA_PULL_DUE}) WHERE ${DATA_VERIFY_PULL};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_verify_pull ON work_claims(${LEGACY_PULL_DUE}) WHERE ${LEGACY_VERIFY_PULL};
  CREATE INDEX IF NOT EXISTS work_claims_by_claim_id ON work_claims(claim_id);
  CREATE INDEX IF NOT EXISTS work_claims_data_done_revision ON work_claims(${DATA_DONE_REVISION}) WHERE ${DATA_DONE};
  CREATE INDEX IF NOT EXISTS work_claims_legacy_done_revision ON work_claims(${LEGACY_DONE_REVISION}) WHERE ${LEGACY_DONE};
`;
const inboxFields = ["id", "state", "owner", "supersededBy", "tags", "reviews",
  "claimedAt", "revision", "deliveryGeneration", "pullRequest", "pullRequests"];
const inboxProjection = `json_object(${inboxFields.map(field =>
  `'${field}', ${field === 'state' ? `CASE WHEN json_type(${inboxData}, '$.state') IS NULL THEN 'unclaimed' ELSE ${inboxState} END` : `json_extract(${inboxData}, '$.${field}')`}`).join(", ")},
  'ci', json_object('headSha', json_extract(${inboxData}, '$.ci.headSha')),
  'delivery', json_object('digest', json_extract(${inboxData}, '$.delivery.digest')))`;

const parse = text => {
  const value = JSON.parse(text);
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("work claim row is not an object");
  return value;
};

export function createDurableWorkClaimRegistry(db, { now = () => Date.now(), transaction = fn => fn(), onChange = null, beforeSet = null, beforeWrite = null } = {}) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("a SQLite database handle is required");
  // Prepare lazily: RoomStore constructs services before its atomic schema migration.
  const statement = sql => ({
    get: (...args) => db.prepare(sql).get(...args),
    all: (...args) => db.prepare(sql).all(...args),
    run: (...args) => db.prepare(sql).run(...args),
  });
  const selectOne = statement("SELECT item_json FROM work_claims WHERE room_id=? AND claim_id=?");
  const selectRoom = statement("SELECT item_json FROM work_claims WHERE room_id=? ORDER BY rowid ASC");
  // Claims in one room whose dependsOn names a given claim id. Lets a
  // settlement path find dependents without listing (decoding) the room.
  const selectDependents = statement(`SELECT DISTINCT work_claims.claim_id AS claim_id FROM work_claims, json_each(${inboxData}, '$.dependsOn') AS dep
    WHERE work_claims.room_id=? AND dep.value=? ORDER BY work_claims.rowid ASC`);
  const upsert = statement(`INSERT INTO work_claims (room_id, claim_id, item_json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(room_id, claim_id) DO UPDATE SET item_json=excluded.item_json, updated_at=excluded.updated_at`);
  const selectConfig = statement("SELECT config_json FROM work_claim_config WHERE room_id=?");
  const upsertConfig = statement(`INSERT INTO work_claim_config (room_id, config_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(room_id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`);
  const insertSpill = statement("INSERT OR IGNORE INTO work_claim_history (room_id, claim_id, seq, stamp_json) VALUES (?, ?, ?, ?)");
  const selectSpill = statement("SELECT seq, stamp_json FROM work_claim_history WHERE room_id=? AND claim_id=? AND seq<? ORDER BY seq ASC");
  const deleteSpill = statement("DELETE FROM work_claim_history WHERE room_id=? AND claim_id=?");
  // W3 claim-history spill: work_claim_history is additive (created by the
  // schema exec on open), but a registry can be constructed before that
  // exec runs and read-only handles never create it, so availability is
  // probed rather than assumed. A true result is cached for the life of
  // the registry; a false one is re-probed on the next write or read.
  let spillReady = false;
  const spillAvailable = () => {
    if (!spillReady) {
      spillReady = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get("work_claim_history"));
    }
    return spillReady;
  };
  const omittedOf = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  // The state machine trims a claim's in-row history to MAX_CLAIM_HISTORY
  // (SEC-2) before the item reaches set(), so the dropped stamps are absent
  // from the item being written — but a trim drops from the front, so they
  // are exactly the front of the previously stored row's history followed
  // by any stamps appended in the same batch, and the previously stored
  // row still holds its share. Preserve that prefix here, under each
  // stamp's lifetime seq (the stored historyOmitted counts the stamps
  // before the stored window, so stored history[i] has seq
  // historyOmitted + i). Stamps appended AND dropped inside one set()
  // batch never reach a stored row and cannot be sourced; no current
  // writer appends more than a stamp or two per set(), so the sourced
  // prefix covers every real write.
  const spillDroppedHistory = (roomId, item) => {
    const nextOmitted = omittedOf(item?.historyOmitted);
    if (nextOmitted === 0 || !spillAvailable()) return;
    const row = selectOne.get(roomId, item.id);
    if (!row) return;
    const before = decodeItem(row.item_json);
    const beforeOmitted = omittedOf(before.historyOmitted);
    if (nextOmitted <= beforeOmitted) return;
    const beforeHistory = Array.isArray(before.history) ? before.history : [];
    const sourced = Math.min(nextOmitted, beforeOmitted + beforeHistory.length);
    for (let seq = beforeOmitted; seq < sourced; seq += 1) {
      insertSpill.run(roomId, item.id, seq, JSON.stringify(beforeHistory[seq - beforeOmitted]));
    }
  };
  // The stored row always keeps the SEC-2 shape — newest MAX_CLAIM_HISTORY
  // stamps plus the historyOmitted counter — whatever shape the caller
  // hands set(). Writers that trim before set() (withHistory,
  // claim-autolink) take the spillDroppedHistory path above. A caller
  // round-tripping a reunited get() can hand back MORE than the cap (a
  // field-only update appends no stamp, so nothing re-trims it); the
  // excess is then the item's own front — history[i] has lifetime seq
  // historyOmitted + i — and is spilled from the item itself before the
  // row is written. Either way, the trim stops destroying stamps.
  const capForStorage = (roomId, item) => {
    const history = Array.isArray(item?.history) ? item.history : null;
    if (!history || history.length <= MAX_CLAIM_HISTORY) {
      spillDroppedHistory(roomId, item);
      return item;
    }
    const omitted = omittedOf(item.historyOmitted);
    const excess = history.length - MAX_CLAIM_HISTORY;
    if (spillAvailable()) {
      for (let index = 0; index < excess; index += 1) {
        insertSpill.run(roomId, item.id, omitted + index, JSON.stringify(history[index]));
      }
    }
    return { ...item, history: history.slice(excess), historyOmitted: omitted + excess };
  };

  const rawConfig = roomId => {
    const row = selectConfig.get(roomId);
    return row ? parse(row.config_json) : {};
  };

  return {
    transaction,
    verifySchema({ allowAbsent = false } = {}) {
      const normalize = sql => sql?.trim().replace(/;$/, "").replace(/IF NOT EXISTS /g, "").replace(/\s+/g, " ");
      // Additive indexes may be absent on read-only pre-upgrade handles.
      // A conflicting definition must not silently disable the optimization.
      for (const sql of workClaimInboxIndexSchema.trim().split(/;\s*(?=CREATE|$)/).filter(Boolean)) {
        const name = /CREATE INDEX IF NOT EXISTS ([a-z_]+)/.exec(sql)[1];
        const actual = db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name)?.sql;
        if (actual !== undefined && normalize(sql) !== normalize(actual)) throw new Error("Work-claim inbox index requires operator reconciliation");
      }
      const definitions = workClaimSchema.trim().split(/;\s*(?=CREATE|$)/).filter(Boolean);
      const shapes = definitions.map(sql => ({ name: /CREATE TABLE IF NOT EXISTS ([a-z_]+)/.exec(sql)[1], sql, actual: db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/.exec(sql)[1])?.sql }));
      // work_claim_history is the purely additive spill sidecar (W3): an
      // older database carries the claim pair without it and read-only
      // startup never creates it, so its absence is the pre-spill state,
      // not damage — a present sidecar is shape-verified, an absent one is
      // tolerated (the wake-queue side-table pattern). The claim pair
      // itself stays all-or-nothing: both absent is the pre-claims state
      // allowAbsent exists for; exactly one absent, or any shape drift
      // anywhere, is operator reconciliation.
      const core = shapes.filter(shape => shape.name !== "work_claim_history");
      const sidecar = shapes.filter(shape => shape.name === "work_claim_history");
      if (sidecar.some(shape => shape.actual !== undefined && normalize(shape.sql) !== normalize(shape.actual))) throw new Error("Work-claim schema requires operator reconciliation");
      if (allowAbsent && core.every(shape => shape.actual === undefined)) return false;
      if (core.some(shape => normalize(shape.sql) !== normalize(shape.actual))) throw new Error("Work-claim schema requires operator reconciliation");
      return true;
    },
    get(roomId, id) {
      const row = selectOne.get(roomId, id);
      if (!row) return null;
      const item = decodeItem(row.item_json);
      const omitted = omittedOf(item.historyOmitted);
      if (omitted > 0 && spillAvailable()) {
        const spilled = selectSpill.all(roomId, id, omitted);
        // Reunite only a complete, contiguous prefix [0, omitted): a short
        // or gapped spill means out-of-band loss, and the stored shape
        // (window + counter) is the honest read — never fabricate stamps.
        if (spilled.length === omitted && spilled.every((entry, index) => entry.seq === index)) {
          item.history = [...spilled.map(entry => JSON.parse(entry.stamp_json)), ...(Array.isArray(item.history) ? item.history : [])];
          delete item.historyOmitted;
        }
      }
      return item;
    },
    set(roomId, item) {
      if (typeof beforeWrite === "function") beforeWrite(roomId);
      if (!item || typeof item.id !== "string") throw new TypeError("work claim item needs an id");
      if(typeof beforeSet==='function')beforeSet(roomId,item);
      upsert.run(roomId, item.id, JSON.stringify(encodeRow(WORK_CLAIM_ROW_KIND, capForStorage(roomId, item))), now());
      bumpClaimDueCache(db);
      if (typeof onChange === "function") onChange(roomId);
      return item;
    },
    list(roomId) { return selectRoom.all(roomId).map(row => decodeItem(row.item_json)); },
    dependentIds(roomId, id) { return selectDependents.all(roomId, id).map(row => row.claim_id); },
    // The caller applies semantic filters before its result limit. Keyset
    // batches bound JS memory without hiding reviews after unrelated rows.
    *inboxCandidates(roomId, ownerId, { review = false } = {}) {
      let after = 0;
      const query = `SELECT rowid AS ordinal, ${inboxProjection} AS metadata,
        CASE WHEN json_type(item_json, '$.v') IN ('integer','real') THEN json_extract(item_json, '$.v') END AS version,
        json_extract(item_json, '$.kind') AS kind
        FROM work_claims WHERE room_id=? AND rowid>?
        AND ${inboxOwner} ${review ? "!=?" : "=?"}
        ${review ? `AND ${inboxReviewCandidate}` : `AND ${inboxState} IN ('claimed','in_progress','blocked','delivered')`}
        ORDER BY rowid ASC LIMIT 128`;
      for (;;) {
        const rows = db.prepare(query).all(roomId, after, ownerId);
        for (const row of rows) {
          const metadata = JSON.parse(row.metadata);
          // Preserve the persisted codec's kind check for selected rows.
          if (typeof row.version === "number") decodeRow({ v: row.version, kind: row.kind, data: {} }, { kind: WORK_CLAIM_ROW_KIND });
          yield metadata;
          after = row.ordinal;
        }
        if (rows.length < 128) return;
      }
    },
    has(roomId, id) { return selectOne.get(roomId, id) != null; },
    delete(roomId, id) {
      if (typeof beforeWrite === "function") beforeWrite(roomId);
      // #1527: readyClaims treats a missing dependency as "not done", so a
      // claim depending on a deleted claim could never return to
      // queue=ready -- stranded, ownerless, invisible. Waive the deleted id
      // from every dependent's dependsOn: the unsatisfiable dependency is
      // dropped and survivors re-evaluate on their remaining dependencies.
      // The land-queue delete paths already emit a deletion receipt naming
      // the dependents, so the waiving is visible, not silent.
      const dependents = selectRoom.all(roomId)
        .map(row => decodeItem(row.item_json))
        .filter(item => item && item.id !== id && Array.isArray(item.dependsOn) && item.dependsOn.includes(id));
      for (const item of dependents) {
        const waived = { ...item, dependsOn: item.dependsOn.filter(dep => dep !== id) };
        upsert.run(roomId, item.id, JSON.stringify(encodeRow(WORK_CLAIM_ROW_KIND, waived)), now());
      }
      db.prepare("DELETE FROM work_claims WHERE room_id=? AND claim_id=?").run(roomId, id);
      // Claim deletion is an explicit, receipted act (the land-queue paths
      // name the dependents): the claim's spilled history dies with it, so
      // a later claim reusing the id can never inherit a predecessor's
      // stamps through the reunion read.
      if (spillAvailable()) deleteSpill.run(roomId, id);
      bumpClaimDueCache(db);
      if (typeof onChange === "function") onChange(roomId);
    },
    configure(roomId, config) {
      if (config !== undefined && config !== null) {
        if (typeof beforeWrite === "function") beforeWrite(roomId);
        if (typeof config !== "object" || Array.isArray(config)) throw new Error("room work-claim config must be an object");
        upsertConfig.run(roomId, JSON.stringify({ ...rawConfig(roomId), ...config }), now());
        bumpClaimDueCache(db);
      }
      return roomWorkClaimConfig({ workClaims: rawConfig(roomId) });
    },
    configFor(roomId) { return roomWorkClaimConfig({ workClaims: rawConfig(roomId) }); },
    rawConfig(roomId) { return { ...rawConfig(roomId) }; },
  };
}

// Shared row decoding for joined read-only eligibility probes.
export { decodeItem as decodeWorkClaimRow };
