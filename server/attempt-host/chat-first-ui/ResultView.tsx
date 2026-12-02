import { useEffect, useId, useRef, useState } from "react";
import { markdownHtml } from "../../../src/conversation.js";
import { escapeHtml } from "../../../src/html-escape.js";
import { ReviewView, type ReviewComment, type ReviewFile } from "../review-ui/ReviewView";
import "./result-view.css";

export type ResultSelection = {
  readonly completionEventId: string;
  readonly evidenceVersion: string;
  readonly expectedRevision: number;
};

export type ResultFeedback =
  | { readonly kind: "line"; readonly comments: readonly ReviewComment[] }
  | { readonly kind: "note"; readonly text: string };

type ResultArtifact =
  | { readonly kind: "diff"; readonly revision: string; readonly files: readonly ReviewFile[]; readonly testOutput: string }
  | { readonly kind: "markdown"; readonly body: string }
  | { readonly kind: "preview"; readonly frameUrl: string };

export type Result = ResultSelection & {
  readonly version: number;
  readonly summary?: string;
  readonly artifact: ResultArtifact;
};

type ResultViewProps = {
  readonly result: Result;
  readonly canDecide: boolean;
  readonly onRequestChanges: (selection: ResultSelection, feedback: ResultFeedback) => void | Promise<void>;
  readonly onAccept: (selection: ResultSelection) => void | Promise<void>;
};

function MarkdownResult({ body }: { readonly body: string }) {
  // Room's formatter consumes escaped text. Restore only its literal code delimiter.
  const escaped = escapeHtml(body.replace(/\u0000/g, "")).replace(/&#96;/g, "`");
  const html = markdownHtml(escaped).replace(/<code class="md-fence"[^>]*>[\s\S]*?<\/code>|^(#{1,6})[ \t]+(.+)$/gm,
    (match, marker: string | undefined, title: string) => {
      if (!marker) return match;
      const level = Math.min(marker.length + 1, 6);
      return "<h" + level + ">" + title + "</h" + level + ">";
    });
  return <section className="result-markdown" aria-label="Markdown result"
    dangerouslySetInnerHTML={{ __html: html }} />;
}

function exactPreviewURL(frameUrl: string, completionEventId: string) {
  const { origin } = window.location;
  if (!URL.canParse(frameUrl, origin)) return null;
  const { href } = new URL(frameUrl, origin);
  const expected = origin + "/api/chat-first/preview/" + encodeURIComponent(completionEventId);
  return href === expected ? href : null;
}

function ResultDecision({ selection, canDecide, onRequestChanges, onAccept }: Omit<ResultViewProps, "result"> & {
  readonly selection: ResultSelection;
}) {
  const label = useId();
  const [correction, setCorrection] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "requested" | "accepted">("idle");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const requestButton = useRef<HTMLButtonElement>(null);
  const correctionField = useRef<HTMLTextAreaElement>(null);
  const composing = correction !== null;
  const editable = canDecide && status === "idle";

  useEffect(() => {
    if (composing) correctionField.current?.focus();
  }, [composing]);

  function cancel() {
    setCorrection(null);
    // The button becomes enabled after React applies this update.
    requestAnimationFrame(() => requestButton.current?.focus());
  }

  async function decide(action: "accept" | "request") {
    if (!editable || inFlight.current) return;
    const note = correction?.trim();
    if (action === "request" && !note) return;

    inFlight.current = true;
    setStatus("saving");
    setError("");
    try {
      if (action === "request" && note) {
        await onRequestChanges(selection, { kind: "note", text: note });
        setCorrection(null);
        setStatus("requested");
      } else {
        await onAccept(selection);
        setStatus("accepted");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not record the decision. Try again.");
      setStatus("idle");
    } finally {
      inFlight.current = false;
    }
  }

  return <div className="result-decision">
    {composing && <form className="result-correction" onSubmit={event => {
      event.preventDefault();
      void decide("request");
    }}>
      <label htmlFor={label}>Correction</label>
      <textarea id={label} ref={correctionField} value={correction} rows={3} maxLength={1000}
        disabled={!editable} onChange={event => setCorrection(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && editable) {
            event.preventDefault();
            cancel();
          }
        }} />
      <div className="result-decision-buttons">
        <button type="button" onClick={cancel} disabled={status === "saving"}>Cancel</button>
        <button type="submit" disabled={!editable || !correction.trim()}>Send correction</button>
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    <p className="result-decision-status" role="status">
      {status === "accepted" ? "Revision accepted." : status === "requested" ? "Changes requested."
        : status === "saving" ? "Recording decision…" : ""}
    </p>
    {!composing && <div className="result-decision-buttons">
      <button type="button" ref={requestButton} disabled={!editable} onClick={() => setCorrection("")}>Request changes</button>
      <button type="button" disabled={!editable} onClick={() => { void decide("accept"); }}>Accept revision</button>
    </div>}
  </div>;
}

export function ResultView({ result, canDecide, onRequestChanges, onAccept }: ResultViewProps) {
  const headingId = useId();
  const { artifact, completionEventId, evidenceVersion, expectedRevision } = result;
  const selection = { completionEventId, evidenceVersion, expectedRevision };
  const previewURL = artifact.kind === "preview" ? exactPreviewURL(artifact.frameUrl, completionEventId) : null;
  return <section className="result-view" aria-labelledby={headingId}>
    <header className="result-view-heading">
      <h1 id={headingId}>Result · Version {result.version}</h1>
      {result.summary && <p>{result.summary}</p>}
    </header>
    {artifact.kind === "diff" ? <>
      <ReviewView key={completionEventId} revision={artifact.revision} files={artifact.files} canDecide={canDecide}
        onRequestChanges={(_, comments) => onRequestChanges(selection, { kind: "line", comments })}
        onAccept={() => onAccept(selection)} />
      {artifact.testOutput && <details className="checks"><summary>Test output</summary><pre>{artifact.testOutput}</pre></details>}
    </> : <>
      {artifact.kind === "markdown" ? <MarkdownResult body={artifact.body} />
        : previewURL ? <iframe className="result-preview" title="Rendered preview" src={previewURL}
          sandbox="" referrerPolicy="no-referrer" />
        : <p role="status">Preview unavailable.</p>}
      <ResultDecision key={completionEventId} selection={selection}
        canDecide={canDecide && (artifact.kind !== "preview" || previewURL !== null)}
        onRequestChanges={onRequestChanges} onAccept={onAccept} />
    </>}
  </section>;
}
