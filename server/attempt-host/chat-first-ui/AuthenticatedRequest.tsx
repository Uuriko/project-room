import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RoomClient } from "../../../src/client.js";
import { createMemberDisplayNames } from "../../../src/member-display-names.js";
import { resultCodeDivider } from "../../../src/work-packet.js";
import { TaskCard, type ChatStopControl, type ChatTask } from "../chat-ui/ChatView";
import type { RequestResult } from "./AuthenticatedRoom";
import { MarkdownResult } from "./MarkdownResult";
import { PrivateResultAcceptance } from "./PrivateResultAcceptance";
import { PrivateResultFeedback, type FeedbackLineSelection } from "./PrivateResultFeedback";

const SubmittedCodeDiff = lazy(() => import("./SubmittedCodeDiff").then(module => ({ default: module.SubmittedCodeDiff })));

type RequestView = { task: ChatTask; response?: string; revision: number; contextEventId: string;
  workItemId?: string; linkedResult?: RequestResult; feedbackTo?: string };
type SelectedContext = {
  roomId: string;
  viewerId: string;
  request?: { id: string; revision: number; contextEventId: string; requesterId: string; recipientId: string;
    status: string; responseMessageId?: string; workItemId?: string };
  current?: { recipientAvailable: boolean; workItemId?: string };
  preparation?: { work?: { id: string; receipt?: { eventId: string; evidenceVersion: string; nativeText?: object } } };
};
type Opening = { body: string; authorId: string; toMemberId: string; deletedAt?: string; workItemId?: string };
const controlStates = new Set(["available", "requested", "interrupted", "unconfirmed"]);
const closedLabels = { answered: "Answered", declined: "Declined", cancelled: "Request closed" };
const runLabels = { needs_attention: "Host needs attention", unknown: "Host stopped reporting · outcome unknown",
  result_ready: "Saved on host · delivery pending" };

function readControl(value: ChatStopControl | undefined): ChatStopControl | undefined {
  return value && typeof value.id === "string" && value.id && controlStates.has(value.state) ? value : undefined;
}

