import type { BranchInfo, DirTarget } from "../shared/ipc.js";

/** A folder on screen is asked about again this long after the last time. */
const REFRESH_MS = 60_000;
/** Coming back to the window asks again at once, except about folders asked about this lately. */
const RECENT_MS = 10_000;
/** Lookups at a time: each starts git, and most of them gh. */
const AT_ONCE = 4;
/** With those where something just happened, which don't wait for slow answers about others. */
const AT_MOST = 8;
/** A lookup that takes longer, on a network drive that is gone, say, stops holding up the others. */
const STUCK_MS = 20_000;
/** Rows passing by in a quick scroll aren't worth a lookup. */
const SETTLE_MS = 150;
/** Answers that arrive this close together are drawn together. */
const GATHER_MS = 500;

export type Branches = ReadonlyMap<string, BranchInfo | null>;

export interface BranchSource {
  ask: (target: DirTarget) => Promise<BranchInfo | null>;
  /** What to ask to learn about a folder; undefined for one that can't be asked about. */
  target: (key: string) => DirTarget | undefined;
  /** The folders whose badge can be seen now. */
  seen: () => Iterable<string>;
  /** Something changed: everything known so far. */
  publish: (branches: Branches) => void;
}

/**
 * Asks git and GitHub about folders for the sidebar's badges, the ones in
 * sight each minute and any other when something happened in it. Every lookup
 * starts processes, and every publish draws the sidebar, so both are kept to
 * what can make a difference.
 */
export class BranchLookups {
  private readonly known = new Map<string, BranchInfo | null>();
  private readonly askedAt = new Map<string, number>();
  private readonly running = new Set<string>();
  /** Something happened there. If it is being asked about, that answer may already be old. */
  private readonly urgent = new Set<string>();
  /** Lookups counted against the limits. */
  private busy = 0;
  /** Folders asked about before this are due. */
  private staleBefore = 0;
  private active = false;
  private changed = false;
  private disposed = false;
  private pumpAt = 0;
  private pumpTimer: ReturnType<typeof setTimeout> | undefined;
  private publishTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly source: BranchSource) {}

  /** Ask from now on, starting with whatever is in sight. */
  start(): void {
    if (this.active) return;
    this.active = true;
    this.refresh();
  }

  /** Ask nothing until the next start. Answers on their way are still taken. */
  stop(): void {
    this.active = false;
    this.urgent.clear();
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
  }

  /** Stop for good. */
  dispose(): void {
    this.stop();
    clearTimeout(this.publishTimer);
    this.disposed = true;
  }

  /** Things may have changed anywhere: ask about all that is in sight, a few at a time. */
  refresh(): void {
    this.staleBefore = Date.now();
    this.pump();
  }

  /** Something just happened in this folder: ask before the others, in sight or not. */
  askNow(key: string): void {
    if (!this.active) return;
    this.urgent.add(key);
    this.pump();
  }

  /** Other rows may have come into sight. */
  seenChanged(): void {
    if (this.active) this.pumpIn(SETTLE_MS);
  }

  private dueAt(key: string): number {
    const asked = this.askedAt.get(key);
    if (asked === undefined) return 0;
    return asked + (asked < this.staleBefore ? RECENT_MS : REFRESH_MS);
  }

  /** Look again in a while, or sooner if that was planned already. */
  private pumpIn(ms: number): void {
    const at = Date.now() + ms;
    if (this.pumpTimer !== undefined && this.pumpAt <= at) return;
    clearTimeout(this.pumpTimer);
    this.pumpAt = at;
    this.pumpTimer = setTimeout(() => this.pump(), ms);
  }

  private pump(): void {
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    if (!this.active) return;
    for (const key of this.urgent) {
      if (this.busy < AT_MOST && !this.running.has(key)) this.look(key);
    }
    const now = Date.now();
    const queue = [...new Set(this.source.seen())]
      .filter((key) => !this.running.has(key) && this.source.target(key) !== undefined)
      .map((key) => ({ key, at: this.dueAt(key) }))
      // The longest waiting first, so slow answers can't keep any folder from its turn.
      .sort((a, b) => a.at - b.at);
    for (const { key, at } of queue) {
      // The next one to finish comes back here.
      if (this.busy >= AT_ONCE) return;
      if (at > now) return this.pumpIn(at - now);
      this.look(key);
    }
    // Should other rows come into sight unnoticed.
    this.pumpIn(REFRESH_MS);
  }

  private look(key: string): void {
    this.urgent.delete(key);
    const target = this.source.target(key);
    if (target === undefined) return;
    this.askedAt.set(key, Date.now());
    this.running.add(key);
    this.busy += 1;
    let counted = true;
    const giveBack = () => {
      if (!counted) return;
      counted = false;
      clearTimeout(stuck);
      this.busy -= 1;
    };
    const stuck = setTimeout(() => {
      giveBack();
      this.pump();
    }, STUCK_MS);
    const done = () => {
      giveBack();
      this.running.delete(key);
      this.pump();
      if (this.changed && !this.disposed) this.publishSoon();
    };
    this.source.ask(target).then((info) => {
      const old = this.known.get(key) ?? null;
      this.known.set(key, info);
      if (JSON.stringify(old) !== JSON.stringify(info)) this.changed = true;
      done();
    }, done);
  }

  /** At once when no other answer is on its way, else with those that arrive soon. */
  private publishSoon(): void {
    if (this.busy === 0) return this.publish();
    this.publishTimer ??= setTimeout(() => this.publish(), GATHER_MS);
  }

  private publish(): void {
    clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    this.changed = false;
    this.source.publish(new Map(this.known));
  }
}
