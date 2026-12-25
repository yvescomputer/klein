import { serialize } from "node:v8";
import type { Tab } from "../renderer/state.js";

type Deliver = (channel: string, payload: unknown) => void;

// Rebuilt from bootstrap. A disconnected window should never retain video
// frames or accumulate workspace snapshots while a long turn streams.
const snapshots = new Set([
  "klein:workspace", "klein:themes", "klein:pets", "klein:settings", "klein:ui",
  "klein:checklist", "klein:mobile", "klein:connection", "klein:machines",
]);

/**
 * A pause is a barrier in the ordered window stream. The old page folds
 * everything before it into its tabs. The new page receives everything after
 * it once React has installed the tabs and subscribed. No agent is suspended.
 */
export class WindowHandoff {
  #tabs: Tab[] | undefined;
  #waiting: Array<[string, unknown]> | undefined;
  #bytes = 0;
  #overflow = false;
  #booting = false;

  constructor(private readonly deliver: Deliver, private readonly limit = 32 * 1024 * 1024) {}

  get paused(): boolean { return !!this.#waiting; }

  pause(): void {
    this.#waiting ??= [];
    this.#booting = false;
  }

  save(tabs: Tab[] | undefined): void {
    if (!this.#overflow) this.#tabs = tabs;
  }

  bootstrap(): Tab[] | undefined {
    this.#booting = true;
    // After a crash or an unusually long disconnect, a cold attachment
    // reads the latest transcript, prompt queue and open permissions. Do
    // not replay the same session output on top of that newer baseline.
    if (!this.#tabs && this.#waiting) {
      this.#waiting = this.#waiting.filter(([channel]) => channel !== "klein:events");
    }
    this.#bytes = 0;
    this.#overflow = false;
    return this.#tabs;
  }

  send(channel: string, payload: unknown): void {
    if (!this.#waiting) return this.deliver(channel, payload);
    if (channel === "klein:computer-frame" || channel === "klein:remote-frame" || channel === "klein:side") return;
    if (!this.#booting && snapshots.has(channel)) return;
    if (this.#overflow) return;
    this.#bytes += serialize(payload).length + 64;
    if (this.#bytes > this.limit) {
      this.#tabs = undefined;
      this.#waiting = [];
      this.#overflow = true;
      return;
    }
    this.#waiting.push([channel, payload]);
  }

  resume(): void {
    const waiting = this.#waiting;
    this.#waiting = undefined;
    this.#tabs = undefined;
    this.#bytes = 0;
    this.#overflow = this.#booting = false;
    for (const [channel, payload] of waiting ?? []) this.deliver(channel, payload);
  }
}
