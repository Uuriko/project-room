import { createHash } from "node:crypto";
import { validId } from "../../src/events.js";
import {
  isRequestEligible,
  openRequestJournal,
} from "../../client/request-runner.mjs";
import { HubClient } from "./hub-client.mjs";
import { admitDecisionRole, executionPointer, continuePrimaryDecision, assignedReview } from "./decision-continuation.mjs";
import { runHostAsk } from "./host-runner.mjs";

const ignored = reason => ({status:"not_selected",reason,acknowledge:false});

// Callback for an already configured receiver. A pointer carries no execution
// authority. The receiver owns its lease and acknowledgement after this returns.
export async function dispatchScopedWake({ connection, config, wake, signal }) {
  if (
    config.origin !== connection.origin ||
    config.roomId !== connection.roomId ||
    config.memberId !== connection.memberId ||
    !Array.isArray(config.allowedRequesterIds) ||
    !config.allowedRequesterIds.length ||
    !config.allowedRequesterIds.every(validId) ||
    !Object.hasOwn(config, "workItemId")
  )
    throw new Error("Incomplete scoped Host binding");
  if (
    !["dm", "mention"].includes(wake?.kind) ||
    wake.roomId !== config.roomId ||
    !validId(wake.messageId) ||
    !validId(wake.signalId) ||
    (wake.requestId != null && wake.requestId !== wake.messageId)
  )
    return ignored("not_an_opening_pointer");
  signal?.throwIfAborted();
  const client = new HubClient(connection);
  let selected;
  try {
    selected = await client.readAsk(wake.messageId);
  } catch (error) {
    if (error.status === 404 && error.code === "reply_request_not_found")
      return ignored("no_formal_ask");
    throw error;
  }
  const { request } = selected;
  if (!config.allowedRequesterIds.includes(request.requesterId))
    return ignored("requester_not_allowed");
  if (
    request.recipientId !== config.memberId ||
    request.workItemId !== config.workItemId ||
    !validId(request.openingEventId) ||
    !validId(selected.roomCreatedEventId)
  )
    return ignored("outside_work_scope");
  let role, review;
  if (config.followDecisionActions === true) {
    const pointer = executionPointer(selected,config);
    if (pointer?.askId === request.id && ["dispatch_fix","return_result"].includes(pointer.body.action)) {
      const result = await continuePrimaryDecision({client,config,askId:request.id});
      return {...result,acknowledge:result.status === "answered"};
    }
    if (pointer) role = await admitDecisionRole({client,config,selected});
    review=assignedReview(selected,config);
    // A decision-only receiver never launches a general agent on a pending,
    // impersonated, superseded or withdrawn role assignment.
    if (!role && !review && request.status === "open") {
      try {
        const gate = await client.readDecisionGate(request.id);
        if (gate?.askId === request.id && gate.assignedWorkflow === true && gate.viewerId === config.memberId)
          return {status:"enrolled",acknowledge:true};
      } catch (error) { if (error.status !== 404) throw error; }
      return ignored("decision_not_actionable");
    }
  }
  return dispatchSelectedHost({client,config,selected,role,review,signal});
}

export async function dispatchSelectedHost({client,config,selected,role,review,signal}) {
  const request=selected.request;
  const opening = createHash("sha256")
    .update(
      JSON.stringify([
        config.origin,
        config.roomId,
        config.memberId,
        selected.roomCreatedEventId,
        request.openingEventId,
        request.id,
      ]),
    )
    .digest("hex");
  // Save the original answer basis. A repeated wake after reply delivery sees
  // a closed Ask whose revision no longer describes the first invocation.
  const journal = openRequestJournal(config.journal);
  let basis;
  try {
    journal.exec(
      "CREATE TABLE IF NOT EXISTS scoped_wake_bases (opening TEXT PRIMARY KEY, basis TEXT NOT NULL)",
    );
    const read = () =>
      journal
        .prepare("SELECT basis FROM scoped_wake_bases WHERE opening=?")
        .get(opening);
    const previous = read();
    // Basis persistence precedes execution admission. If uptake stopped between
    // those commits, current blockers still apply to the fresh execution.
    if (
      !previous ||
      (request.status === "open" && !selected.current?.hostAttempt)
    ) {
      if (!selected.current?.answerBasis) return ignored("ask_unavailable");
      const work = await client.agentWork();
      const queued = work.requests.find((item) => item.id === request.id);
      if (
        !queued ||
        queued.requesterId !== request.requesterId ||
        queued.revision !== request.revision ||
        !isRequestEligible(queued, {
          owned: Object.hasOwn(work.runs, request.id),
          blocked: Object.hasOwn(work.blockedBy ?? {}, request.id),
          runState: work.runs[request.id]?.state,
          hasPendingDelivery: false,
        })
      )
        return ignored("not_available_for_dispatch");
    }
    if (!previous && request.status !== "open") return ignored("already_settled");
    if (!previous) {
      const initial = {
        requestMessageId: request.id,
        attemptId: "wake-" + opening,
        expectedRequestRevision: request.revision,
        contextEventId: request.contextEventId,
        ...(role ? {decisionRole:role} : {}),
        ...(review ? {decisionAssignment:review} : {}),
      };
      journal
        .prepare(
          "INSERT INTO scoped_wake_bases(opening,basis) VALUES(?,?) ON CONFLICT DO NOTHING",
        )
        .run(opening, JSON.stringify(initial));
    }
    basis = JSON.parse((previous ?? read()).basis);
  } finally {
    journal.close();
  }
  signal?.throwIfAborted();
  if (config.followDecisionActions === true && !basis.decisionRole && !basis.decisionAssignment) return ignored("no_decision_admission");
  const result = await runHostAsk({ client, config, basis, signal });
  return { ...result, acknowledge: ["delivered","superseded"].includes(result.status) };
}
