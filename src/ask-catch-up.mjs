// Adapted from block/buzz-app's attention-prompt.ts, 6efa10a (Apache-2.0).
// Room changes: authorized Ask rows, Room sequence, bounded serialized bytes,
// plain data and exact Room read pointers. See third_party/buzz-attention/.
import { Buffer } from "node:buffer";
import { CONTENT_TRUST } from "../server/content-trust.mjs";

export const CATCH_UP_TEXT_BYTES = 4096;
const CATCH_UP_MESSAGE_LIMIT = 6;
const EXCERPT_LENGTH = 384;

// Preserve Buzz's observed-event framing and surrogate-safe truncation. Escaping
// markup even inside JSON strings keeps text from closing the observed section.
function observedMessage(row) {
  const content = row.message?.body ?? row.reason ?? "";
  let end = Math.min(content.length, EXCERPT_LENGTH);
  if (end < content.length) {
    const last = content.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
  }
  const data = JSON.stringify({
    sequence: row.sequence, kind: row.kind, actor: row.actorId,
    messageId: row.message?.id ?? null, content: content.slice(0, end),
    ...(end < content.length ? { shortened: true } : {}),
  }).replace(/[<>&]/g, c => ({ "<": "\\u003c", ">": "\\u003e", "&": "\\u0026" })[c]);
  return `<observed-message>${data}</observed-message>`;
}

// Only call on an authenticated selected page. Keep no materialized summary.
export function askCatchUp(selected, afterSequence = 0, verification = selected.decisionVerification) {
  const requestMessageId = selected.request.id;
  const rows = selected.page.items.filter(row => row.sequence > afterSequence)
    .sort((a, b) => a.sequence - b.sequence);
  const lines = [];
  let bytes = 0;
  for (const row of rows.slice(-CATCH_UP_MESSAGE_LIMIT).reverse()) {
    const line = observedMessage(row);
    const size = Buffer.byteLength(line) + (lines.length ? 1 : 0);
    if (bytes + size > CATCH_UP_TEXT_BYTES) break;
    lines.unshift(line);
    bytes += size;
  }
  const throughSequence = rows.at(-1)?.sequence ?? afterSequence;
  return {
    view: "catch_up", roomId: selected.roomId, requestMessageId, status: selected.request.status,
    viewerId: selected.viewerId, viewerAccountId: selected.viewerAccountId,
    viewerAuthEpoch: selected.viewerAuthEpoch, viewerSessionBinding: selected.viewerSessionBinding,
    viewerSessionRevision: selected.viewerSessionRevision,
    contentTrust: CONTENT_TRUST, text: lines.join("\n"),
    verifiedRevision: verification?.revision ?? null,
    omittedFromPage: rows.length - lines.length,
    throughSequence,
    nextRead: selected.page.hasMore ? { tool: "room_read_request", arguments: {
      requestMessageId, view: "catch_up", afterSequence: throughSequence, cursor: selected.page.nextCursor, limit: selected.page.limit,
    } } : null,
    fullRead: { tool: "room_read_request", arguments: { requestMessageId, view: "full" } },
  };
}
