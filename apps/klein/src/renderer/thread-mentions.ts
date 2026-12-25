import type { ProviderId } from "@klein-kit/core";
import type { ChatSummary } from "../shared/ipc.js";

/** A chat the composer's `@` can refer to. */
export interface ThreadOption {
  id: string;
  title: string;
  /** Its project's name, to tell chats with the same title apart. */
  project?: string;
  updatedAt: number;
}

export interface ThreadSource {
  list: () => readonly ThreadOption[];
  /** Opens the chat, from a reference in a sent message. */
  open: (id: string) => void;
  /** Models Settings leaves out of each agent's menu; `@` leaves them out too. */
  hiddenModels?: () => Partial<Record<ProviderId, readonly string[]>>;
  /** Every chat, for the models used lately. */
  chats?: () => readonly ChatSummary[];
}

let source: ThreadSource | undefined;

/**
 * The app's chats for `@`, read when the menu opens rather than passed down,
 * so a chat list that changes with every reply doesn't re-render each pane.
 * The app registers it once; without it (a test) there are none.
 */
export function setThreadSource(next: ThreadSource | undefined): void {
  source = next;
}

export function threadSource(): ThreadSource | undefined {
  return source;
}

/** Shown for a bare `@`, over the files: the latest few. */
const RECENT = 3;
const MATCHES = 5;

/**
 * The chats an `@query` offers, best first: titles that start with it, then
 * ones with a word that does, newer before older. Only a word's start counts,
 * so a few letters don't bury the files under chats that merely contain them.
 * A path (`@src/`) is the files' alone, and the chat typing is never offered.
 */
export function matchThreads(threads: readonly ThreadOption[], query: string, self?: string): ThreadOption[] {
  if (query.includes("/")) return [];
  const others = threads.filter((thread) => thread.id !== self && thread.title.trim() !== "");
  const newest = (a: ThreadOption, b: ThreadOption) => b.updatedAt - a.updatedAt;
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...others].sort(newest).slice(0, RECENT);
  const wordStart = new RegExp(`[^\\p{L}\\p{N}]${escape(needle)}`, "u");
  const ranked: { thread: ThreadOption; rank: number }[] = [];
  for (const thread of others) {
    const title = thread.title.toLowerCase();
    if (title.startsWith(needle)) ranked.push({ thread, rank: 0 });
    else if (wordStart.test(title)) ranked.push({ thread, rank: 1 });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || newest(a.thread, b.thread))
    .slice(0, MATCHES)
    .map((entry) => entry.thread);
}

/** Long enough to tell chats apart in the middle of a sentence. */
const MAX_LABEL = 36;

/**
 * What a chat is called in the text: its title, cut at a word when it's long.
 * `taken` holds the labels already there, so a second chat of that name gets
 * a number.
 */
export function threadLabel(title: string, taken: readonly string[] = []): string {
  const line = title.replace(/\s+/g, " ").trim();
  const cut = line.length <= MAX_LABEL ? line : `${line.slice(0, MAX_LABEL).replace(/\s+\S*$/, "")}…`;
  const used = new Set(taken.map((label) => label.toLowerCase()));
  let label = cut;
  for (let count = 2; used.has(label.toLowerCase()); count += 1) label = `${cut} (${count})`;
  return label;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
