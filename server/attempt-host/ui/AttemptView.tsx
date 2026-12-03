import type { Ref } from "react";
import { ComposerPendingApprovalActions } from "../../../vendor/t3/effect-codex-app-server/approval/web/chat/ComposerPendingApprovalActions.tsx";
import { type ApprovalDecision, type Attempt, attemptStatuses, canRespond } from "./attempt.ts";

const approvalOptions = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
] as const;

export function AttemptView({ attempt, busy, message, statusRef, onRespond }: {
  attempt: Attempt | null;
  busy: boolean;
  message: string;
  statusRef?: Ref<HTMLParagraphElement>;
  onRespond: (requestId: string, decision: ApprovalDecision) => Promise<void>;
}) {
  const approval = attempt?.approval;
  return (
    <main aria-labelledby="attempt-heading">
      <header className="room-heading">Project Room</header>
      <section aria-labelledby="attempt-heading">
        <h1 id="attempt-heading">Execution attempt</h1>
        {attempt ? (
          <>
            <p className="attempt-state" role="status" aria-atomic="true" ref={statusRef} tabIndex={-1}>{attemptStatuses[attempt.state]}</p>
            <dl>
              <div><dt>Attempt</dt><dd><code>{attempt.attemptId}</code></dd></div>
              <div><dt>Worktree</dt><dd><code>{attempt.worktree}</code></dd></div>
              <div><dt>Base revision</dt><dd><code>{attempt.baseRevision}</code></dd></div>
            </dl>
            {approval && (
              <section className="pending-action" aria-labelledby="approval-heading">
                <h2 id="approval-heading">Approval request</h2>
                <p>{approval.summary}</p>
                <div className="approval-actions">
                  <ComposerPendingApprovalActions
                    presentation="inline"
                    requestId={approval.requestId}
                    canRespond={canRespond(attempt, approval.requestId)}
                    isResponding={busy}
                    options={approvalOptions}
                    onRespondToApproval={(requestId, decision) => {
                      if (decision === "accept" || decision === "decline") return onRespond(requestId, decision);
                      return Promise.resolve();
                    }}
                  />
                </div>
              </section>
            )}
          </>
        ) : <p role="status" aria-atomic="true" ref={statusRef} tabIndex={-1}>{message || "Loading attempt…"}</p>}
        {attempt && message && <p role="alert">{message}</p>}
      </section>
    </main>
  );
}
