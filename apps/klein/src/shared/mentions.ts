// `@mentions` and quoted passages that sit in a prompt's own text: finding them
// there, for the composer that draws them as chips and the sent message that
// does the same.
import { findPassages, isPassage } from "./passages.js";
import type { InlineReference } from "./references.js";

export interface MentionRange {
  start: number;
  end: number;
  reference: InlineReference;
}

/** Where each reference is in the text, in order. An "@name" inside a quoted passage is the passage's. */
export function findMentions(text: string, references: readonly InlineReference[]): MentionRange[] {
  const passages = findPassages(text, references);
  const mentions = findLabels(text, references.filter((reference) => !isPassage(reference)));
  if (passages.length === 0) return mentions;
  return [...passages, ...mentions.filter(({ start }) => !passages.some((range) => start >= range.start && start < range.end))]
    .sort((a, b) => a.start - b.start);
}

/**
 * Where each reference's `@label` is in the text. Longer labels win ("@Opus
 * 5.5" over "@Opus"), earlier references win over later ones of the same
 * label, and one only counts as a word of its own, so "@Astral" or a path that
 * goes on past a label isn't one. Case is the user's.
 */
function findLabels(text: string, references: readonly InlineReference[]): MentionRange[] {
  if (references.length === 0 || !text.includes("@")) return [];
  const known = new Map<string, InlineReference>();
  for (const reference of references) {
    const key = reference.label?.toLowerCase();
    if (key && !known.has(key)) known.set(key, reference);
  }
  const labels = [...known.keys()].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  // Lowercasing that changes the length ("İ") would shift every offset after it.
  if (lower.length !== text.length) return [];
  const found: MentionRange[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !/[\s([{"'“‘]/.test(text[at - 1]!)) continue;
    const label = labels.find((entry) => lower.startsWith(entry, at + 1) && ends(text, at + 1 + entry.length));
    if (label === undefined) continue;
    const end = at + 1 + label.length;
    found.push({ start: at, end, reference: known.get(label)! });
    at = end - 1;
  }
  return found;
}

/** A label ends where a word does: "@Astra." and "@Astra's" are it, "@Astra-x" and "@a.ts" for "@a" aren't. */
function ends(text: string, at: number): boolean {
  return !/^(?:[\p{L}\p{N}_/\\]|[.:-][\p{L}\p{N}_])/u.test(text.slice(at, at + 3));
}

/** The references whose label is still in the text, once each, in the order they come up. */
export function mentionsIn(text: string, references: readonly InlineReference[]): InlineReference[] {
  return [...new Set(findMentions(text, references).map((range) => range.reference))];
}
