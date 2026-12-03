import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { replyTree } from "../../../vendor/buzz/reading-position/reply-tree";
import type { RoomClient } from "../../../src/client.js";
import { captureReadingAnchor, restoreReadingAnchor, type ReadingAnchor } from "../../../vendor/buzz/reading-position/reading-anchor";

type Message = { id: string; body: string; authorId: string; createdAt: string; deletedAt?: string;
  sharedAgentId?: string; replyToId?: string; toMemberId?: string };
export type ReplySource = Pick<Message, "id" | "body" | "authorId"> & { targetAgentId?: string; originalAgentId?: string };
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const ACK_REFRESH_MS = 2_000;
const ACK_WATCH_MS = 60_000;
const PAGE_SIZE = 32;
type TimelineWindow = { messages: Message[]; nextCursor: string | null; pages: number; observedSequence: number };

async function readTimeline(client: RoomClient, pages: number, observedSequence: number, current: () => boolean,
  previous?: TimelineWindow): Promise<TimelineWindow | undefined> {
  const reusable = previous?.observedSequence === observedSequence && previous.pages < pages && previous.nextCursor
    ? previous : undefined;
  let messages = reusable?.messages ?? [];
  let cursor = reusable?.nextCursor ?? null;
  let read = reusable?.pages ?? 0;
  while (read < pages) {
    const result = await client.conversation({ channelId: "general", limit: PAGE_SIZE, cursor, fresh: true });
    if (!current()) return;
    if (result.mode === "reset") {
      if (reusable) return readTimeline(client, pages, observedSequence, current);
      throw Error("Conversation changed while loading.");
    }
    const page = result.messages.filter((message: Message) =>
      !message.deletedAt && !message.toMemberId && typeof message.body === "string");
    messages = [...page, ...messages];
    cursor = result.nextCursor;
    read++;
    if (!cursor) break;
  }
  return { messages, nextCursor: cursor, pages: read, observedSequence };
}

