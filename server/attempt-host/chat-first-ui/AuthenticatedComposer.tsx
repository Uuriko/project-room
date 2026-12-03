import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccountClient } from "../../../src/account-client.js";
import { draftCommand, draftRefused, RoomClient } from "../../../src/client.js";
import { draftRecoveryScope } from "../../../src/conversation.js";
import { DM_CONSENT_REFUSAL_CODES } from "../../../src/dm-consents.js";
import { createMemberDisplayNames } from "../../../src/member-display-names.js";
import { confirmsReplyCommand, replyDraftData } from "../../../src/reply-requests.js";
import { ChatView, clearChatDraft, type ChatAgent } from "../chat-ui/ChatView";
import { SidebarFrame } from "../../../vendor/buzz/sidebar-frame/index.ts";
import { RoomTimeline } from "./RoomTimeline";

type RequestCommand = { id: string; type: "message.posted"; data: {
  messageId: string; body: string; toMemberId: string; replyToId: null; requestKind: "reply"; channelId: "general";
} };
type View = {
  title: string; agents: ChatAgent[]; scope: string; canSend: boolean; sequence: number;
  name: ReturnType<typeof createMemberDisplayNames>;
  requests: { id: string; label: string; summary?: string }[];
};
type PreviewRequest = { id: string; requesterId: string; recipientId: string; createdAt: string };
const AuthenticatedRequest = lazy(() => import("./AuthenticatedRequest").then(module => ({ default: module.AuthenticatedRequest })));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function readPending(key: string): RequestCommand | undefined {
  try {
    const command = JSON.parse(sessionStorage.getItem(key) ?? "null");
    const data = command?.data;
    if (command?.type === "message.posted" && uuid.test(command.id) && data?.requestKind === "reply" &&
      uuid.test(data.messageId) && typeof data.body === "string" && data.body.trim() && typeof data.toMemberId === "string" &&
      data.replyToId === null && data.channelId === "general" && Object.keys(data).length === 6 && Object.keys(command).length === 3) return command;
  } catch { /* Tab storage is optional. */ }
}

function savePending(key: string, command?: RequestCommand) {
  try {
    if (command) sessionStorage.setItem(key, JSON.stringify(command));
    else sessionStorage.removeItem(key);
  } catch { /* Keep the original command in memory when storage is unavailable. */ }
}

