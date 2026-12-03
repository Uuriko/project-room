import { correctScrollTop } from "./scroll-correction";

export type ReadingAnchor = { id: string; y: number };

function mountedRows(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLElement>("[data-message-id]"))
    .filter(row => row.getClientRects().length > 0 && !row.closest("details:not([open])"));
}

export function captureReadingAnchor(element: HTMLElement): ReadingAnchor | undefined {
  const top = element.getBoundingClientRect().top;
  const bottom = top + element.clientHeight;
  const mounted = mountedRows(element).map(row => ({
    row, text: row.querySelector(":scope > p")?.getBoundingClientRect(),
  }));
  // Prefer a whole visible message over a partly clipped row.
  const row = (mounted.find(({ text }) => text && text.top >= top && text.bottom <= bottom)
    ?? mounted.find(({ text }) => text && text.bottom > top && text.top < bottom))?.row;
  if (row?.dataset.messageId) return { id: row.dataset.messageId, y: row.getBoundingClientRect().top - top };
}

export function restoreReadingAnchor(element: HTMLElement, anchor: ReadingAnchor) {
  const row = mountedRows(element).find(candidate => candidate.dataset.messageId === anchor.id);
  if (!row) return false;
  correctScrollTop(element, row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.y);
  return true;
}
