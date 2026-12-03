import { useEffect, useRef, useState } from "react";
import type { RoomClient } from "../../../src/client.js";
import { createMemberDisplayNames } from "../../../src/member-display-names.js";
import { TaskCard, type ChatStopControl, type ChatTask } from "../chat-ui/ChatView";

type RequestView = { task: ChatTask; response?: string; revision: number; contextEventId: string };
type SelectedContext = {
  roomId: string;
  viewerId: string;
  request?: { id: string; revision: number; contextEventId: string; requesterId: string; recipientId: string; status: string; responseMessageId?: string };
  current?: { recipientAvailable: boolean };
};
type Opening = { body: string; authorId: string; toMemberId: string; deletedAt?: string };
const controlStates = new Set(["available", "requested", "interrupted", "unconfirmed"]);
const closedLabels = { answered: "Answered", declined: "Declined", cancelled: "Request closed" };
const runLabels = { needs_attention: "Host needs attention", unknown: "Host stopped reporting · outcome unknown",
  result_ready: "Result saved · delivery pending" };

function readControl(value: ChatStopControl | undefined): ChatStopControl | undefined {
  return value && typeof value.id === "string" && value.id && controlStates.has(value.state) ? value : undefined;
}

export function AuthenticatedRequest({ roomId, requestId, client, memberNames }: {
  roomId: string; requestId: string; client: RoomClient; memberNames: ReturnType<typeof createMemberDisplayNames>;
}) {
  const [view, setView] = useState<RequestView>();
  const [status, setStatus] = useState("Opening request…");
  const stop = useRef<((controlId: string) => Promise<void>) | undefined>(undefined);
  const names = useRef(memberNames);
  names.current = memberNames;

  useEffect(() => {
    let active = true, version = 0, currentView: RequestView | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let unavailable = false;
    function paint(next: RequestView | undefined) {
      currentView = next;
      if (active) setView(next);
    }
    function inaccessible(message: string) {
      if (!active) return;
      version++;
      paint(undefined);
      setStatus(message);
    }
    const session = client.session, generation = client.generation;
    function available() { return active && session && client.session === session && generation === client.generation && client.ownsAccountSession(); }
    const query = new URLSearchParams({ requestMessageId: requestId });
    const contextQuery = new URLSearchParams({ requestMessageId: requestId, view: "compact", limit: "1" });
    let details: { sequence: number; context: SelectedContext; opening: Opening; response?: string } | undefined;
    async function observe() {
      if (!available()) return;
      const readVersion = version;
      const identity = client.session;
      const sequence = client.sequence;
      const context: SelectedContext = details?.sequence === sequence ? details.context : await client.request(client.path(`/reply-context?${contextQuery}`), { fresh: true });
      if (!available() || identity !== client.session || readVersion !== version) return;
      const request = context.request;
      if (!client.ownsResponse(context, identity) || request?.id !== requestId || !Number.isSafeInteger(request.revision) ||
        typeof request.contextEventId !== "string" || ![request.requesterId, request.recipientId].includes(identity.member.id)) {
        inaccessible("Request unavailable.");
        return;
      }
      const opening: Opening | undefined = details?.sequence === sequence ? details.opening
        : (await client.conversation({ messageId: requestId, limit: 1, fresh: true })).messages?.[0];
      let response = details?.sequence === sequence ? details.response : undefined;
      if (details?.sequence !== sequence && request.status === "answered" && request.responseMessageId) {
        const answer = (await client.conversation({ messageId: request.responseMessageId, limit: 1, fresh: true })).messages?.[0];
        if (answer?.authorId === request.recipientId && answer.toMemberId === request.requesterId && !answer.deletedAt && typeof answer.body === "string")
          response = answer.body;
      }
      const observation = request.status === "open" && client.sectionAvailability("requestRuns")?.available !== false
        ? await client.request(client.path(`/request-runs?${query}`), { fresh: true }) : null;
      if (!available() || identity !== client.session || readVersion !== version) return;
      if (!opening || opening.deletedAt || typeof opening.body !== "string" || opening.authorId !== request.requesterId || opening.toMemberId !== request.recipientId) {
        inaccessible("Request unavailable.");
        return;
      }
      if (observation && (observation.contractVersion !== 1 || observation.roomId !== roomId || observation.viewerId !== identity.member.id ||
        !observation.runs || Object.keys(observation.runs).some(id => id !== requestId))) throw Error("Run unavailable");
      const candidate = observation?.runs[requestId];
      const run = candidate?.requestRevision === request.revision && candidate.requestContext === request.contextEventId ? candidate : undefined;
      details = candidate && !run ? undefined : { sequence, context, opening, response };
      const control = request.requesterId === identity.member.id && identity.member.kind === "human" ? readControl(run?.control) : undefined;
      let statusLabel = closedLabels[request.status as keyof typeof closedLabels];
      if (!statusLabel) {
        if (context.current?.recipientAvailable === false) statusLabel = "Recipient unavailable";
        else if (run?.state === "working") statusLabel = Number.isSafeInteger(run.firstActivityAt) ? "Agent started" : "Host picked up request";
        else statusLabel = runLabels[run?.state as keyof typeof runLabels] ?? "Reply requested";
      }
      paint({ response, revision: request.revision, contextEventId: request.contextEventId,
        task: { state: "queued", title: "Reply request", agent: names.current(request.recipientId),
          message: opening.body, statusLabel, ...(control ? { control } : {}) } });
    }
    async function refresh() {
      try { if (!document.hidden) await observe(); }
      catch (error) {
        const authError = error as { status?: number; code?: string };
        if (authError.status === 401 || authError.code === "session_binding_changed") client.endAccess();
        else {
          unavailable = authError.status === 403 || authError.status === 404;
          inaccessible("Request unavailable.");
        }
      } finally {
        if (available() && !unavailable) refreshTimer = setTimeout(() => void refresh(), 2500);
      }
    }
    stop.current = async controlId => {
      const sent = currentView;
      if (!available() || sent?.task.control?.id !== controlId || sent.task.control.state !== "available") throw Error("Stop unavailable");
      const identity = client.session;
      const writeVersion = ++version;
      try {
        const receipt = await client.request(client.path("/request-runs"), { method: "POST", data: {
          action: "stop", requestMessageId: requestId, controlId,
          expectedRequestRevision: sent.revision, contextEventId: sent.contextEventId,
        } });
        if (!available() || client.session !== identity || version !== writeVersion || currentView?.revision !== sent.revision ||
          currentView.contextEventId !== sent.contextEventId) return;
        const control = readControl(receipt.control);
        if (receipt.contractVersion !== 1 || receipt.roomId !== roomId || receipt.viewerId !== identity.member.id ||
          receipt.requestMessageId !== requestId || control?.id !== controlId || control.state === "available") throw Error("Stop unconfirmed");
        ++version;
        if (currentView.task.control?.state === "available") paint({ ...currentView, task: { ...currentView.task, control } });
      } catch (error) {
        const failure = error as { status?: number; code?: string };
        if (failure.status === 401 || failure.code === "session_binding_changed") client.endAccess();
        else if (failure.status === 409 && version === writeVersion && currentView?.revision === sent.revision) {
          ++version;
          details = undefined;
          if (currentView.task.control?.id === controlId) paint({ ...currentView, task: { ...currentView.task, control: undefined } });
        }
        throw error;
      }
    };
    void refresh();
    return () => { active = false; stop.current = undefined; clearTimeout(refreshTimer); };
  }, [client, roomId, requestId]);

  return <div className="room-chat room-request-content">
    {view ? <TaskCard task={view.task} onStop={controlId => stop.current?.(controlId)}>
      <p className="room-authenticated-opening">{view.task.message}</p>
    </TaskCard> : <p role="status">{status}</p>}
    {view?.task.control?.state === "available" && <p className="room-chat-hint">Stopping the agent keeps the request open.</p>}
    {view?.response && <section className="room-request-answer" aria-label="Agent reply">
      <strong>{view.task.agent}</strong><p className="room-authenticated-opening">{view.response}</p>
    </section>}
  </div>;
}
