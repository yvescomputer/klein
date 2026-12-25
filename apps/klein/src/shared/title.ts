import { referenceText, type Reference } from "./references.js";

/** Titles are cut to this many characters. */
const MAX_TITLE = 64;

/**
 * One line of at most 64 characters: whitespace runs collapse to a space,
 * and the cut counts code points so it never splits an emoji in half.
 */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE).join("")}…` : line;
}

/**
 * A chat's title from its first prompt: what was typed, else the first file
 * attached, else the reply it quoted. The renderer and the store both use it,
 * so a tab and the chats list never disagree.
 */
export function promptTitle(
  text: string,
  attachments: readonly { name: string }[] = [],
  references: readonly Reference[] = [],
): string {
  return titleFrom(text) || titleFrom(attachments[0]?.name ?? "") || titleFrom(references[0] !== undefined ? referenceText(references[0]) : "") || "Attachment";
}
