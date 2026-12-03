import { useEffect, useRef, useState } from "react";
import type { RoomClient } from "../../../src/client.js";

type Message = { id: string; body: string; authorId: string; createdAt: string; deletedAt?: string };
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function RoomTimeline({ client, sequence, name }: {
  client: RoomClient; sequence: number; name: (id: string) => string;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const end = useRef<HTMLLIElement | null>(null);
  const reachedEnd = useRef(true);

  useEffect(() => {
    let active = true;
    const session = client.session, generation = client.generation;
    const current = () => active && session === client.session && generation === client.generation && client.ownsAccountSession();
    void client.conversation({ channelId: "general", limit: 32, fresh: true }).then(result => {
      if (!current()) return;
      const window = result.messages.filter((message: Message) => !message.deletedAt && typeof message.body === "string");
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

  return <div className="room-live-timeline" data-room-timeline onScroll={event => {
    const node = event.currentTarget;
    reachedEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
  }}>
    {failed && <p className="room-live-empty" role="status">Conversation unavailable. <button type="button" onClick={() => setReload(value => value + 1)}>Retry</button></p>}
    {messages ? <ol aria-label="Room messages">
      {messages.map(message => <li key={message.id}>
        <header><strong>{name(message.authorId)}</strong><time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))}</time></header>
        <p>{message.body}</p>
      </li>)}
      <li ref={end} aria-hidden="true" />
    </ol> : !failed && <p className="room-live-empty">Loading conversation…</p>}
    {messages?.length === 0 && !failed && <p className="room-live-empty">No room messages yet.</p>}
  </div>;
}
