import { useLayoutEffect, useRef, useState } from "react";
import { draftRefused, type RoomClient } from "../../../src/client.js";
import { draftRecoveryScope } from "../../../src/conversation.js";
import { DM_CONSENT_REFUSAL_CODES } from "../../../src/dm-consents.js";
import { exactResultHref } from "../../../src/record-link.js";
import { confirmsReplyCommand, replyDraftData } from "../../../src/reply-requests.js";
import type { RequestResult } from "./AuthenticatedRoom";

type Pending = { id: string; messageId: string; expectedRevision: number };
type Draft = { note: string; pending?: Pending; sent?: true };
const noteLimit = 3000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function readDraft(key: string): Draft {
  try {
    const saved: Draft = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof saved?.note === "string" && saved.note.length <= noteLimit) {
      const attempt = saved.pending;
      if (attempt && uuid.test(attempt.id) && uuid.test(attempt.messageId) &&
        Number.isSafeInteger(attempt.expectedRevision) && attempt.expectedRevision >= 0 && saved.note.trim()) {
        return { note: saved.note, pending: attempt };
      }
      return { note: saved.note, ...(saved.sent === true && { sent: true }) };
    }
  } catch { /* The tab can still edit a draft without storage. */ }
  return { note: "" };
}

export function PrivateResultFeedback({ client, source, recipientId, recipientName, requestId,
  evidenceMessageId, evidenceVersion, workRevision, historical }: {
  client: RoomClient; source: RequestResult; recipientId: string; recipientName: string; requestId: string;
  evidenceMessageId: string; evidenceVersion: string; workRevision: number; historical: boolean;
}) {
  const identity = client.session;
  const key = JSON.stringify(["room-result-feedback", draftRecoveryScope(identity), requestId, source.completionEventId, recipientId]);
  const [draft, setDraft] = useState(() => readDraft(key));
  const [open, setOpen] = useState(Boolean(draft.note || draft.pending));
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("");
  const busy = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (open && !draft.pending) editor.current?.focus();
    if (!open && restoreFocus.current) launch.current?.focus({ preventScroll: true });
    restoreFocus.current = false;
  }, [open]);

  function save(value: Draft) {
    setDraft(value);
    try {
      if (value.note || value.pending || value.sent) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch { /* Keep the in-memory draft if the browser blocks storage. */ }
  }

  async function send() {
    const session = client.session, generation = client.generation;
    const retry = Boolean(draft.pending);
    if (!session || !client.ownsAccountSession() || busy.current || !draft.note.trim() || historical && !retry) return;
    const link = exactResultHref({ roomId: session.roomId, ...source }, { origin: location.origin, pathname: "/" });
    if (!link) return;
    const attempt = draft.pending ?? { id: crypto.randomUUID(), messageId: crypto.randomUUID(), expectedRevision: workRevision };
    const data = replyDraftData({ kind: "request", workItemId: source.workItemId,
      resultEventId: source.completionEventId, resultMessageId: evidenceMessageId }, {
      body: `${draft.note.trim()}\n\nReviewed submission: ${link}`, toMemberId: recipientId, replyToId: evidenceMessageId,
      messageId: attempt.messageId, channelId: undefined,
    });
    const command = { id: attempt.id, type: "message.posted", data, causationId: source.completionEventId,
      ifWorkResult: { requestMessageId: requestId, expectedRevision: attempt.expectedRevision, evidenceVersion } };
    const owned = () => session === client.session && generation === client.generation && client.ownsAccountSession();
    busy.current = true;
    setSending(true);
    setStatus("");
    save({ note: draft.note, pending: attempt });
    try {
      const receipt = await client.send(command);
      if (!owned()) return;
      const confirmed = await confirmsReplyCommand(receipt, command, session.roomId, session.member.id);
      if (!owned()) return;
      if (!confirmed) { setStatus("Room could not confirm the send."); return; }
      save({ note: "", sent: true });
      setOpen(false);
    } catch (cause) {
      if (!owned()) return;
      const error = cause as { code?: string; status?: number };
      if (error.code === "result_feedback_changed" || draftRefused(error, retry) ||
        (error.status === 403 && DM_CONSENT_REFUSAL_CODES.includes(error.code ?? ""))) {
        save({ note: draft.note });
        setStatus(error.code === "result_feedback_changed" ? "The submission changed. Your feedback draft is still here."
          : "Feedback could not be sent. Your draft is still here.");
      } else {
        setStatus("Room could not confirm the send.");
      }
    } finally {
      busy.current = false;
      if (owned()) setSending(false);
    }
  }

  if (draft.sent) return <div className="room-feedback">
    <p role="status">Feedback sent privately to {recipientName}.</p>
    {!historical && <button className="room-result-link" type="button" onClick={() => {
      save({ note: "" });
      setOpen(true);
    }}>Send more feedback</button>}
  </div>;
  if (!open) return historical && !draft.note ? null : <button className="room-result-link room-feedback" ref={launch} type="button"
    onClick={() => setOpen(true)}>{historical ? "View feedback draft" : "Send feedback"}</button>;
  function close() {
    restoreFocus.current = true;
    setOpen(false);
  }
  const message = status || (draft.pending && !sending ? "Room could not confirm the send." : "");
  return <form className="room-feedback" aria-label="Private result feedback" onSubmit={event => { event.preventDefault(); void send(); }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && !draft.pending) {
        event.preventDefault();
        close();
      }
    }}>
    <p>Private · You and {recipientName}</p>
    <label htmlFor="room-result-feedback">Feedback on this submission</label>
    <textarea ref={editor} id="room-result-feedback" rows={3} maxLength={noteLimit} value={draft.note}
      readOnly={Boolean(draft.pending)} onChange={event => save({ note: event.currentTarget.value })} />
    {historical && !draft.pending && <p role="status">Draft kept with this earlier submission.</p>}
    {message && <p role="status">{message}</p>}
    <div>
      {!draft.pending && <button className="room-result-link" type="button" onClick={close}>Cancel</button>}
      {(!historical || draft.pending) && <button className="room-result-link" type="submit"
        disabled={sending || !draft.note.trim()}>{sending ? "Sending…" : draft.pending ? "Retry same feedback" : "Send feedback"}</button>}
    </div>
  </form>;
}
