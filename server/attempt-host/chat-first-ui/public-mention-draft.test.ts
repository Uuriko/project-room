import { expect, it } from "vitest";
import { draftAfterEdit, readMentionDraft, withoutMention } from "./public-mention-draft.ts";

const mention = { seatId: "mac", label: "@Codex", start: 0 };

it("keeps an exact selected seat while editing the body and drops only its selected label on submission", () => {
  const before = { text: "@Codex review @Codex", mention };
  const after = draftAfterEdit(before, "Please @Codex review @Codex", 7, "insertText");
  expect(after.mention).toEqual({ ...mention, start: 7 });
  expect(withoutMention(after)).toBe("Please review @Codex");
  expect(draftAfterEdit(after, "Please @Codex inspect @Codex", 21, "insertText").mention).toEqual(after.mention);
});

it("invalidates a changed selected token, including when an identical pasted label remains elsewhere", () => {
  const before = { text: "@Codex @Codex", mention };
  expect(draftAfterEdit(before, "@Codex", 0, "deleteContentForward").mention).toBeUndefined();
  expect(draftAfterEdit(before, "@Codez @Codex", 6, "insertText").mention).toBeUndefined();
  expect(draftAfterEdit(before, "@CodexSuffix @Codex", 12, "insertText").mention).toBeUndefined();
  expect(draftAfterEdit({ text: "" }, "@Codex", 6, "insertFromPaste").mention).toBeUndefined();
});

it("never restores address authority from native undo or redo text", () => {
  const before = { text: "@Codex task", mention };
  expect(draftAfterEdit(before, "@Codex tas", 10, "historyUndo")).toEqual({ text: "@Codex tas" });
  expect(draftAfterEdit({ text: "task" }, "@Codex task", 11, "historyRedo")).toEqual({ text: "@Codex task" });
});

it("restores only a structurally valid saved token, preserving literal text independently", () => {
  expect(readMentionDraft(JSON.stringify({ text: "@Codex task", mention }))).toEqual({ text: "@Codex task", mention });
  expect(readMentionDraft(JSON.stringify({ text: "Ask @Codex", mention }))).toEqual({ text: "Ask @Codex" });
});
