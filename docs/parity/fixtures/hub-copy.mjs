import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, rename } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync, backup } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const [source, original] = process.argv.slice(2);
assert(
  source && original,
  "Pass Room source checkout and an existing SQLite database.",
);
const load = (path) => import(pathToFileURL(resolve(source, path)));
const { RoomStore, PILOT_LIMITS } = await load("server/store.mjs");
const { createRoomServer } = await load("server/http.mjs");
const { readWorkItem } = await load("server/work-repository.mjs");
const { textVersion } = await load("server/text-results.mjs");
const { setTier } = await load("server/autonomy-tiers.mjs");
const { linkWithProof } = await load("tests/helpers/link-with-proof.mjs");
const roomId = "commons";
const workItemId = "phase0-" + randomUUID();
const privateDir = await mkdtemp(join(tmpdir(), "room-hub-copy-"));
const filename = join(privateDir, "copy.sqlite");
let body = process.env.ROOM_SPIKE_DIFF
  ? await readFile(process.env.ROOM_SPIKE_DIFF, "utf8")
  : "diff --git a/fixture.txt b/fixture.txt\n--- a/fixture.txt\n+++ b/fixture.txt\n@@ -1 +1 @@\n-before\n+after";
assert(
  body && Buffer.byteLength(body) < 8000,
  "Use a small sanitized spike diff.",
);
let store,
  server,
  dropProxy,
  step = "snapshot";
