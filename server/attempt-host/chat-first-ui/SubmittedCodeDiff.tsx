import { useEffect, useState } from "react";
import { parsePatch, workspaceChangePath } from "../../../src/workspace-diff-parser.js";
import { ReviewView, type ReviewComment, type ReviewFile } from "../review-ui/ReviewView";
import { MarkdownResult } from "./MarkdownResult";

const divider = "\n\nCode result · host-reported\n";
const patchStart = "\nPatch (exact bytes after this line):\n";
const gitId = "([a-f0-9]{40}|[a-f0-9]{64})";
type ReportedPatch = { revision: string; base: string; files: ReviewFile[]; description: string; details: string };

async function readReportedPatch(body: string): Promise<ReportedPatch | null> {
  const boundary = body.indexOf(divider);
  const patchBoundary = body.indexOf(patchStart, boundary + divider.length);
  if (boundary < 0 || patchBoundary < 0) return null;
  const metadata = body.slice(boundary + divider.length, patchBoundary);
  const heads = [...metadata.matchAll(new RegExp(`^Revision: ${gitId}$`, "gm"))];
  const bases = [...metadata.matchAll(new RegExp(`^Base: ${gitId}$`, "gm"))];
  const digest = /(?:^|\n)Patch SHA-256: ([a-f0-9]{64})$/.exec(metadata);
  if (heads.length !== 1 || bases.length !== 1 || !digest) return null;
  const patch = body.slice(patchBoundary + patchStart.length);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch));
  const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  if (digest[1] !== actual || /^(?:GIT binary patch|Binary files .* differ)$/m.test(patch)) return null;
  const parsed = parsePatch(patch);
  const starts = [...patch.matchAll(/^diff --git /gm)].map(match => match.index);
  if (!parsed?.length || starts[0] !== 0 || parsed.length !== starts.length) return null;
  const paths = parsed.map(workspaceChangePath);
  if (new Set(paths).size !== paths.length ||
    paths.some(path => typeof path !== "string" || !path.trim() || /[\u0000-\u001f\u007f]/u.test(path))) return null;
  return { revision: heads[0][1], base: bases[0][1],
    files: paths.map((path, index) => ({ path, patch: patch.slice(starts[index], starts[index + 1]) })),
    description: body.slice(0, boundary), details: metadata.slice(0, digest.index) };
}

export function SubmittedCodeDiff({ body, onSelectLine }: { body: string; onSelectLine?: (comment: ReviewComment, trigger: HTMLButtonElement) => void }) {
  const [verified, setVerified] = useState<{ body: string; report: ReportedPatch | null }>();
  useEffect(() => {
    let active = true;
    void readReportedPatch(body).then(report => {
      if (active) setVerified({ body, report });
    }).catch(() => { if (active) setVerified({ body, report: null }); });
    return () => { active = false; };
  }, [body]);
  if (verified?.body !== body) return <p role="status">Checking patch…</p>;
  if (!verified.report) return <>
    <p role="status">This submission could not be displayed as a diff.</p>
    <MarkdownResult body={body} />
  </>;
  const { base, revision, files, description, details } = verified.report;
  return <>
    <MarkdownResult body={description} />
    <ReviewView revision={revision} files={files} inspectOnly onSelectLine={onSelectLine} />
    <details className="room-code-provenance">
      <summary>Reported submission details</summary>
      <p>Base <code>{base}</code></p>
      <pre>{details}</pre>
    </details>
  </>;
}
