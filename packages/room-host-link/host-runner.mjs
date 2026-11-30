import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  openSync,
  closeSync,
  statSync,
  lstatSync,
  fstatSync,
  realpathSync,
  linkSync,
  unlinkSync,
  writeSync,
  fsyncSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { MAX_REPLY_RESPONSE_CHARS } from "../../src/reply-requests.js";
import { pathToFileURL } from "node:url";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const needsAttention =
  "The Host cannot verify a final answer for this attempt. Reconcile the original run before retrying.";
const failedBeforeStart =
  "The Host could not start this session. No provider turn began.";

function journal(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, "a", 0o600));
  if (statSync(file).mode & 0o077)
    throw new Error("Host journal must be private");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS host_asks (
      origin TEXT, room TEXT, ask TEXT, basis_hash TEXT NOT NULL, label TEXT NOT NULL,
      stage TEXT NOT NULL, answer TEXT, signal TEXT, working INTEGER NOT NULL DEFAULT 0, owner_pid INTEGER, heartbeat_event TEXT, heartbeat_at INTEGER,
      PRIMARY KEY(origin,room,ask)
    )`);
  return db;
}

function hostSnapshot(state, label) {
  const threads = state
    .prepare(
      `SELECT t.thread_id, r.run_id, r.status,
    json_extract(t.payload_json,'$.worktreePath') AS worktree
    FROM orchestration_v2_projection_threads t
    LEFT JOIN orchestration_v2_projection_runs r USING(thread_id)
    WHERE t.title=? LIMIT 2`,
    )
    .all(label);
  if (threads.length !== 1) return { ambiguous: threads.length > 1 };
  const run = threads[0];
  const starts = state
    .prepare(
      `SELECT a.attempt_id,min(e.occurred_at) AS started
    FROM orchestration_v2_projection_run_attempts a JOIN orchestration_events e
    ON json_extract(e.payload_json,'$.runAttemptId')=a.attempt_id
    WHERE e.stream_id=? AND a.run_id=? AND e.event_type='provider-turn.updated'
    AND json_extract(e.payload_json,'$.nativeTurnRef.strength')='strong'
    AND json_extract(e.payload_json,'$.status')='running'
    GROUP BY a.attempt_id LIMIT 2`,
    )
    .all(run.thread_id, run.run_id);
  if (starts.length > 1) return { ambiguous: true };
  const activity = state
    .prepare(
      `SELECT e.occurred_at FROM orchestration_events e WHERE e.stream_id=? AND (
        e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.runAttemptId')=?
        AND json_extract(e.payload_json,'$.nativeTurnRef.strength')='strong'
        OR e.event_type='turn-item.updated' AND json_extract(e.payload_json,'$.runId')=?
        AND json_type(e.payload_json,'$.nativeItemRef')='object'
        AND EXISTS(SELECT 1 FROM orchestration_events p WHERE p.stream_id=e.stream_id
          AND p.event_type='provider-turn.updated' AND json_extract(p.payload_json,'$.runAttemptId')=?
          AND json_extract(p.payload_json,'$.nativeTurnRef.strength')='strong'
          AND json_extract(p.payload_json,'$.id')=json_extract(e.payload_json,'$.providerTurnId'))
       ) ORDER BY e.sequence DESC LIMIT 1`,
    )
    .get(
      run.thread_id,
      starts[0]?.attempt_id ?? null,
      run.run_id,
      starts[0]?.attempt_id ?? null,
    );
  return {
    ...run,
    started: starts[0]?.started,
    lastEvent: activity?.occurred_at,
  };
}

function launch(config, label, prompt) {
  // The prompt goes through stdin. A Room message can never become a CLI flag.
  const childEnv = { ...process.env, T3CODE_HOME: config.hostData };
  delete childEnv.ROOM_HOST_TOKEN;
  const child = spawn(
    config.binary,
    [
      "thread",
      "start",
      config.project,
      "-",
      "--title",
      label,
      "--worktree",
      config.base,
      "--provider",
      config.provider,
      "--model",
      config.model,
      "--json",
    ],
    {
      env: childEnv,
      stdio: ["pipe", "ignore", "pipe"],
    },
  );
  const observation = { ended: false, beforeStart: false };
  let stderr = "";
  child.stderr.on("data", (b) => {
    stderr = (stderr + b.toString()).slice(-2048);
  });
  child.stdin.on("error", () => {});
  child.once("error", (err) => {
    observation.ended = true;
    observation.beforeStart = ["ENOENT", "EACCES"].includes(err.code);
  });
  child.once("close", (code) => {
    observation.ended = true;
    observation.errorExit = code !== 0;
    if (code !== 0 && stderr.includes("No T3 Code project matches"))
      observation.beforeStart = true;
  });
  child.stdin.end(prompt);
  return observation;
}

function storeFinal(state, run, config, label) {
  const final = state
    .prepare(
      `SELECT json_extract(m.payload_json,'$.text') AS body
    FROM orchestration_events e
    JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(e.payload_json,'$.messageId')
    WHERE e.stream_id=? AND e.event_type='turn-item.updated' AND m.run_id=? AND m.role='assistant'
    AND m.streaming=0 AND json_extract(e.payload_json,'$.runId')=m.run_id
    AND json_extract(e.payload_json,'$.type')='assistant_message'
    AND json_extract(e.payload_json,'$.phase')='final_answer' AND json_extract(e.payload_json,'$.status')='completed'
    AND EXISTS (SELECT 1 FROM orchestration_events p
      JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=json_extract(p.payload_json,'$.runAttemptId')
      WHERE p.stream_id=e.stream_id AND a.run_id=m.run_id AND p.event_type='provider-turn.updated'
      AND json_extract(p.payload_json,'$.id')=json_extract(e.payload_json,'$.providerTurnId')
      AND json_extract(p.payload_json,'$.nativeTurnRef.strength')='strong')
    ORDER BY e.sequence DESC LIMIT 1`,
    )
    .get(run.thread_id, run.run_id)?.body;
  if (!final?.trim()) throw new Error("No final assistant message");
  const folder = config.journal + ".results";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const saved = join(folder, label + ".txt");
  const pending = saved + "." + randomUUID() + ".tmp";
  let fd = openSync(pending, "wx", 0o600);
  try {
    writeSync(fd, final);
    if (config.evidencePath) {
      if (!run.worktree) throw new Error("Missing provider worktree");
      const path = config.evidencePath;
      const git = ["--literal-pathspecs", "-C", run.worktree];
      const tree = execFileSync(
        "git",
        [...git, "ls-tree", "-z", "HEAD", "--", path],
        { encoding: "utf8" },
      );
      const index = execFileSync(
        "git",
        [...git, "ls-files", "--stage", "-z", "--", path],
        { encoding: "utf8" },
      );
      const expected = "\t" + path + "\0";
      if (
        !/^100(?:644|755) blob [a-f0-9]+\t/.test(tree) ||
        !tree.endsWith(expected) ||
        tree.indexOf("\0") !== tree.length - 1 ||
        !/^100(?:644|755) [a-f0-9]+ 0\t/.test(index) ||
        !index.endsWith(expected) ||
        index.indexOf("\0") !== index.length - 1
      )
        throw new Error("Expected exactly one regular tracked blob");
      const full = join(realpathSync(run.worktree), path);
      if (!lstatSync(full).isFile() || realpathSync(full) !== full)
        throw new Error("Evidence path changed");
      writeSync(fd, "\n\n");
      const before = fstatSync(fd).size;
      execFileSync(
        "git",
        [...git, "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", path],
        { stdio: ["ignore", fd, "ignore"] },
      );
      if (fstatSync(fd).size === before)
        throw new Error("Missing requested diff");
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    try {
      linkSync(pending, saved);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    unlinkSync(pending);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    unlinkSync(pending);
    throw error;
  }
  if (statSync(saved).size > MAX_REPLY_RESPONSE_CHARS * 4)
    return { oversize: true };
  const body = readFileSync(saved, "utf8");
  return body.length > MAX_REPLY_RESPONSE_CHARS ? { oversize: true } : { body };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function validateConfig(config) {
  for (const key of ["binary", "hostData", "journal", "project"]) {
    if (typeof config[key] !== "string" || !isAbsolute(config[key]))
      throw new Error("Expected an absolute local " + key);
  }
  for (const key of [
    "origin",
    "roomId",
    "memberId",
    "provider",
    "model",
    "base",
  ]) {
    if (
      typeof config[key] !== "string" ||
      !config[key] ||
      config[key].startsWith("-")
    )
      throw new Error("Missing local binding: " + key);
  }
  if (
    config.workItemId !== null &&
    (typeof config.workItemId !== "string" || !config.workItemId)
  )
    throw new Error("Set the explicitly authorized workItemId or null");
  if (
    config.waitMs !== undefined &&
    (!Number.isInteger(config.waitMs) ||
      config.waitMs < 100 ||
      config.waitMs > 3600000)
  )
    throw new Error("Invalid Host wait timeout");
  if (
    config.evidencePath &&
    (isAbsolute(config.evidencePath) ||
      config.evidencePath
        .split(/[\\/]/)
        .some((p) => !p || p === "." || p === ".."))
  )
    throw new Error("Expected a literal project-relative evidence path");
}

// Processes exactly one immutable request. Scheduling and receiver replacement
// are outside this entry point. A restarted process can reconcile the same job.
export async function runHostAsk({ client, config, basis, signal }) {
  validateConfig(config);
  if (
    client.memberId !== config.memberId ||
    client.origin !== config.origin ||
    client.roomId !== config.roomId
  )
    throw new Error("Hub client binding mismatch");
  const {
    requestMessageId,
    attemptId,
    expectedRequestRevision,
    contextEventId,
  } = basis;
  if (
    ![requestMessageId, attemptId, contextEventId].every(
      (x) => typeof x === "string" && x.length,
    ) ||
    !Number.isSafeInteger(expectedRequestRevision)
  )
    throw new Error("Incomplete Host attempt basis");
  const key = [config.origin, config.roomId, requestMessageId];
  const fingerprint = digest(
    JSON.stringify([
      attemptId,
      expectedRequestRevision,
      contextEventId,
      config.memberId,
      config.workItemId,
      config.project,
      config.base,
      config.provider,
      config.model,
      config.hostData,
      config.evidencePath ?? null,
    ]),
  );
  const db = journal(config.journal);
  let state;
  try {
    const select = () =>
      db
        .prepare("SELECT * FROM host_asks WHERE origin=? AND room=? AND ask=?")
        .get(...key);
    const update = (fields, ...values) =>
      db
        .prepare(
          "UPDATE host_asks SET " +
            fields +
            " WHERE origin=? AND room=? AND ask=?",
        )
        .run(...values, ...key);
    let row = select();
    if (row && row.basis_hash !== fingerprint)
      throw new Error("Host attempt or authorized local binding changed");
    // The caller's correlation id isn't execution authority. Each journal
    // creates an unguessable reservation unique to this machine and admission.
    if (row) basis = { ...basis, attemptId: row.label };
    async function deliver() {
      let saved = select();
      if (saved.stage === "saved") {
        await client.reportRun(basis, "result_ready");
        db.prepare(
          "UPDATE host_asks SET stage='ready' WHERE origin=? AND room=? AND ask=? AND stage='saved'",
        ).run(...key);
      }
      saved = select();
      if (saved.stage === "ready") {
        await client.submitAnswer(JSON.parse(saved.answer));
        db.prepare(
          "UPDATE host_asks SET stage='answered' WHERE origin=? AND room=? AND ask=? AND stage='ready'",
        ).run(...key);
      }
      if (select().stage === "answered") {
        await client.reportRun(basis, "delivered");
        update("stage='delivered'");
      }
      return { status: select().stage, requestMessageId };
    }
    async function fail(note) {
      // A run-control update can fail if the original ask was closed or revoked.
      // Keep the signal locally for re-delivery after a transient network failure.
      const changed = db
        .prepare(
          "UPDATE host_asks SET stage='uncertain',signal=? WHERE origin=? AND room=? AND ask=? AND stage IN ('admitting','reservation_unconfirmed','admitted','uncertain') AND answer IS NULL",
        )
        .run(note, ...key).changes;
      if (!changed) return await deliver();
      await client.reportRun(basis, "needs_attention");
      await client.reportProgress(basis, "error", note);
      return { status: "needs_attention", requestMessageId, reason: note };
    }
    if (row?.stage === "delivered")
      return { status: "delivered", requestMessageId };
    if (row?.answer) return await deliver();
    if (row?.stage === "uncertain") return await fail(row.signal);

    const selected = await client.readAsk(requestMessageId);
    const ask = selected.request;
    if (
      ask.id !== requestMessageId ||
      ask.recipientId !== config.memberId ||
      ask.workItemId !== config.workItemId ||
      ask.status !== "open" ||
      ask.revision !== expectedRequestRevision ||
      ask.contextEventId !== contextEventId ||
      !selected.openingBody ||
      !selected.current?.answerBasis
    )
      throw new Error(
        "Ask is unavailable or its authorization or revision changed",
      );
    const context = (selected.page?.items ?? []).flatMap((item) =>
      item.message ? [item.message] : [],
    );
    const prompt = JSON.stringify({
      goal: selected.openingBody,
      conversation: context,
      preparation: selected.preparation,
      requestMessageId,
    });
    if (Buffer.byteLength(prompt) > 256_000)
      throw new Error("Selected context exceeds Host input limit");
    state = new DatabaseSync(
      join(config.hostData, "userdata", "statev2.sqlite"),
      { readOnly: true },
    );
    let execution;
    let mayReserve = false;
    let recoveringReservation = false;
    if (!row) {
      const label = "room-ask-" + randomUUID();
      mayReserve =
        db
          .prepare(
            "INSERT INTO host_asks(origin,room,ask,basis_hash,label,stage,owner_pid) VALUES(?,?,?,?,?,'admitting',?) ON CONFLICT DO NOTHING",
          )
          .run(...key, fingerprint, label, process.pid).changes === 1;
      row = select();
      if (row.basis_hash !== fingerprint)
        throw new Error("Competing attempt already admitted");
      basis = { ...basis, attemptId: row.label };
    }
    if (!mayReserve && row.stage === "admitting" && processAlive(row.owner_pid))
      return { status: "reservation_in_progress", requestMessageId };
    if (
      !mayReserve &&
      ["admitting", "reservation_unconfirmed"].includes(row.stage)
    ) {
      const claimed = db
        .prepare(
          "UPDATE host_asks SET stage='admitting',owner_pid=? WHERE origin=? AND room=? AND ask=? AND stage=? AND owner_pid IS ?",
        )
        .run(process.pid, ...key, row.stage, row.owner_pid).changes;
      if (!claimed)
        return { status: "reservation_in_progress", requestMessageId };
      mayReserve = true;
      recoveringReservation = true;
    }
    if (mayReserve) {
      try {
        await client.reserve(basis);
      } catch (error) {
        update("stage='reservation_unconfirmed',owner_pid=NULL");
        // Confirm a previous claim only through a write checked against the
        // immutable attempt ID. A conflict alone cannot establish ownership.
        if (error.code === "request_run_owned") {
          if (!recoveringReservation) {
            update("stage='another_host'");
            throw error;
          }
          try {
            await client.reportRun(basis, "needs_attention");
          } catch (refused) {
            if (refused.code === "request_run_owned")
              update("stage='another_host'");
            throw refused;
          }
          return await fail(
            "This Host owns the reservation but received no launch confirmation. The provider was never launched by this journal.",
          );
        }
        throw error;
      }
      update("stage='admitted',owner_pid=NULL");
      execution = launch(config, row.label, prompt);
    }
    if (row.stage === "another_host")
      return { status: "another_host", requestMessageId };
    const deadline = Date.now() + (config.waitMs ?? 60_000);
    do {
      signal?.throwIfAborted();
      const run = hostSnapshot(state, row.label);
      if (run.ambiguous) return await fail(needsAttention);
      const progress = select();
      if (run.started && !progress.working) {
        await client.reportRun(basis, "working");
        await client.reportProgress(
          basis,
          "working",
          "The provider started this exact Ask on the assigned Host.",
        );
        update(
          "working=1,heartbeat_event=?,heartbeat_at=?",
          run.lastEvent,
          Date.now(),
        );
      } else if (
        run.started &&
        run.lastEvent !== progress.heartbeat_event &&
        Date.now() - progress.heartbeat_at >= 30000 &&
        Date.now() - Date.parse(run.lastEvent) < 120000 &&
        ![
          "completed",
          "failed",
          "interrupted",
          "cancelled",
          "canceled",
          "stopped",
        ].includes(run.status)
      ) {
        await client.reportRun(basis, "working");
        update("heartbeat_event=?,heartbeat_at=?", run.lastEvent, Date.now());
      }
      if (run.started && run.status === "completed") {
        let result;
        try {
          result = storeFinal(state, run, config, row.label);
        } catch {
          return await fail(
            "The Host could not verify the exact final answer or selected evidence file. Inspect the original run.",
          );
        }
        if (result.oversize)
          return await fail(
            `The full answer exceeds the Room limit of ${MAX_REPLY_RESPONSE_CHARS} characters. The Host owner can retrieve ${row.label}.txt in the journal’s private .results directory and file an excerpt separately.`,
          );
        const command = await client.prepareAnswer(
          selected,
          basis,
          result.body,
        );
        db.prepare(
          "UPDATE host_asks SET stage='saved',answer=? WHERE origin=? AND room=? AND ask=? AND stage='admitted' AND answer IS NULL",
        ).run(JSON.stringify(command), ...key);
        if (select().stage === "uncertain") return await fail(select().signal);
        return await deliver();
      }
      if (execution?.beforeStart && !run.thread_id)
        return await fail(failedBeforeStart);
      if (
        ["failed", "interrupted", "cancelled", "canceled", "stopped"].includes(
          run.status,
        )
      )
        return await fail(needsAttention);
      if (!run.started && Date.now() >= deadline)
        return await fail(needsAttention);
      if (run.started && Date.now() - Date.parse(run.lastEvent) > 120_000) {
        // Keep watching. A slow truthful run can still deliver later.
        const marker = "silence-" + Date.parse(run.lastEvent);
        if (select().signal !== marker) {
          await client.reportProgress(
            basis,
            "error",
            "No provider activity has been observed for two minutes. The Host is still watching the original run.",
            marker,
          );
          update("signal=?", marker);
        }
      }
      if (
        run.started &&
        select().signal?.startsWith("silence-") &&
        Date.now() - Date.parse(run.lastEvent) <= 120000
      ) {
        await client.reportProgress(
          basis,
          "working",
          "Provider activity resumed on the original run.",
          "resumed-" + Date.parse(run.lastEvent),
        );
        update("signal=NULL");
      }
      if (run.started) {
        let alive = false;
        try {
          alive = processAlive(
            JSON.parse(
              readFileSync(
                join(config.hostData, "userdata", "server-runtime.json"),
                "utf8",
              ),
            ).pid,
          );
        } catch {}
        if (!alive) return await fail(needsAttention);
      }
      await delay(150, undefined, { signal });
    } while (true);
  } finally {
    state?.close();
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [configFile, basisFile] = process.argv.slice(2);
  if (!configFile || !basisFile)
    throw new Error(
      "Usage: host-runner.mjs local-config.json attempt-basis.json",
    );
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  const basis = JSON.parse(readFileSync(basisFile, "utf8"));
  const { HubClient } = await import("./hub-client.mjs");
  const client = new HubClient({
    origin: config.origin,
    roomId: config.roomId,
    memberId: config.memberId,
    token: process.env.ROOM_HOST_TOKEN,
  });
  console.log(JSON.stringify(await runHostAsk({ client, config, basis })));
}
