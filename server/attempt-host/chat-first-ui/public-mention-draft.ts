type AddressedMention = { seatId: string; start: number; label: string };
export type MentionDraft = { text: string; mention?: AddressedMention };

function atMention(text: string, mention: AddressedMention) {
  const { start, label } = mention;
  return text.slice(start, start + label.length) === label &&
    (start === 0 || /[\s([{]/u.test(text[start - 1])) &&
    (start + label.length === text.length || /[\s.,!?;:)\]}]/u.test(text[start + label.length]));
}

export function readMentionDraft(value: string): MentionDraft {
  try {
    const saved = JSON.parse(value) as Partial<MentionDraft>;
    if (typeof saved?.text !== "string") return { text: "" };
    const mention = saved.mention;
    if (mention && typeof mention.seatId === "string" && mention.seatId.length > 0 &&
      Number.isInteger(mention.start) && mention.start >= 0 &&
      typeof mention.label === "string" && mention.label.startsWith("@") && mention.label.length > 1 &&
      atMention(saved.text, mention)) return { text: saved.text, mention };
    return { text: saved.text };
  } catch {
    return { text: "" };
  }
}

export function draftAfterEdit(draft: MentionDraft, text: string, caret: number, inputType?: string,
  selection?: { start: number; end: number }): MentionDraft {
  const mention = draft.mention;
  if (!mention || inputType === "historyUndo" || inputType === "historyRedo") return { text };
  const start = mention.start;
  const end = start + mention.label.length;
  if (selection && selection.start < selection.end && selection.start < end && selection.end > start) return { text };
  if (draft.text === text) return draft;

  // Native editing leaves the unchanged suffix after the resulting caret.
  // Anchor on that boundary so repeated strings cannot move identity to a copy.
  const delta = text.length - draft.text.length;
  const previousEnd = caret - delta;
  if (previousEnd >= 0 && previousEnd <= start &&
    draft.text.slice(previousEnd) === text.slice(caret)) {
    const moved = { ...mention, start: start + delta };
    if (atMention(text, moved)) return { text, mention: moved };
  }
  if (caret >= end && draft.text.slice(0, end) === text.slice(0, end) &&
    (caret > end || previousEnd >= end) && atMention(text, mention)) {
    return { text, mention };
  }
  return { text };
}

export function withoutMention({ text, mention }: MentionDraft) {
  if (!mention) return text;
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.start + mention.label.length);
  return before + (before && !/\s$/u.test(before) ? after : after.replace(/^ /u, ""));
}
