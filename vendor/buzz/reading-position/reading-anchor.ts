import { correctScrollTop } from "./scroll-correction";

export type ReadingAnchor = { id: string; y: number };

function mountedRows(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLElement>("[data-message-id]"));
}

export function captureReadingAnchor(element: HTMLElement): ReadingAnchor | undefined {
  const top = element.getBoundingClientRect().top;
  const mounted = mountedRows(element);
  // Prefer a whole visible message over a partly clipped row.
  const row = mounted.find(candidate => {
    const text = candidate.querySelector("p")?.getBoundingClientRect();
    return text && text.top >= top && text.bottom <= top + element.clientHeight;
  }) ?? mounted.find(candidate => candidate.getBoundingClientRect().bottom > top);
  if (row?.dataset.messageId) return { id: row.dataset.messageId, y: row.getBoundingClientRect().top - top };
}

export function restoreReadingAnchor(element: HTMLElement, anchor: ReadingAnchor) {
  const row = mountedRows(element).find(candidate => candidate.dataset.messageId === anchor.id);
  if (row) correctScrollTop(element, row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.y);
}
