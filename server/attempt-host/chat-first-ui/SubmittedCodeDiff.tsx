import { useEffect, useState } from "react";
import type { RoomClient } from "../../../src/client.js";
import { parseReportedPatchAttachment, resultCodeDivider as divider,
  resultInlinePatchStart as patchStart, verifyReportedPatchAttachment } from "../../../src/work-packet.js";
import { parsePatch, workspaceChangePath } from "../../../src/workspace-diff-parser.js";
import { ReviewView, type ReviewComment, type ReviewFile } from "../review-ui/ReviewView";
import { MarkdownResult } from "./MarkdownResult";

const gitId = "([a-f0-9]{40}|[a-f0-9]{64})";
type ReportedPatch = { revision: string; base: string; files: ReviewFile[]; details: string };

async function readPatchFile(client: RoomClient, pin: NonNullable<ReturnType<typeof parseReportedPatchAttachment>>,
  messageId: string, authorId: string) {
  const { session, generation } = client;
  if (!session || !client.ownsAccountSession()) return null;
  const result = await client.request(client.path(`/files/${encodeURIComponent(pin.id)}`), { fresh: true });
  if (session !== client.session || generation !== client.generation || !client.ownsAccountSession()) return null;
  return verifyReportedPatchAttachment(result, pin, { roomId: session.roomId, messageId, authorId });
}

export async function readReportedPatch(body: string, client: RoomClient, messageId: string, authorId: string): Promise<ReportedPatch | null> {
  const boundary = body.indexOf(divider);
  if (boundary < 0) return null;
  const report = body.slice(boundary + divider.length);
  const patchBoundary = report.indexOf(patchStart);
  const metadata = patchBoundary < 0 ? report : report.slice(0, patchBoundary);
  const heads = [...metadata.matchAll(new RegExp(`^Revision: ${gitId}$`, "gm"))];
  const bases = [...metadata.matchAll(new RegExp(`^Base: ${gitId}$`, "gm"))];
  if (heads.length !== 1 || bases.length !== 1) return null;
  const pin = parseReportedPatchAttachment(body);
  let patch;
  if (pin) {
    patch = await readPatchFile(client, pin, messageId, authorId);
    if (patch === null) return null;
  } else {
    const digest = /(?:^|\n)Patch SHA-256: ([a-f0-9]{64})$/.exec(metadata);
    if (!digest || patchBoundary < 0) return null;
    patch = report.slice(patchBoundary + patchStart.length);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch));
    const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (digest[1] !== actual) return null;
  }
  if (/^(?:GIT binary patch|Binary files .* differ)$/m.test(patch)) return null;
  const parsed = parsePatch(patch);
  const starts = [...patch.matchAll(/^diff --git /gm)].map(match => match.index);
  if (!parsed?.length || starts[0] !== 0 || parsed.length !== starts.length) return null;
  const paths = parsed.map(workspaceChangePath);
  if (new Set(paths).size !== paths.length ||
    paths.some(path => typeof path !== "string" || !path.trim() || /[\u0000-\u001f\u007f]/u.test(path))) return null;
  return { revision: heads[0][1], base: bases[0][1],
    files: paths.map((path, index) => ({ path, patch: patch.slice(starts[index], starts[index + 1]) })),
    details: metadata.split("\n").filter(line => !/^(?:Revision|Base|Patch (?:attachment|SHA-256)):/.test(line)).join("\n") };
}

export function SubmittedCodeDiff({ body, description, client, messageId, authorId, onSelectLine }: {
  body: string; description: string; client: RoomClient; messageId: string; authorId: string;
  onSelectLine?: (comment: ReviewComment, trigger: HTMLButtonElement) => void;
}) {
  const [verified, setVerified] = useState<{ body: string; report: ReportedPatch | null }>();
  useEffect(() => {
    let active = true;
    void readReportedPatch(body, client, messageId, authorId).then(report => {
      if (active) setVerified({ body, report });
    }).catch(() => { if (active) setVerified({ body, report: null }); });
    return () => { active = false; };
  }, [body, client, messageId, authorId]);
  if (verified?.body !== body) return <p role="status">Checking patch…</p>;
  if (!verified.report) {
    const boundary = body.indexOf(divider);
    return <>
      <p role="status">This submission could not be displayed as a diff.</p>
      <MarkdownResult body={boundary < 0 ? body : `${description}${body.slice(boundary)}`} />
    </>;
  }
  return <ReportedCodeDiff report={verified.report} description={description} onSelectLine={onSelectLine} />;
}

export function ReportedCodeDiff({ report, description, onSelectLine, revealOpenedFileIn }: {
  report: ReportedPatch;
  description: string;
  onSelectLine?: (comment: ReviewComment, trigger: HTMLButtonElement) => void;
  revealOpenedFileIn?: HTMLElement;
}) {
  const { base, revision, files, details } = report;
  return <>
    {description && <div className="room-code-description"><MarkdownResult body={description} /></div>}
    <ReviewView revision={revision} files={files} inspectOnly onSelectLine={onSelectLine} revealOpenedFileIn={revealOpenedFileIn} />
    <details className="room-code-provenance">
      <summary>Reported submission details</summary>
      <p>Reported revision <code>{revision}</code><br />Base <code>{base}</code></p>
      <pre>{details}</pre>
    </details>
  </>;
}
