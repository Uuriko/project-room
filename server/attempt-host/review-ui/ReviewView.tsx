import { useEffect, useId, useMemo, useRef, useState } from "react";
import { parsePatchFiles } from "../../../vendor/t3/review/pierre.ts";
import { isCommentSubmitShortcut } from "../../../vendor/t3/review/commentSubmitShortcut.ts";
import {
  buildDiffReviewComment,
  buildDiffReviewLines,
} from "../../../vendor/t3/review/reviewCommentContext.ts";

import "./review-view.css";

export type ReviewFile = { readonly path: string; readonly patch: string };
type Side = "additions" | "deletions";
type Anchor = { readonly path: string; readonly side: Side; readonly line: number };
export type ReviewComment = {
  readonly path: string;
  readonly side: Side;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly patch: string;
};

export type ReviewViewProps = {
  readonly revision: string;
  readonly files: readonly ReviewFile[];
} & ({
  readonly inspectOnly: true;
  readonly onSelectLine?: (comment: ReviewComment, trigger: HTMLButtonElement) => void;
  readonly canDecide?: never;
  readonly onRequestChanges?: never;
  readonly onAccept?: never;
} | {
  readonly inspectOnly?: false;
  readonly onSelectLine?: never;
  readonly canDecide?: boolean;
  readonly onRequestChanges: (revision: string, comments: readonly ReviewComment[]) => void | Promise<void>;
  readonly onAccept: (revision: string) => void | Promise<void>;
});

function parseFile(file: ReviewFile) {
  try {
    const parsed = parsePatchFiles(file.patch, { disableLineMatching: true, throwOnError: true });
    const files = parsed.flatMap(section => section.files);
    return files.length === 1 ? files[0] : null;
  } catch {
    return null;
  }
}

