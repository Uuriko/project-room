import { createHash } from "node:crypto";
import { RoomAgentClient } from "../../client/room-agent.mjs";
import { buildReplyCommand } from "../../client/reply-actions.mjs";
import { confirmsAgentCommand } from "../../client/work-actions.mjs";
import { validId } from "../../src/events.js";

export class HubError extends Error {
  constructor(status, code) {
    super(`Room Hub: ${code}`);
    this.status = status;
    this.code = code;
  }
}

function commandId(basis, action) {
  const values = [
    basis.requestMessageId,
    basis.attemptId,
    basis.expectedRequestRevision,
    basis.contextEventId,
    action,
  ];
  return (
    "host-" + createHash("sha256").update(JSON.stringify(values)).digest("hex")
  );
}

function runInput(basis, action) {
  const {
    requestMessageId,
    attemptId,
    expectedRequestRevision,
    contextEventId,
  } = basis;
  if (
    ![requestMessageId, attemptId, contextEventId].every(validId) ||
    !Number.isSafeInteger(expectedRequestRevision) ||
    expectedRequestRevision < 0
  )
    throw new HubError(422, "invalid_host_basis");
  return {
    requestMessageId,
    attemptId,
    expectedRequestRevision,
    contextEventId,
    action,
  };
}

export class HubClient {
  #agent;
  #timeout;
  constructor({
    origin,
    roomId,
    token,
    memberId,
    timeoutMs = 10000,
    fetch: fetchImpl = globalThis.fetch,
  }) {
    if (
      !validId(memberId) ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2147483647
    )
      throw new HubError(422, "invalid_hub_connection");
    try {
      this.#agent = new RoomAgentClient({
        origin,
        roomId,
        token,
        memberId,
        fetchImpl,
      });
    } catch {
      throw new HubError(422, "invalid_hub_connection");
    }
    Object.defineProperties(this, {
      origin: { value: origin, enumerable: true },
      roomId: { value: roomId, enumerable: true },
      memberId: { value: memberId, enumerable: true },
    });
    this.#timeout = timeoutMs;
  }
  async #call(operation, signal = AbortSignal.timeout(this.#timeout)) {
    try {
      return await operation(signal);
    } catch (error) {
      if (error?.status && error?.code)
        throw new HubError(error.status, error.code);
      throw new HubError(
        0,
        signal.aborted ? "hub_timeout" : "hub_response_unconfirmed",
      );
    }
  }

  agentWork() { return this.#call(signal => this.#agent.agentWork({signal})); }
  listDecisionWork() { return this.#call(signal => this.#agent.listDecisionWork({signal})); }
  advanceDecisionAssignments(askId,revision) {
    return this.#call(signal => this.#agent.advanceDecisionAssignments(askId,revision,{signal}));
  }
  readDecisionGate(askId) {
    return this.#call(signal => this.#agent.readDecisionGate(askId,{signal}));
  }
  actOnDecision(askId, body) {
    return this.#call(signal => this.#agent.actOnDecision(askId,body,{signal}));
  }
  readDecisionAsk(requestMessageId) {
    return this.#call(signal => this.#agent.replyContext(requestMessageId,{view:"compact",limit:1,signal}));
  }
  async readAsk(requestMessageId) {
    if (!validId(requestMessageId))
      throw new HubError(422, "invalid_request_message_id");
    const items = [],
      cursors = new Set();
    const signal = AbortSignal.timeout(this.#timeout);
    let cursor;
    for (;;) {
      const result = await this.#call(
        (signal) =>
          this.#agent.replyContext(requestMessageId, {
            signal,
            limit: 50,
            ...(cursor && { cursor }),
          }),
        signal,
      );
      if (
        result?.request?.id !== requestMessageId ||
        !Array.isArray(result.page?.items)
      )
        throw new HubError(502, "unexpected_hub_read");
      items.push(...result.page.items);
      if (!result.page.hasMore) {
        const opening = items.find(
          (item) =>
            item.kind === "opened" &&
            item.eventId === result.request.openingEventId,
        );
        return {
          ...result,
          openingBody: opening?.message?.body ?? null,
          page: { ...result.page, items },
        };
      }
      cursor = result.page.nextCursor;
      if (!cursor || cursors.has(cursor))
        throw new HubError(502, "invalid_hub_cursor");
      cursors.add(cursor);
    }
  }

  // Even an exact repeat of an existing claim returns 409. A fresh claim succeeds
  // once; a lost response must never be interpreted as permission to start again.
  async reserve(basis) {
    return this.#run(basis, "claim");
  }
  async reportRun(basis, action) {
    if (
      !["working", "result_ready", "needs_attention", "delivered"].includes(
        action,
      )
    )
      throw new HubError(422, "invalid_host_state");
    return this.#run(basis, action);
  }
  async #run(basis, action) {
    const input = runInput(basis, action);
    if (action === "result_ready" || action === "needs_attention")
      input.requireCurrentContext = true;
    return this.#call((signal) => this.#agent.requestRuns(input, { signal }));
  }

  async reportProgress(basis, progress, note, observationId) {
    if (observationId !== undefined && !validId(observationId))
      throw new HubError(422, "invalid_observation_id");
    const { requestMessageId, expectedRequestRevision, contextEventId } =
      runInput(basis, "working");
    const command = {
      id: commandId(
        basis,
        observationId === undefined ? progress : [progress, observationId],
      ),
      type: "reply_request.progressed",
      data: {
        requestMessageId,
        expectedRequestRevision,
        ifCurrentContextEventId: contextEventId,
        progress,
        ...(note !== undefined && { note }),
      },
    };
    return this.#command(command);
  }

  prepareAnswer(selected, basis, body) {
    runInput(basis, "result_ready");
    const request = selected?.request,
      answerBasis = selected?.current?.answerBasis;
    if (
      !request ||
      request.id !== basis.requestMessageId ||
      selected.viewerId !== request.recipientId ||
      selected.viewerId !== this.memberId ||
      selected.roomId !== this.roomId ||
      selected.page?.hasMore ||
      request.status !== "open" ||
      !answerBasis ||
      answerBasis.expectedRequestRevision !== basis.expectedRequestRevision ||
      answerBasis.contextEventId !== basis.contextEventId
    )
      throw new HubError(409, "request_context_changed");
    return buildReplyCommand(
      { roomId: this.roomId, memberId: request.recipientId },
      "room_respond_to_request",
      {
        requestId: commandId(basis, "answer"),
        body,
        responseToRequestId: request.id,
        responseOutcome: "answered",
        toMemberId: request.requesterId,
        workItemId: request.workItemId,
        ...answerBasis,
      },
    );
  }
  // Persist the prepared command before sending; retry its original bytes even
  // if a subsequent read omits the action because the answer already landed.
  async submitAnswer(command) {
    if (
      command?.type !== "message.posted" ||
      command.data?.responseOutcome !== "answered"
    )
      throw new HubError(422, "invalid_host_answer");
    return this.#command(command);
  }
  async #command(command) {
    const receipt = await this.#call((signal) =>
      this.#agent.command(command, { signal }),
    );
    if (!confirmsAgentCommand(receipt, command, this))
      throw new HubError(502, "unexpected_command_receipt");
    return receipt;
  }
}
