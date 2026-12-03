import { randomUUID } from "node:crypto";
import { validId } from "../src/events.js";
import { messageInHistory } from "./history-visibility.mjs";
import {isCurrentRoom,withCurrentReadContext,readCurrentHead,readCurrentRecord,readCurrentMessage,CURRENT_REQUEST_OPENING_PREDICATE} from './current-room-repository.mjs';

// Addressed protected dependencies only. The legacy full-state contract stays
// unchanged; normalized reads never reconstruct the room or its request map.
function currentRunContext(store, roomId, ids, viewerId, mode = "strict") {
  return withCurrentReadContext(store.db, roomId, b => {
    const head = readCurrentHead(store.db, roomId, b);
    const room = readCurrentRecord(store.db, roomId, 'metadata', 'room', b);
    const floor = store.historyFloor(roomId, viewerId, head.sequence);
    const replyRequests = Object.create(null), members = Object.create(null);
    for (const id of ids) {
      const request = readCurrentRecord(store.db, roomId, 'replyRequests', id, b);
      if (!request) {
        if (mode === 'strict') fail('request_run_changed', 'Request selector lacks its protected request');
        continue;
      }
      // Deny unrelated selections before loading private opening context.
      if (mode === 'recipient' && request.recipientId !== viewerId) continue;
      if (![request.requesterId, request.recipientId].includes(viewerId)) {
        if (mode === 'strict') fail('request_run_changed', 'Request party selectors require reconciliation');
        continue;
      }
      if (request.id !== id || !validId(request.openingEventId) || !validId(request.requesterId)
        || !validId(request.recipientId) || !['open','answered','declined','cancelled'].includes(request.status))
        fail('request_run_changed', 'Request proof requires reconciliation');
      if (mode === 'party' && !messageInHistory({ id: request.id, createdAt: request.createdAt }, floor)) continue;
      // Bind request metadata to the independently protected opening message.
      const opening = readCurrentMessage(store.db, roomId, id, b);
      const event = opening && store.db.prepare(`SELECT id,json_extract(body,'$.actorId') AS requester,json_extract(body,'$.data.toMemberId') AS recipient,json_extract(body,'$.data.messageId') AS messageId,json_extract(body,'$.at') AS at FROM events WHERE room_id=? AND sequence=? AND ${CURRENT_REQUEST_OPENING_PREDICATE}`).get(roomId, opening.row.seq);
      if (!opening || event?.id !== request.openingEventId || event.requester !== request.requesterId || event.recipient !== request.recipientId || event.messageId !== id || event.at !== request.createdAt || opening.value.authorId !== request.requesterId
        || opening.value.toMemberId !== request.recipientId || opening.value.createdAt !== request.createdAt)
        fail('request_run_changed', 'Request opening requires reconciliation');
      replyRequests[id] = request;
      if (!Object.hasOwn(members, request.requesterId)) Object.defineProperty(members, request.requesterId, {value:readCurrentRecord(store.db, roomId, 'members', request.requesterId, b),enumerable:true});
    }
    return {state:{room,members,replyRequests}, sequence:head.sequence, floor};
  });
}

// This reservation never expires or transfers. A lost host may still be writing.
// Status is operational metadata, not a message or an answer-basis revision.
export const requestRunSchema = `
  CREATE TABLE IF NOT EXISTS request_runs (
    room_id TEXT NOT NULL, opening_id TEXT NOT NULL, request_id TEXT NOT NULL,
    member_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('working','result_ready','needs_attention','delivered')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(room_id,opening_id)
  );
  CREATE TRIGGER IF NOT EXISTS request_run_owner_immutable BEFORE UPDATE ON request_runs
  WHEN NEW.room_id != OLD.room_id OR NEW.opening_id != OLD.opening_id
    OR NEW.request_id != OLD.request_id OR NEW.member_id != OLD.member_id OR NEW.attempt_id != OLD.attempt_id
  BEGIN SELECT RAISE(ABORT,'Request execution ownership is permanent'); END;
`;
// Keep the reservation schema and positional inserts compatible with earlier
// writers. Only upgraded hosts report observed output; an old heartbeat
// cannot create or refresh this timestamp.
export const requestRunActivitySchema = `
  CREATE TABLE IF NOT EXISTS request_run_activity (
    room_id TEXT NOT NULL, opening_id TEXT NOT NULL,
    request_revision INTEGER NOT NULL, context_event_id TEXT NOT NULL, first_activity_at INTEGER,
    PRIMARY KEY(room_id,opening_id),
    FOREIGN KEY(room_id,opening_id) REFERENCES request_runs(room_id,opening_id) ON DELETE CASCADE
  );
`;
export const requestRunControlSchema = `
  CREATE TABLE IF NOT EXISTS request_run_control (
    room_id TEXT NOT NULL, opening_id TEXT NOT NULL, control_id TEXT NOT NULL,
    stop_requested_at INTEGER, interrupted_at INTEGER,
    PRIMARY KEY(room_id,opening_id),
    FOREIGN KEY(room_id,opening_id) REFERENCES request_run_activity(room_id,opening_id) ON DELETE CASCADE,
    CHECK(interrupted_at IS NULL OR stop_requested_at IS NOT NULL)
  );
`;
const HOST_CONTROL_ACTIONS = ["interruptible", "control", "interrupted"];
const HOST_IS_STALE_MS = 120000;
const INTERRUPT_UNCONFIRMED_MS = 12000;
const fail = (code, message, status = 409) => { throw Object.assign(new Error(message), { code, status }); };
function hasActivitySchema(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='request_run_activity' AND type='table'").get());
}

