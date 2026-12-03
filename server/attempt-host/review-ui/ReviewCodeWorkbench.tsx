import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodeViewHandle, FileDiffMetadata, SelectedLineRange } from "../../../vendor/t3/review/codeViewTypes";
import { StyledDiffCodeView } from "../../../vendor/t3/review/StyledDiffCodeView";
import { useCodeViewScrollRestore } from "../../../vendor/t3/review/useCodeViewScrollRestore";
import { useCodeViewFileReveal } from "../../../vendor/t3/review/useCodeViewFileReveal";
import { buildDiffReviewLines } from "../../../vendor/t3/review/reviewCommentContext";
import type { Anchor, ReviewCodeWorkbenchProps } from "./ReviewView";

type File = { readonly path: string; readonly diff: FileDiffMetadata };

function changedLines(file: File) {
  return buildDiffReviewLines(file.diff, false).flatMap(row => {
    if (row.change === "add" && row.newLineNumber !== null)
      return [{ path: file.path, line: row.newLineNumber, side: "additions" }] as Anchor[];
    if (row.change === "delete" && row.oldLineNumber !== null)
      return [{ path: file.path, line: row.oldLineNumber, side: "deletions" }] as Anchor[];
    return [];
  });
}

const lineKey = ({ line, side }: Anchor) => `${side}:${line}`;
const openFilesByScope = new Map<string, ReadonlySet<string>>();

function identifyViewport(node: HTMLDivElement | null) {
  if (!node) return;
  node.tabIndex = 0;
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", "Diff viewport");
}

export function ReviewCodeWorkbench({ files, scope, editable, onSelectLine }: ReviewCodeWorkbenchProps) {
  const [selectedPath, setSelectedPath] = useState(files[0]?.path ?? "");
  const [selectedLineKey, setSelectedLineKey] = useState("");
  const [linePickerOpen, setLinePickerOpen] = useState(false);
  const [openFiles, setOpenFiles] = useState(() => new Set(openFilesByScope.get(scope) ?? files.slice(0, 1).map(file => file.path)));
  const commentButton = useRef<HTMLButtonElement>(null);
  const linePickerButton = useRef<HTMLElement>(null);
  const fileKeys = useMemo(() => new Map(files.map(file => [file.path, JSON.stringify([scope, file.path])])), [files, scope]);
  const pathsByKey = useMemo(() => new Map([...fileKeys].map(([path, key]) => [key, path])), [fileKeys]);
  const byPath = useMemo(() => new Map(files.map(file => [file.path, file])), [files]);
  const lines = useMemo(() => {
    const file = byPath.get(selectedPath);
    return linePickerOpen && file ? changedLines(file) : [];
  }, [byPath, linePickerOpen, selectedPath]);
  const selectedLine = lines.find(line => lineKey(line) === selectedLineKey);
  const estimatedHeight = files.reduce((total, file) => total + 32 + (openFiles.has(file.path)
    ? file.diff.unifiedLineCount * 22 + file.diff.hunks.length * 24 + 8 : 0), 0);
  const restore = useCodeViewScrollRestore(scope, true, null);
  const reveal = useCodeViewFileReveal();

  useEffect(() => {
    openFilesByScope.delete(scope);
    openFilesByScope.set(scope, openFiles);
    if (openFilesByScope.size > 32) {
      const oldest = openFilesByScope.keys().next().value;
      if (oldest !== undefined) openFilesByScope.delete(oldest);
    }
  }, [openFiles, scope]);

  const attach = useCallback((handle: CodeViewHandle<undefined, undefined> | null) => {
    restore.attach(handle);
    reveal.attach(handle);
  }, [restore, reveal]);
  function flush() {
    restore.flush();
    reveal.flush();
  }

  function setOpen(path: string, open: boolean) {
    setOpenFiles(previous => {
      if (previous.has(path) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  function requestReveal(path: string, range?: SelectedLineRange) {
    const key = fileKeys.get(path);
    if (!key) return;
    restore.discard();
    setOpen(path, true);
    reveal.request(key, range);
  }

  return <div className="room-review-workbench">
    <div className="room-review-workbench-tools">
      <label>Changed file <select value={selectedPath} onChange={event => {
        const path = event.currentTarget.value;
        setSelectedPath(path);
        setSelectedLineKey("");
        requestReveal(path);
      }}>
        {files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select></label>
      <details onToggle={event => setLinePickerOpen(event.currentTarget.open)}>
        <summary ref={linePickerButton}>Find changed line</summary>
        <div className="room-review-workbench-lines">
          <label>Changed line <select value={selectedLineKey} disabled={!lines.length} onChange={event => {
            const key = event.currentTarget.value;
            setSelectedLineKey(key);
            const line = lines.find(candidate => lineKey(candidate) === key);
            if (line) requestReveal(line.path, { start: line.line, end: line.line, side: line.side });
          }}>
            <option value="">Choose a line</option>
            {lines.map(line => <option key={lineKey(line)} value={lineKey(line)}>
              {line.side === "deletions" ? "Removed" : "Added"} line {line.line}
            </option>)}
          </select></label>
          <button type="button" ref={commentButton} aria-disabled={!editable || !selectedLine}
            onClick={() => { if (editable && selectedLine) onSelectLine(selectedLine, commentButton.current); }}>
            Comment on line
          </button>
        </div>
      </details>
    </div>
    <div className="room-review-code-frame" style={{ height: `clamp(7rem, ${estimatedHeight}px, min(52dvh, 40rem))` }}
      onWheelCapture={reveal.cancel} onTouchStartCapture={reveal.cancel}
      onPointerDownCapture={reveal.cancel} onKeyDownCapture={reveal.cancel}>
      <StyledDiffCodeView className="room-review-code-viewport" containerRef={identifyViewport} viewerRef={attach} onScroll={restore.onScroll}
        items={files.map(file => ({
          id: fileKeys.get(file.path)!,
          type: "diff",
          fileDiff: file.diff,
          collapsed: !openFiles.has(file.path),
        }))}
        options={{
          diffStyle: "unified",
          diffIndicators: "classic",
          overflow: "wrap",
          enableGutterUtility: editable,
          enableLineSelection: editable,
          onPostRender: flush,
          onItemCollapsedChange: (_, item) => {
            const path = pathsByKey.get(item.id);
            if (path) setOpen(path, !item.collapsed);
          },
          onGutterUtilityClick: (range, { item }) => {
            if (!editable || !range || range.start !== range.end || !range.side ||
              (range.endSide && range.endSide !== range.side)) return;
            const path = pathsByKey.get(item.id);
            const file = path && byPath.get(path);
            if (!file) return;
            const line = changedLines(file).find(candidate => candidate.line === range.start && candidate.side === range.side);
            if (!line) return;
            setSelectedPath(line.path);
            setSelectedLineKey(lineKey(line));
            onSelectLine(line, linePickerButton.current);
          },
        }} />
    </div>
  </div>;
}
