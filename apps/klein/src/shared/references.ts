import type { ProviderId } from "@klein-kit/core";
import { PROVIDER_LABELS } from "./ipc.js";
import { findPassages, isPassage, quotePassage, replacePassages } from "./passages.js";

/**
 * What a prompt points at: a whole reply it answers, as the text alone; a
 * passage of one, in the prompt's text; or another Klein thread. A plain quote
 * stays a string, as transcripts have always kept it. A note without a label is
 * from before passages sat in the text, or imported.
 */
export type Reference = string | { text: string; note: string } | PassageReference | ThreadReference | Mention;

/** A passage of a reply and what the user said about it, where `label` is in the text (passages.ts). */
export interface PassageReference {
  text: string;
  note?: string;
  label: string;
}

/**
 * Something picked from the composer's `@` menu that sits in the text itself,
 * as `@label`: a model to hand work to, a computer to run it on, or a file.
 */
export type Mention =
  /** `model` is the agent's own id for it; without one it's the agent on its default. */
  | { mention: "model"; label: string; agent: ProviderId; model?: string; name: string }
  /** `machine` is the connection's id. */
  | { mention: "machine"; label: string; machine: string }
  /** `label` is the path as the text has it, quoted when it has spaces. */
  | { mention: "file"; label: string; path: string; directory?: boolean };

/**
 * Another thread (a Klein chat) the prompt refers to, by id, with its title as
 * it was then. Main gives the agent its latest messages; the prompt's text
 * doesn't carry them.
 */
export interface ThreadReference {
  thread: string;
  title: string;
  /** What the text calls it, as `@label`; without one it rode along beside the text. */
  label?: string;
}

/** A reference that shows where its label is in the text. */
export type InlineReference = Mention | PassageReference | (ThreadReference & { label: string });

export function isThreadReference(reference: Reference): reference is ThreadReference {
  return typeof reference === "object" && "thread" in reference;
}

export function isMention(reference: Reference): reference is Mention {
  return typeof reference === "object" && "mention" in reference;
}

export function isInlineReference(reference: Reference): reference is InlineReference {
  return isMention(reference) || isPassage(reference) || (isThreadReference(reference) && reference.label !== undefined);
}

/** A quote's text, a thread's title, or a mention as it was typed. */
export function referenceText(reference: Reference): string {
  if (typeof reference === "string") return reference;
  if (isMention(reference)) return `@${reference.label}`;
  return isThreadReference(reference) ? reference.title : reference.text;
}

export function referenceNote(reference: Reference): string | undefined {
  return typeof reference === "string" || isThreadReference(reference) || isMention(reference) ? undefined : reference.note;
}

/** A string, unless there's a note to keep with it. */
export function toReference(text: string, note?: string): Reference {
  const said = note?.trim() ?? "";
  return said ? { text, note: said } : text;
}

export function isReference(value: unknown): value is Reference {
  if (typeof value === "string") return true;
  if (typeof value !== "object" || value === null) return false;
  const { text, note, thread, title, label, mention } = value as Record<string, unknown>;
  if (mention !== undefined) return validMention(value as Record<string, unknown>);
  if (thread !== undefined) {
    return typeof thread === "string" && thread !== "" && typeof title === "string" && (label === undefined || validLabel(label));
  }
  if (label !== undefined) return typeof text === "string" && validLabel(label) && (note === undefined || typeof note === "string");
  return typeof text === "string" && typeof note === "string";
}

/** One line, and not a page of it: it is read back out of the text, and to the agent. */
function validLabel(label: unknown): boolean {
  return typeof label === "string" && label !== "" && label.length <= 4096 && !label.includes("\n");
}

function validMention(value: Record<string, unknown>): boolean {
  if (!validLabel(value["label"])) return false;
  const model = value["model"];
  if (value["mention"] === "model") {
    return typeof value["agent"] === "string" && Object.hasOwn(PROVIDER_LABELS, value["agent"])
      && typeof value["name"] === "string" && (model === undefined || typeof model === "string");
  }
  if (value["mention"] === "machine") return typeof value["machine"] === "string" && value["machine"] !== "";
  return value["mention"] === "file" && typeof value["path"] === "string";
}

/** One quote as the agent reads it: `> ` lines, then the note under them. */
export function quoteReference(reference: string | { text: string; note: string }): string {
  const quoted = referenceText(reference).split("\n").map((line) => `> ${line}`).join("\n");
  const note = referenceNote(reference);
  return note !== undefined ? `${quoted}\nComment: ${note}` : quoted;
}

/**
 * A prompt as the agent gets it: the replies it answers, then what was typed,
 * with each passage in full where it was put. One the text has no place for (a
 * command that took its words apart) goes ahead of it instead of being lost.
 * Threads and mentions are main's to explain.
 */
export function withQuotes(text: string, references: readonly Reference[]): string {
  const placed = new Set<Reference>(findPassages(text, references).map((range) => range.reference));
  const quotes = references.flatMap((reference) => {
    if (isThreadReference(reference) || isMention(reference) || placed.has(reference)) return [];
    return [isPassage(reference) ? quotePassage(reference) : quoteReference(reference)];
  });
  return [...quotes, replacePassages(text, references, quotePassage)].filter(Boolean).join("\n\n");
}
