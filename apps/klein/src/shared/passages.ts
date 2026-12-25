// Passages of the agent's replies, quoted in a prompt's own text where the
// user put them: `“held until 18:00” → make it noon`. The composer and the sent
// message draw that label as a pill; the agent reads the whole passage there.
import type { InlineReference, PassageReference, Reference } from "./references.js";

export interface PassageRange {
  start: number;
  end: number;
  reference: PassageReference;
}

/** One unit in the text, so nothing in it is a place to break a line. */
const NBSP = "\u00a0";
/** Between the passage and the comment on it. */
const ARROW = "→";

export function isPassage(reference: Reference | InlineReference): reference is PassageReference {
  return typeof reference === "object" && "text" in reference && "label" in reference;
}

/** Text as a pill shows it: one line, cut at a word near `max` characters. */
export function shortPassage(text: string, max = 36): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  // Not between the halves of an emoji.
  const cut = line.slice(0, max).replace(/[\ud800-\udbff]$/, "");
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

/** The passage, and the comment on it, as the prompt's text has them. Never the label of a different one in `taken`. */
export function passageReference(text: string, note: string | undefined, taken: readonly PassageReference[] = []): PassageReference {
  const passage = text.trim();
  const said = note?.trim() ?? "";
  const about = said ? ` ${ARROW} ${shortPassage(said)}` : "";
  const labelled = (count: number) =>
    `“${shortPassage(passage)}${count > 1 ? ` (${count})` : ""}”${about}`.replace(/\s/g, NBSP);
  const used = (label: string) =>
    taken.some((other) => other.label === label && (other.text !== passage || (other.note ?? "") !== said));
  let count = 1;
  while (used(labelled(count))) count += 1;
  return { text: passage, ...(said ? { note: said } : {}), label: labelled(count) };
}

/** Where a label's parts are: the mark that closes the passage and, with a comment, the arrow to it. */
export function passageParts({ label, note }: PassageReference): { close: number; arrow?: number } {
  const arrow = note === undefined ? -1 : label.length - shortPassage(note).length - 2;
  return label[arrow] === ARROW ? { close: arrow - 2, arrow } : { close: label.length - 1 };
}

/** Where each passage's label is in the text, in order; a label that starts like another wins by being longer. */
export function findPassages(text: string, references: readonly (Reference | InlineReference)[]): PassageRange[] {
  const passages = references.filter(isPassage).sort((a, b) => b.label.length - a.label.length);
  const found: PassageRange[] = [];
  if (passages.length === 0) return found;
  for (let at = text.indexOf("“"); at !== -1; at = text.indexOf("“", at)) {
    const reference = passages.find((passage) => text.startsWith(passage.label, at));
    if (reference === undefined) {
      at += 1;
      continue;
    }
    found.push({ start: at, end: at + reference.label.length, reference });
    at += reference.label.length;
  }
  return found;
}

/** The text with each passage replaced, and, with `words`, everything around them too. */
export function replacePassages(
  text: string,
  references: readonly (Reference | InlineReference)[],
  replace: (passage: PassageReference) => string,
  words: (text: string) => string = (part) => part,
): string {
  let out = "";
  let at = 0;
  for (const { start, end, reference } of findPassages(text, references)) {
    out += words(text.slice(at, start)) + replace(reference);
    at = end;
  }
  return out + words(text.slice(at));
}

/** A passage as the agent reads it, with the comment after it. It can't close its own tag early. */
export function quotePassage({ text, note }: { text: string; note?: string }): string {
  const quote = `<quote>${text.replace(/<\/?quote>/g, "")}</quote>`;
  return note === undefined ? quote : `${quote} ${note}`;
}

/** A sent prompt as it is drawn: a short passage, then the whole comment. What find in chat looks through. */
export function drawnPrompt(text: string, references: readonly Reference[]): string {
  return replacePassages(text, references, ({ text: passage, note }) =>
    `“${shortPassage(passage)}”${note === undefined ? "" : ` ${note}`}`);
}

/** A sent prompt to copy or quote elsewhere, with its passages whole. */
export function plainPrompt(text: string, references: readonly Reference[]): string {
  return replacePassages(text, references, ({ text: passage, note }) => `“${passage}”${note === undefined ? "" : ` ${note}`}`);
}

/**
 * The references an edited prompt still has. A passage taken out of the text is
 * gone; one whose comment was rewritten stays, the comment now part of the text.
 */
export function referencesAfterEdit(text: string, references: readonly Reference[]): Reference[] {
  return references.flatMap((reference): Reference[] => {
    if (!isPassage(reference) || text.includes(reference.label)) return [reference];
    const quoted = reference.label.slice(0, passageParts(reference).close + 1);
    return text.includes(quoted) ? [{ text: reference.text, label: quoted }] : [];
  });
}

interface Span {
  start: number;
  end: number;
}

/**
 * A selection that ends inside a pill, moved out of it: on in the direction it
 * was going, so the arrow keys pass a pill and take it whole. Undefined when
 * it's fine as it is.
 */
export function outsidePassages(ranges: readonly Span[], before: Span, now: Span): Span | undefined {
  const move = (at: number, from: number) => {
    const inside = ranges.find((range) => at > range.start && at < range.end);
    if (inside === undefined) return at;
    return at < from ? inside.start : at > from ? inside.end : at - inside.start < inside.end - at ? inside.start : inside.end;
  };
  const start = move(now.start, before.start);
  const end = now.start === now.end ? start : move(now.end, before.end);
  return start === now.start && end === now.end ? undefined : { start, end: Math.max(start, end) };
}

/**
 * What is left of a pill that an edit only cut into, in the text after it. A
 * pill goes as one, so the rest goes too.
 */
export function passageRemains(before: string, after: string, ranges: readonly PassageRange[]): Span | undefined {
  if (ranges.length === 0) return undefined;
  let from = 0;
  const shorter = Math.min(before.length, after.length);
  while (from < shorter && before[from] === after[from]) from += 1;
  let tail = 0;
  while (tail < shorter - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const to = before.length - tail;
  const cut = ranges.filter((range) => from < range.end && to > range.start);
  const whole = cut.filter((range) => from <= range.start && to >= range.end).length;
  if (cut.length === whole || findPassages(after, ranges.map((range) => range.reference)).length >= ranges.length - whole) return undefined;
  const start = Math.min(from, cut[0]!.start);
  // Nothing typed over it is lost: only the ends that stuck out go.
  if (after.length - tail > from) return undefined;
  return { start, end: from + Math.max(0, cut.at(-1)!.end - to) };
}
