import { useId, useLayoutEffect, useRef, useState } from "react";
import { draftRefused, type RoomClient } from "../../../src/client.js";
import { draftRecoveryScope } from "../../../src/conversation.js";
import { PRIVATE_RESULT_DECISION_REASON } from "../../../src/work-packet.js";
import { confirmsWorkAction } from "../../../src/workflow.js";
import type { RequestResult } from "./AuthenticatedRoom";
import "./private-result-acceptance.css";

type Props = {
  client: RoomClient;
  source: RequestResult;
  recipientName: string;
  expectedRevision: number;
  evidenceVersion: string;
  available: boolean;
  accepted?: boolean;
  focusAccepted?: () => void;
};
type Pending = { id: string; sourceMessageId: string; expectedRevision: number };
type Draft = { reason: string; pending?: Pending };
const reasonLimit = 4000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function readDraft(key: string): Draft {
  try {
    const draft: Draft = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof draft?.reason === "string" && draft.reason.length <= reasonLimit && draft.reason.isWellFormed()) {
      const pending = draft.pending;
      if (draft.reason.trim() && pending && typeof pending.id === "string" && uuid.test(pending.id)
        && typeof pending.sourceMessageId === "string" && uuid.test(pending.sourceMessageId)
        && Number.isSafeInteger(pending.expectedRevision) && pending.expectedRevision >= 0) {
        return { reason: draft.reason, pending: { id: pending.id, sourceMessageId: pending.sourceMessageId,
          expectedRevision: pending.expectedRevision } };
      }
      return { reason: draft.reason };
    }
  } catch { /* A blocked storage API should not prevent use of the form. */ }
  return { reason: "" };
}

export function PrivateResultAcceptance(props: Props) {
  const scope = draftRecoveryScope(props.client.session);
  if (!scope) return null;
  const { workItemId, completionEventId } = props.source;
  const key = JSON.stringify(["room-private-result-acceptance", scope, workItemId, completionEventId, props.evidenceVersion]);
  return <AcceptanceForm key={key} {...props} draftKey={key} />;
}

function AcceptanceForm({ client, source, recipientName, expectedRevision, evidenceVersion, available,
  accepted, focusAccepted, draftKey }: Props & { draftKey: string }) {
  const [draft, setDraft] = useState(() => readDraft(draftKey));
  const [open, setOpen] = useState(Boolean(draft.pending));
  const [sending, setSending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState("");
  const busy = useRef(false);
  const mounted = useRef(false);
  const launch = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const success = useRef<HTMLParagraphElement>(null);
  const focusDestination = useRef<"open" | "close" | "success" | null>(null);
  const reasonId = useId();
  const audienceId = `${reasonId}-audience`;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    const destination = focusDestination.current;
    focusDestination.current = null;
    if (accepted && (destination === "success" || success.current === document.activeElement)) {
      focusAccepted?.();
      if (destination === "success" && (!focusAccepted || document.activeElement === document.body)) {
        success.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (destination === "success") success.current?.focus({ preventScroll: true });
    else if (destination === "close") launch.current?.focus({ preventScroll: true });
    else if (destination === "open") (draft.pending ? action.current : editor.current)?.focus();
  }, [open, confirmed, accepted, focusAccepted]);

  function save(value: Draft) {
    setDraft(value);
    try {
      if (value.reason || value.pending) sessionStorage.setItem(draftKey, JSON.stringify(value));
      else sessionStorage.removeItem(draftKey);
    } catch { /* Keep the in-memory draft if the browser blocks storage. */ }
  }

  async function accept() {
    const { session, generation } = client;
    const reason = draft.reason.trim();
    const retry = Boolean(draft.pending);
    if (!session || !client.ownsAccountSession() || busy.current || !reason || !reason.isWellFormed() || !available && !retry) return;
    const attempt = draft.pending ?? { id: crypto.randomUUID(), sourceMessageId: crypto.randomUUID(), expectedRevision };
    const decision = { id: attempt.id, type: "owner.decision_recorded",
      data: { workItemId: source.workItemId, completionEventId: source.completionEventId, evidenceVersion,
        expectedRevision: attempt.expectedRevision, decision: "approved", reason: PRIVATE_RESULT_DECISION_REASON } };
    const command = { ...decision, privateDecisionReason: reason, data: { ...decision.data, sourceMessageId: attempt.sourceMessageId } };
    const owned = () => mounted.current && session === client.session && generation === client.generation && client.ownsAccountSession();
    busy.current = true;
    setSending(true);
    setStatus("");
    save({ reason: draft.reason, pending: attempt });
    try {
      const receipt = await client.send(command);
      if (!owned()) return;
      const matches = await confirmsWorkAction(receipt, decision, session.roomId, session.member.id);
      if (!owned()) return;
      if (!matches) { setStatus("Room could not confirm the acceptance."); return; }
      if (launch.current === document.activeElement || form.current?.contains(document.activeElement))
        focusDestination.current = "success";
      save({ reason: "" });
      setConfirmed(true);
      setOpen(false);
    } catch (cause) {
      if (!owned()) return;
      const error = cause as { code?: string; status?: number };
      const changed = error?.status === 409 && error.code === "private_decision_changed";
      const forbidden = error?.status === 403 && error.code === "private_decision_forbidden";
      if (changed || forbidden || draftRefused(error, retry)) {
        save({ reason: draft.reason });
        setStatus(changed ? "The submission changed. Your reason is still here."
          : "Acceptance could not be recorded. Your reason is still here.");
      } else setStatus("Room could not confirm the acceptance.");
    } finally {
      busy.current = false;
      if (owned()) setSending(false);
    }
  }

  function close() {
    focusDestination.current = "close";
    setOpen(false);
  }

  if (confirmed) return <p className={accepted ? "room-acceptance-status-hidden" : "room-feedback"}
    role="status" aria-label={accepted ? "Accepted" : undefined} ref={success} tabIndex={-1}>
    {!accepted && "Acceptance recorded."}
  </p>;
  if (!available && !draft.pending && !draft.reason) return null;
  if (!open) return <button className="room-result-link room-acceptance-launch" data-primary={available && !draft.pending}
    ref={launch} type="button" onClick={() => {
    focusDestination.current = "open";
    setOpen(true);
  }}>{draft.pending ? "Review pending acceptance" : available ? "Accept revision" : "View acceptance draft"}</button>;

  const message = status || (draft.pending && !sending ? "Room could not confirm the acceptance." : "");
  return <form className="room-feedback room-private-acceptance" ref={form} aria-label="Accept revision"
    onSubmit={event => { event.preventDefault(); void accept(); }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
    <p id={audienceId}>Private · You and {recipientName}</p>
    <label htmlFor={reasonId}>Why are you accepting this revision?</label>
    <textarea ref={editor} id={reasonId} rows={3} maxLength={reasonLimit} value={draft.reason}
      aria-describedby={audienceId} readOnly={!available || Boolean(draft.pending)}
      onChange={event => save({ reason: event.currentTarget.value })} />
    {!available && !draft.pending && <p role="status">Your draft is still with this submission.</p>}
    {message && <p role="status">{message}</p>}
    <div>
      <button className="room-result-link" type="button" onClick={close}>{available && !draft.pending ? "Cancel" : "Close"}</button>
      {(available || draft.pending) && <button className="room-result-link" ref={action} type="submit"
        aria-disabled={sending || undefined} disabled={!draft.reason.trim() || !draft.reason.isWellFormed()}>
        {sending ? "Recording…" : draft.pending ? "Retry same acceptance" : "Accept revision"}
      </button>}
    </div>
  </form>;
}
