/**
 * Ranking for the command palette, kept apart from the component so it can be
 * tested: how well a query fits a row, and how the rows group into sections.
 */

/** The fields of a palette row that ranking reads. */
export interface Rankable {
  group: string;
  label: string;
  /** Extra text to match at a lower weight, such as the chat's project. */
  keywords?: string;
}

export interface PaletteSection<T> {
  group: string;
  items: T[];
  /** Rows matched but not shown, so the section can say how many. */
  more: number;
}

/** Rows shown per section; the command list is short and always shown whole. */
export const SECTION_LIMIT = 12;
const UNCAPPED = "Commands";

const isWordStart = (text: string, at: number): boolean => at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1] ?? "");

/**
 * Whether `term` is spelled by letters of `text` that each start a word or
 * follow the previous matched letter: "nc" fits "New chat", "ocha" fits
 * "Open chat", but "new" doesn't fit "What's in our latest commit".
 */
function initials(term: string, text: string): boolean {
  const failed = new Set<number>();
  const walk = (ti: number, from: number): boolean => {
    if (ti === term.length) return true;
    const key = ti * (text.length + 1) + from;
    if (failed.has(key)) return false;
    for (let at = text.indexOf(term[ti] ?? "", from); at !== -1; at = text.indexOf(term[ti] ?? "", at + 1)) {
      if ((ti > 0 && at === from) || isWordStart(text, at)) {
        if (walk(ti + 1, at + 1)) return true;
      }
    }
    failed.add(key);
    return false;
  };
  return walk(0, 0);
}

/**
 * How well one search term fits `text`, in tiers so a better kind of match
 * always wins: the whole text, a prefix, a word's start, anywhere inside, then
 * a word-initial spelling. Within a tier, earlier and shorter text ranks
 * higher. 0 means no match; scattered letters don't count.
 */
export function termScore(term: string, text: string): number {
  const needle = term.toLowerCase();
  const haystack = text.toLowerCase();
  if (!needle) return 1;
  if (!haystack) return 0;
  const tieBreak = (at: number) => Math.min(400, at * 4) + Math.min(400, haystack.length);
  if (haystack === needle) return 5000;
  if (haystack.startsWith(needle)) return 4000 - tieBreak(0);
  let at = haystack.indexOf(needle);
  const first = at;
  while (at !== -1 && !isWordStart(haystack, at)) at = haystack.indexOf(needle, at + 1);
  if (at !== -1) return 3000 - tieBreak(at);
  if (first !== -1) return 2000 - tieBreak(first);
  if (initials(needle, haystack)) return 1000 - tieBreak(0);
  return 0;
}

/**
 * A row's score for a whole query: every space-separated term has to match
 * the label or the keywords, so "klein fix" finds klein's chats about a fix.
 * A keyword match counts a tier below the same match in the label.
 */
export function paletteScore(query: string, row: Rankable): number {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 1;
  let total = 0;
  for (const term of terms) {
    // Capped at the prefix tier first, so an exact keyword can't outrank a label that starts with the term.
    const keyword = Math.min(4000, termScore(term, row.keywords ?? "")) - 1000;
    const value = Math.max(termScore(term, row.label), keyword);
    if (value <= 0) return 0;
    total += value;
  }
  return total / terms.length;
}

/**
 * The rows to show, one section per group so each heading appears once.
 * With nothing typed the caller's order stands; with a query, sections are
 * ordered by their best row and rows by score.
 */
export function rankPalette<T extends Rankable>(rows: T[], query: string): Array<PaletteSection<T>> {
  const scored = rows
    .map((row, index) => ({ row, index, value: query.trim() ? paletteScore(query, row) : 1 }))
    .filter((entry) => entry.value > 0);
  const groups = new Map<string, typeof scored>();
  for (const entry of scored) {
    const list = groups.get(entry.row.group);
    if (list) list.push(entry);
    else groups.set(entry.row.group, [entry]);
  }
  let ordered = [...groups.values()];
  if (query.trim()) {
    const best = (list: typeof scored) => Math.max(...list.map((entry) => entry.value));
    for (const list of ordered) list.sort((a, b) => b.value - a.value || a.index - b.index);
    ordered = ordered
      .map((list, order) => ({ list, order, best: best(list) }))
      .sort((a, b) => b.best - a.best || a.order - b.order)
      .map((entry) => entry.list);
  }
  return ordered.map((list) => {
    const group = list[0]?.row.group ?? "";
    const limit = group === UNCAPPED ? Infinity : SECTION_LIMIT;
    return { group, items: list.slice(0, limit).map((entry) => entry.row), more: Math.max(0, list.length - limit) };
  });
}

/**
 * A content hit's snippet as a one-line hint: markdown markers dropped, and
 * started a few words before the match so the hint's ellipsis can't cut it off.
 */
export function hitHint(snippet: string, query: string): string {
  const strip = (text: string) =>
    text
      .replace(/[*`#>]+/g, "")
      .replace(/(^|\s)_+|_+(?=\s|$)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  const text = strip(snippet);
  const at = text.toLowerCase().indexOf(strip(query).toLowerCase());
  if (at <= 16) return text;
  // Back up to the first word that starts within a dozen characters of the match.
  const space = text.indexOf(" ", at - 13);
  const from = space !== -1 && space < at ? space + 1 : at;
  return `…${text.slice(from)}`;
}
