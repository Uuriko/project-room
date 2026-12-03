import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  activityPresentation,
  type PresentationEntry,
} from "../../../vendor/buzz/activity-presentation/activity-presentation.ts";
import { AgentPicker, type ChatAgent } from "./AgentPicker.tsx";
import { Composer as BuzzComposer } from "../../../vendor/buzz/composer/Composer.tsx";
import { sendsOnEnter } from "../../../src/conversation.js";
import "./chat.css";

export type { ChatAgent } from "./AgentPicker.tsx";

export type ChatStopControl = {
  id: string;
  state: "available" | "requested" | "interrupted" | "unconfirmed";
};

export type ChatTask = {
  state: "queued" | "working" | "blocked" | "ready" | "accepted";
  title: string;
  agent: string;
  seatId?: string;
  host?: string;
  message: string;
  activity?: PresentationEntry;
  blocker?: string;
  control?: ChatStopControl;
  statusLabel?: string;
};

export type ChatSendContext = { audience: string; descriptionId?: string; repository?: string; baseRef?: string };

type ChatViewProps = {
  task: ChatTask | null;
  agent?: string;
  host?: string;
  agents?: readonly ChatAgent[];
  defaultSeatId?: string;
  sendContext?: ChatSendContext;
  composerTool?: ReactNode;
  draftScope?: string;
  placeholder?: string;
  roomTitle?: string;
  replyInRoom?: boolean;
  sharedAsk?: boolean;
  privateAsk?: boolean;
  compact?: boolean;
  canSend?: boolean;
  onSend: (message: string, seatId?: string) => void | Promise<void>;
  onOpen: () => void;
  onStop?: (controlId: string) => void | Promise<void>;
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

const chatDraftKey = (scope: string, seatId: string) => JSON.stringify(["room-chat-draft", scope, seatId]);
export function clearChatDraft(scope: string, seatId: string) { saveTabValue(chatDraftKey(scope, seatId), ""); }

function Composer({ agent, host, distinguishHost, sendContext, composerTool, recipientControl, initialDraft, canSend, unavailable, placeholder, roomTitle, replyInRoom, sharedAsk, privateAsk, compact, onDraftChange, onSend }: {
  agent: string;
  host?: string;
  distinguishHost: boolean;
  sendContext?: ChatSendContext;
  composerTool?: ReactNode;
  recipientControl?: ReactNode;
  initialDraft: string;
  canSend: boolean;
  unavailable?: string;
  placeholder?: string;
  roomTitle?: string;
  replyInRoom?: boolean;
  sharedAsk?: boolean;
  privateAsk?: boolean;
  compact?: boolean;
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
  const checkout = sendContext?.repository && sendContext.baseRef
    ? `${sendContext.repository} @ ${sendContext.baseRef}` : undefined;
  const context = sendContext && <span className="room-chat-target">
    {sendContext.audience}{checkout && ` · ${checkout}`}
  </span>;
  const scope = compact && checkout && sendContext ? <details className="room-chat-scope">
    <summary>{sendContext.audience} · {sendContext.baseRef}</summary>
    <span>{checkout}</span>
  </details> : context;
  const iconOnly = compact && (replyInRoom || privateAsk);
  return <BuzzComposer
    value={draft}
    label={replyInRoom && !sharedAsk ? "Message reply in room" : roomTitle ? `Message room ${roomTitle}` : `Message to ${label}`}
    submitLabel={replyInRoom ? (sharedAsk ? `Send to ${label} in #general` : "Send reply in #general") : roomTitle ? "Post to room" : sharedAsk ? `Ask ${label} in room`
      : privateAsk ? `Send privately to ${label}` : `Send to ${label}`}
    placeholder={placeholder}
    context={compact ? undefined : context}
    tools={composerTool ?? (compact && scope)}
    submitText={iconOnly ? undefined : replyInRoom ? "Send" : roomTitle ? "Post to room" : sharedAsk ? "Ask in room"
      : privateAsk ? "Send privately" : compact ? "Send" : undefined}
    trailingTool={roomTitle ? undefined : recipientControl ?? <span className="room-chat-target">{host ? `${agent} · ${host}` : agent}</span>}
    sending={sending}
    sendDisabled={!canSend}
    status={!canSend ? unavailable : undefined}
    error={error || undefined}
    textareaProps={{ "aria-describedby": sendContext?.descriptionId, onKeyDown(event) {
      if (!sendsOnEnter(event.nativeEvent, matchMedia("(hover: none) and (pointer: coarse)").matches)) return;
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    } }}
    onValueChange={next => {
      setDraft(next);
      onDraftChange(next);
    }}
    onSubmit={submit}
  />;
}

const stopLabels = {
  requested: "Stop requested",
  interrupted: "Agent turn interrupted",
  unconfirmed: "Stop unconfirmed",
} as const;

function StopAction({ controlId, statusId, buttonRef, onStop }: {
  controlId: string;
  statusId: string;
  buttonRef: (button: HTMLButtonElement | null) => void;
  onStop: NonNullable<ChatViewProps["onStop"]>;
}) {
  const submitted = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState(false);

  async function stop() {
    if (submitted.current) return;
    submitted.current = true;
    setUnavailable(true);
    setError(false);
    try {
      await onStop(controlId);
    } catch {
      submitted.current = false;
      setUnavailable(false);
      setError(true);
    }
  }

  return <>
    <button ref={buttonRef} className="room-chat-stop" type="button" aria-describedby={statusId}
      aria-disabled={unavailable} onClick={stop}>Stop agent</button>
    {error && <p className="room-chat-stop-error" role="alert">Couldn’t request Stop. Try again.</p>}
  </>;
}

export function TaskCard({ task, onOpen, onStop, children }: Pick<ChatViewProps, "onStop"> & {
  task: ChatTask; onOpen?: ChatViewProps["onOpen"]; children?: ReactNode;
}) {
  const titleId = useId();
  const statusId = useId();
  const status = useRef<HTMLParagraphElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const moveStopFocus = useRef(false);
  const setStopButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button && stopButton.current === document.activeElement) moveStopFocus.current = true;
    stopButton.current = button;
  }, []);
  useLayoutEffect(() => {
    if (!moveStopFocus.current) return;
    moveStopFocus.current = false;
    if (document.activeElement === document.body) status.current?.focus({ preventScroll: true });
  });
  const activity = task.activity ? activityPresentation(task.activity) : undefined;
  const control = task.control;
  const stopStatus = control && control.state !== "available" ? stopLabels[control.state] : undefined;
  const reviewable = task.state === "ready" || task.state === "accepted";
  return (
    <article className="room-chat-task" aria-labelledby={children ? undefined : titleId} aria-label={children ? task.title : undefined}>
      {children ?? <h2 id={titleId}>{task.title}</h2>}
      <div className="room-chat-activity">
        <p id={statusId} ref={status} className="room-chat-status" role="status" aria-atomic="true" tabIndex={-1}>
          {reviewable || !stopStatus ? task.statusLabel ?? taskLabels[task.state] : stopStatus} <span className="room-chat-actor"><span className="room-chat-actor-separator">· </span>{task.agent}{task.host ? ` · ${task.host}` : ""}</span>
          {reviewable && stopStatus && <span> · {stopStatus}</span>}
        </p>
        {control?.state === "available" && onStop && !reviewable &&
          <StopAction key={control.id} controlId={control.id} statusId={statusId} buttonRef={setStopButton} onStop={onStop} />}
      </div>
      {task.state === "blocked" && task.blocker && <p className="room-chat-blocker">{task.blocker}</p>}
      {(task.state === "working" || task.state === "blocked") && activity && control?.state !== "interrupted" && (
        <p className="room-chat-tool">{activity.title}{activity.target && ` · ${activity.target}`}</p>
      )}
      {reviewable && onOpen && (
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
  composerTool,
  draftScope,
  canSend = task === null,
  placeholder,
  roomTitle,
  replyInRoom,
  sharedAsk,
  privateAsk,
  compact,
  onSend,
  onOpen,
  onStop,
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
  const draftKeyFor = (target: string) => chatDraftKey(draftScope, target);
  const draftKey = draftKeyFor(roomTitle ? "general" : requestedSeat || selectedAgent);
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
    <section ref={conversation} className={compact ? "room-chat room-chat-compact" : "room-chat"} aria-labelledby={titleId} data-room-draft={draftKey}>
      <h1 id={titleId} className="room-chat-heading">Conversation</h1>
      {task && (
        <>
          <p className="room-chat-message">{task.message}</p>
          <TaskCard task={task} onOpen={onOpen} onStop={onStop} />
        </>
      )}
      <Composer
        key={draftKey}
        agent={selectedAgent}
        host={selectedHost}
        distinguishHost={(agents?.length ?? 0) > 1}
        sendContext={sendContext}
        composerTool={composerTool}
        recipientControl={!task && agents && agents.length > 0 && (agents.length > 1 || recipientUnavailable) ?
          <AgentPicker agents={agents} selectedSeat={requestedSeat} disabled={pickerLocked}
            onRestoreDraft={restoreDraft} onSelect={selectRecipient} /> : undefined}
        initialDraft={readDraft(draftKey)}
        onDraftChange={draft => writeDraft(draftKey, draft)}
        placeholder={placeholder}
        roomTitle={roomTitle}
        replyInRoom={replyInRoom}
        sharedAsk={sharedAsk}
        privateAsk={privateAsk}
        compact={compact}
        canSend={canSend && !recipientUnavailable}
        unavailable={!task && recipientUnavailable
          ? requestedSeat ? "This recipient is unavailable. Choose another agent. Your draft stays with this recipient." : undefined
          : "This conversation supports one assignment. Your draft stays in this tab."}
        onSend={send}
      />
    </section>
  );
}