function controlTableExists(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='request_run_control' AND type='table'").get());
}

function projectControl(control, run, now) {
  if (!control) return null;
  if (control.interrupted_at !== null) return { id: control.control_id, state: "interrupted" };
  if (control.stop_requested_at !== null) {
    const uncertain = run.state !== "working" || now - control.stop_requested_at >= INTERRUPT_UNCONFIRMED_MS;
    return { id: control.control_id, state: uncertain ? "unconfirmed" : "requested" };
  }
  return run.state === "working" && now - run.updated_at <= HOST_IS_STALE_MS
    ? { id: control.control_id, state: "available" } : null;
}

function projectRun(row, now, activity, control) {
  const state = row.state === "working" && now - row.updated_at > HOST_IS_STALE_MS ? "unknown" : row.state;
  return { state, updatedAt: row.updated_at,
    ...(activity?.first_activity_at == null ? {} : { firstActivityAt: activity.first_activity_at }),
    ...(control ? { control } : {}) };
}

export class RequestRuns {
  constructor(store) { this.store = store; }
  verifySchema({ allowAbsent = false } = {}) {
    const normalize = sql => sql?.trim().replace(/;$/, "").replace(/IF NOT EXISTS /g, "").replace(/\s+/g, " ");
    const expected = requestRunSchema.trim().split(/;\s*(?=CREATE|$)/).filter(Boolean).map(sql => ({ sql,
      actual: this.store.db.prepare("SELECT sql FROM sqlite_master WHERE name=?")
        .get(/^CREATE (?:TABLE|TRIGGER) (?:IF NOT EXISTS )?([a-z_]+)/.exec(sql.trim())[1])?.sql }));
    const extras = [
      ["request_run_activity", requestRunActivitySchema],
      ["request_run_control", requestRunControlSchema],
    ].map(([name, sql]) => ({ sql, actual: this.store.db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name)?.sql }));
    if (extras.some(({ sql, actual }) => (!allowAbsent || actual !== undefined) && normalize(actual) !== normalize(sql)))
      throw new Error("Request activity or control schema requires operator reconciliation");
    if (allowAbsent && [...expected, ...extras].every(row => row.actual === undefined)) return false;
    if (expected.some(row => normalize(row.sql) !== normalize(row.actual))) throw new Error("Request execution schema requires operator reconciliation");
    return true;
  }
  list(token, roomId, binding = null, requestIds) {
    if (requestIds !== undefined && (!Array.isArray(requestIds) || !requestIds.length || requestIds.length > 8
      || new Set(requestIds).size !== requestIds.length || !requestIds.every(id => validId(id))))
      fail("invalid_request_run_selection", "Choose one to eight distinct request IDs", 422);
    return this.store.readTransaction(() => {
      const auth = this.store.authenticate(token, roomId, binding);
      const current = isCurrentRoom(this.store.db, roomId);
      const exists = this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='request_runs' AND type='table'").get();
      // v1 promises a complete map, not a first page. Refuse a larger source
      // before hydrating any records rather than returning a misleading subset.
      let context, rows;
      if (current && requestIds) {
        context = currentRunContext(this.store, roomId, requestIds, auth.member.id, "party");
      } else if (current) {
        const ids = new Set();
        // Cap each viewer-only indexed prefix before proof hydration. The
        // independent union detects a single source's omitted party selector.
        for (const role of ['requester','recipient']) {
          for (const row of this.store.db.prepare(`SELECT record_key AS id FROM current_room_records INDEXED BY current_request_party_${role}
            WHERE room_id=? AND domain='replyRequests' AND json_extract(payload,'$.${role}Id')=? ORDER BY record_key LIMIT 33`).all(roomId,auth.member.id)) ids.add(row.id);
          const path = role === 'requester' ? '$.actorId' : '$.data.toMemberId';
          for (const row of this.store.db.prepare(`SELECT json_extract(body,'$.data.messageId') AS id FROM events INDEXED BY current_request_opening_${role}
            WHERE room_id=? AND json_extract(body,'${path}')=? AND ${CURRENT_REQUEST_OPENING_PREDICATE} ORDER BY sequence LIMIT 33`).all(roomId,auth.member.id)) ids.add(row.id);
        }
        if (ids.size > 32) fail('request_runs_context_unavailable', 'Request run list exceeds bounded viewer-party v1 coverage; inspect selected requests and original attempts', 422);
        context = currentRunContext(this.store, roomId, [...ids], auth.member.id);
      } else {
        context = this.store.room(roomId);
      }
      if (!exists) rows = [];
      else if (current || requestIds) {
        const selected = requestIds ?? Object.keys(context.state.replyRequests);
        const find = this.store.db.prepare("SELECT * FROM request_runs WHERE room_id=? AND opening_id=?");
        rows = selected.flatMap(id => {
          const request = context.state.replyRequests?.[id];
          const row = request && [request.requesterId, request.recipientId].includes(auth.member.id)
            ? find.get(roomId, request.openingEventId) : null;
          return row ? [row] : [];
        });
      } else rows = this.store.db.prepare("SELECT * FROM request_runs WHERE room_id=?").all(roomId);
      const state = context.state, floor = current ? context.floor : this.store.historyFloor(roomId, auth.member.id, context.sequence);
      const runs = {};
      const activity = hasActivitySchema(this.store.db)
        ? this.store.db.prepare("SELECT first_activity_at FROM request_run_activity WHERE room_id=? AND opening_id=? AND request_revision=? AND context_event_id=?") : null;
      const control = auth.member.kind === "human" && controlTableExists(this.store.db)
        ? this.store.db.prepare("SELECT * FROM request_run_control WHERE room_id=? AND opening_id=?") : null;
      const now = this.store.now();
      for (const row of rows) {
        const request = state.replyRequests?.[row.request_id];
        if (!request || request.openingEventId !== row.opening_id
          || !messageInHistory({ id: request.id, createdAt: request.createdAt }, floor)
          || ![request.requesterId, request.recipientId].includes(auth.member.id)) continue;
        const basis = activity?.get(roomId, row.opening_id, request.revision, request.contextEventId);
        const controls = request.status === "open" && request.requesterId === auth.member.id && basis && !state.room.archivedAt
          ? projectControl(control?.get(roomId, row.opening_id), row, now) : null;
        runs[row.request_id] = {
          ...projectRun(row, now, basis, controls),
          ...(requestIds ? { requestRevision: request.revision, requestContext: request.contextEventId } : {}),
        };
      }
      return { contractVersion: 1, roomId, viewerId: auth.member.id, runs };
    });
  }
  apply(token, roomId, input, binding = null) {
    const stopping = input?.action === "stop";
    const hostControl = HOST_CONTROL_ACTIONS.includes(input?.action);
    const identityKey = stopping ? "controlId" : "attemptId";
    if (!input || Array.isArray(input) || Object.keys(input).some(k => !["requestMessageId", identityKey, "action", "expectedRequestRevision", "contextEventId"].includes(k))
      || !validId(input.requestMessageId) || !validId(input[identityKey])
      || (stopping || hostControl) && (!Number.isSafeInteger(input.expectedRequestRevision)
        || input.expectedRequestRevision < 0 || !validId(input.contextEventId))
      || !["claim", "working", "activity", "result_ready", "needs_attention", "delivered", "stop", ...HOST_CONTROL_ACTIONS].includes(input.action))
      fail("invalid_request_run", "Choose one request, attempt and supported action", 422);
    const transaction = input.action === "control" ? this.store.readTransaction.bind(this.store) : this.store.transaction.bind(this.store);
    return transaction(() => {
      const auth = this.store.authenticate(token, roomId, binding);
      const current = isCurrentRoom(this.store.db, roomId);
      const context = current ? currentRunContext(this.store, roomId, [input.requestMessageId], auth.member.id, stopping ? "party" : "recipient") : this.store.room(roomId);
      const state = context.state;
      const request = state.replyRequests?.[input.requestMessageId];
      const requesting = request && auth.member.kind === "human" && request.requesterId === auth.member.id;
      const hosting = request && auth.member.kind === "agent" && request.recipientId === auth.member.id;
      if (!(stopping ? requesting : hosting))
        fail("request_run_denied", stopping ? "Only the requester may stop its agent" : "Only the addressed agent may report its host", 403);
      const row = this.store.db.prepare("SELECT * FROM request_runs WHERE room_id=? AND opening_id=?").get(roomId, request.openingEventId);
      if (!stopping && row && row.attempt_id !== input.attemptId) fail("request_run_owned", "Another host owns this request; reconcile that host");
      if (["claim", "working", "activity", "interruptible", "stop"].includes(input.action)) {
        const floor = current ? context.floor : this.store.historyFloor(roomId, auth.member.id, context.sequence);
        if (!messageInHistory({ id: request.id, createdAt: request.createdAt }, floor))
          fail("request_run_changed", "Request is outside your visible history; reconcile the original attempt");
        if (!stopping) this.store.dmConsents.requireDmAllowed(roomId, auth.member.id, request.requesterId);
        if (request.status !== "open" || state.room.archivedAt || state.members[request.requesterId]?.active !== true
          || !stopping && this.store.wakeQueue.pauseStatus(roomId, auth.member.id)
          || request.revision !== input.expectedRequestRevision || request.contextEventId !== input.contextEventId)
          fail("request_run_changed", "Request changed, paused or closed; inspect the original attempt");
      }
      if (stopping || hostControl)
        return this.control(roomId, request, row, auth.member.id, input);
      if (input.action === "delivered" && request.status !== "answered")
        fail("request_run_not_delivered", "The original request has no recorded answer");
      // Intermediate host reports are only meaningful while the request is
      // still open: a cancelled or declined (or already answered) request must
      // not be flipped to result_ready / needs_attention by a stale host.
      if ((input.action === "result_ready" || input.action === "needs_attention") && request.status !== "open")
        fail("request_run_changed", "Request changed, paused or closed; inspect the original attempt");
      if (input.action === "claim") {
        if (row) fail("request_run_owned", "This attempt is already reserved; its execution outcome must be reconciled");
        this.store.db.prepare("INSERT INTO request_runs VALUES(?,?,?,?,?,'working',?)").run(roomId, request.openingEventId, request.id, auth.member.id, input.attemptId, this.store.now());
        if (hasActivitySchema(this.store.db)) this.store.db.prepare("INSERT INTO request_run_activity VALUES(?,?,?,?,NULL)")
          .run(roomId, request.openingEventId, request.revision, request.contextEventId);
      } else if (input.action === "activity") {
        if (!row) fail("request_run_missing", "Reserve the request before reporting activity");
        if (row.state !== "working") fail("request_run_terminal", "Only an active attempt can report activity");
        if (!hasActivitySchema(this.store.db)) fail("request_run_activity_unavailable", "This host cannot record activity", 422);
        const scope = [roomId, request.openingEventId, request.revision, request.contextEventId];
        const saved = this.store.db.prepare("SELECT first_activity_at FROM request_run_activity WHERE room_id=? AND opening_id=? AND request_revision=? AND context_event_id=?").get(...scope);
        if (!saved) fail("request_run_changed", "Activity requires the basis of the original claim");
        if (saved.first_activity_at === null)
          this.store.db.prepare("UPDATE request_run_activity SET first_activity_at=? WHERE room_id=? AND opening_id=?")
            .run(this.store.now(), roomId, request.openingEventId);
      } else {
        if (!row) fail("request_run_missing", "Reserve the request before reporting its host");
        if (row.state === "delivered" && input.action !== "delivered"
          || row.state === "result_ready" && input.action === "working"
          || row.state === "needs_attention" && input.action === "working") fail("request_run_terminal", "An uncertain attempt cannot silently resume execution");
        this.store.db.prepare("UPDATE request_runs SET state=?,updated_at=? WHERE room_id=? AND opening_id=?").run(input.action, this.store.now(), roomId, request.openingEventId);
      }
      const stop = input.action === "working" && controlTableExists(this.store.db)
        ? this.store.db.prepare("SELECT stop_requested_at FROM request_run_control WHERE room_id=? AND opening_id=?")
          .get(roomId, request.openingEventId) : null;
      return { contractVersion: 1, roomId, viewerId: auth.member.id, requestMessageId: request.id, attemptId: input.attemptId,
        state: ["claim", "activity"].includes(input.action) ? "working" : input.action,
        ...(stop?.stop_requested_at == null ? {} : { stopRequested: true }) };
    });
  }
  control(roomId, request, row, memberId, input) {
    if (!controlTableExists(this.store.db)) fail("request_run_control_unavailable", "This service cannot control the host", 422);
    const db = this.store.db, now = this.store.now(), key = [roomId, request.openingEventId];
    const basis = row?.member_id === request.recipientId && row.request_id === request.id && db.prepare("SELECT 1 FROM request_run_activity WHERE room_id=? AND opening_id=? AND request_revision=? AND context_event_id=?")
      .get(...key, input.expectedRequestRevision, input.contextEventId);
    if (!basis) fail("request_run_changed", "Control requires the basis of the original attempt");
    const read = db.prepare("SELECT * FROM request_run_control WHERE room_id=? AND opening_id=?");
    let control = read.get(...key);
    const response = { contractVersion: 1, roomId, viewerId: memberId, requestMessageId: request.id };
    if (input.action === "stop") {
      if (!control || control.control_id !== input.controlId || !projectControl(control, row, now))
        fail("request_run_control_unavailable", "This attempt is unavailable to stop");
      if (control.stop_requested_at === null) {
        db.prepare("UPDATE request_run_control SET stop_requested_at=? WHERE room_id=? AND opening_id=?").run(now, ...key);
        control = read.get(...key);
      }
      return { ...response, control: projectControl(control, row, now) };
    }
    if (input.action === "interruptible") {
      if (row.state !== "working") fail("request_run_terminal", "Only an active attempt can accept control");
      if (!control) {
        db.prepare("INSERT INTO request_run_control VALUES(?,?,?,NULL,NULL)").run(...key, randomUUID());
        control = read.get(...key);
      }
    }
    if (!control) fail("request_run_control_unavailable", "This attempt does not support Stop");
    if (input.action === "interrupted") {
      if (control.stop_requested_at === null) fail("request_run_control_unavailable", "No stop was requested for this attempt");
      if (control.interrupted_at === null)
        db.prepare("UPDATE request_run_control SET interrupted_at=? WHERE room_id=? AND opening_id=?").run(now, ...key);
    }
    return { ...response, attemptId: input.attemptId, state: "working",
      stopRequested: control.stop_requested_at !== null && control.interrupted_at === null && input.action !== "interrupted" };
  }

}

