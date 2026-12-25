export interface BackoffOptions {
  /** First delay, ms. Default 1 000. */
  baseMs?: number;
  /** Delay ceiling, ms. Default 30 000. */
  maxMs?: number;
  /** Source of jitter in [0, 1). Injectable for tests. */
  random?: () => number;
}

/**
 * Exponential backoff with jitter: base · 2^attempt, capped, then scaled into
 * [50%, 100%] so a room full of clients doesn't retry in lockstep.
 */
export class Backoff {
  readonly #baseMs: number;
  readonly #maxMs: number;
  readonly #random: () => number;
  #attempt = 0;

  constructor(options: BackoffOptions = {}) {
    this.#baseMs = options.baseMs ?? 1_000;
    this.#maxMs = options.maxMs ?? 30_000;
    this.#random = options.random ?? Math.random;
  }

  get attempt(): number {
    return this.#attempt;
  }

  /** Delay before the next attempt; each call counts as one attempt. */
  next(): number {
    const ceiling = Math.min(this.#maxMs, this.#baseMs * 2 ** Math.min(this.#attempt, 30));
    this.#attempt += 1;
    return Math.round(ceiling * (0.5 + this.#random() * 0.5));
  }

  reset(): void {
    this.#attempt = 0;
  }
}
