import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AccountClient } from "../../../src/account-client.js";
import { draftCommand, draftRefused, RoomClient } from "../../../src/client.js";
import { draftRecoveryScope } from "../../../src/conversation.js";
import { DM_CONSENT_REFUSAL_CODES } from "../../../src/dm-consents.js";
import { createMemberDisplayNames } from "../../../src/member-display-names.js";
import { confirmsReplyCommand, replyDraftData } from "../../../src/reply-requests.js";
import { confirmsWorkAction } from "../../../src/workflow.js";
import { ChatView, clearChatDraft, type ChatAgent } from "../chat-ui/ChatView";
import { RoomTimeline, type ReplySource } from "./RoomTimeline";
import type { RequestResult } from "./AuthenticatedRoom";
import { exactResultHref } from "../../../src/record-link.js";
import { validId } from "../../../src/events.js";

type MessageData = { messageId: string; body: string; channelId: "general" };
type MessageCommand = { id: string; type: "message.posted"; data: MessageData &
  ({ requestKind?: never; toMemberId?: never; sharedAgentId?: string; replyToId?: string }
   | { toMemberId: string; replyToId: null; requestKind: "reply"; sharedAgentId?: never }) };
type Audience = "room" | "shared" | "agent";
const destinations = [
  { value: "room", option: "Room message", label: "In #general" },
  { value: "shared", option: "Ask in room", label: "In #general" },
  { value: "agent", option: "Private ask", label: "Private" },
] as const;
type View = {
  title: string; agents: ChatAgent[]; scope: string; canSend: boolean; sequence: number;
  name: ReturnType<typeof createMemberDisplayNames>;
  requests: { id: string; label: string; summary?: string }[];
};
type PreviewRequest = { id: string; requesterId: string; recipientId: string; createdAt: string };
const AuthenticatedRequest = lazy(() => import("./AuthenticatedRequest").then(module => ({ default: module.AuthenticatedRequest })));
const SelectedDocument = lazy(() => import("./AuthenticatedRequest").then(module => ({ default: module.SelectedDocument })));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function readPending(key: string): MessageCommand | undefined {
  try {
    const command = JSON.parse(sessionStorage.getItem(key) ?? "null");
    const data = command?.data;
    if (command?.type !== "message.posted" || !uuid.test(command.id) || !data ||
      !uuid.test(data.messageId) || typeof data.body !== "string" || !data.body.trim() ||
      data.channelId !== "general" || Object.keys(command).length !== 3) return;
    if (Object.keys(data).length === 3 || (Object.keys(data).length === 4 && (validId(data.sharedAgentId) || validId(data.replyToId)))
      || (Object.keys(data).length === 5 && validId(data.sharedAgentId) && validId(data.replyToId))
      || (data.requestKind === "reply" && typeof data.toMemberId === "string" &&
      data.replyToId === null && Object.keys(data).length === 6)) return command;
  } catch { /* Tab storage is optional. */ }
}

function savePending(key: string, command?: MessageCommand) {
  try {
    if (command) sessionStorage.setItem(key, JSON.stringify(command));
    else sessionStorage.removeItem(key);
  } catch { /* Keep the original command in memory when storage is unavailable. */ }
}

function DestinationControl({ audience, disabled, onChoose }: {
  audience: Audience; disabled?: boolean; onChoose: (next: Audience) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const active = destinations.find(option => option.value === audience)!;
  const expanded = open && !disabled;

  useLayoutEffect(() => {
    if (expanded) selected.current?.focus({ preventScroll: true });
  }, [expanded]);

  return <div className="room-composer-destination"
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (!expanded || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }}>
    <button ref={trigger} type="button" className="room-destination-trigger"
      aria-label="Message destination" aria-describedby={`${id}-current`}
      aria-expanded={expanded} aria-controls={expanded ? id : undefined} disabled={disabled}
      onClick={() => setOpen(value => !value)}>
      <span id={`${id}-current`}>{active.label}</span>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>
    {expanded && <div id={id} className="room-destination-options" role="group" aria-label="Message destination">
      {destinations.map(({ value, option }) => <button key={value} type="button"
        ref={value === audience ? selected : undefined} aria-pressed={value === audience}
        onClick={() => { setOpen(false); onChoose(value); }}>
        {option}
      </button>)}
    </div>}
  </div>;
}

