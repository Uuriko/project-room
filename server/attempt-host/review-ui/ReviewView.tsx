import { Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { parsePatchFiles } from "../../../vendor/t3/review/pierre.ts";
import type { FileDiffMetadata } from "../../../vendor/t3/review/codeViewTypes";
import { isCommentSubmitShortcut } from "../../../vendor/t3/review/commentSubmitShortcut.ts";
import {
  buildDiffReviewComment,
  buildDiffReviewLines,
} from "../../../vendor/t3/review/reviewCommentContext.ts";

import "./review-view.css";

export type ReviewFile = { readonly path: string; readonly patch: string };
type Side = "additions" | "deletions";
export type Anchor = { readonly path: string; readonly side: Side; readonly line: number };
export type ReviewCodeWorkbenchProps = {
  files: readonly { readonly path: string; readonly diff: FileDiffMetadata }[];
  scope: string;
  editable: boolean;
  onSelectLine: (line: Anchor, returnTo: HTMLElement | null) => void;
};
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
  readonly revealOpenedFileIn?: HTMLElement;
  readonly canDecide?: never;
  readonly workbench?: never;
  readonly onRequestChanges?: never;
  readonly onAccept?: never;
} | {
  readonly inspectOnly?: false;
  readonly onSelectLine?: never;
  readonly revealOpenedFileIn?: never;
  readonly canDecide?: boolean;
  readonly workbench?: { readonly scope: string; readonly Component: ComponentType<ReviewCodeWorkbenchProps> };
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

function ReviewRevision({ revision, files, inspectOnly, onSelectLine, revealOpenedFileIn, canDecide = true, workbench, onRequestChanges, onAccept }: ReviewViewProps) {
  const title = useId();
  const correctionLabel = useId();
  const filesPickerId = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picker, setPicker] = useState<typeof import("./ReviewFilePicker")>();
  const [pickerUnavailable, setPickerUnavailable] = useState(false);
  const [openFiles, setOpenFiles] = useState(() => new Set(files.slice(0, 1).map(file => file.path)));
  const summaries = useRef(new Map<string, HTMLElement>());
  const navigationRef = useRef<HTMLDivElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const jumpTarget = useRef<string | null>(null);
  const fileOpenedByUser = useRef<string | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [text, setText] = useState("");
  const [comments, setComments] = useState<readonly ReviewComment[]>([]);
  const [status, setStatus] = useState<"idle" | "saving" | "requested" | "accepted">("idle");
  const [error, setError] = useState("");
  const dispatching = useRef(false);
  const commentTrigger = useRef<HTMLElement | null>(null);
  const parsedFiles = useMemo(() => files.map(file => ({ ...file, diff: parseFile(file) })), [files]);
  const codeFiles = workbench && parsedFiles.length && parsedFiles.every(file => file.diff && file.diff.hunks.length)
    ? parsedFiles.flatMap(file => file.diff ? [{ path: file.path, diff: file.diff }] : []) : null;
  const hasFilePicker = inspectOnly && files.length >= 4;
  const editable = !inspectOnly && canDecide && status === "idle";

  function setFileOpen(path: string, open: boolean) {
    setOpenFiles(previous => {
      if (previous.has(path) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  useEffect(() => {
    if (!pickerOpen || picker) return;
    let active = true;
    setPickerUnavailable(false);
    void import("./ReviewFilePicker").then(module => {
      if (active) setPicker(module);
    }, () => {
      if (active) setPickerUnavailable(true);
    });
    return () => { active = false; };
  }, [pickerOpen, picker]);

  useEffect(() => {
    const navigation = navigationRef.current;
    if (!pickerOpen || !navigation) return;
    function dismissOutside(event: PointerEvent) {
      if (navigation && !event.composedPath().includes(navigation)) setPickerOpen(false);
    }
    navigation.ownerDocument.addEventListener("pointerdown", dismissOutside);
    return () => navigation.ownerDocument.removeEventListener("pointerdown", dismissOutside);
  }, [pickerOpen]);

  function closePicker() {
    setPickerOpen(false);
    pickerButton.current?.focus({ preventScroll: true });
  }

  function jumpToFile(path: string) {
    if (!summaries.current.has(path)) return;
    fileOpenedByUser.current = null;
    jumpTarget.current = path;
    setFileOpen(path, true);
    setPickerOpen(false);
  }

  useLayoutEffect(() => {
    if (pickerOpen || jumpTarget.current === null) return;
    const summary = summaries.current.get(jumpTarget.current);
    jumpTarget.current = null;
    summary?.focus({ preventScroll: true });
    summary?.scrollIntoView({ block: "start" });
  }, [pickerOpen]);

  useLayoutEffect(() => {
    const path = fileOpenedByUser.current;
    if (!path || !openFiles.has(path)) return;
    fileOpenedByUser.current = null;
    const reader = revealOpenedFileIn;
    const summary = summaries.current.get(path);
    if (!reader || !summary || !reader.contains(summary)) return;
    const change = summary.parentElement?.querySelector('.room-review-line:is([data-change="delete"], [data-change="add"])');
    if (!change) return;

    // Scroll only the reader, and keep the focused file header visible.
    const top = reader.getBoundingClientRect().top + reader.clientTop;
    const clipped = Math.ceil(change.getBoundingClientRect().bottom - (top + reader.clientHeight));
    const roomAboveHeader = Math.floor(summary.getBoundingClientRect().top - top);
    const distance = Math.min(clipped, roomAboveHeader);
    if (distance > 0) reader.scrollTop += distance;
  }, [openFiles, revealOpenedFileIn]);

  useEffect(() => {
    if (anchor || !commentTrigger.current) return;
    commentTrigger.current.focus({ preventScroll: true });
    commentTrigger.current = null;
  }, [anchor]);

  function cancelComment() {
    setAnchor(null);
    setText("");
  }

  function openComment(line: Anchor, trigger: HTMLElement | null) {
    if (!editable || anchor) return;
    commentTrigger.current = trigger;
    setAnchor(line);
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

  function renderCorrection() {
    return <div className="room-review-composer">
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
    </div>;
  }

  const navigation = <>
      <header className={inspectOnly ? "room-review-heading room-review-compact-heading" : "room-review-heading"}>
        {inspectOnly ? <h2 className="room-review-a11y-title" id={title}>Code changes</h2> : <div>
          <h2 id={title}>Review changes</h2>
          <p>Submitted revision <code>{revision}</code></p>
        </div>}
        <div className="room-review-file-tools">
          <span>{files.length} changed {files.length === 1 ? "file" : "files"}</span>
          {hasFilePicker && <button type="button" ref={pickerButton}
            aria-expanded={pickerOpen} aria-controls={filesPickerId} onKeyDown={event => {
              if (pickerOpen && event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closePicker();
              }
            }}
            onClick={event => {
              if (pickerOpen) closePicker();
              else {
                event.currentTarget.focus({ preventScroll: true });
                setPickerOpen(true);
              }
            }}>Jump to file</button>}
        </div>
      </header>
      {hasFilePicker && <div id={filesPickerId} className="room-review-file-popup" hidden={!pickerOpen}>
        {pickerOpen && (picker
          ? <picker.ReviewFilePicker paths={files.map(file => file.path)} opener={pickerButton.current} onSelect={jumpToFile} onClose={closePicker} />
          : <p className="room-review-file-search-state" role="status">
              {pickerUnavailable ? "File search is unavailable. Open a file below." : "Opening file search…"}
            </p>)}
      </div>}
  </>;

  return (
    <section className={codeFiles ? "room-review room-review-has-workbench" : "room-review"} aria-labelledby={title}>
      {codeFiles ? <h2 className="room-review-a11y-title" id={title}>Code changes</h2>
        : hasFilePicker ? <div className="room-review-navigation" ref={navigationRef} onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPickerOpen(false);
        }}>{navigation}</div> : navigation}
      {codeFiles && workbench ? <>
        <Suspense fallback={<p role="status">Opening diff…</p>}>
          <workbench.Component files={codeFiles} scope={workbench.scope} editable={editable && !anchor} onSelectLine={openComment} />
        </Suspense>
        {anchor && renderCorrection()}
      </> : parsedFiles.map(({ path, patch, diff }) => {
        const open = openFiles.has(path);
        const rows = open && diff ? buildDiffReviewLines(diff, false) : [];
        return (
          <details className="room-review-file" key={path} open={open}
            onToggle={event => setFileOpen(path, event.currentTarget.open)}>
            <summary onClick={() => {
              if (revealOpenedFileIn) fileOpenedByUser.current = open ? null : path;
            }} ref={node => {
              if (node) summaries.current.set(path, node);
              else summaries.current.delete(path);
            }}><code>{path}</code></summary>
            {open && <div className="room-review-lines">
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
                      openComment({ path, side, line }, event.currentTarget);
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
                    {composing && renderCorrection()}
                  </div>
                );
              })}
            </div>}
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
  return <ReviewRevision key={JSON.stringify([props.workbench?.scope, props.revision])} {...props} />;
}
