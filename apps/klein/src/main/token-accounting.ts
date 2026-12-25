import type { ProviderId, Usage } from "@klein-kit/core";

// Never spread a provider payload, even if TypeScript describes it as Usage.
const fields = [
  ["inputTokens", "input_tokens"],
  ["outputTokens", "output_tokens"],
  ["cachedInputTokens", "cached_input_tokens"],
  ["reasoningTokens", "reasoning_tokens"],
  ["costUSD", "cost_usd"],
  ["contextUsed", "context_used"],
  ["contextWindow", "context_window"],
] as const satisfies readonly (readonly [keyof Usage, string])[];

/** One instance per live provider session. Call once per top-level turn, never per stream update. */
export class TokenAccounting {
  readonly #cumulative: boolean;
  readonly #counters = new Map<keyof Usage, { value: number; turn: number }>();
  #turn: number;

  constructor(provider: ProviderId, resumed: boolean) {
    this.#cumulative = provider !== "claude" && provider !== "cursor";
    // Only a new session has a known zero baseline for its first turn.
    this.#turn = resumed ? 1 : 0;
  }

  finish(usage: Usage | undefined): Record<string, number> {
    const turn = this.#turn++;
    const result: Record<string, number> = {};
    if (!usage || typeof usage !== "object") return result;

    for (const [key, property] of fields) {
      const value: unknown = Object.getOwnPropertyDescriptor(usage, key)?.value;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) continue;
      if (key !== "costUSD" && !Number.isInteger(value)) continue;
      if (key === "contextWindow" && value === 0) continue;

      if (!this.#cumulative || key === "contextUsed" || key === "contextWindow") {
        result[property] = value;
        continue;
      }

      const previous = this.#counters.get(key);
      // Don't count a correction twice when a provider revises a snapshot downward and back up.
      if (previous && value < previous.value) {
        previous.turn = turn;
        continue;
      }
      this.#counters.set(key, { value, turn });
      // After a missing measurement the delta could span multiple turns. Rebaseline this field only.
      if (turn === 0) result[property] = value;
      else if (previous?.turn === turn - 1) result[property] = value - previous.value;
    }
    return result;
  }
}
