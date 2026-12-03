import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  activityPresentation,
  type PresentationEntry,
} from "../../../vendor/buzz/activity-presentation/activity-presentation.ts";
import { AgentPicker, type ChatAgent } from "./AgentPicker.tsx";
import { Composer as BuzzComposer } from "../../../vendor/buzz/composer/Composer.tsx";
import "./chat.css";

export type { ChatAgent } from "./AgentPicker.tsx";

export type ChatTask = {
  state: "queued" | "working" | "blocked" | "ready" | "accepted";
  title: string;
  agent: string;
  seatId?: string;
  host?: string;
  message: string;
  activity?: PresentationEntry;
  blocker?: string;
};

export type ChatSendContext = { audience: string; repository: string; baseRef: string };

type ChatViewProps = {
  task: ChatTask | null;
  agent?: string;
  host?: string;
  agents?: readonly ChatAgent[];
  defaultSeatId?: string;
  sendContext?: ChatSendContext;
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

function Composer({ agent, host, distinguishHost, sendContext, recipientControl, initialDraft, canSend, unavailable, onDraftChange, onSend }: {
  agent: string;
  host?: string;
  distinguishHost: boolean;
  sendContext?: ChatSendContext;
  recipientControl?: ReactNode;
  initialDraft: string;
  canSend: boolean;
  unavailable: string;
  onDraftChange: (draft: string) => void;
  onSend: ChatViewProps["onSend"];
}) {
  const [draft, setDraft] = useState(initialDraft);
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
      onDraftChange("");
    } catch {
      setError("Couldn’t send. Your draft is still here.");
    } finally {
      setSending(false);
    }
  }

  const label = distinguishHost && host ? `${agent} · ${host}` : agent;
  return <BuzzComposer
    value={draft}
    label={`Message to ${label}`}
    submitLabel={`Send to ${label}`}
    context={sendContext && <span className="room-chat-target">
      {sendContext.audience} · {sendContext.repository} @ {sendContext.baseRef}
    </span>}
    trailingTool={recipientControl ?? <span className="room-chat-target">{host ? `${agent} · ${host}` : agent}</span>}
    sending={sending}
    sendDisabled={!canSend}
    status={!canSend ? unavailable : undefined}
    error={error || undefined}
    onValueChange={next => {
      setDraft(next);
      onDraftChange(next);
    }}
    onSubmit={submit}
  />;
}

function TaskCard({ task, onOpen }: { task: ChatTask; onOpen: ChatViewProps["onOpen"] }) {
  const titleId = useId();
  const activity = task.activity ? activityPresentation(task.activity) : undefined;
  return (
    <article className="room-chat-task" aria-labelledby={titleId}>
      <h2 id={titleId}>{task.title}</h2>
      <p className="room-chat-status" role="status" aria-atomic="true">
        {taskLabels[task.state]} <span>· {task.agent}{task.host ? ` · ${task.host}` : ""}</span>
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
  host,
  agents,
  defaultSeatId,
  sendContext,
  draftScope,
  canSend = task === null,
  onSend,
  onOpen,
}: ChatViewProps) {
  const titleId = useId();
  const conversation = useRef<HTMLElement>(null);
  const focusSelectedEditor = useRef(false);
  const drafts = useRef(new Map<string, string>());
  const caretByDraft = useRef(new Map<string, { start: number; end: number; direction: "forward" | "backward" | "none" }>());
  const sending = useRef(false);
  const [pickerLocked, setPickerLocked] = useState(false);
  const recipientKey = JSON.stringify(["room-chat-recipient", draftScope]);
  const [selectedSeat, setSelectedSeat] = useState(() =>
    readTabValue(recipientKey) || defaultSeatId || (agents?.length === 1 ? agents[0].seatId : ""));
  useEffect(() => {
    if (selectedSeat) saveTabValue(recipientKey, selectedSeat);
  }, [recipientKey, selectedSeat]);
  const requestedSeat = task ? task.seatId ?? "" : agents === undefined ? "" : selectedSeat;
  const recipient = agents?.find(choice => choice.seatId === requestedSeat);
  const recipientUnavailable = agents !== undefined && (!recipient || recipient.available === false);
  const selectedAgent = task?.agent ?? recipient?.name ?? (agents === undefined ? agent : "an agent");
  const selectedHost = task?.host ?? recipient?.host ?? (agents === undefined ? host : undefined);
  const draftKeyFor = (target: string) => JSON.stringify(["room-chat-draft", draftScope, target]);
  const draftKey = draftKeyFor(requestedSeat || selectedAgent);
  const readDraft = (key: string) => drafts.current.get(key) ?? readTabValue(key);
  function writeDraft(key: string, draft: string) {
    drafts.current.set(key, draft);
    saveTabValue(key, draft);
  }

  function restoreDraft() {
    conversation.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }

  function selectRecipient(seatId: string) {
    if (sending.current) return;
    if (seatId === selectedSeat) {
      restoreDraft();
      return;
    }
    const editor = conversation.current?.querySelector("textarea");
    const caret = editor && { start: editor.selectionStart, end: editor.selectionEnd, direction: editor.selectionDirection };
    const destination = draftKeyFor(seatId);
    const untargeted = selectedSeat === "" ? readDraft(draftKey) : "";
    if (untargeted && !readDraft(destination)) {
      writeDraft(destination, untargeted);
      writeDraft(draftKey, "");
      caretByDraft.current.delete(draftKey);
      if (caret) caretByDraft.current.set(destination, caret);
    } else if (caret) {
      caretByDraft.current.set(draftKey, caret);
    }
    focusSelectedEditor.current = true;
    setSelectedSeat(seatId);
  }

  useLayoutEffect(() => {
    if (!focusSelectedEditor.current) return;
    focusSelectedEditor.current = false;
    const editor = conversation.current?.querySelector("textarea");
    if (!editor) return;
    editor.focus({ preventScroll: true });
    const caret = caretByDraft.current.get(draftKey);
    if (caret) editor.setSelectionRange(caret.start, caret.end, caret.direction);
  }, [draftKey]);

  async function send(message: string) {
    if (sending.current || recipientUnavailable) throw new Error("The current draft cannot be sent.");
    sending.current = true;
    setPickerLocked(true);
    try {
      await onSend(message, recipient?.seatId);
    } finally {
      sending.current = false;
      setPickerLocked(false);
    }
  }

  return (
    <section ref={conversation} className="room-chat" aria-labelledby={titleId} data-room-draft={draftKey}>
      <h1 id={titleId} className="room-chat-heading">Conversation</h1>
      {task && (
        <>
          <p className="room-chat-message">{task.message}</p>
          <TaskCard task={task} onOpen={onOpen} />
        </>
      )}
      <Composer
        key={draftKey}
        agent={selectedAgent}
        host={selectedHost}
        distinguishHost={(agents?.length ?? 0) > 1}
        sendContext={sendContext}
        recipientControl={!task && agents && agents.length > 0 && (agents.length > 1 || recipientUnavailable) ?
          <AgentPicker agents={agents} selectedSeat={requestedSeat} disabled={pickerLocked}
            onRestoreDraft={restoreDraft} onSelect={selectRecipient} /> : undefined}
        initialDraft={readDraft(draftKey)}
        onDraftChange={draft => writeDraft(draftKey, draft)}
        canSend={canSend && !recipientUnavailable}
        unavailable={!task && recipientUnavailable
          ? requestedSeat ? "This recipient is unavailable. Choose another agent. Your draft stays with this recipient."
            : "Choose an agent to send this draft."
          : "This conversation supports one assignment. Your draft stays in this tab."}
        onSend={send}
      />
    </section>
  );
}
