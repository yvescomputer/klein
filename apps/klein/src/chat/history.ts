import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const LIMIT = 500;

/**
 * Prompts sent from `klein chat`, newest last, kept across runs (↑ brings
 * them back). A file of its own beside Klein's data: the app never reads it.
 */
export class PromptHistory {
  readonly #file: string | undefined;
  #entries: string[];

  constructor(file?: string) {
    this.#file = file;
    this.#entries = [];
    if (file === undefined) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(saved)) this.#entries = saved.filter((entry): entry is string => typeof entry === "string").slice(-LIMIT);
    } catch {
      // None yet, or unreadable: start empty.
    }
  }

  get entries(): readonly string[] {
    return this.#entries;
  }

  add(prompt: string): void {
    const text = prompt.trim();
    if (!text) return;
    this.#entries = [...this.#entries.filter((entry) => entry !== text), text].slice(-LIMIT);
    if (this.#file === undefined) return;
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      const temp = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(this.#entries));
      renameSync(temp, this.#file);
    } catch {
      // History is a convenience; a read-only home shouldn't stop a chat.
    }
  }
}

/**
 * Walking the history with ↑/↓: `index` counts back from the newest (0 is
 * the draft being typed, kept to come back to).
 */
export interface Recall {
  index: number;
  draft: string;
}

export function recall(entries: readonly string[], state: Recall, direction: "older" | "newer", current: string): { state: Recall; text: string } | undefined {
  const draft = state.index === 0 ? current : state.draft;
  const index = direction === "older" ? state.index + 1 : state.index - 1;
  if (index < 0 || index > entries.length) return undefined;
  const text = index === 0 ? draft : entries[entries.length - index]!;
  return { state: { index, draft }, text };
}
