import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { atomicPrivateJson, ensurePrivateDirectory, readPrivateJson } from "../room-acp/src/private-files.mjs";
import { EVENT_TYPES as T, validId } from "../src/events.js";
import { parseReportedPatchAttachment, verifyReportedPatchAttachment } from "../src/work-packet.js";
import { hostPatchAttachmentReplyBody } from "./host-result.mjs";
import { RoomAgentClient } from "./room-agent.mjs";
import { WatchJournal } from "./watch-journal.mjs";
import { confirmsAgentCommand } from "./work-actions.mjs";

const journalLimit = 160_000;
const hash = value => createHash("sha256").update(value).digest("hex");
const problem = (code, message) => Object.assign(new Error(message), { code });

function readJournal(filename) {
  try { return readPrivateJson(filename, journalLimit); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function committedInput(result, attachmentId) {
  if (typeof result?.codeResult?.patch !== "string") throw new Error("Choose a saved host result with an exact Git patch");
  const patch = Buffer.from(result.codeResult.patch, "utf8");
  const pin = { id: attachmentId, byteLength: patch.length, sha256: hash(patch) };
  const body = hostPatchAttachmentReplyBody(result, pin);
  return { body, evidenceVersion: `sha256:${hash(body)}`, data: patch.toString("base64") };
}

// This publisher handles a saved host output. An explicit assigned-work
// revision authorizes its scope; an ordinary request reply stays a reply.
export async function publishManagedPatch({ connection, requestMessageId, expectedRevision, journalDirectory,
  result, requestBasis, fetchImpl, signal }) {
  if (![connection?.roomId, connection?.memberId, requestMessageId].every(validId) ||
    !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isAbsolute(journalDirectory ?? ""))
    throw new Error("Choose an exact assigned request, work revision, and absolute private journal directory");
  const client = new RoomAgentClient({ ...connection, ...(fetchImpl && { fetchImpl }) });
  const key = hash(JSON.stringify([connection.origin, connection.roomId, connection.memberId, requestMessageId, expectedRevision]));
  const operationId = `patch-submit-${key}`, messageId = `patch-message-${key}`, attachmentId = `patch-file-${key}`;
  const directory = join(journalDirectory, key);
  ensurePrivateDirectory(journalDirectory, { recursive: true });
  ensurePrivateDirectory(directory);
  let lock;
  try { lock = new WatchJournal(directory); }
  catch (error) {
    if (error.code === "already_watching") return { status: "already_claimed", operationId };
    throw error;
  }
  const options = { signal };
  try {
    const filename = join(directory, "publication.json");
    let saved = readJournal(filename);
    const request = await client.replyContext(requestMessageId, { view: "compact", limit: 1, signal });
    const { requesterId, recipientId, workItemId, openingEventId } = request.request;
    if (![requesterId, workItemId, openingEventId, request.roomCreatedEventId].every(validId) ||
      requesterId === recipientId || recipientId !== connection.memberId)
      throw problem("patch_request_mismatch", "Choose a private request linked to assigned work");
    const binding = { roomCreatedEventId: request.roomCreatedEventId, openingEventId, workItemId, requesterId };
    if (saved && (!isDeepStrictEqual(saved.binding, binding) ||
      !isDeepStrictEqual(saved.requestBasis ?? null, requestBasis ?? null)))
      throw problem("patch_request_mismatch", "The saved publication belongs to another request or Room instance");
    if (requestBasis && (requestBasis.roomCreatedEventId !== binding.roomCreatedEventId ||
      requestBasis.openingEventId !== openingEventId || requestBasis.workItemId !== workItemId))
      throw problem("patch_request_mismatch", "The native publication basis does not match this request");
    const input = result === undefined ? null : committedInput(result, attachmentId);
    if (saved && input && (input.body !== saved.body || input.evidenceVersion !== saved.evidenceVersion))
      throw problem("patch_input_changed", "A saved publication uses different evidence");
    if (!saved && !input) throw problem("patch_journal_missing", "No saved publication exists for this request and revision");

    async function requireLiveBasis(currentRequest) {
      currentRequest ??= await client.replyContext(requestMessageId, { view: "compact", limit: 1, signal });
      const opening = currentRequest.request;
      if (currentRequest.roomCreatedEventId !== binding.roomCreatedEventId ||
        opening.openingEventId !== binding.openingEventId || opening.requesterId !== requesterId ||
        opening.recipientId !== recipientId || opening.workItemId !== workItemId ||
        !["open", "answered"].includes(opening.status) ||
        requestBasis && (opening.status !== "open" || opening.revision !== requestBasis.expectedRequestRevision ||
          opening.contextEventId !== requestBasis.contextEventId || !currentRequest.current.requesterAvailable ||
          !currentRequest.current.recipientAvailable || !currentRequest.current.actions.reply))
        throw problem("patch_request_changed", "The addressed request is no longer available for publication");
      const work = await client.workResult(workItemId, options);
      if (work.viewerId !== recipientId || work.current.workRevision !== expectedRevision ||
        work.current.next.action !== "in_progress" || work.current.next.memberId !== recipientId ||
        saved && work.current.completionEventId !== saved.previousCompletionEventId)
        throw problem("patch_work_changed", "Work is no longer in progress at the saved revision");
      return work.current.completionEventId;
    }

    function finish(completionEventId, sequence) {
      // The server keeps the private attachment. Leave only identifying
      // metadata in the local journal after the operation is confirmed.
      const { data, ...record } = saved;
      atomicPrivateJson(filename, { ...record, completed: true }, { maxBytes: journalLimit });
      return { status: "recorded", operationId, completionEventId, sequence };
    }
    if (saved) {
      const receipt = await client.operationReceipt(operationId, options);
      if (!receipt) throw new Error("Room cannot verify this exact operation");
      if (receipt.status === "recorded") {
        const packet = await client.workResult(workItemId, { completionEventId: receipt.eventId, signal });
        const exact = packet.result;
        if (receipt.eventType !== T.WORK_COMPLETED || exact.kind !== "room_text" ||
          exact.receipt.eventId !== receipt.eventId || exact.receipt.reportedById !== recipientId ||
          exact.receipt.evidenceVersion !== saved.evidenceVersion ||
          exact.receipt.nativeText?.previousCompletionEventId !== saved.previousCompletionEventId || exact.text.messageId !== messageId ||
          exact.text.postedById !== recipientId)
          throw new Error("Room did not confirm the original patch submission");
        return finish(receipt.eventId, receipt.sequence);
      }
      if (saved.completed) throw new Error("Room no longer confirms the saved submission");
    }
    const previousCompletionEventId = await requireLiveBasis(request);
    if (!saved) {
      saved = { binding, previousCompletionEventId, ...(requestBasis && { requestBasis }), ...input };
      atomicPrivateJson(filename, saved, { maxBytes: journalLimit });
    }
    const pin = parseReportedPatchAttachment(saved.body);
    if (pin?.id !== attachmentId || typeof saved.data !== "string" || hash(Buffer.from(saved.data, "base64")) !== pin.sha256 ||
      saved.evidenceVersion !== `sha256:${hash(saved.body)}`) throw new Error("Saved patch publication needs recovery");

    const filenameForRoom = "submitted-changes.patch", mediaType = "text/x-diff";
    let file;
    try { file = await client.resultFile(attachmentId, options); }
    catch (error) {
      if (error.status !== 404 || error.code !== "attachment_not_found") throw error;
      const staged = await client.stageResultFile({ id: attachmentId, filename: filenameForRoom, mediaType, data: saved.data }, options);
      if (staged?.roomId !== connection.roomId || staged.attachment?.id !== attachmentId)
        throw new Error("Room did not confirm patch staging");
      file = await client.resultFile(attachmentId, options);
    }
    const stored = file.attachment;
    if (file.roomId !== connection.roomId || stored?.id !== attachmentId || stored.uploaderId !== recipientId ||
      stored.filename !== filenameForRoom || stored.mediaType !== mediaType || stored.encoding !== "base64" ||
      stored.byteLength !== pin.byteLength || stored.sha256 !== pin.sha256 || stored.data !== saved.data ||
      !(stored.state === "staged" && stored.messageId === null || stored.state === "committed" && stored.messageId === messageId))
      throw new Error("Stored file does not match the saved patch");

    await requireLiveBasis();
    // The native runner still owes a formal answer on its original basis.
    // A work-linked DM carries the evidence without creating a clarification.
    const notice = { id: messageId, type: T.MESSAGE_POSTED,
      data: { messageId, workItemId, ...(requestBasis ? {} : { replyToId: requestMessageId }),
        toMemberId: requesterId, body: saved.body } };
    const posted = await client.command(notice, options);
    if (!confirmsAgentCommand(posted, notice, connection)) throw new Error("Room did not confirm the evidence message");
    if (stored.state === "staged") await client.commitResultFile(attachmentId, messageId, options);
    const bound = await client.resultFile(attachmentId, options);
    await verifyReportedPatchAttachment(bound, pin, { roomId: connection.roomId, messageId, authorId: recipientId });

    const draft = await client.workResult(workItemId, { draftMessageId: messageId, signal });
    const text = draft.result.text;
    if (draft.result.kind !== "draft" || draft.current.workRevision !== expectedRevision ||
      draft.current.completionEventId !== saved.previousCompletionEventId || text?.messageEventId !== posted.event.id ||
      text.body !== saved.body || text.postedById !== recipientId)
      throw problem("patch_work_changed", "The Room evidence no longer matches the saved revision");
    if (requestBasis) await requireLiveBasis();
    const completed = await client.workAction("room_submit_text_result", { requestId: operationId, workItemId,
      expectedRevision, evidenceMessageId: messageId, evidenceMessageEventId: text.messageEventId,
      evidenceVersion: saved.evidenceVersion, previousCompletionEventId: saved.previousCompletionEventId,
      producerId: recipientId, summary: "Submitted code changes", nextAction: "Review the exact submitted changes." }, options);
    if (completed.status !== "recorded" || !validId(completed.eventId))
      throw new Error("Room did not confirm the patch submission");
    return finish(completed.eventId, completed.sequence);
  } finally { lock.close(); }
}