export function AuthenticatedComposer({ roomId, requestId, onSelectRequest }: {
  roomId: string; requestId: string | null; onSelectRequest: (requestId: string | null) => void;
}) {
  const [view, setView] = useState<View>();
  const [status, setStatus] = useState("Opening the room…");
  const [pending, setPending] = useState<RequestCommand>();
  const [retrying, setRetrying] = useState(false);
  const clientRef = useRef<RoomClient | undefined>(undefined);
  const current = useRef<View | undefined>(undefined);
  const busy = useRef(false);
  const workspace = useRef<HTMLDivElement>(null);
  const selectedPanel = useRef<HTMLElement>(null);
  const returnTo = useRef<{ focus: HTMLElement | null; editor?: HTMLTextAreaElement; start?: number; end?: number;
    direction?: "forward" | "backward" | "none"; scroll?: HTMLElement; top?: number } | undefined>(undefined);

  useEffect(() => {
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
        if (active) { setView(undefined); setPending(undefined); setStatus("Sign in to send a request."); }
      },
    });
    clientRef.current = client;
    void (async () => {
      try {
        if (!(await accountClient.restore())?.authenticated) { if (active) setStatus("Sign in to send a request."); return; }
        if (!active || !await client.restore(roomId) || !active) return;
        restored = true;
        paint();
        if (current.current) setPending(readPending(pendingKey(current.current.scope)));
      } catch { if (active) setStatus("Room unavailable."); }
    })();
    return () => { active = false; clientRef.current = undefined; client.endAccess(); };
  }, [roomId]);

  function openRequest(id: string) {
    if (!requestId) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const draft = workspace.current?.querySelector("textarea");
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
    if (restore.focus?.isConnected) restore.focus.focus({ preventScroll: true });
    if (restore.editor?.isConnected && restore.start !== undefined && restore.end !== undefined)
      restore.editor.setSelectionRange(restore.start, restore.end, restore.direction);
  }, [requestId]);

  async function post(command: RequestCommand, retry: boolean) {
    const client = clientRef.current, context = current.current, identity = client?.session;
    if (!client || !context?.canSend || !identity || !client.ownsAccountSession() || busy.current) throw Error("Send unavailable");
    const generation = client.generation;
    const owned = () => client === clientRef.current && client.generation === generation && client.session === identity && client.ownsAccountSession();
    busy.current = true;
    const key = pendingKey(context.scope);
    savePending(key, command);
    if (retry) setRetrying(true);
    try {
      const receipt = await client.send(command);
      if (!owned()) throw Error("Send unconfirmed");
      if (!await confirmsReplyCommand(receipt, command, roomId, identity.member.id) || !owned()) throw Error("Send unconfirmed");
      savePending(key);
      clearChatDraft(context.scope, command.data.toMemberId);
      setPending(undefined);
      openRequest(command.data.messageId);
    } catch (error) {
      if (owned()) {
        // The service checks an exact replay before it checks DM consent.
        const refused = (error as { status?: number; code?: string });
        if (draftRefused(error, retry) || (refused.status === 403 && DM_CONSENT_REFUSAL_CODES.includes(refused.code ?? ""))) {
          savePending(key);
          setPending(undefined);
        }
        else setPending(command);
      }
      throw error;
    } finally {
      busy.current = false;
      if (owned()) setRetrying(false);
    }
  }

  function send(body: string, seatId?: string) {
    if (!seatId || !current.current?.agents.some(agent => agent.seatId === seatId && agent.available)) throw Error("Recipient unavailable");
    const data = replyDraftData({ kind: "request" }, { body, toMemberId: seatId, replyToId: null,
      messageId: crypto.randomUUID(), channelId: "general" });
    return post(draftCommand(null, "message.posted", data).command as RequestCommand, false);
  }

  const standardRoom = `/?room=${encodeURIComponent(roomId)}`;
  const client = clientRef.current;
  if (!view || !client) return <main className="room-chat room-authenticated-request">
    <h1>Project Room</h1><p role="status">{requestId && status === "Sign in to send a request." ? "Sign in to open this request." : status}</p>
    <a href={standardRoom}>Open Room</a>
  </main>;

  return <main className="room-live-workspace" data-request-open={Boolean(requestId)}>
    <header className="room-live-header"><a href={standardRoom}>Project Room</a><h1>{view.title}</h1></header>
    <div className="room-live-layout" ref={workspace}>
      <div className="room-live-rail">
        <SidebarFrame label="Room navigation" header={<button type="button" className="room-live-home" aria-current={!requestId ? "page" : undefined}
          onClick={() => onSelectRequest(null)}>Room conversation</button>}>
          {view.requests.length > 0 && <nav aria-label="Private requests" className="room-live-requests">
            <h2>Private requests</h2>
            {view.requests.map(request => <button type="button" key={request.id} aria-label={`Open request ${request.label[0].toLowerCase() + request.label.slice(1)}`}
              aria-current={requestId === request.id ? "page" : undefined} onClick={() => openRequest(request.id)}>
              <strong>{request.label}</strong>{request.summary && requestId !== request.id && <span>{request.summary}</span>}
            </button>)}
          </nav>}
        </SidebarFrame>
      </div>
      <section className="room-live-conversation" aria-label="Room conversation">
        <h2>Room conversation</h2>
        <RoomTimeline client={client} sequence={view.sequence} name={view.name} />
        <div className="room-live-composer room-authenticated-request">
        {pending ? <section className="room-chat-task" aria-label="Unconfirmed request">
      <p role="status">Send to {view.agents.find(agent => agent.seatId === pending.data.toMemberId)?.name ?? pending.data.toMemberId} is unconfirmed.</p>
      <p className="room-authenticated-opening">{pending.data.body}</p>
      <button type="button" className="room-chat-primary" disabled={retrying || !view.canSend}
        onClick={() => void post(pending, true).catch(() => {})}>Retry original request</button>
        </section> : view.agents.length ? <ChatView task={null} agents={view.agents}
      draftScope={view.scope} sendContext={{ audience: "Private request" }} placeholder="Ask an agent privately…"
      canSend={view.canSend} onSend={send} onOpen={() => {}} />
      : <p role="status">No agents available in this room.</p>}
        </div>
      </section>
      {requestId && <section ref={selectedPanel} tabIndex={-1} className="room-live-request room-authenticated-request" aria-label="Private request">
        <header><button type="button" onClick={() => onSelectRequest(null)}>Back to room</button><h2>Private request</h2></header>
        <Suspense fallback={<p role="status">Opening request…</p>}>
          <AuthenticatedRequest key={requestId} client={client} memberNames={view.name} roomId={roomId} requestId={requestId} />
        </Suspense>
      </section>}
    </div>
  </main>;
}

function pendingKey(scope: string) { return JSON.stringify(["room-chat-pending-request", scope]); }
