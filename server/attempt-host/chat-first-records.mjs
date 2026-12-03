import { randomUUID } from "node:crypto";
import { searchMessages } from "../../src/conversation.js";
import { textVersion } from "../text-results.mjs";

const guide = "# Import guide\n\nBlank quantities are treated as missing. **Zero** is still a valid quantity.\n\n- Confirm the column header.\n- Check one row before importing.\n";
const preview = revision => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Parser preview</title>
  <h1>Parser preview</h1><p>Version ${revision}: Sample quantities</p><ul><li>0 → 0</li><li>Blank → Missing</li></ul></html>`;
const templates = [
  { id: "import-guide", title: "Import guide", kind: "markdown" },
  { id: "parser-preview", title: "Parser preview", kind: "preview" },
];

export function createFixtureRecords({ store, command, roomId, owner, agent, seatId }) {
  const completions = new Map();
  const state = () => store.room(roomId).state;
  const work = id => {
    const items = state().workItems;
    return Object.hasOwn(items, id) ? items[id] : null;
  };
  const mutate = (key, id, type, data) => command(key, type, {
    workItemId: id, expectedRevision: work(id).revision, ...data,
  });

  function publish(id, version, summary, contents, artifact, runner = { key: agent, seatId }) {
    const evidenceVersion = textVersion(contents);
    const post = command(runner.key, "message.posted", { messageId: randomUUID(), workItemId: id, body: contents });
    const completion = mutate(runner.key, id, "work.completed", {
      summary, nextAction: "Review the exact result", evidenceKind: "room_text",
      evidenceMessageId: post.data.messageId, evidenceMessageEventId: post.id, evidenceVersion,
      previousCompletionEventId: work(id).receipt?.eventId ?? null, producerId: runner.seatId,
    });
    const completionEventId = completion.id;
    const rendered = artifact.kind === "preview" ? {
      kind: "preview", frameUrl: "/api/chat-first/preview/" + encodeURIComponent(completionEventId),
    } : artifact;
    return { workItemId: id, completionEventId, evidenceVersion, version, summary, artifact: rendered, producerId: work(id).receipt.producerId };
  }

  function publishExample(template, version) {
    const { title, id, kind } = template;
    const contents = kind === "preview" ? preview(version) : guide;
    return publish(id, version, title, contents, { kind });
  }

  function bind(result) {
    completions.set(result.completionEventId, result);
  }

  function readEvidence(id) {
    const entry = completions.get(id);
    if (!entry) return null;
    const exact = store.workResult(owner, roomId, entry.workItemId, { completionEventId: id });
    const evidence = exact.result.text;
    if (typeof evidence?.body !== "string" || evidence.evidenceVersion !== entry.evidenceVersion) return null;
    return evidence;
  }

  function focus(id) {
    const entry = completions.get(id);
    const evidence = readEvidence(id);
    if (!evidence) return null;
    const item = work(entry.workItemId);
    const currentCompletionEventId = item.receipt?.eventId;
    const isCurrent = id === currentCompletionEventId;
    const accepted = isCurrent && item.decision?.decision === "approved" &&
      item.decision.completionEventId === id && item.decision.evidenceVersion === entry.evidenceVersion;
    const artifact = entry.artifact.kind === "markdown" ? { kind: "markdown", body: evidence.body } : entry.artifact;
    return {
      result: { ...entry, artifact, expectedRevision: item.revision },
      currentCompletionEventId, accepted: Boolean(accepted),
      canDecide: isCurrent && item.state === "completed" && !item.decision,
    };
  }

  function recordDecision(entry, decision, reason, workerKey = agent) {
    const id = entry.workItemId;
    const post = command(owner, "message.posted", { messageId: randomUUID(), workItemId: id, body: reason });
    mutate(owner, id, "owner.decision_recorded", {
      completionEventId: entry.completionEventId, evidenceVersion: entry.evidenceVersion,
      decision: decision === "accept" ? "approved" : "changes_requested", reason, sourceMessageId: post.data.messageId,
    });
    if (decision === "request_changes") mutate(workerKey, id, "work.blocker_resolved", { resolution: "Fixture received the correction" });
  }

  for (const template of templates) {
    const source = command(owner, "message.posted", { messageId: template.id, body: template.title });
    command(owner, "work.proposed", { workItemId: template.id, title: template.title, definitionOfDone: "Review the exact result",
      accountableMemberId: seatId, humanDecisionMakerId: "owner", ownerDecisionRequired: true, mode: "read",
      sourceMessageId: source.data.messageId });
    mutate(agent, template.id, "work.accepted", {});
    const original = publishExample(template, 1);
    bind(original);
    recordDecision(original, "request_changes", "Please resubmit for review.");
    bind(publishExample(template, 2));
  }

  function decideExample(body) {
    const { completionEventId, evidenceVersion, expectedRevision, decision, note } = body;
    const entry = completions.get(completionEventId);
    const template = templates.find(candidate => candidate.id === entry?.workItemId);
    if (!template) return 409;
    if (!["accept", "request_changes"].includes(decision)) return 400;
    const selected = focus(completionEventId);
    if (!selected || evidenceVersion !== entry.evidenceVersion || selected.currentCompletionEventId !== completionEventId) return 409;
    if (decision === "accept" && selected.accepted) return 200;
    if (!selected.canDecide || expectedRevision !== selected.result.expectedRevision) return 409;
    if (decision === "request_changes" && (typeof note !== "string" || !note.trim() || note.length > 1000)) return 400;
    const replacement = store.transaction(() => {
      recordDecision(entry, decision, decision === "accept" ? "Accepted the reviewed result" : note.trim());
      if (decision === "request_changes") return publishExample(template, entry.version + 1);
      return null;
    });
    if (replacement) bind(replacement);
    return 200;
  }

  function find(query) {
    const term = query.trim().toLowerCase();
    const snapshot = state();
    const matches = (...values) => !term || values.some(value => value.toLowerCase().includes(term));
    const name = id => snapshot.workItems[id]?.title ?? "";
    const messages = snapshot.messages.filter(message => !message.deletedAt && !message.toMemberId && !message.workItemId);
    const foundMessages = term ? searchMessages({ ...snapshot, messages }, term).messages : messages.slice(-5).reverse();
    return [
      ...Object.values(snapshot.workItems).filter(item => matches(item.title)).map(item => ({
        id: "task:" + item.id, group: "Tasks", label: item.title, detail: "Task",
      })),
      ...foundMessages.map(message => ({
        id: "message:" + message.id, group: "Messages", label: message.body.slice(0, 130), detail: "Room message",
      })),
      ...Array.from(completions.values()).reverse().flatMap(result => {
        const title = name(result.workItemId);
        const label = title + " · Version " + result.version;
        const item = snapshot.workItems[result.workItemId];
        const receipt = item.receipt?.eventId === result.completionEventId ? item.receipt
          : item.receiptHistory.find(receipt => receipt.eventId === result.completionEventId);
        const available = snapshot.messages.some(message => message.id === receipt?.nativeText?.messageId &&
          !message.deletedAt && !message.toMemberId && typeof message.body === "string");
        return available && matches(label) ? [{ id: "result:" + result.completionEventId, group: "Results", label,
          detail: receipt === item.receipt ? "Current result" : "Earlier result" }] : [];
      }),
      ...(matches("Return to chat", "compose", "write message") ? [{ id: "action:chat", group: "Actions", label: "Return to chat" }] : []),
    ];
  }

  function readRecord(selector) {
    const [kind, id] = selector.split(":");
    if (selector !== kind + ":" + id) return null;
    if (kind === "task") {
      const item = work(id);
      if (item) return { kind, title: item.title, body: item.definitionOfDone, resultId: item.receipt?.eventId };
    }
    if (kind === "message") {
      const message = state().messages.find(row => row.id === id && !row.deletedAt && !row.toMemberId && !row.workItemId);
      if (message) return { kind, title: "Room message", body: message.body };
    }
    return null;
  }

  return { bind, decideExample, find, focus, publish, readRecord, recordDecision,
    previewContent: id => completions.get(id)?.artifact.kind === "preview" ? readEvidence(id)?.body : undefined };
}
