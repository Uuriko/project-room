#!/usr/bin/env node
import { closeSync, fstatSync, readSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { agentConnectionFromEnvironment } from "../client/agent-connection.mjs";
import { publishManagedPatch } from "../client/managed-patch-publication.mjs";
import { openPrivateRead } from "../room-acp/src/private-files.mjs";
import { validId } from "../src/events.js";

const maxResultBytes = 1024 * 1024;
const failureHints = {
  connection_invalid: "Check the saved producer connection.",
  result_file_invalid: "Use a regular owner-only UTF-8 JSON file of at most 1 MiB.",
  publication_failed: "Keep the private journal. Retry with the same request, revision, and journal.",
  patch_input_changed: "The journal already holds different evidence. Resume without the result file to keep the original evidence.",
  patch_request_mismatch: "Choose a private request addressed to this producer and linked to assigned work.",
  patch_request_changed: "The private request changed. Open the request in Room to check its current state.",
  patch_work_changed: "The work moved past the saved revision. Open it in Room before submitting another result.",
  patch_journal_missing: "No saved publication exists for these arguments. Check the request, revision, and journal, or provide the result file for a new publication.",
  payment_required: "This Room requires a file-upload spend grant. Once the grant is available, resume from the same journal.",
};
const publicationRefusals = new Set(["patch_input_changed", "patch_request_mismatch", "patch_request_changed",
  "patch_work_changed", "patch_journal_missing", "payment_required"]);
const help = `Usage: node scripts/publish-room-patch.mjs REQUEST_ID EXPECTED_REVISION /absolute/private-journal [/absolute/private-result.json]

Publish an exact Git patch as the result for one private Room request. Use ROOM_AGENT_CONFIG or the existing ROOM_AGENT_* connection environment. The connection must identify the producer. EXPECTED_REVISION is the current Room work revision.
Publication uses Room's existing file upload and requires a spend grant when the room charges for uploads.

Initial publication:
  node scripts/publish-room-patch.mjs request-123 7 /absolute/private-journal /absolute/private-result.json
The input file is owner-only JSON (at most 1 MiB) with {body, codeResult}. Include baseRevision, revision, and the exact patch text in codeResult. Keep the result and journal private.

Resume or check the recorded receipt:
  node scripts/publish-room-patch.mjs request-123 7 /absolute/private-journal
Reuse the same request, expected revision, and journal. Output is a JSON receipt.`;

function readHostResult(filename) {
  const fd = openPrivateRead(filename);
  try {
    if (fstatSync(fd).size > maxResultBytes) throw new Error();
    const bytes = Buffer.alloc(maxResultBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length);
      if (!count) break;
      length += count;
    }
    if (length > maxResultBytes) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
  } finally { closeSync(fd); }
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && argv[0] === "--help") {
    console.log(help);
    return;
  }

  const [requestMessageId, revision, journalDirectory, filename] = argv;
  const expectedRevision = Number(revision);
  if (argv.length < 3 || argv.length > 4 || !validId(requestMessageId)
    || !/^(0|[1-9][0-9]*)$/.test(revision) || !Number.isSafeInteger(expectedRevision)
    || !isAbsolute(journalDirectory ?? "") || (argv.length === 4 && !isAbsolute(filename ?? ""))) {
    console.error(JSON.stringify({ status: "stopped", code: "usage_error", hint: "Use --help." }));
    process.exitCode = 1;
    return;
  }

  let stage = "connection_invalid";
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const connection = agentConnectionFromEnvironment();
    if (!validId(connection.memberId)) throw new Error();
    stage = "result_file_invalid";
    const result = filename === undefined ? undefined : readHostResult(filename);
    stage = "publication_failed";
    const { status, operationId, completionEventId, sequence } = await publishManagedPatch({
      connection, requestMessageId, expectedRevision, journalDirectory, result, signal: controller.signal,
    });
    if (!validId(operationId)) throw new Error();
    if (status === "recorded" && validId(completionEventId) && Number.isSafeInteger(sequence) && sequence > 0) {
      console.log(JSON.stringify({ status, operationId, completionEventId, sequence }));
    } else if (status === "already_claimed") {
      console.log(JSON.stringify({ status, operationId }));
      process.exitCode = 1;
    } else throw new Error();
  } catch (error) {
    const code = stage === "publication_failed" && publicationRefusals.has(error?.code) ? error.code : stage;
    console.error(JSON.stringify({ status: "stopped", code, hint: failureHints[code] }));
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