// Internal observation only: callers supply canonical requests already filtered
// for this viewer/history floor within the same read transaction. Never accept
// request records from HTTP input or use this observation as execution authority.
// Pickup may omit bodies, but its selected run ownership still depends on
// the exact protected canonical request opening. Reuse execution's proof rules.
export function validateSelectedRunOpenings(store,roomId,requests,viewerId){
  if(!isCurrentRoom(store.db,roomId))return;
  if(!validId(viewerId)||!Array.isArray(requests)||requests.length>4)fail('request_runs_context_unavailable','Selected pickup proof exceeds bounded v1 coverage; use the paged request reads',422);
  if(!requests.length)return;
  const context=currentRunContext(store,roomId,requests.map(request=>request.id),viewerId,"recipient");
  for(const selected of requests){const current=context.state.replyRequests[selected.id];
    if(!current||['id','openingEventId','requesterId','recipientId','revision','status'].some(key=>selected[key]!==current[key]))fail('request_run_changed','Selected request opening requires reconciliation');
  }
}

export function observeSelectedRuns(store, roomId, requests) {
  if (!requests.length || !store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='request_runs' AND type='table'").get()) return {};
  // CROSS JOIN pins selected openings as the outer loop. An ordinary JOIN
  // can scan every run in the room before consulting the selected JSON array.
  const rows = store.db.prepare(`SELECT r.request_id,r.state,r.updated_at
    FROM json_each(?) selected CROSS JOIN request_runs r
    ON r.room_id=? AND r.opening_id=json_extract(selected.value,'$.openingEventId')
      AND r.request_id=json_extract(selected.value,'$.id')`).all(
    JSON.stringify(requests.map(({ id, openingEventId }) => ({ id, openingEventId }))), roomId);
  return Object.fromEntries(rows.map(row => [row.request_id, {
    state: row.state === 'working' && store.now() - row.updated_at > 120000 ? 'unknown' : row.state,
    updatedAt: row.updated_at
  }]));
}
