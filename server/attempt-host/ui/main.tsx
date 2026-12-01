import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { type ApprovalDecision, type Attempt, canRespond, getAttempt, sendApproval } from "./attempt.ts";
import { AttemptView } from "./AttemptView.tsx";
import "./room-attempt.css";

const connectionUnavailable = "Room connection unavailable. Checking again…";

function App() {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const refreshing = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const active = useRef(true);
  const status = useRef<HTMLParagraphElement>(null);
  const decisionFocus = useRef<Element | null>(null);

  function onReadFailure(error: unknown) {
    setAttempt(null);
    setMessage(error instanceof Error && error.message === "Room access unavailable."
      ? error.message
      : connectionUnavailable);
  }

  useEffect(() => {
    active.current = true;

    async function refresh() {
      if (submitting.current || refreshing.current) return;
      const abort = new AbortController();
      refreshing.current = abort;
      try {
        const next = await getAttempt(AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]));
        if (!abort.signal.aborted) {
          setAttempt(next);
          setMessage("");
        }
      } catch (error) {
        if (!abort.signal.aborted) onReadFailure(error);
      } finally {
        if (refreshing.current === abort) refreshing.current = null;
      }
    }

    void refresh();
    const polling = window.setInterval(() => void refresh(), 1400);
    return () => {
      active.current = false;
      window.clearInterval(polling);
      refreshing.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (busy || !decisionFocus.current) return;
    const focusedControl = decisionFocus.current;
    decisionFocus.current = null;
    if (document.activeElement === document.body || document.activeElement === focusedControl) {
      status.current?.focus();
    }
  }, [busy]);

  async function respond(requestId: string, decision: ApprovalDecision) {
    if (submitting.current || !attempt || !canRespond(attempt, requestId)) return;
    submitting.current = true;
    decisionFocus.current = document.activeElement?.closest(".approval-actions button") ?? null;
    // A poll that began before the click must not publish stale readiness after the reply.
    refreshing.current?.abort();
    setBusy(true);
    setMessage("");
    try {
      try {
        await sendApproval(attempt, requestId, decision, AbortSignal.timeout(5000));
      } catch {
        if (active.current) setMessage("Room did not confirm the approval. Check the current request.");
      }
      try {
        const next = await getAttempt(AbortSignal.timeout(5000));
        if (active.current) setAttempt(next);
      } catch (error) {
        if (active.current) onReadFailure(error);
      }
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <AttemptView attempt={attempt} busy={busy} message={message} statusRef={status} onRespond={respond} />;
}

createRoot(document.getElementById("room-attempt")!).render(<App />);
