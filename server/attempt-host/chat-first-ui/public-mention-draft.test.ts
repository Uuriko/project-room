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

it("preserves exactly the selected, untouched token across bounded native range edits", () => {
  const leftBoundary = /[\s([{]/u;
  const rightBoundary = /[\s.,!?;:)\]}]/u;
  for (const label of ["@A", "@É", "@👩‍💻", "@A B"]) {
    const text = label + " " + label + "!";
    for (const start of [0, label.length + 1]) {
      const selected = { start, label, seatId: start === 0 ? "desktop" : "laptop" };
      const end = start + label.length;
      for (let from = 0; from <= text.length; from++) {
        for (let to = from; to <= text.length; to++) {
          for (const insert of ["", " ", "x", label, text.slice(from, to)]) {
            const edited = text.slice(0, from) + insert + text.slice(to);
            const moved = to <= start ? start + insert.length - (to - from) : start;
            const untouched = to <= start || from >= end || (from === to && !insert);
            const valid = untouched && (moved === 0 || leftBoundary.test(edited[moved - 1])) &&
              (moved + label.length === edited.length || rightBoundary.test(edited[moved + label.length]));
            const actual = draftAfterEdit({ text, mention: selected }, edited, from + insert.length,
              "insertReplacementText", { start: from, end: to });
            expect(actual.mention, JSON.stringify({ label, start, from, to, insert })).toEqual(
              valid ? { ...selected, start: moved } : undefined);
          }
        }
      }
    }
  }
});