export function AuthenticatedComposer({ roomId, requestId, result, onSelectRequest, onSelectResult }: {
  roomId: string; requestId: string | null; result: RequestResult | null;
  onSelectRequest: (requestId: string | null) => void; onSelectResult: (result: RequestResult | null) => void;
}) {
  const [view, setView] = useState<View>();
  const [status, setStatus] = useState("Opening the room…");
  const [audience, setAudience] = useState<Audience>("room");
  const [pending, setPending] = useState<MessageCommand>();
  const [posting, setPosting] = useState(false);
  const replyContextId = useId();
  const [replySource, setReplySource] = useState<ReplySource>();
  const replyReturn = useRef<string | undefined>(undefined);
  const focusAudience = useRef(false);
  const clientRef = useRef<RoomClient | undefined>(undefined);
  const current = useRef<View | undefined>(undefined);
  const busy = useRef(false);
  const workspace = useRef<HTMLDivElement>(null);
  const selectedPanel = useRef<HTMLElement>(null);
  const historyTrigger = useRef<HTMLElement>(null);
  const returnTo = useRef<{ focus: HTMLElement | null; editor?: HTMLTextAreaElement; start?: number; end?: number;
    direction?: "forward" | "backward" | "none"; scroll?: HTMLElement; top?: number } | undefined>(undefined);

  useEffect(() => {
    setReplySource(undefined);
    const accountClient = new AccountClient();
    let active = true, restored = false;
    let latest: { state: { room: { title: string; archivedAt?: string }; replyRequests?: Record<string, PreviewRequest>;
      messages?: { id: string; body: string; deletedAt?: string }[]; members: Record<string, {
      id: string; displayName: string; kind: string; active?: boolean; identityRevoked?: boolean;
    }> } } | undefined;
    function paint() {
      const identity = client.session;
      const scope = draftRecoveryScope(identity);
      if (!active || !restored || !identity || !scope || !latest) return;
      const { room, members, replyRequests, messages } = latest.state;
      const displayName = createMemberDisplayNames(members);
      const agents = Object.values(members).filter(member => member.kind === "agent" && member.id !== identity.member.id)
        .map(member => ({ seatId: member.id, name: displayName(member.id), available: member.active !== false && member.identityRevoked !== true }));
      const viewer = identity.member.id;
      const byId = new Map(messages?.filter(message => !message.deletedAt).map(message => [message.id, message.body]));
      const requests = Object.values(replyRequests ?? {}).filter(request => [request.requesterId, request.recipientId].includes(viewer))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12).map(request => ({
          id: request.id, label: request.requesterId === viewer ? `To ${displayName(request.recipientId)}` : `From ${displayName(request.requesterId)}`,
          summary: byId.get(request.id)?.replace(/\s+/g, " ").trim().slice(0, 100),
        }));
      current.current = { title: room.title, agents, scope, canSend: !room.archivedAt && identity.member.kind === "human",
        sequence: client.sequence, name: displayName, requests };
      setView(current.current);
    }
    const client = new RoomClient({ accountClient, auditView: "activity", compactRequests: true, lazyHistory: true,
      onSnapshot(snapshot) { latest = snapshot; paint(); },
      onAccessEnded() {
        current.current = undefined;
        if (active) {
          setView(undefined); setPending(undefined); setReplySource(undefined); setPosting(false); setStatus("Sign in to send a message.");
        }
      },
    });
    clientRef.current = client;
    void (async () => {
      try {
        if (!(await accountClient.restore())?.authenticated) { if (active) setStatus("Sign in to send a message."); return; }
        if (!active || !await client.restore(roomId) || !active) return;
        restored = true;
        paint();
        if (current.current) {
          const saved = readPending(pendingKey(current.current.scope));
          setPending(saved);
          setAudience(saved?.data.requestKind === "reply" ? "agent" : saved?.data.sharedAgentId && !saved.data.replyToId ? "shared" : "room");
        }
      } catch { if (active) setStatus("Room unavailable."); }
    })();
    return () => { active = false; clientRef.current = undefined; client.endAccess(); };
  }, [roomId]);

  function openReply(source: ReplySource) {
    if (busy.current || pending || !current.current?.canSend) return;
    focusAudience.current = true;
    setReplySource(source);
  }

  function returnFromReply(id: string) {
    replyReturn.current = id;
    setReplySource(undefined);
  }

  function chooseAudience(next: Audience) {
    if (busy.current || pending) return;
    if (audience === next) {
      workspace.current?.querySelector<HTMLElement>("[data-active-audience] textarea, [data-active-audience] [tabindex='-1']")
        ?.focus({ preventScroll: true });
      return;
    }
    focusAudience.current = true;
    setAudience(next);
  }

  useLayoutEffect(() => {
    if (replyReturn.current && !pending && !replySource) {
      const id = replyReturn.current;
      replyReturn.current = undefined;
      const source = workspace.current?.querySelector<HTMLElement>(`[data-room-reply="${CSS.escape(id)}"]`);
      const fallback = workspace.current?.querySelector<HTMLElement>("[data-active-audience] textarea");
      (source ?? fallback)?.focus({ preventScroll: true });
      return;
    }
    if (!focusAudience.current || pending) return;
    focusAudience.current = false;
    workspace.current?.querySelector<HTMLElement>("[data-active-audience] textarea, [data-active-audience] [tabindex='-1']")
      ?.focus({ preventScroll: true });
  }, [audience, pending, replySource]);

  function openRequest(id: string) {
    if (!requestId) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const draft = workspace.current?.querySelector<HTMLTextAreaElement>("[data-active-audience] textarea");
      const editor = draft && (draft.value || draft === active) ? draft : undefined;
      const focus = editor ?? active;
      const scroll = workspace.current?.querySelector<HTMLElement>("[data-room-timeline]") ?? undefined;
      returnTo.current = { focus, editor, start: editor?.selectionStart, end: editor?.selectionEnd,
        direction: editor?.selectionDirection, scroll, top: scroll?.scrollTop };
    }
    onSelectRequest(id);
  }

  useLayoutEffect(() => {
    if (requestId) { selectedPanel.current?.focus({ preventScroll: true }); return; }
    const restore = returnTo.current;
    returnTo.current = undefined;
    if (!restore) return;
    if (restore.scroll?.isConnected) restore.scroll.scrollTop = restore.top ?? 0;
    const focus = restore.focus?.getClientRects().length ? restore.focus : historyTrigger.current;
    focus?.focus({ preventScroll: true });
    if (restore.editor?.isConnected && restore.start !== undefined && restore.end !== undefined)
      restore.editor.setSelectionRange(restore.start, restore.end, restore.direction);
  }, [requestId]);

  async function post(command: MessageCommand, retry: boolean) {
    const client = clientRef.current, context = current.current, identity = client?.session;
    if (!client || !context?.canSend || !identity || !client.ownsAccountSession() || busy.current) throw Error("Send unavailable");
    const generation = client.generation;
    const owned = () => client === clientRef.current && client.generation === generation && client.session === identity && client.ownsAccountSession();
    busy.current = true;
    setPosting(true);
    const key = pendingKey(context.scope);
    const isRequest = command.data.requestKind === "reply";
    const replyId = !isRequest ? command.data.replyToId : undefined;
    let attempted = retry;
    try {
      if (replyId && !retry) {
        const selected = await client.conversation({ channelId: "general", messageId: replyId, limit: 1, fresh: true });
        const source = selected.messages[0];
        if (!owned() || !source?.sharedAgentId || source.deletedAt || source.replyToId
          || (command.data.sharedAgentId && (source.sharedAgentId !== command.data.sharedAgentId || source.authorId !== identity.member.id)))
          throw Error("The shared ask is no longer available.");
      }
      savePending(key, command);
      attempted = true;
      const receipt = await client.send(command);
      if (!owned()) throw Error("Send unconfirmed");
      const confirms = isRequest ? confirmsReplyCommand : confirmsWorkAction;
      const admitted = command.data.sharedAgentId ? { ...command, data: { ...command.data, sharedAgentPolicyVersion: 1 } } : command;
      if (!await confirms(receipt, admitted, roomId, identity.member.id) || !owned()) throw Error("Send unconfirmed");
      savePending(key);
      if (command.data.toMemberId) clearChatDraft(context.scope, command.data.toMemberId);
      else if (replyId) clearChatDraft(roomReplyScope(context.scope, replyId, command.data.sharedAgentId), command.data.sharedAgentId ?? "general");
      else if (command.data.sharedAgentId) clearChatDraft(sharedDraftScope(context.scope), command.data.sharedAgentId);
      else clearChatDraft(roomDraftScope(context.scope), "general");
      if (replyId) returnFromReply(replyId);
      else if (retry && !isRequest) focusAudience.current = true;
      setPending(undefined);
      if (isRequest) openRequest(command.data.messageId);
    } catch (error) {
      if (owned()) {
        // The service checks an exact replay before it checks DM consent.
        const refused = (error as { status?: number; code?: string });
        if (!attempted || draftRefused(error, retry) || (refused.status === 409 &&
          (refused.code === "shared_ask_unavailable" || refused.code === "shared_follow_up_unavailable"))
          || (refused.status === 403 && DM_CONSENT_REFUSAL_CODES.includes(refused.code ?? ""))) {
          savePending(key);
          setPending(undefined);
        }
        else setPending(command);
      }
      throw error;
    } finally {
      busy.current = false;
      if (owned()) setPosting(false);
    }
  }

  function sendRequest(body: string, seatId?: string) {
    if (!seatId || !current.current?.agents.some(agent => agent.seatId === seatId && agent.available)) throw Error("Recipient unavailable");
    const data = replyDraftData({ kind: "request" }, { body, toMemberId: seatId, replyToId: null,
      messageId: crypto.randomUUID(), channelId: "general" });
    return post(draftCommand(null, "message.posted", data).command as MessageCommand, false);
  }

  function sendRoomMessage(body: string) {
    const data = { messageId: crypto.randomUUID(), body, channelId: "general" };
    return post(draftCommand(null, "message.posted", data).command as MessageCommand, false);
  }

  function sendSharedAsk(body: string, seatId?: string) {
    if (!seatId || !current.current?.agents.some(agent => agent.seatId === seatId && agent.available)) throw Error("Recipient unavailable");
    const data = { messageId: crypto.randomUUID(), body, channelId: "general", sharedAgentId: seatId };
    return post(draftCommand(null, "message.posted", data).command as MessageCommand, false);
  }

  function sendRoomReply(body: string) {
    if (!replySource) throw Error("Open a shared ask before replying.");
    const data = { messageId: crypto.randomUUID(), body, channelId: "general", replyToId: replySource.id,
      ...(replySource.targetAgentId ? { sharedAgentId: replySource.targetAgentId } : {}) };
    return post(draftCommand(null, "message.posted", data).command as MessageCommand, false);
  }

  const standardRoom = `/?room=${encodeURIComponent(roomId)}`;
  const standardResult = result && exactResultHref({ roomId, ...result }, { origin: location.origin, pathname: "/" });
  const client = clientRef.current;
  if (!view || !client) return <main className="room-chat room-authenticated-request">
    <h1>Project Room</h1><p role="status">{status === "Sign in to send a message."
      ? result ? "Sign in to open this result." : requestId ? "Sign in to open this request." : status : status}</p>
    <a href={standardResult || standardRoom}>Open Room</a>
  </main>;
  const destination = <DestinationControl audience={audience} disabled={posting || Boolean(pending)} onChoose={chooseAudience} />;

  return <main className="room-live-workspace">
    <header className="room-live-header" data-private={Boolean(requestId || result)}>
      {result ? <>
        <button type="button" onClick={() => onSelectResult(null)}>{requestId ? "Back to request" : "Back to room"}</button>
        <h1>Result</h1>
      </> : requestId ? <>
        <button type="button" onClick={() => onSelectRequest(null)}>Back to room</button>
        <h1>Private request</h1>
      </> : <>
        <h1>{view.title}</h1>
        {view.requests.length > 0 && <details className="room-live-history" onKeyDown={event => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.preventDefault();
          event.currentTarget.open = false;
          historyTrigger.current?.focus();
        }}>
          <summary ref={historyTrigger}>Requests</summary>
          <nav aria-label="Private requests" className="room-live-requests">
            {view.requests.map(request => <button type="button" key={request.id} aria-label={`Open request ${request.label[0].toLowerCase() + request.label.slice(1)}`}
              onClick={() => openRequest(request.id)}>
              <strong>{request.label}</strong>{request.summary && <span>{request.summary}</span>}
            </button>)}
          </nav>
        </details>}
      </>}
    </header>
    <div className="room-live-layout" ref={workspace}>
      <section className="room-live-conversation" hidden={Boolean(requestId || result)} aria-label="Room conversation">
        <RoomTimeline client={client} sequence={view.sequence} name={view.name} visible={!requestId && !result} onReply={openReply}
          replyUnavailable={!view.canSend || posting || Boolean(pending || replySource)} />
        <div className="room-live-composer room-authenticated-request">
          {pending ? <section className="room-chat-task" aria-label={pending.data.toMemberId ? "Unconfirmed request" : "Unconfirmed room message"}>
            {!pending.data.replyToId && destination}
            <p role="status">{pending.data.toMemberId ? `Send to ${view.name(pending.data.toMemberId)} is unconfirmed.`
              : pending.data.sharedAgentId ? `Your room ask for ${view.name(pending.data.sharedAgentId)} may have been posted.`
              : pending.data.replyToId ? "Your room reply may have been posted."
              : "Your room message may have been posted."}</p>
            <p className="room-authenticated-opening">{pending.data.body}</p>
            <button type="button" className="room-chat-primary" disabled={posting || !view.canSend}
              onClick={() => void post(pending, true).catch(() => {})}>
              {pending.data.toMemberId ? "Retry original request" : "Retry original message"}
            </button>
          </section> : <>
            <div hidden={Boolean(replySource) || audience !== "room"} data-room-message-composer
              data-active-audience={!replySource && audience === "room" ? "" : undefined}>
              <ChatView task={null} roomTitle={view.title} draftScope={roomDraftScope(view.scope)}
                composerTool={destination} placeholder={`Message ${view.title}…`} compact
                canSend={view.canSend} onSend={sendRoomMessage} onOpen={() => {}} />
            </div>
            <div hidden={Boolean(replySource) || audience !== "shared"}
              data-active-audience={!replySource && audience === "shared" ? "" : undefined}>
              {view.agents.length ? <ChatView task={null} agents={view.agents} sharedAsk
                composerTool={destination} draftScope={sharedDraftScope(view.scope)} placeholder="Ask in this room…" compact
                canSend={view.canSend} onSend={sendSharedAsk} onOpen={() => {}} />
                : <>{destination}<p role="status" tabIndex={-1}>No agents available in this room.</p></>}
            </div>
            <div hidden={Boolean(replySource) || audience !== "agent"}
              data-active-audience={!replySource && audience === "agent" ? "" : undefined}>
              {view.agents.length ? <ChatView task={null} agents={view.agents} privateAsk
                composerTool={destination} draftScope={view.scope} placeholder="Ask privately…" compact
                canSend={view.canSend} onSend={sendRequest} onOpen={() => {}} />
                : <>{destination}<p role="status" tabIndex={-1}>No agents available in this room.</p></>}
            </div>
            {replySource && <section className="room-reply-composer" data-fixed-recipient={replySource.originalAgentId || undefined} data-active-audience data-room-message-composer
              aria-label={replySource.targetAgentId ? "Follow up in #general" : "Reply in #general"} onKeyDown={event => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || posting) return;
                event.preventDefault();
                returnFromReply(replySource.id);
              }}>
              <div className="room-reply-context">
                <div>
                  {replySource.originalAgentId ? <>
                    <div className="room-reply-recipient">
                      <span aria-hidden="true">{replySource.targetAgentId ? view.name(replySource.targetAgentId) : "Room only"} · #general</span>
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                      <select aria-label="Reply recipient in #general"
                      value={replySource.targetAgentId ?? ""} disabled={posting}
                      onChange={event => {
                        focusAudience.current = true;
                        setReplySource({ ...replySource, targetAgentId: event.currentTarget.value || undefined });
                      }}>
                      <option value={replySource.originalAgentId}>{view.name(replySource.originalAgentId)} · #general</option>
                      <option value="">Room only · #general</option>
                      </select>
                    </div>
                    <span className="room-review-a11y-title" id={replyContextId}>{replySource.targetAgentId
                      ? `Asking ${view.name(replySource.targetAgentId)} in #general` : "Reply in #general, room only"}</span>
                  </> : <strong id={replyContextId}>Replying to {view.name(replySource.authorId)}</strong>}
                  <p>{replySource.body}</p>
                </div>
                <button type="button" disabled={posting} onClick={() => returnFromReply(replySource.id)}>Cancel</button>
              </div>
              <ChatView task={null} {...(replySource.targetAgentId ? {
                agents: view.agents.filter(agent => agent.seatId === replySource.targetAgentId),
                defaultSeatId: replySource.targetAgentId, sharedAsk: true,
              } : { roomTitle: view.title, replyInRoom: true })}
                draftScope={roomReplyScope(view.scope, replySource.id, replySource.targetAgentId)}
                sendContext={{ audience: "In #general", descriptionId: replyContextId }} placeholder="Reply in #general…" compact
                canSend={view.canSend} onSend={sendRoomReply} onOpen={() => {}} />
            </section>}
          </>}
        </div>
      </section>
      {(requestId || result) && <section ref={selectedPanel} tabIndex={-1} className="room-live-request room-authenticated-request"
        aria-label={result ? "Selected result" : "Private request"}>
        <Suspense fallback={<p role="status">{result ? "Opening result…" : "Opening request…"}</p>}>
          {requestId ? <AuthenticatedRequest key={requestId} client={client} memberNames={view.name} roomId={roomId} requestId={requestId}
            result={result} onSelectResult={onSelectResult} />
            : result && <SelectedDocument key={result.completionEventId} client={client} result={result}
              memberNames={view.name} onSelectResult={onSelectResult} />}
        </Suspense>
      </section>}
    </div>
  </main>;
}

function pendingKey(scope: string) { return JSON.stringify(["room-chat-pending-request", scope]); }
function roomDraftScope(scope: string) { return JSON.stringify([scope, "general"]); }
function sharedDraftScope(scope: string) { return JSON.stringify([scope, "shared-ask"]); }
function roomReplyScope(scope: string, messageId: string, target?: string) {
  return JSON.stringify(target ? [scope, "room-follow-up", messageId, target] : [scope, "room-reply", messageId]);
}
