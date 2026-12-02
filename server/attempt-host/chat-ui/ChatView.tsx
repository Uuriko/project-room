import { useId, useState, type FormEvent } from "react";
import {
  activityPresentation,
  type PresentationEntry,
} from "../../../vendor/buzz/activity-presentation/activity-presentation.ts";
import "./chat.css";

export type ChatTask = {
  state: "queued" | "working" | "blocked" | "ready" | "accepted";
  title: string;
  agent: string;
  message: string;
  activity?: PresentationEntry;
  blocker?: string;
};

type ChatViewProps = {
  task: ChatTask | null;
  agent?: string;
  draftScope?: string;
  canSend?: boolean;
  onSend: (message: string) => void | Promise<void>;
  onOpen: () => void;
};

const taskLabels = {
  queued: "Queued",
  working: "Working",
  blocked: "Blocked",
  ready: "Ready for review",
  accepted: "Accepted",
} as const;

function readDraft(key: string) {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(key: string, draft: string) {
  try {
    if (draft) globalThis.sessionStorage?.setItem(key, draft);
    else globalThis.sessionStorage?.removeItem(key);
  } catch {
    // The controlled input still works when browser storage is disabled.
  }
}

function Composer({ agent, draftKey, canSend, onSend }: {
  agent: string;
  draftKey: string;
  canSend: boolean;
  onSend: ChatViewProps["onSend"];
}) {
  const composerId = useId();
  const [draft, setDraft] = useState(() => readDraft(draftKey));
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
      saveDraft(draftKey, "");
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
          saveDraft(draftKey, next);
        }}
      />
      {error && <p className="room-chat-error" role="alert">{error}</p>}
      {!canSend && (
        <p className="room-chat-hint" id={`${composerId}-availability`}>
          This conversation supports one assignment. Your draft stays in this tab.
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

export function ChatView({
  task,
  agent = "Codex",
  draftScope = "fixture",
  canSend = task === null,
  onSend,
  onOpen,
}: ChatViewProps) {
  const titleId = useId();
  const selectedAgent = task?.agent ?? agent;
  const draftKey = JSON.stringify(["room-chat-draft", draftScope, selectedAgent]);
  return (
    <section className="room-chat" aria-labelledby={titleId}>
      <header className="room-chat-heading">
        <h1 id={titleId}>Conversation</h1>
        <p>With {selectedAgent}</p>
      </header>
      {task && (
        <>
          <p className="room-chat-message">{task.message}</p>
          <TaskCard task={task} onOpen={onOpen} />
        </>
      )}
      <Composer key={draftKey} agent={selectedAgent} draftKey={draftKey} canSend={canSend} onSend={onSend} />
    </section>
  );
}
