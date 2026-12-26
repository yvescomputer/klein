import { compactTimeline } from "../shared/timeline.js";
import type { Tab } from "./state.js";
import type { TimelineItem } from "./timeline.js";

/** A change is saved this long after it, together with whatever else changes meanwhile. */
const SETTLE_MS = 700;
/** Agents at work after their turn are saved at least this far apart, and further for a longer chat. */
const AGENTS_MIN_MS = 10_000;
const AGENTS_MAX_MS = 30_000;
/** Per million characters in the chat: every save sends and writes all of it. */
const AGENTS_MS_PER_MILLION = 5_000;

/** Roughly how many characters a value takes when saved, without writing it out. */
function roughSize(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (value === null || typeof value !== "object") return 4;
  let size = 0;
  for (const entry of Object.values(value)) size += 12 + roughSize(entry);
  return size;
}

/** How long a chat's agents may work on before what they did is saved again. */
export function agentSaveInterval(items: readonly TimelineItem[]): number {
  const wait = (roughSize(items) / 1_000_000) * AGENTS_MS_PER_MILLION;
  return Math.min(AGENTS_MAX_MS, Math.max(AGENTS_MIN_MS, wait));
}

/**
 * Whether nothing but the activity inside agents' cards differs. A row of the
 * chat itself, an agent starting or ending, or an approval is more than that.
 */
export function onlyAgentProgress(
  before: readonly TimelineItem[],
  after: readonly TimelineItem[],
  nested = false,
): boolean {
  if (!nested && before.length !== after.length) return false;
  for (let i = 0; i < after.length; i += 1) {
    const was = before[i];
    const is = after[i]!;
    if (was === is) continue;
    if (was?.kind === "subagent" && is.kind === "subagent") {
      if (was.status !== is.status || was.summary !== is.summary) return false;
      if (!onlyAgentProgress(was.items, is.items, true)) return false;
    } else if (!nested || is.kind === "permission") return false;
  }
  return true;
}

interface Saved {
  items: TimelineItem[];
  at: number;
  /** Worked out only once agents report in this chat. */
  interval?: number;
}

/**
 * Saves the open chats' timelines, so reopening one shows its tool calls and
 * diffs. A running turn is saved when it ends. Agents that work on after it
 * change the chat all the time, so those changes alone are saved less often.
 */
export class TimelineSaves {
  /** The last timeline saved per open chat, so unchanged ones aren't rewritten. */
  readonly #saved = new Map<string, Saved>();
  /** Chats with agent activity not saved yet, as last seen. */
  readonly #held = new Map<string, Tab>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #due = 0;

  constructor(
    private readonly tabs: () => readonly Tab[],
    private readonly write: (chatId: string, items: TimelineItem[]) => Promise<void>,
  ) {}

  /** Save a chat now, unless this is what was saved last. */
  save(tab: Tab): Promise<void> | undefined {
    if (tab.chatId === undefined || tab.status !== "live") return undefined;
    this.#held.delete(tab.chatId);
    if (this.#saved.get(tab.chatId)?.items === tab.items) return undefined;
    this.#saved.set(tab.chatId, { items: tab.items, at: performance.now() });
    return this.write(tab.chatId, compactTimeline(tab.items)).catch(() => undefined);
  }

  /** The chat closed or is gone: what was saved of it no longer counts. */
  forget(chatId: string): void {
    this.#saved.delete(chatId);
    this.#held.delete(chatId);
  }

  /**
   * The tabs changed. Settled chats are saved at most every `SETTLE_MS` while
   * anything changes, rather than once everything goes quiet: a turn
   * streaming in one tab mustn't hold off another tab's save.
   */
  changed(): void {
    for (const [chatId, held] of this.#held) {
      const tab = this.tabs().find((entry) => entry.chatId === chatId);
      // Closing it saved it.
      if (tab === undefined) this.#held.delete(chatId);
      // Its session was let go, and the next one reads the chat back from disk.
      else if (tab.status !== "live") {
        this.#held.delete(chatId);
        void this.save(held);
      }
      // A new turn isn't saved until it ends, so what came before it is saved now.
      else if (tab.running) void this.save(tab);
    }
    this.#arm(SETTLE_MS);
  }

  /** Save the agent activity still waiting: the window may not come back. */
  saveHeld(): void {
    for (const chatId of [...this.#held.keys()]) {
      const tab = this.tabs().find((entry) => entry.chatId === chatId);
      if (tab !== undefined) void this.save(tab);
    }
  }

  #arm(ms: number): void {
    const due = performance.now() + ms;
    if (this.#timer !== undefined) {
      if (this.#due <= due) return;
      clearTimeout(this.#timer);
    }
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#round();
    }, ms);
  }

  #round(): void {
    let next = Infinity;
    for (const tab of this.tabs()) {
      if (tab.running) continue;
      const wait = this.#agentWait(tab);
      if (wait > 0) {
        this.#held.set(tab.chatId!, tab);
        next = Math.min(next, wait);
      } else void this.save(tab);
    }
    // Agents that go quiet still get their last activity saved.
    if (next < Infinity) this.#arm(next);
  }

  /** How long this chat's changes can still wait: not at all, unless they are only its agents'. */
  #agentWait(tab: Tab): number {
    if (tab.chatId === undefined || tab.status !== "live" || tab.ended) return 0;
    const last = this.#saved.get(tab.chatId);
    if (last === undefined || last.items === tab.items || !onlyAgentProgress(last.items, tab.items)) return 0;
    last.interval ??= agentSaveInterval(last.items);
    return last.at + last.interval - performance.now();
  }
}