export function RoomTimeline({ client, sequence, name, visible, onReply, replyUnavailable }: {
  client: RoomClient; sequence: number; name: (id: string) => string;
  visible: boolean; onReply: (source: ReplySource) => void; replyUnavailable: boolean;
}) {
  const [window, setWindow] = useState<TimelineWindow>();
  const [pageCount, setPageCount] = useState(1);
  const messages = window?.messages;
  const latest = useRef<TimelineWindow | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [acknowledgments, setAcknowledgments] = useState<{
    session: RoomClient["session"]; bySource: Map<string, string>
  }>();
  const timeline = useRef<HTMLDivElement>(null);
  const anchor = useRef<ReadingAnchor | undefined>(undefined);
  const keyboardPagingControl = useRef<HTMLButtonElement | null>(null);
  const reachedEnd = useRef(true);

  useEffect(() => {
    let active = true;
    const session = client.session, generation = client.generation;
    const current = () => active && session === client.session && generation === client.generation && client.ownsAccountSession();
    void readTimeline(client, pageCount, sequence, current, latest.current).then(result => {
      if (!result || !current()) return;
      const element = timeline.current;
      if (!reachedEnd.current && element?.clientHeight) anchor.current = captureReadingAnchor(element);
      latest.current = result;
      setWindow(result);
      setFailed(false);
    }).catch(() => { if (current()) setFailed(true); });
    return () => { active = false; };
  }, [client, sequence, reload, pageCount]);

  useLayoutEffect(() => {
    const element = timeline.current;
    const saved = anchor.current;
    const control = keyboardPagingControl.current;
    anchor.current = undefined;
    keyboardPagingControl.current = null;
    if (!element?.clientHeight) return;
    const restored = saved && restoreReadingAnchor(element, saved);
    if (!saved && reachedEnd.current) element.scrollTop = element.scrollHeight;
    const { activeElement, body } = element.ownerDocument;
    // Retry is removed on success. Leave focus alone if the reader moved it while loading.
    if (!control || (activeElement !== control && (control.isConnected || activeElement !== body))) return;
    const visibleAnchor = restored ? saved : captureReadingAnchor(element);
    if (visibleAnchor) element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(visibleAnchor.id)}"]`)
      ?.focus({ preventScroll: true });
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
        const batches = Array.from({ length: Math.ceil(ids.length / PAGE_SIZE) },
          (_, index) => ids.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE));
        const rows = (await Promise.all(batches.map(batch => client.sharedAskAcknowledgments(batch)))).flat();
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

  const byId = new Map(messages?.map(message => [message.id, message]));
  const answered = new Set<string>();
  const branches = replyTree((messages ?? []).map(message => {
    const parent = message.replyToId ? byId.get(message.replyToId) : undefined;
    if (parent?.sharedAgentId === message.authorId) answered.add(parent.id);
    return { ...message, replyParentId: parent?.sharedAgentId ? parent.id : undefined };
  })).children;

  function askSummary(message: Message) {
    if (!message.sharedAgentId) return null;
    const acknowledged = acknowledgments?.session === client.session
      && message.authorId === client.session?.member.id
      && acknowledgments?.bySource.get(message.id) === message.sharedAgentId
      && !answered.has(message.id);
    return <span className="room-shared-summary"><span>Asked {name(message.sharedAgentId)}</span>
      {acknowledged && <span role="status">Acknowledged</span>}
    </span>;
  }

  function replyRow(reply: Message) {
    return <div key={reply.id} className="room-shared-reply" data-message-id={reply.id} tabIndex={-1}>
      <header><strong>{reply.replyToId && byId.get(reply.replyToId)?.sharedAgentId === reply.authorId ? "Reply from " : ""}{name(reply.authorId)}</strong>
        <time dateTime={reply.createdAt}>{time.format(new Date(reply.createdAt))}</time></header>
      <p>{reply.body}</p>
      {askSummary(reply)}
    </div>;
  }

  function threadReplies(root: Message) {
    const replies = branches.get(root.id) ?? [];
    const rows = [];
    for (let i = 0; i < replies.length;) {
      const first = i++;
      if (replies[first].authorId === root.sharedAgentId) {
        while (i < replies.length && replies[i].authorId === root.sharedAgentId) i++;
      }
      const count = i - first;
      if (count > 2) {
        rows.push(<details key={`earlier-${replies[first].id}`} className="room-earlier-replies">
          <summary>{count - 1} earlier replies</summary>
          {replies.slice(first, i - 1).map(replyRow)}
        </details>);
        rows.push(replyRow(replies[i - 1]));
      } else {
        rows.push(...replies.slice(first, i).map(replyRow));
      }
    }
    return rows;
  }

  const loadingEarlier = !!window?.nextCursor && window.pages < pageCount;

  return <div ref={timeline} className="room-live-timeline" data-room-timeline onScroll={event => {
    const node = event.currentTarget;
    reachedEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
  }}>
    {failed && <p className="room-live-empty" role="status">Conversation unavailable. <button type="button" onClick={event => {
      keyboardPagingControl.current = loadingEarlier && event.detail === 0 ? event.currentTarget : null;
      setReload(value => value + 1);
    }}>Retry</button></p>}
    {window && (window.nextCursor || pageCount > 1) && <div className="room-history-controls">
      <button type="button" aria-disabled={loadingEarlier || !window.nextCursor || undefined}
        onClick={event => {
          if (!window.nextCursor || loadingEarlier) return;
          keyboardPagingControl.current = event.detail === 0 ? event.currentTarget : null;
          reachedEnd.current = false;
          setPageCount(window.pages + 1);
        }}>
        {loadingEarlier && !failed ? "Loading earlier messages…" : window.nextCursor ? "Load earlier messages" : "Beginning of conversation"}
      </button>
    </div>}
    {messages ? <ol aria-label="Room messages">
      {(branches.get(undefined) ?? []).map(message => <li key={message.id} data-message-id={message.id} tabIndex={-1}>
        <header><strong>{name(message.authorId)}</strong><time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))}</time></header>
        <p>{message.body}</p>
        {message.sharedAgentId && <div className="room-shared-ask">
          <div className="room-shared-actions">
            {askSummary(message)}
            {!message.replyToId && <button type="button" data-room-reply={message.id} aria-disabled={replyUnavailable || undefined}
              onClick={() => {
                if (replyUnavailable) return;
                const agent = client.session?.member.id === message.authorId ? message.sharedAgentId : undefined;
                onReply({ ...message, targetAgentId: agent, originalAgentId: agent });
              }}>Reply</button>}
          </div>
          {threadReplies(message)}
        </div>}
      </li>)}
    </ol> : !failed && <p className="room-live-empty">Loading conversation…</p>}
    {messages?.length === 0 && !failed && <p className="room-live-empty">No room messages yet.</p>}
  </div>;
}
