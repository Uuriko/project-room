import { useEffect, useRef, useState } from "react";
import type { RoomClient } from "../../../src/client.js";

type Message = { id: string; body: string; authorId: string; createdAt: string; deletedAt?: string;
  sharedAgentId?: string; replyToId?: string; toMemberId?: string };
export type ReplySource = Pick<Message, "id" | "body" | "authorId">;
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const ACK_REFRESH_MS = 2_000;
const ACK_WATCH_MS = 60_000;

export function RoomTimeline({ client, sequence, name, visible, onReply, replyUnavailable }: {
  client: RoomClient; sequence: number; name: (id: string) => string;
  visible: boolean; onReply: (source: ReplySource) => void; replyUnavailable: boolean;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [acknowledgments, setAcknowledgments] = useState<{
    session: RoomClient["session"]; bySource: Map<string, string>
  }>();
  const end = useRef<HTMLLIElement | null>(null);
  const reachedEnd = useRef(true);

  useEffect(() => {
    let active = true;
    const session = client.session, generation = client.generation;
    const current = () => active && session === client.session && generation === client.generation && client.ownsAccountSession();
    void client.conversation({ channelId: "general", limit: 32, fresh: true }).then(result => {
      if (!current()) return;
      const window = result.messages.filter((message: Message) => !message.deletedAt && !message.toMemberId && typeof message.body === "string");
      setMessages(window);
      setFailed(false);
    }).catch(() => { if (current()) setFailed(true); });
    return () => { active = false; };
  }, [client, sequence, reload]);

  useEffect(() => {
    if (reachedEnd.current && end.current) {
      const scroller = end.current.parentElement?.parentElement;
      if (scroller && scroller.clientHeight > 0) scroller.scrollTop = scroller.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    const session = client.session, generation = client.generation;
    if (!visible || !session || !messages) return;
    const asks = messages.filter(message => message.sharedAgentId && message.authorId === session.member.id
      && !messages.some(reply => reply.replyToId === message.id && reply.authorId === message.sharedAgentId));
    if (!asks.length) return;
    const bySource = new Map(asks.map(message => [message.id, message]));
    const openedAt = Date.now();
    const watched = (id: string) => Date.now() < Math.min(openedAt, Date.parse(bySource.get(id)?.createdAt ?? "")) + ACK_WATCH_MS;
    let active = true, running = false, timer: ReturnType<typeof setTimeout> | undefined;
    const owned = () => active && session === client.session && generation === client.generation && client.ownsAccountSession();
    async function refresh(ids: string[]) {
      if (!owned() || document.hidden || running || !ids.length) return;
      running = true;
      let pending = ids;
      try {
        const rows = await client.sharedAskAcknowledgments(ids);
        if (!owned()) return;
        const confirmed = rows.filter(row => bySource.get(row.messageId)?.sharedAgentId === row.memberId);
        pending = ids.filter(id => !confirmed.some(row => row.messageId === id));
        setAcknowledgments(previous => {
          const bySource = new Map(previous?.session === session ? previous.bySource : []);
          for (const id of ids) bySource.delete(id);
          for (const row of confirmed) bySource.set(row.messageId, row.memberId);
          return { session, bySource };
        });
      } catch { /* Preserve conversation and previously confirmed receipts on read failure. */ }
      finally {
        running = false;
        if (owned() && !document.hidden && pending.some(watched))
          timer = setTimeout(() => void refresh(pending.filter(watched)), ACK_REFRESH_MS);
      }
    }
    const onVisibility = () => {
      clearTimeout(timer);
      if (!document.hidden) void refresh([...bySource.keys()]);
    };
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => { active = false; clearTimeout(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [client, messages, visible]);

  const asks = new Set(messages?.filter(message => message.sharedAgentId).map(message => message.id));
  const replies = new Map<string, Message[]>();
  const attached = new Set<string>();
  for (const message of messages ?? []) {
    const parent = message.replyToId;
    if (!parent || !asks.has(parent)) continue;
    const thread = replies.get(parent) ?? [];
    thread.push(message);
    replies.set(parent, thread);
    attached.add(message.id);
  }

  return <div className="room-live-timeline" data-room-timeline onScroll={event => {
    const node = event.currentTarget;
    reachedEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
  }}>
    {failed && <p className="room-live-empty" role="status">Conversation unavailable. <button type="button" onClick={() => setReload(value => value + 1)}>Retry</button></p>}
    {messages ? <ol aria-label="Room messages">
      {messages.filter(message => !attached.has(message.id)).map(message => <li key={message.id}>
        <header><strong>{name(message.authorId)}</strong><time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))}</time></header>
        <p>{message.body}</p>
        {message.sharedAgentId && <div className="room-shared-ask">
          <div className="room-shared-actions">
            <span className="room-shared-summary"><span>Asked {name(message.sharedAgentId)}</span>
              {acknowledgments && acknowledgments.session === client.session && message.authorId === client.session?.member.id
                && acknowledgments.bySource.get(message.id) === message.sharedAgentId
                && !replies.get(message.id)?.some(reply => reply.authorId === message.sharedAgentId)
                && <span role="status">Acknowledged</span>}
            </span>
            <button type="button" data-room-reply={message.id} aria-disabled={replyUnavailable || undefined}
              onClick={() => { if (!replyUnavailable) onReply(message); }}>Reply</button>
          </div>
          {replies.get(message.id)?.map(reply => <div key={reply.id} className="room-shared-reply">
            <header><strong>{reply.authorId === message.sharedAgentId ? "Reply from " : ""}{name(reply.authorId)}</strong>
              <time dateTime={reply.createdAt}>{time.format(new Date(reply.createdAt))}</time></header>
            <p>{reply.body}</p>
          </div>)}
        </div>}
      </li>)}
      <li ref={end} aria-hidden="true" />
    </ol> : !failed && <p className="room-live-empty">Loading conversation…</p>}
    {messages?.length === 0 && !failed && <p className="room-live-empty">No room messages yet.</p>}
  </div>;
}
