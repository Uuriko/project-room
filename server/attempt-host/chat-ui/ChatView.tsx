import { useId, useState, type FormEvent } from "react";
import {
  activityPresentation,
  type PresentationEntry,
} from "../../../vendor/buzz/activity-presentation/activity-presentation.ts";
import { AgentPicker, type ChatAgent } from "./AgentPicker.tsx";
import "./chat.css";

export type { ChatAgent } from "./AgentPicker.tsx";

export type ChatTask = {
  state: "queued" | "working" | "blocked" | "ready" | "accepted";
  title: string;
  agent: string;
  seatId?: string;
  message: string;
  activity?: PresentationEntry;
  blocker?: string;
};

type ChatViewProps = {
  task: ChatTask | null;
  agent?: string;
  agents?: readonly ChatAgent[];
  draftScope?: string;
  canSend?: boolean;
  onSend: (message: string, seatId?: string) => void | Promise<void>;
  onOpen: () => void;
};

const taskLabels = {
  queued: "Queued",
  working: "Working",
  blocked: "Blocked",
  ready: "Ready for review",
  accepted: "Accepted",
} as const;

function readTabValue(key: string) {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function saveTabValue(key: string, draft: string) {
  try {
    if (draft) globalThis.sessionStorage?.setItem(key, draft);
    else globalThis.sessionStorage?.removeItem(key);
  } catch {
    // The controlled input still works when browser storage is disabled.
  }
}

function Composer({ agent, draftKey, canSend, unavailable, onSend }: {
  agent: string;
  draftKey: string;
  canSend: boolean;
  unavailable: string;
  onSend: ChatViewProps["onSend"];
}) {
  const composerId = useId();
  const [draft, setDraft] = useState(() => readTabValue(draftKey));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSend || !draft.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      await onSend(draft.trim());
      setDraft("");
      saveTabValue(draftKey, "");
    } catch {
      setError("Couldn’t send. Your draft is still here.");
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="room-chat-composer" onSubmit={submit}>
      <label htmlFor={composerId}>Message to {agent}</label>
      <textarea
        id={composerId}
        name="message"
        rows={4}
        value={draft}
        readOnly={sending}
        aria-describedby={canSend ? undefined : `${composerId}-availability`}
        onChange={event => {
          const next = event.currentTarget.value;
          setDraft(next);
          saveTabValue(draftKey, next);
        }}
      />
      {error && <p className="room-chat-error" role="alert">{error}</p>}
      {!canSend && (
        <p className="room-chat-hint" id={`${composerId}-availability`}>
          {unavailable}
        </p>
      )}
      <button className="room-chat-primary" type="submit" disabled={!canSend || sending || !draft.trim()}>
        {sending ? "Sending…" : `Send to ${agent}`}
      </button>
    </form>
  );
}

function TaskCard({ task, onOpen }: { task: ChatTask; onOpen: ChatViewProps["onOpen"] }) {
  const titleId = useId();
  const activity = task.activity ? activityPresentation(task.activity) : undefined;
  return (
    <article className="room-chat-task" aria-labelledby={titleId}>
      <h2 id={titleId}>{task.title}</h2>
      <p className="room-chat-status" role="status" aria-atomic="true">
        {taskLabels[task.state]} <span>· {task.agent}</span>
      </p>
      {task.state === "blocked" && task.blocker && <p className="room-chat-blocker">{task.blocker}</p>}
      {(task.state === "working" || task.state === "blocked") && activity && (
        <p className="room-chat-tool">{activity.title}{activity.target && ` · ${activity.target}`}</p>
      )}
      {(task.state === "ready" || task.state === "accepted") && (
        <button className="room-chat-primary" type="button" onClick={onOpen}>
          {task.state === "ready" ? "Review changes" : "View accepted changes"}
        </button>
      )}
    </article>
  );
}

export function ChatView(props: ChatViewProps) {
  const scope = props.draftScope ?? "fixture";
  return <ChatConversation key={scope} {...props} draftScope={scope} />;
}

function ChatConversation({
  task,
  agent = "Codex",
  agents,
  draftScope,
  canSend = task === null,
  onSend,
  onOpen,
}: ChatViewProps) {
  const titleId = useId();
  const recipientKey = JSON.stringify(["room-chat-recipient", draftScope]);
  const [selectedSeat, setSelectedSeat] = useState(() => readTabValue(recipientKey));
  const recipient = agents?.find(choice => choice.seatId === selectedSeat)
    ?? agents?.find(choice => choice.name === agent)
    ?? agents?.[0];
  const taskAgent = task && (task.seatId
    ? agents?.find(choice => choice.seatId === task.seatId)
    : recipient?.name === task.agent ? recipient : undefined);
  const selectedAgent = task?.agent ?? recipient?.name ?? agent;
  const selectedHost = task ? taskAgent?.host : recipient?.host;
  const draftIdentity = task ? task.seatId ?? taskAgent?.seatId : recipient?.seatId;
  const draftKey = JSON.stringify(["room-chat-draft", draftScope, draftIdentity ?? selectedAgent]);
  const sendSeat = task ? taskAgent?.seatId : recipient?.seatId;
  const noRecipient = agents !== undefined && sendSeat === undefined;
  const send: ChatViewProps["onSend"] = sendSeat ? message => onSend(message, sendSeat) : onSend;

  return (
    <section className="room-chat" aria-labelledby={titleId}>
      <header className="room-chat-heading">
        <h1 id={titleId}>Conversation</h1>
        <p>With {selectedAgent}{selectedHost && ` · ${selectedHost}`}</p>
      </header>
      {!task && recipient && agents && agents.length > 1 && (
        <AgentPicker agents={agents} selected={recipient} onSelect={seatId => {
          setSelectedSeat(seatId);
          saveTabValue(recipientKey, seatId);
        }} />
      )}
      {task && (
        <>
          <p className="room-chat-message">{task.message}</p>
          <TaskCard task={task} onOpen={onOpen} />
        </>
      )}
      <Composer
        key={draftKey}
        agent={selectedAgent}
        draftKey={draftKey}
        canSend={canSend && !noRecipient}
        unavailable={noRecipient
          ? "No agent is available to receive this draft."
          : "This conversation supports one assignment. Your draft stays in this tab."}
        onSend={send}
      />
    </section>
  );
}
