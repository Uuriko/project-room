import { createHash } from "node:crypto";

export function nativeApprovalAuthority(store, { roomId, actorId, attemptId, send }) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS fixture_native_attempt (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS fixture_native_approval (
    attempt_id TEXT NOT NULL, request_id TEXT NOT NULL, binding TEXT NOT NULL,
    version INTEGER NOT NULL, decision TEXT, state TEXT NOT NULL,
    PRIMARY KEY (attempt_id, request_id)
  );`);
  const current = store.db.prepare("SELECT version, state FROM fixture_native_attempt WHERE id=?");
  const approval = store.db.prepare("SELECT * FROM fixture_native_approval WHERE attempt_id=? AND request_id=?");
  const execution = store.db.prepare("INSERT INTO fixture_native_attempt (id, version, state) VALUES (?, 1, 'starting')");
  const insert = store.db.prepare("INSERT INTO fixture_native_approval VALUES (?, ?, ?, ?, NULL, 'pending')");
  const decided = store.db.prepare(
    "UPDATE fixture_native_approval SET decision=?, state='recorded' WHERE attempt_id=? AND request_id=? AND state='pending'",
  );
  const state = store.db.prepare("UPDATE fixture_native_approval SET state=? WHERE attempt_id=? AND request_id=?");
  const permitted = token => {
    try { return store.authenticate(token, roomId).member.id === actorId; }
    catch (error) {
      if (error.status === 401 || error.status === 403) return false;
      throw error;
    }
  };
  const active = () => {
    const row = current.get(attemptId);
    return row?.state === "active" ? row : null;
  };
  const requestIdFor = req => createHash("sha256")
    .update(JSON.stringify([typeof req.id, req.id, req.method, req.params])).digest("hex").slice(0, 28);

  return {
    reserve() { store.transaction(() => execution.run(attemptId)); },
    confirmStart() {
      store.transaction(() => {
        const result = store.db.prepare(
          "UPDATE fixture_native_attempt SET state='active' WHERE id=? AND state='starting'",
        ).run(attemptId);
        if (result.changes !== 1) throw Error("Attempt startup no longer current");
      });
    },
    revoke(token) {
      store.transaction(() => {
        store.revokeRoomCredential(roomId, actorId, token);
        store.db.prepare("UPDATE fixture_native_attempt SET state='revoked', version=version+1 WHERE id=?").run(attemptId);
      });
    },
    pending(req, binding) {
      return store.transaction(() => {
        const row = active();
        if (!row) throw Error("Attempt no longer accepts approvals");
        if (req.params.threadId !== binding.threadId || req.params.turnId !== binding.turnId) {
          throw Error("Native request does not match the current turn");
        }
        const requestId = requestIdFor(req);
        insert.run(attemptId, requestId, JSON.stringify([req.id, binding]), row.version);
        return requestId;
      });
    },
    record(token, requestId, decision) {
      return store.transaction(() => {
        if (!["accept", "decline"].includes(decision)) return "mismatch";
        const row = approval.get(attemptId, requestId);
        if (!permitted(token) || !active() || row?.version !== active().version) return "rejected";
        return decided.run(decision, attemptId, requestId).changes ? "recorded" : "duplicate";
      });
    },
    deliver(token, requestId, { allowTransport = true, afterClaim = () => {}, afterWrite = () => {} } = {}) {
      if (!allowTransport) return "held";
      const claimed = store.transaction(() => {
        const row = approval.get(attemptId, requestId);
        if (!permitted(token) || !active() || row?.version !== active().version) return "rejected";
        if (row.state === "inflight") return "uncertain";
        if (row.state !== "recorded") return row.state;
        state.run("inflight", attemptId, requestId);
        return "claimed";
      });
      if (claimed !== "claimed") return claimed;
      afterClaim();
      try {
        return store.transaction(() => {
          const row = approval.get(attemptId, requestId);
          if (!permitted(token) || !active() || row.version !== active().version) {
            state.run("blocked", attemptId, requestId);
            return "rejected";
          }
          const [nativeId] = JSON.parse(row.binding);
          const frame = Buffer.from(JSON.stringify({ id: nativeId, result: { decision: row.decision } }) + "\n");
          if (frame.length > 512) throw Error("Native approval exceeds the atomic write bound");
          send(frame);
          afterWrite();
          state.run("sent", attemptId, requestId);
          return "sent";
        });
      } catch {
        // The durable claim survives a rollback and suppresses replay.
        return "uncertain";
      }
    },
  };
}
