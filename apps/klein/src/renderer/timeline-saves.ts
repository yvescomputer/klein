import { LOCAL_CONNECTION_ID } from "../shared/ipc.js";
import { STALE_TIMELINE, type TimelineChange } from "../shared/timeline-rows.js";
import { compactTimeline } from "../shared/timeline.js";
import { loadedRows, loadedSince, rowsChange, type KnownRows } from "./saved-rows.js";
import type { Tab } from "./state.js";
import type { TimelineItem } from "./timeline.js";

/** A change is saved this long after it, together with whatever else changes meanwhile. */
const SETTLE_MS = 700;
/** Agents at work after their turn are saved at least this far apart. */
const AGENTS_MS = 10_000;
/** A local turn still running is checkpointed at least this far apart so a crash doesn't lose the whole turn. */
const RUNNING_MS = 15_000;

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
  items: TimelineItem[] | undefined;
  at: number;
}

export interface TimelineWriter {
  /** Saves what changed; resolves with the row each sent row is in now. */
  change(chatId: string, change: TimelineChange): Promise<number[]>;
  /** Saves all of it, for a background service from before rows. */
  whole(chatId: string, items: TimelineItem[]): Promise<void>;
}

/** Electron's answer when the service, still an older one, has no handler for a request. */
const UNKNOWN_REQUEST = /No handler registered/;

/**
 * Saves the open chats' timelines, so reopening one shows its tool calls and
 * diffs: only the rows that changed since the last save, or since they were
 * read. A running turn is saved when it ends. Agents that work on after it
 * change the chat all the time, so those changes alone are saved less often.
 */
export class TimelineSaves {
  /** The last timeline saved per open chat, so unchanged ones aren't rewritten. */
  readonly #saved = new Map<string, Saved>();
  /** Each open chat's rows, once it was saved. */
  readonly #rows = new Map<string, KnownRows>();
  /** Each chat's save under way, and the timeline to save after it. */
  readonly #writing = new Map<string, { done: Promise<void>; next?: TimelineItem[] }>();
  #wholeOnly = false;
  /** Chats with agent activity not saved yet, as last seen. */
  readonly #held = new Map<string, Tab>();
  /** When each currently running local turn was first seen running, so short turns do zero mid-turn writes. */
  readonly #runningSince = new Map<string, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #due = 0;

  constructor(
    private readonly tabs: () => readonly Tab[],
    private readonly writer: TimelineWriter,
  ) {}

  /** Save a chat now, unless this is what was saved last. */
  save(tab: Tab): Promise<void> | undefined {
    if (tab.chatId === undefined || tab.status !== "live") return undefined;
    this.#held.delete(tab.chatId);
    if (this.#saved.get(tab.chatId)?.items === tab.items) return this.#writing.get(tab.chatId)?.done;
    this.#saved.set(tab.chatId, { items: tab.items, at: performance.now() });
    return this.#write(tab.chatId, tab.items);
  }

  /** One save at a time per chat, as each builds on the rows of the one before; of those waiting only the last counts. */
  #write(chatId: string, items: TimelineItem[]): Promise<void> {
    const writing = this.#writing.get(chatId);
    if (writing !== undefined) {
      writing.next = items;
      return writing.done;
    }
    const entry: { done: Promise<void>; next?: TimelineItem[] } = { done: Promise.resolve(), next: items };
    this.#writing.set(chatId, entry);
    entry.done = (async () => {
      while (entry.next !== undefined) {
        const next = entry.next;
        delete entry.next;
        await this.#writeRows(chatId, compactTimeline(next)).catch(() => {
          // A failed transaction left the previous rows in place. Retry from those.
          if (this.#saved.get(chatId)?.items === next) this.#saved.set(chatId, { items: undefined, at: 0 });
        });
      }
      this.#writing.delete(chatId);
      // Closing a tab can forget it while its final save is still returning rows.
      if (!this.#saved.has(chatId)) this.#rows.delete(chatId);
    })();
    return entry.done;
  }

  async #writeRows(chatId: string, items: TimelineItem[]): Promise<void> {
    if (this.#wholeOnly) return this.writer.whole(chatId, items);
    let known = this.#rows.get(chatId);
    if (known === undefined || loadedSince(known, items)) known = loadedRows(items);
    this.#rows.set(chatId, known);
    const made = rowsChange(known, items);
    let saves = known.saves;
    let rows: ReadonlyArray<number | undefined> = known.rows;
    if (made !== undefined) {
      try {
        rows = [...known.rows.slice(0, made.start), ...(await this.writer.change(chatId, made.change))];
        if (saves !== undefined) saves += 1;
      } catch (error) {
        const message = String(error);
        if (UNKNOWN_REQUEST.test(message)) {
          this.#wholeOnly = true;
          return this.writer.whole(chatId, items);
        }
        if (!message.includes(STALE_TIMELINE)) throw error;
        // Something else saved the chat meanwhile. The store takes all of this one unless it lacks a message.
        const take = saves === undefined ? undefined : Math.floor(Math.random() * 2 ** 48);
        rows = await this.writer.change(chatId, { ...(take !== undefined ? { take } : {}), rows: items.map((item) => ({ item })) });
        saves = take;
      }
    }
    // A service on its way out answers without having saved.
    const complete = rows.length === items.length;
    this.#rows.set(chatId, complete ? { items, rows, saves, solid: items.length, complete } : { items: [], rows: [], saves, solid: 0, complete });
  }

  /** The chat closed or is gone: what was saved of it no longer counts. */
  forget(chatId: string): void {
    this.#saved.delete(chatId);
    this.#rows.delete(chatId);
    this.#held.delete(chatId);
    this.#runningSince.delete(chatId);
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
      if (tab.running) {
        const wait = this.#runningWait(tab);
        if (wait === undefined) continue;
        if (wait > 0) next = Math.min(next, wait);
        else void this.save(tab);
        continue;
      }
      if (tab.chatId !== undefined) this.#runningSince.delete(tab.chatId);
      const wait = this.#agentWait(tab);
      if (wait > 0) {
        this.#held.set(tab.chatId!, tab);
        next = Math.min(next, wait);
      } else void this.save(tab);
    }
    // Agents or long local turns that go quiet still get their latest progress saved.
    if (next < Infinity) this.#arm(next);
  }

  /**
   * How long a running local turn waits before its next crash-recovery
   * checkpoint; undefined when nothing changed or when the turn runs on a
   * remote server (which already keeps and replays the running turn).
   */
  #runningWait(tab: Tab): number | undefined {
    if (tab.chatId === undefined || tab.status !== "live" || tab.connectionId !== LOCAL_CONNECTION_ID) return undefined;
    const last = this.#saved.get(tab.chatId);
    if (last?.items === tab.items) return undefined;
    let since = this.#runningSince.get(tab.chatId);
    if (since === undefined) {
      since = performance.now();
      this.#runningSince.set(tab.chatId, since);
    }
    return Math.max(last?.at ?? 0, since) + RUNNING_MS - performance.now();
  }

  /** How long this chat's changes can still wait: not at all, unless they are only its agents'. */
  #agentWait(tab: Tab): number {
    if (tab.chatId === undefined || tab.status !== "live" || tab.ended) return 0;
    const last = this.#saved.get(tab.chatId);
    if (last?.items === undefined || last.items === tab.items || !onlyAgentProgress(last.items, tab.items)) return 0;
    return last.at + AGENTS_MS - performance.now();
  }
}
