import type { Usage } from "@klein-kit/core";
import { describe, expect, it } from "vitest";
import { TokenAccounting } from "../src/main/token-accounting.js";

describe("per-turn telemetry accounting", () => {
  it.each(["codex", "pi", "opencode", "antigravity"] as const)("takes %s counter deltas and keeps context gauges", (provider) => {
    const tokens = new TokenAccounting(provider, false);
    const first = {
      inputTokens: 40, outputTokens: 14, cachedInputTokens: 20, reasoningTokens: 12,
      contextUsed: 200, contextWindow: 500, costUSD: 0.25,
    };
    expect(tokens.finish(first)).toEqual({
      input_tokens: 40, output_tokens: 14, cached_input_tokens: 20, reasoning_tokens: 12,
      context_used: 200, context_window: 500, cost_usd: 0.25,
    });
    expect(tokens.finish({ ...first, inputTokens: 54, outputTokens: 23, contextUsed: 75, costUSD: 0.375 })).toEqual({
      input_tokens: 14, output_tokens: 9, cached_input_tokens: 0, reasoning_tokens: 0,
      context_used: 75, context_window: 500, cost_usd: 0.125,
    });
  });

  it.each(["claude", "cursor"] as const)("uses %s turn-local results directly even on resume", (provider) => {
    const tokens = new TokenAccounting(provider, true);
    expect(tokens.finish({ inputTokens: 4, cachedInputTokens: 120 })).toEqual({ input_tokens: 4, cached_input_tokens: 120 });
    expect(tokens.finish({ inputTokens: 2, cachedInputTokens: 120 })).toEqual({ input_tokens: 2, cached_input_tokens: 120 });
  });

  it("never attributes resumed history or cumulative deltas that span missing values to a single turn", () => {
    const tokens = new TokenAccounting("pi", true);
    expect(tokens.finish({ inputTokens: 1234, contextUsed: 500 })).toEqual({ context_used: 500 });
    expect(tokens.finish({ inputTokens: 1240, outputTokens: 80 })).toEqual({ input_tokens: 6 });
    expect(tokens.finish({ outputTokens: 83 })).toEqual({ output_tokens: 3 });
    expect(tokens.finish({ inputTokens: 1300, outputTokens: 85 })).toEqual({ output_tokens: 2 });
    expect(tokens.finish(undefined)).toEqual({});
    expect(tokens.finish({ inputTokens: 1400, outputTokens: 86 })).toEqual({});
    expect(tokens.finish({ inputTokens: 1405, outputTokens: 90 })).toEqual({ input_tokens: 5, output_tokens: 4 });
  });

  it("does not count overlapping snapshots twice, even after a downward correction", () => {
    const tokens = new TokenAccounting("opencode", false);
    const series = [20, 20, 12, 19, 21, 22];
    expect(series.map((inputTokens) => tokens.finish({ inputTokens }))).toEqual([
      { input_tokens: 20 }, { input_tokens: 0 }, {}, {}, { input_tokens: 1 }, { input_tokens: 1 },
    ]);
  });

  it("drops unknown fields, accessors, inherited values and invalid numbers without coercion", () => {
    const tokens = new TokenAccounting("claude", false);
    const unsafe = {
      __proto__: { contextUsed: 999 },
      prompt: "sensitive", providerMetadata: { message: "sensitive" }, extension: 1,
      get outputTokens() { throw new Error("accessor should never run"); },
      inputTokens: "123", cachedInputTokens: Infinity, reasoningTokens: 0.1, costUSD: NaN, contextWindow: 0,
    };
    expect(tokens.finish(unsafe as unknown as Usage)).toEqual({});
    expect(tokens.finish({ inputTokens: -1, outputTokens: 2 ** 53, costUSD: -1, contextUsed: 0 })).toEqual({ context_used: 0 });
  });
});
