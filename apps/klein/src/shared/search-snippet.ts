/**
 * A message's match with a little room either side, on one line, ellipsed
 * where cut. Search lists it, and opening the result finds the message by it.
 */
export function searchSnippet(text: string, at: number, length: number): string {
  const start = Math.max(0, at - 36);
  const end = Math.min(text.length, at + length + 84);
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}