process.umask(0o077);
const observations = {
  evidenceOrigin: process.env.ROOM_SPIKE_DIFF
    ? "external disposable worktree"
    : "fixture diff",
};
try {
  const originalDb = new DatabaseSync(realpathSync(original), {
    readOnly: true,
  });
  try {
    await backup(originalDb, filename);
  } finally {
    originalDb.close();
  }
  const snapshot = new DatabaseSync(filename, { readOnly: true });
  assert.equal(snapshot.prepare("PRAGMA quick_check").get().quick_check, "ok");
  const initial = snapshot
    .prepare("SELECT sequence FROM rooms WHERE id=?")
    .get(roomId).sequence;
  assert(initial > 0, "Expected existing room with history");
  const existingIdentityIds = snapshot
    .prepare("SELECT identity_id FROM agent_identities ORDER BY identity_id")
    .all();
  function identityFingerprint(db) {
    const digest = createHash("sha256");
    const lookup = db.prepare(
      "SELECT * FROM agent_identities WHERE identity_id=?",
    );
    const links = db.prepare(
      "SELECT * FROM identity_links WHERE identity_id=? ORDER BY room_id",
    );
    for (const { identity_id } of existingIdentityIds) {
      digest.update(
        JSON.stringify([lookup.get(identity_id), links.all(identity_id)]),
      );
    }
    return digest.digest("hex");
  }
  const originalIdentities = identityFingerprint(snapshot);
  snapshot.close();
  observations.copyIntegrity = "ok";
  step = "open normal copied-data store";
  store = new RoomStore(filename, {
    bodiesAtRest: true,
    projectionByteLimit: PILOT_LIMITS.legacyProjectionCeilingBytes,
  });
  const owner = store.issueAccessKey(roomId, "owner");
  const makeAgent = (name, permissions) => {
    const identity = store.identities.create(name);
    linkWithProof(store, owner, roomId, identity, {
      displayName: name,
      permissions,
    });
    setTier(store.db, roomId, identity.identityId, "t2_standard", {
      updatedBy: "owner",
      nowMs: Date.now(),
    });
    return {
      id: identity.identityId,
      key: store.issueAccessKey(roomId, identity.identityId),
    };
  };
  step = "disposable agent setup";
  const producer = makeAgent("Phase Zero Fixture Producer", [
    "accept_work",
    "complete_work",
  ]);
  const reviewer = makeAgent("Phase Zero Fixture Reviewer", ["verify"]);
  server = createRoomServer({ store });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  const base =
    "http://127.0.0.1:" + server.address().port + "/api/rooms/commons";
  async function post(key, type, data, id = randomUUID()) {
    const res = await fetch(base + "/commands", {
      method: "POST",
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, type, data }),
    });
    const value = await res.json();
    return { status: res.status, value };
  }
  async function requireWrite(key, type, data) {
    step = type;
    const { status, value } = await post(key, type, data);
    assert.equal(
      status,
      201,
      "write HTTP " +
        status +
        " code " +
        (value?.error?.code ?? value?.error ?? "unknown"),
    );
    return value;
  }
  const rev = () => readWorkItem(store.db, roomId, workItemId).revision;
  const work = () => ({ workItemId, expectedRevision: rev() });
  await requireWrite(owner, "work.proposed", {
    workItemId,
    title: "Verify a disposable worktree change",
    definitionOfDone:
      "Original diff is attached, independently verified and approved against its exact revision.",
    mode: "write",
    accountableMemberId: producer.id,
    verifierMemberId: reviewer.id,
    independentVerificationRequired: true,
    ownerDecisionRequired: true,
    humanDecisionMakerId: "owner",
  });
  store.dmConsents.request(
    roomId,
    "owner",
    producer.id,
    "disposable Phase 0 ask",
  );
  store.dmConsents.decide(roomId, producer.id, "owner", "approve");
  const requestMessageId = randomUUID();
  const goal =
    "Change fixture.txt from before to after in the disposable worktree.";
  const settlement =
    "Return a git diff proving the exact one-line change and the session start timestamp.";
  const request = await requireWrite(owner, "message.posted", {
    messageId: requestMessageId,
    workItemId,
    body: goal + " " + settlement,
    toMemberId: producer.id,
    requestKind: "reply",
  });
  const requestContext = async (key) => {
    const res = await fetch(
      base + "/reply-context?" + new URLSearchParams({ requestMessageId }),
      { headers: { authorization: "Bearer " + key } },
    );
    assert.equal(res.status, 200);
    return res.json();
  };
  observations.askCommitted = Boolean(request.event?.id);
  const dir = process.env.ROOM_SPIKE_HANDOFF;
  async function waitFile(name) {
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      try {
        return await readFile(join(dir, name), "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await delay(80);
    }
    throw new Error("Timed out waiting for Host " + name);
  }
  let wake;
  if (dir) {
    wake = {
      workItemId,
      requestEventId: request.event.id,
      goal,
      settlement,
      recordedAt: request.event.at,
    };
    const pending = join(dir, "ask.pending");
    await writeFile(pending, JSON.stringify(wake), { flag: "wx", mode: 0o600 });
    await rename(pending, join(dir, "ask.json"));
    observations.workItemId = workItemId;
    observations.requestEventId = request.event.id;
  }
  const beforeStart = process.env.ROOM_SPIKE_BEFORE_START === "1";
  if (dir && !beforeStart) {
    step = "await Host activity";
    const activity = JSON.parse(await waitFile("started.json"));
    assert.equal(activity.workItemId, workItemId);
    assert(Number.isFinite(Date.parse(activity.startedAt)));
    observations.hostActivityMs =
      Date.parse(activity.startedAt) - Date.parse(wake.recordedAt);
    assert(
      observations.hostActivityMs >= 0 && observations.hostActivityMs <= 10000,
      "Provider did not start within ten seconds of persisted ask",
    );
    const context = await requestContext(producer.key);
    await requireWrite(producer.key, "reply_request.progressed", {
      requestMessageId,
      expectedRequestRevision: context.request.revision,
      progress: "working",
      note: "Host observed a native provider turn start on this ask",
    });
    const active = await requestContext(owner);
    assert.equal(active.request.progressState, "working");
    observations.requesterObservedActivityMs =
      Date.now() - Date.parse(wake.recordedAt);
    assert(
      observations.requesterObservedActivityMs <= 10000,
      "Requester did not observe ask-specific activity within ten seconds",
    );
  }
  if (!beforeStart) {
    await requireWrite(producer.key, "work.accepted", work());
    await requireWrite(producer.key, "claim.acquired", {
      ...work(),
      repository: "fixtures/project-room",
      ref: "phase0",
      paths: ["fixture.txt"],
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    await requireWrite(producer.key, "work.started", work());
  }
  if (process.env.ROOM_SPIKE_INTERRUPT === "1" || beforeStart) {
    assert(dir);
    const interrupted = JSON.parse(await waitFile("interrupted.json"));
    assert.equal(interrupted.workItemId, workItemId);
    assert.equal(interrupted.requestEventId, wake.requestEventId);
    assert.equal(interrupted.durableFinalAnswers, 0);
    const classification = beforeStart
      ? "failed_before_start"
      : "outcome_unknown";
    assert.equal(interrupted.classification, classification);
    assert.equal(interrupted.providerStarted, !beforeStart);
    if (beforeStart) {
      assert.equal(interrupted.providerAttempts, 0);
      assert(!interrupted.turnId);
    } else {
      assert.equal(interrupted.providerAttempts, 1);
      assert.equal(interrupted.hostStatusAfterKill, "failed");
      assert.equal(interrupted.wakeToNativeTurnMs, observations.hostActivityMs);
      assert(interrupted.turnId && interrupted.threadId && interrupted.runId);
      observations.threadId = interrupted.threadId;
      observations.runId = interrupted.runId;
    }
    observations.providerAttempts = interrupted.providerAttempts;
    observations.durableFinalAnswers = interrupted.durableFinalAnswers;
    const context = await requestContext(producer.key);
    const note = beforeStart
      ? "Host refused the provider request before a native turn started."
      : "Provider interrupted after verified start; outcome unknown. Review the same attempt before retrying.";
    await requireWrite(producer.key, "reply_request.progressed", {
      requestMessageId,
      expectedRequestRevision: context.request.revision,
      progress: "error",
      note,
    });
    const read = await requestContext(owner);
    assert.equal(read.request.progressState, "error");
    assert.equal(read.request.progressNote, note);
    assert.equal(read.request.status, "open");
    observations.interruptionVisibleOnOriginalAsk = classification;
    observations.evidenceOrigin = "Host interruption receipt";
    observations.requesterReadError = true;
  } else {
    if (dir) {
      step = "await Host result";
      body = await waitFile("result.diff");
      assert(
        body.includes("-before") &&
          body.includes("+after") &&
          Buffer.byteLength(body) < 8000,
      );
      const receipt = JSON.parse(await waitFile("host-receipt.json"));
      assert.equal(receipt.askId, workItemId);
      assert.equal(receipt.requestEventId, wake.requestEventId);
      assert.equal(receipt.wakeAt, wake.recordedAt);
      assert.equal(receipt.providerAttempts, 1);
      assert.equal(receipt.providerStatus, "completed");
      assert.equal(receipt.wakeToNativeTurnMs, observations.hostActivityMs);
      assert.equal(
        Date.parse(receipt.nativeTurnStartedAt) - Date.parse(wake.recordedAt),
        observations.hostActivityMs,
      );
      assert.equal(
        receipt.diffSha256,
        createHash("sha256").update(body).digest("hex"),
      );
      assert(receipt.threadId && receipt.runId);
      observations.providerAttempts = receipt.providerAttempts;
      observations.threadId = receipt.threadId;
      observations.runId = receipt.runId;
      observations.diffSha256 = receipt.diffSha256;
      observations.evidenceOrigin = "Host worktree handoff";
    }
    const evidenceMessageId = randomUUID();
    const evidence = await requireWrite(producer.key, "message.posted", {
      messageId: evidenceMessageId,
      workItemId,
      body,
    });
    const version = textVersion(body);
    const completionId = randomUUID();
    const completionData = {
      ...work(),
      evidenceKind: "room_text",
      evidenceMessageId,
      evidenceMessageEventId: evidence.event.id,
      evidenceVersion: version,
      previousCompletionEventId: null,
      producerId: producer.id,
      summary: "Attached disposable diff",
      nextAction: "Review exact diff",
      checksClaimed: [],
    };
    step = "lost confirmation";
    let committed;
    dropProxy = createServer(async (incoming, response) => {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const forwarded = await fetch(base + "/commands", {
        method: "POST",
        headers: {
          authorization: "Bearer " + producer.key,
          "content-type": "application/json",
        },
        body: Buffer.concat(chunks),
      });
      committed = { status: forwarded.status, result: await forwarded.json() };
      response.destroy();
    });
    await new Promise((ok, fail) =>
      dropProxy.once("error", fail).listen(0, "127.0.0.1", ok),
    );
    await assert.rejects(
      fetch("http://127.0.0.1:" + dropProxy.address().port, {
        method: "POST",
        body: JSON.stringify({
          type: "work.completed",
          id: completionId,
          data: completionData,
        }),
      }),
      TypeError,
    );
    assert.equal(committed.status, 201);
    const replay = await post(
      producer.key,
      "work.completed",
      completionData,
      completionId,
    );
    assert.equal(replay.value.duplicate, true);
    assert.equal(replay.value.event.id, committed.result.event.id);
    assert.equal(replay.value.sequence, committed.result.sequence);
    observations.clientConnectionLostAfterCommit = true;
    const receiptCount = store.db
      .prepare(
        "SELECT count(*) AS n FROM commands WHERE room_id=? AND actor_id=? AND id=?",
      )
      .get(roomId, producer.id, completionId).n;
    assert.equal(receiptCount, 1);
    observations.filingReceipts = receiptCount;
    observations.sameEventOnRetry = true;
    const completionEventId = replay.value.event.id;
    const review = await fetch(
      base +
        "/work-result?" +
        new URLSearchParams({ workItemId, completionEventId }),
      { headers: { authorization: "Bearer " + reviewer.key } },
    );
    assert.equal(review.status, 200);
    assert.equal((await review.json()).result.text.body, body);
    await requireWrite(reviewer.key, "verification.recorded", {
      ...work(),
      result: "pass",
      completionEventId,
      evidenceVersion: version,
      summary: "Read the attached diff",
    });
    const reason = "Checked the diff against the disposable change";
    const sourceMessageId = randomUUID();
    await requireWrite(owner, "message.posted", {
      messageId: sourceMessageId,
      workItemId,
      body: reason,
    });
    const decisionData = {
      ...work(),
      completionEventId,
      evidenceVersion: version,
      decision: "approved",
      reason,
      sourceMessageId,
    };
    step = "reject stale owner decision";
    assert.equal(
      (
        await post(owner, "owner.decision_recorded", {
          ...decisionData,
          expectedRevision: decisionData.expectedRevision - 1,
        })
      ).status,
      409,
    );
    observations.staleDecisionHTTP = 409;
    const decision = await requireWrite(
      owner,
      "owner.decision_recorded",
      decisionData,
    );
    assert.equal(decision.event.data.evidenceVersion, version);
    observations.exactDecisionRecorded = true;
    step = "requester read";
    const result = await fetch(
      base +
        "/work-result?" +
        new URLSearchParams({ workItemId, completionEventId }),
      { headers: { authorization: "Bearer " + owner } },
    );
    assert.equal(result.status, 200);
    const selected = await result.json();
    assert.equal(selected.result.text.body, body);
    assert.equal(selected.result.receipt.eventId, completionEventId);
    observations.requesterExactResultHTTP = 200;
    const selectedRequest = await requestContext(producer.key);
    const action = selectedRequest.responseHttpActions.find(
      (action) => action.command.data.responseOutcome === "answered",
    );
    assert(action);
    action.command.data.body =
      "Exact reviewed result " + completionEventId + " " + version;
    await requireWrite(producer.key, action.command.type, action.command.data);
    const requesterRead = await requestContext(owner);
    assert.equal(requesterRead.request.status, "answered");
    observations.originalAskAnswered = true;
  }
  assert.equal(store.db.prepare("PRAGMA quick_check").get().quick_check, "ok");
  observations.finalCopyIntegrity = "ok";
  assert.equal(
    identityFingerprint(store.db),
    originalIdentities,
    "An existing identity or link changed",
  );
  observations.existingIdentityRowsAndLinksPreserved = true;
} catch (error) {
  observations.failure = { step, code: error.code ?? null };
  process.exitCode = 1;
} finally {
  if (dropProxy) {
    dropProxy.closeAllConnections();
    await new Promise((ok) => dropProxy.close(ok));
  }
  if (server) {
    server.closeStreams();
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
  store?.close();
  await rm(privateDir, { recursive: true, force: true });
  observations.disposableCopyRemoved = true;
  console.log(JSON.stringify(observations, null, 2));
}