export function AuthenticatedRequest({ roomId, requestId, client, memberNames, result, onSelectResult }: {
  roomId: string; requestId: string; client: RoomClient; memberNames: ReturnType<typeof createMemberDisplayNames>;
  result: RequestResult | null; onSelectResult: (result: RequestResult) => void;
}) {
  const [view, setView] = useState<RequestView>();
  const [status, setStatus] = useState("Opening request…");
  const stop = useRef<((controlId: string) => Promise<void>) | undefined>(undefined);
  const names = useRef(memberNames);
  names.current = memberNames;
  const launchResult = useRef<HTMLButtonElement>(null);
  const requestContent = useRef<HTMLDivElement>(null);
  const hasView = Boolean(view);
  useLayoutEffect(() => {
    if (result || !hasView) return;
    const pendingReturn = history.state?.roomResultReturn;
    if (pendingReturn?.requestId !== requestId) return;
    const scroller = requestContent.current?.closest<HTMLElement>(".room-live-request");
    const active = globalThis.document.activeElement;
    if (active !== globalThis.document.body && active !== scroller) return;
    if (scroller && Number.isFinite(pendingReturn.scrollTop)) scroller.scrollTop = pendingReturn.scrollTop;
    (launchResult.current ?? scroller)?.focus({ preventScroll: true });
  }, [result, hasView, requestId]);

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
    let details: { sequence: number; context: SelectedContext; opening: Opening; response?: string;
      linkedResult?: RequestResult; checkedLinkedResult: boolean } | undefined;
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
      const work = context.preparation?.work;
      const workItemId = request.workItemId && request.workItemId === context.current?.workItemId &&
        request.workItemId === work?.id && request.workItemId === opening.workItemId ? request.workItemId : undefined;
      const receipt = work?.receipt;
      const cached = details?.sequence === sequence ? details : undefined;
      let linkedResult = cached?.linkedResult;
      let checkedLinkedResult = cached?.checkedLinkedResult ?? false;
      if (!checkedLinkedResult && workItemId && receipt?.nativeText && receipt.eventId) {
        try {
          const value = await client.workResult(workItemId, { completionEventId: receipt.eventId });
          checkedLinkedResult = true;
          if (value?.result.kind === "room_text" && typeof value.result.text.body === "string" &&
            value.result.receipt.evidenceVersion === receipt.evidenceVersion) linkedResult = { workItemId, completionEventId: receipt.eventId };
        } catch (cause) {
          // Keep the request readable and try again when an evidence read failed transiently.
          const { status } = cause as { status?: number };
          checkedLinkedResult = status === 403 || status === 404 || status === 422;
        }
        if (!available() || readVersion !== version) return;
      }
      const candidate = observation?.runs[requestId];
      const run = candidate?.requestRevision === request.revision && candidate.requestContext === request.contextEventId ? candidate : undefined;
      details = candidate && !run ? undefined : { sequence, context, opening, response, linkedResult, checkedLinkedResult };
      const control = request.requesterId === identity.member.id && identity.member.kind === "human" ? readControl(run?.control) : undefined;
      let statusLabel = closedLabels[request.status as keyof typeof closedLabels];
      if (!statusLabel) {
        if (context.current?.recipientAvailable === false) statusLabel = "Recipient unavailable";
        else if (run?.state === "working") statusLabel = Number.isSafeInteger(run.firstActivityAt) ? "Agent started" : "Host picked up request";
        else statusLabel = runLabels[run?.state as keyof typeof runLabels] ?? "Reply requested";
      }
      const feedbackTo = identity.member.kind === "human" && request.requesterId === identity.member.id &&
        context.current?.recipientAvailable && ["open", "answered"].includes(request.status) ? request.recipientId : undefined;
      paint({ response, workItemId, linkedResult, feedbackTo, revision: request.revision, contextEventId: request.contextEventId,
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

  const linked = view?.linkedResult;
  return <>
    <div ref={requestContent} className="room-request-content" hidden={Boolean(result)}>
      <div className="room-chat">
        {view ? <TaskCard task={view.task} onStop={controlId => stop.current?.(controlId)}>
          <p className="room-authenticated-opening">{view.task.message}</p>
        </TaskCard> : <p role="status">{status}</p>}
        {view?.task.control?.state === "available" && <p className="room-chat-hint">Stopping the agent keeps the request open.</p>}
        {view?.response && <section className="room-request-answer" aria-label="Agent reply">
          <strong>{view.task.agent}</strong><p className="room-authenticated-opening">{view.response}</p>
        </section>}
        {linked && <div><button ref={launchResult} className="room-result-link" type="button" onClick={() => {
          const scrollTop = launchResult.current?.closest(".room-live-request")?.scrollTop ?? 0;
          history.replaceState({ ...history.state, roomResultReturn: { requestId, scrollTop } }, "");
          onSelectResult(linked);
        }}>View linked result</button></div>}
      </div>
    </div>
    {result && (view?.workItemId === result.workItemId
      ? <SelectedDocument key={result.completionEventId} client={client} result={result}
        memberNames={memberNames} onSelectResult={onSelectResult}
        feedback={view.feedbackTo ? { requestId, recipientId: view.feedbackTo } : undefined} />
      : <p className="room-request-content" role="status">{!view && status === "Opening request…" ? "Opening result…" : "Result unavailable."}</p>)}
  </>;
}

export function SelectedDocument({ client, result, memberNames, onSelectResult, feedback }: {
  client: RoomClient; result: RequestResult; memberNames: ReturnType<typeof createMemberDisplayNames>;
  onSelectResult: (result: RequestResult) => void;
  feedback?: { requestId: string; recipientId: string };
}) {
  const [document, setDocument] = useState<{ body: string; summary: string; reporterId: string; latest: string | null;
    messageId: string; workRevision: number; authorId: string; evidenceVersion: string;
    acceptance?: { recipientId: string; available: boolean }; approved: boolean }>();
  const [status, setStatus] = useState("Opening result…");
  const [selectedLine, setSelectedLine] = useState<FeedbackLineSelection>();
  const article = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const acceptanceStatus = useRef<HTMLParagraphElement>(null);
  const firstSelection = useRef(true);
  useLayoutEffect(() => {
    const target = heading.current ?? notice.current;
    const active = target?.ownerDocument.activeElement;
    if (active && (firstSelection.current || active === target?.ownerDocument.body || article.current?.contains(active))) {
      target?.focus();
    }
    firstSelection.current = false;
  }, [Boolean(document)]);
  const { workItemId, completionEventId } = result;
  useEffect(() => {
    const session = client.session;
    const generation = client.generation;
    let active = true, timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => active && session === client.session && generation === client.generation && client.ownsAccountSession();
    async function read() {
      try {
        const value = await client.workResult(workItemId, { completionEventId });
        if (!current()) return;
        if (value?.result.kind !== "room_text" || typeof value.result.text.body !== "string") {
          setDocument(undefined);
          setStatus("Result unavailable.");
        } else {
          const { body, messageId, postedById: authorId, evidenceVersion } = value.result.text;
          const { summary, reportedById: reporterId } = value.result.receipt;
          const { workRevision } = value.current;
          const latest = value.selection.status === "historical" ? value.current.completionEventId : null;
          const acceptance = value.privateAcceptance;
          const approved = Boolean(value.approval);
          setDocument(previous => previous?.body === body && previous.summary === summary &&
            previous.reporterId === reporterId && previous.latest === latest && previous.workRevision === workRevision &&
            previous.messageId === messageId && previous.authorId === authorId && previous.evidenceVersion === evidenceVersion &&
            previous.approved === approved && previous.acceptance?.recipientId === acceptance?.recipientId &&
            previous.acceptance?.available === acceptance?.available
            ? previous : { body, summary, reporterId, latest, messageId, workRevision, authorId, evidenceVersion, acceptance, approved });
        }
      } catch {
        if (!current()) return;
        setDocument(undefined);
        setStatus("Result unavailable.");
      } finally {
        if (current()) timer = setTimeout(() => void read(), 2500);
      }
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [client, workItemId, completionEventId]);
  const canSendFeedback = feedback && feedback.recipientId === document?.authorId;
  const body = document?.body ?? "";
  const codeBoundary = body.indexOf(resultCodeDivider);
  const codeDescription = codeBoundary >= 0 ? body.slice(0, codeBoundary).trim() : "";
  const firstLine = codeDescription.split("\n", 1)[0];
  const codeTitle = /^[\p{L}\p{N}][^\r\n`<>\[\]*]{0,119}$/u.test(firstLine.trim()) ? firstLine.trim() : null;
  const description = codeTitle ? codeDescription.slice(firstLine.length).trimStart() : codeDescription;
  return <article ref={article} className="room-request-content room-linked-document">
    {document ? <>
      <h2 ref={heading} tabIndex={-1}>{codeTitle ?? document.summary}</h2>
      <p ref={acceptanceStatus} tabIndex={-1} role="status"><span>{document.latest ? "Earlier submission" : "Current submission"}</span>
        {" · Reported by "}{memberNames(document.reporterId)}
        {document.approved && <>{" · "}<span>Accepted</span></>}</p>
      {document.latest && <button className="room-result-link" type="button"
        onClick={() => onSelectResult({ workItemId, completionEventId: document.latest! })}>View latest</button>}
      {codeBoundary >= 0 ?
        <Suspense fallback={<p role="status">Opening code changes…</p>}>
          <SubmittedCodeDiff body={document.body} description={description} client={client} messageId={document.messageId} authorId={document.authorId}
            onSelectLine={canSendFeedback && !document.latest ? (comment, trigger) => setSelectedLine({ comment, trigger }) : undefined} />
        </Suspense> : <MarkdownResult body={document.body} />}
      {document.acceptance && <PrivateResultAcceptance client={client} source={result}
        recipientName={memberNames(document.acceptance.recipientId)} expectedRevision={document.workRevision}
        evidenceVersion={document.evidenceVersion} available={document.acceptance.available} accepted={document.approved}
        focusAccepted={() => acceptanceStatus.current?.focus()} />}
      {canSendFeedback && <PrivateResultFeedback client={client} source={result}
        requestId={feedback.requestId} recipientId={feedback.recipientId} recipientName={memberNames(feedback.recipientId)}
        evidenceMessageId={document.messageId} evidenceVersion={document.evidenceVersion} workRevision={document.workRevision}
        historical={Boolean(document.latest)} selectedLine={selectedLine} />}
    </> : <p ref={notice} tabIndex={-1} role="status">{status}</p>}
  </article>;
}
