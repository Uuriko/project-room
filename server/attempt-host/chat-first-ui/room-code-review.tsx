import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { RoomClient } from "../../../src/client.js";
import { resultCodeDivider } from "../../../src/work-packet.js";
import { readReportedPatch, ReportedCodeDiff } from "./SubmittedCodeDiff";
import "./room-code-review.css";

let stylesReady: Promise<void> | undefined;
function loadStyles() {
  if (stylesReady) return stylesReady;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL(/* @vite-ignore */ "./review.css", import.meta.url).href;
  stylesReady = new Promise<void>((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      stylesReady = undefined;
      reject(new Error("Code review stylesheet unavailable"));
    };
    document.head.append(link);
  });
  return stylesReady;
}

export async function mountReportedCodeReview(host: HTMLElement, {
  client, body, messageId, authorId, owns, fallback,
}: {
  client: RoomClient;
  body: string;
  messageId: string;
  authorId: string;
  owns: () => boolean;
  fallback: () => void;
}) {
  const report = await readReportedPatch(body, client, messageId, authorId);
  if (!report || !owns()) return null;
  await loadStyles();
  if (!owns()) return null;
  const root = createRoot(host, { onUncaughtError: () => queueMicrotask(fallback) });
  const description = body.slice(0, body.indexOf(resultCodeDivider));
  const reader = host.closest<HTMLElement>("#result-dialog");
  flushSync(() => root.render(<ReportedCodeDiff report={report} description={description} revealOpenedFileIn={reader ?? undefined} />));
  return () => root.unmount();
}
