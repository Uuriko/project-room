import { useEffect, useRef, useState } from "react";
import { AccountClient } from "../../../src/account-client.js";
import { draftCommand, draftRefused, RoomClient } from "../../../src/client.js";
import { draftRecoveryScope } from "../../../src/conversation.js";
import { DM_CONSENT_REFUSAL_CODES } from "../../../src/dm-consents.js";
import { createMemberDisplayNames } from "../../../src/member-display-names.js";
import { confirmsReplyCommand, replyDraftData } from "../../../src/reply-requests.js";
import { ChatView, clearChatDraft, type ChatAgent } from "../chat-ui/ChatView";

type RequestCommand = { id: string; type: "message.posted"; data: {
  messageId: string; body: string; toMemberId: string; replyToId: null; requestKind: "reply"; channelId: "general";
} };
type View = { title: string; agents: ChatAgent[]; scope: string; canSend: boolean };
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

export function AuthenticatedComposer({ roomId, onOpenRequest }: { roomId: string; onOpenRequest: (requestId: string) => void }) {
  const [view, setView] = useState<View>();
  const [status, setStatus] = useState("Opening the room…");
  const [pending, setPending] = useState<RequestCommand>();
  const [retrying, setRetrying] = useState(false);
  const clientRef = useRef<RoomClient | undefined>(undefined);
  const current = useRef<View | undefined>(undefined);
  const busy = useRef(false);

  useEffect(() => {
    const accountClient = new AccountClient();
    let active = true, restored = false;
    let latest: { state: { room: { title: string; archivedAt?: string }; members: Record<string, {
      id: string; displayName: string; kind: string; active?: boolean; identityRevoked?: boolean;
    }> } } | undefined;
    function paint() {
      const identity = client.session;
      const scope = draftRecoveryScope(identity);
      if (!active || !restored || !identity || !scope || !latest) return;
      const { room, members } = latest.state;
      const displayName = createMemberDisplayNames(members);
      const agents = Object.values(members).filter(member => member.kind === "agent" && member.id !== identity.member.id)
        .map(member => ({ seatId: member.id, name: displayName(member.id), available: member.active !== false && member.identityRevoked !== true }));
      current.current = { title: room.title, agents, scope, canSend: !room.archivedAt && identity.member.kind === "human" };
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
      onOpenRequest(command.data.messageId);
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

  return <main className="room-chat room-authenticated-request">
    <a href={`/?room=${encodeURIComponent(roomId)}`}>Open conversation</a>
    <h1>{view?.title ?? "Project Room"}</h1>
    {!view ? <p role="status">{status}</p> : pending ? <section className="room-chat-task" aria-label="Unconfirmed request">
      <p role="status">Send to {view.agents.find(agent => agent.seatId === pending.data.toMemberId)?.name ?? pending.data.toMemberId} is unconfirmed.</p>
      <p className="room-authenticated-opening">{pending.data.body}</p>
      <button type="button" className="room-chat-primary" disabled={retrying || !view.canSend}
        onClick={() => void post(pending, true).catch(() => {})}>Retry original request</button>
    </section> : view.agents.length ? <ChatView task={null} agents={view.agents}
      draftScope={view.scope} sendContext={{ audience: "Private request" }} canSend={view.canSend} onSend={send} onOpen={() => {}} />
      : <p role="status">No agents available in this room.</p>}
  </main>;
}

function pendingKey(scope: string) { return JSON.stringify(["room-chat-pending-request", scope]); }