function ReviewRevision({ revision, files, inspectOnly, onSelectLine, canDecide = true, onRequestChanges, onAccept }: ReviewViewProps) {
  const title = useId();
  const correctionLabel = useId();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [text, setText] = useState("");
  const [comments, setComments] = useState<readonly ReviewComment[]>([]);
  const [status, setStatus] = useState<"idle" | "saving" | "requested" | "accepted">("idle");
  const [error, setError] = useState("");
  const dispatching = useRef(false);
  const commentTrigger = useRef<HTMLButtonElement | null>(null);
  const parsedFiles = useMemo(() => files.map(file => ({ ...file, diff: parseFile(file) })), [files]);
  const editable = !inspectOnly && canDecide && status === "idle";

  useEffect(() => {
    if (anchor || !commentTrigger.current) return;
    commentTrigger.current.focus();
    commentTrigger.current = null;
  }, [anchor]);

  function cancelComment() {
    setAnchor(null);
    setText("");
  }

  function addComment() {
    if (!editable || !anchor || !text.trim()) return;
    const file = parsedFiles.find(file => file.path === anchor.path);
    if (!file?.diff) return;
    const donor = buildDiffReviewComment({
      id: "comment", sectionId: revision, sectionTitle: "Changes", filePath: file.path, fileDiff: file.diff,
      range: { start: anchor.line, side: anchor.side, end: anchor.line },
      text,
    });
    if (!donor) return;
    setComments(previous => [...previous, {
      path: anchor.path, side: anchor.side, startLine: anchor.line, endLine: anchor.line,
      text: donor.text, patch: donor.diff,
    }]);
    cancelComment();
  }

  async function decide(decision: "request-changes" | "accept") {
    if (!onRequestChanges || !onAccept || dispatching.current || !editable || anchor ||
      (decision === "request-changes" && !comments.length)) return;
    dispatching.current = true;
    setStatus("saving");
    setError("");
    try {
      if (decision === "request-changes") await onRequestChanges(revision, comments);
      else await onAccept(revision);
      setStatus(decision === "request-changes" ? "requested" : "accepted");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not record the decision. Try again.");
      setStatus("idle");
    } finally {
      dispatching.current = false;
    }
  }

  return (
    <section className="room-review" aria-labelledby={title}>
      <header className="room-review-heading">
        <div>
          <h2 id={title}>{inspectOnly ? "Code changes" : "Review changes"}</h2>
          <p>{inspectOnly ? "Reported revision " : "Submitted revision "}<code>{revision}</code></p>
        </div>
        <span>{files.length} {files.length === 1 ? "file" : "files"}</span>
      </header>

      {parsedFiles.map(({ path, patch, diff }, fileIndex) => {
        const rows = diff ? buildDiffReviewLines(diff, false) : [];
        return (
          <details className="room-review-file" key={path} open={fileIndex === 0 || undefined}>
            <summary><code>{path}</code></summary>
            <div className="room-review-lines">
              {rows.length === 0 && (
                <p>{diff ? "This change has no line diff." : "Line comments are unavailable for this change."}</p>
              )}
              {rows.length === 0 && patch.trim() && <pre>{patch}</pre>}
              {rows.map((row, rowIndex) => {
                const side = row.change === "delete" ? "deletions" : "additions";
                const line = side === "deletions" ? row.oldLineNumber : row.newLineNumber;
                const changed = row.change === "delete" || row.change === "add";
                const composing = anchor?.path === path && anchor.line === line && anchor.side === side;
                const label = side === "deletions" ? "removed" : "added";
                const commentButton = changed && line !== null && (inspectOnly && !onSelectLine
                  ? <span className="room-review-line-number" aria-hidden="true">{line}</span> :
                  <button type="button" className="room-review-line-button" disabled={inspectOnly ? !onSelectLine : !editable || !!anchor}
                    aria-label={`Comment on ${label} line ${line} in ${path}`}
                    onClick={event => {
                      if (onSelectLine && diff) {
                        const selected = buildDiffReviewComment({
                          id: "feedback", sectionId: revision, sectionTitle: "Code changes", filePath: path, fileDiff: diff,
                          range: { start: line, side, end: line }, text: "Feedback",
                        });
                        if (selected) onSelectLine({ path, side, startLine: line, endLine: line, text: "", patch: selected.diff }, event.currentTarget);
                        return;
                      }
                      commentTrigger.current = event.currentTarget;
                      setAnchor({ path, side, line });
                    }}>
                    {line}
                  </button>
                );
                return (
                  <div key={rowIndex} data-review-line={line ?? undefined} data-review-side={side}>
                    <div className="room-review-line" data-change={row.change}>
                      {side === "deletions" ? commentButton : (
                        <span className="room-review-line-number" aria-hidden="true">{row.oldLineNumber}</span>
                      )}
                      {row.change === "add" ? commentButton : (
                        <span className="room-review-line-number" aria-hidden="true">{row.newLineNumber}</span>
                      )}
                      <code><span aria-hidden="true">{row.change === "add" ? "+" : row.change === "delete" ? "−" : " "}</span> {row.content}</code>
                    </div>
                    {composing && (
                      <div className="room-review-composer">
                        <label htmlFor={correctionLabel}>Correction</label>
                        <textarea id={correctionLabel} value={text} onChange={event => setText(event.currentTarget.value)}
                          autoFocus rows={3} onKeyDown={event => {
                            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                            if (event.key === "Escape") {
                              event.preventDefault();
                              cancelComment();
                            }
                            if (isCommentSubmitShortcut(event, text, !editable)) {
                              event.preventDefault();
                              addComment();
                            }
                          }} />
                        <div>
                          <button type="button" onClick={cancelComment}>Cancel</button>
                          <button type="button" onClick={addComment} disabled={!text.trim()}>Add comment</button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </details>
        );
      })}

      {comments.length > 0 && (
        <div className="room-review-comments" aria-label="Line comments">
          <ul>
            {comments.map((comment, index) => (
              <li key={index}>
                <strong>{comment.path} · {comment.side === "deletions" ? "removed" : "added"} line {comment.startLine}</strong>
                <p>{comment.text}</p>
                {editable && <button type="button" aria-label={`Remove comment ${index + 1}`}
                  onClick={() => setComments(previous => previous.filter((_, at) => at !== index))}>Remove</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!inspectOnly && <footer className="room-review-actions">
        {error && <p role="alert">{error}</p>}
        <p role="status" aria-live="polite">
          {status === "requested" ? "Changes requested." : status === "accepted" ? "Revision accepted." : status === "saving" ? "Recording decision…" : ""}
        </p>
        <div>
          <button type="button" disabled={!editable || !!anchor || !comments.length}
            onClick={() => { void decide("request-changes"); }}>Request changes</button>
          <button type="button" disabled={!editable || !!anchor || comments.length > 0}
            onClick={() => { void decide("accept"); }}>Accept revision</button>
        </div>
      </footer>}
    </section>
  );
}

export function ReviewView(props: ReviewViewProps) {
  // A correction or decision on the old submit must never leak to a new revision.
  return <ReviewRevision key={props.revision} {...props} />;
}
