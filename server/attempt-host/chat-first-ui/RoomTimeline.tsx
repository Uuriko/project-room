import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { replyTree } from "../../../vendor/buzz/reading-position/reply-tree";
import type { RoomClient } from "../../../src/client.js";
import { captureReadingAnchor, restoreReadingAnchor, type ReadingAnchor } from "../../../vendor/buzz/reading-position/reading-anchor";

type Message = { id: string; body: string; authorId: string; createdAt: string; deletedAt?: string;
  sharedAgentId?: string; replyToId?: string; toMemberId?: string; kind?: string; workItemId?: string };
export type ReplySource = Pick<Message, "id" | "body" | "authorId" | "sharedAgentId" | "kind" | "workItemId"> & { targetAgentId?: string; originalAgentId?: string };
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const ACK_REFRESH_MS = 2_000;
const ACK_WATCH_MS = 60_000;
const PAGE_SIZE = 32;
const WIDE_THREAD_QUERY = "(min-width: 70rem)";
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
  const [wide, setWide] = useState(() => matchMedia(WIDE_THREAD_QUERY).matches);
  const [thread, setThread] = useState<{ rootId: string; replyId: string }>();
  const activeThread = wide && visible ? thread : undefined;
  const threadHeadingId = useId();
  const threadId = useId();
  const questionId = (messageId: string) => `${threadId}-question-${encodeURIComponent(messageId)}`;
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restoreThreadTrigger = useRef<string | undefined>(undefined);

  useEffect(() => {
    const media = matchMedia(WIDE_THREAD_QUERY);
    function update(event: MediaQueryListEvent) {
      if (!event.matches && panel.current?.contains(document.activeElement)) {
        restoreThreadTrigger.current = thread?.replyId;
      }
      setWide(event.matches);
      if (!event.matches) setThread(undefined);
    }
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [thread]);

  useEffect(() => { if (!visible) setThread(undefined); }, [visible]);

  useLayoutEffect(() => {
    if (activeThread) {
      closeButton.current?.focus({ preventScroll: true });
      const item = panel.current?.querySelector(`[data-message-id="${CSS.escape(activeThread.replyId)}"]`);
      const content = panel.current?.querySelector(".room-thread-content");
      if (item && item !== content?.querySelector("[data-message-id]")) item.scrollIntoView({ block: "nearest" });
      else if (content) content.scrollTop = 0;
    } else if (restoreThreadTrigger.current) {
      timeline.current?.querySelector<HTMLElement>(`[data-thread-trigger="${CSS.escape(restoreThreadTrigger.current)}"]`)
        ?.focus({ preventScroll: true });
      restoreThreadTrigger.current = undefined;
    }
  }, [activeThread]);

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
  }, [messages, activeThread]);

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
  const panelRoot = activeThread && byId.get(activeThread.rootId);
  const answered = new Set<string>();
  const branches = replyTree((messages ?? []).map(message => {
    const parent = message.replyToId ? byId.get(message.replyToId) : undefined;
    if (parent?.sharedAgentId === message.authorId) answered.add(parent.id);
    return { ...message, replyParentId: parent?.id };
  })).children;

  function replyButton(message: Message) {
    if (message.replyToId) return null;
    return <button type="button" data-room-reply={message.id} aria-disabled={replyUnavailable || undefined}
      aria-describedby={questionId(message.id)} onClick={() => {
        if (replyUnavailable) return;
        const agent = client.session?.member.id === message.authorId ? message.sharedAgentId : undefined;
        onReply({ ...message, targetAgentId: agent, originalAgentId: agent });
      }}>Reply</button>;
  }

  function askSummary(message: Message) {
    if (!message.sharedAgentId) return null;
    const acknowledged = acknowledgments?.session === client.session
      && message.authorId === client.session?.member.id
      && acknowledgments?.bySource.get(message.id) === message.sharedAgentId
      && !answered.has(message.id);
    return <span className="room-shared-summary"><span className="room-recipient"><span className="room-review-a11y-title">Asked </span>{name(message.sharedAgentId)}</span>
      {acknowledged && <span role="status">Acknowledged</span>}
    </span>;
  }

  function replyRow(reply: Message) {
    return <div key={reply.id} className="room-shared-reply" data-message-id={reply.id} tabIndex={-1}>
      <header><strong>{reply.replyToId && byId.get(reply.replyToId)?.sharedAgentId === reply.authorId ? <span className="room-review-a11y-title">Reply from </span> : null}{name(reply.authorId)}</strong>
        {askSummary(reply)}<time dateTime={reply.createdAt}>{time.format(new Date(reply.createdAt))}</time></header>
      <p>{reply.body}</p>
    </div>;
  }

  function rememberReadingPosition(movingRootId?: string) {
    const element = timeline.current;
    if (!element?.clientHeight || reachedEnd.current) return;
    const current = captureReadingAnchor(element);
    if (current && movingRootId) {
      const root = element.querySelector(`[data-message-id="${CSS.escape(movingRootId)}"]`);
      if (root?.querySelector(`[data-message-id="${CSS.escape(current.id)}"]`)) {
        anchor.current = { id: movingRootId, y: root.getBoundingClientRect().top - element.getBoundingClientRect().top };
        return;
      }
    }
    anchor.current = current;
  }

  function closeThread() {
    rememberReadingPosition();
    restoreThreadTrigger.current = activeThread?.replyId;
    setThread(undefined);
  }

  function threadReplies(root: Message) {
    const replies = branches.get(root.id) ?? [];
    const inPanel = panelRoot?.id === root.id;
    const rows = [];
    for (let i = 0; i < replies.length;) {
      const first = i++;
      if (replies[first].authorId === root.sharedAgentId) {
        while (i < replies.length && replies[i].authorId === root.sharedAgentId) i++;
      }
      const count = i - first;
      if (count > 2) {
        const replyId = replies[first].id;
        const expanded = activeThread?.replyId === replyId;
        rows.push(wide ? <button type="button" key={`earlier-${replyId}`} className="room-thread-trigger"
          data-thread-trigger={replyId} aria-expanded={expanded} aria-controls={expanded ? threadId : undefined}
          aria-describedby={questionId(root.id)}
          onClick={() => {
            if (expanded) closeThread();
            else {
              rememberReadingPosition(root.id);
              setThread({ rootId: root.id, replyId });
            }
          }}>{count - 1} earlier replies</button> : <details key={`earlier-${replyId}`} className="room-earlier-replies">
          <summary data-thread-trigger={replyId} aria-describedby={questionId(root.id)}>{count - 1} earlier replies</summary>
          {replies.slice(first, i - 1).map(replyRow)}
        </details>);
        if (!inPanel) rows.push(replyRow(replies[i - 1]));
      } else if (!inPanel) {
        rows.push(...replies.slice(first, i).map(replyRow));
      }
    }
    return rows;
  }

  const loadingEarlier = !!window?.nextCursor && window.pages < pageCount;

  return <><div ref={timeline} className="room-live-timeline" data-room-timeline onScroll={event => {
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
      {(branches.get(undefined) ?? []).map(message => <li key={message.id} data-message-id={message.id} data-own-message={message.authorId === client.session?.member.id || undefined} tabIndex={-1}>
        <header><strong>{name(message.authorId)}</strong>{askSummary(message)}<time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))}</time>
          {replyButton(message)}</header>
        <p id={questionId(message.id)}>{message.body}</p>
        {branches.has(message.id) && <div className="room-shared-ask">
          {threadReplies(message)}
        </div>}
      </li>)}
    </ol> : !failed && <p className="room-live-empty">Loading conversation…</p>}
    {messages?.length === 0 && !failed && <p className="room-live-empty">No room messages yet.</p>}
  </div>
  {panelRoot && <aside key={panelRoot.id} ref={panel} id={threadId} className="room-thread-pane" aria-labelledby={threadHeadingId}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeThread();
      }
    }}>
    <header><h2 id={threadHeadingId}>Thread</h2><button type="button" ref={closeButton} onClick={closeThread}>Close thread</button></header>
    <div className="room-thread-content" tabIndex={0} role="region" aria-label="Thread messages">
      <p>{panelRoot.body}</p>
      {branches.get(panelRoot.id)?.map(replyRow)}
    </div>
  </aside>}</>;
}
