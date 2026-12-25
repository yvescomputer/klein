import { describe, expect, it, vi } from "vitest";
import { parseSummary, parseTitle, suggestFollowUp, textModelName, textSessionOptions } from "../src/main/text-model.js";
import { textModelLabel, textModelSettings } from "../src/shared/text-model.js";
import type { Connection } from "../src/main/connections.js";

describe("follow-up suggestions", () => {
  const model = { provider: "codex", model: "small" } as const;
  function stub(text: string) {
    const prompt = vi.fn(async (_input: string) => ({ text }));
    const close = vi.fn(async () => {});
    const createAgent = vi.fn(async () => ({ prompt, close }));
    return { connection: { createAgent } as unknown as Connection, createAgent, prompt, close };
  }

  it("uses a disposable text session and only the bounded end of each message", async () => {
    const { connection, createAgent, prompt, close } = stub('"Run the tests"');
    const result = await suggestFollowUp(connection, model, "old" + "a".repeat(2000), "old" + "b".repeat(4000));
    expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({
      provider: "codex", model: "small", mcpServers: [], permissionMode: "read-only",
    }));
    expect(JSON.parse(prompt.mock.calls[0]![0])).toEqual({ prompt: "a".repeat(2000), reply: "b".repeat(4000) });
    expect(result).toBe("Run the tests");
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["null", "bad output", '""', '"/clear"', '"Read @secrets"', JSON.stringify("two\nlines"), JSON.stringify("x".repeat(101))])(
    "drops unusable output %s",
    async (raw) => {
      expect(await suggestFollowUp(stub(raw).connection, model, "prompt", "reply")).toBeNull();
    },
  );
});

const parse = (raw: string) => parseSummary(raw, "gpt-6-luna", 1);

describe("reply summaries", () => {
  it("reads the model's JSON, fenced or with words around it", () => {
    const raw = 'Here you go:\n```json\n{"tldr": "Five PRs are open; three fail checks.", "stats": [{"label": "Open PRs", "value": "5", "tone": "neutral"}]}\n```';
    expect(parse(raw)).toEqual({
      tldr: "Five PRs are open; three fail checks.",
      stats: [{ label: "Open PRs", value: "5", tone: "neutral" }],
      model: "gpt-6-luna",
      at: 1,
    });
  });

  it("keeps prose that isn't JSON as the tldr", () => {
    expect(parse("  The shim now quotes its script path.\n")).toEqual({ tldr: "The shim now quotes its script path.", model: "gpt-6-luna", at: 1 });
  });

  it("caps each part, and drops what is malformed", () => {
    const summary = parse(JSON.stringify({
      tldr: "x".repeat(400),
      stats: [{ label: "A", value: "1", tone: "great" }, { label: "B" }, ...Array.from({ length: 6 }, (_, i) => ({ label: `S${i}`, value: `${i}` }))],
      points: ["one", 2, "", "three", "four", "five", "six"],
    }));
    expect(summary.tldr).toHaveLength(280);
    expect(summary.tldr.endsWith("…")).toBe(true);
    expect(summary.stats?.map((stat) => stat.label)).toEqual(["A", "S0", "S1", "S2"]);
    expect(summary.stats?.[0]?.tone).toBe("neutral");
    expect(summary.points).toEqual(["one", "three", "four", "five"]);
  });

  it("caps a table to four columns and six rows, padding short rows", () => {
    const { table } = parse(JSON.stringify({
      tldr: "ok",
      table: { columns: ["a", "b", "c", "d", "e"], rows: [["1", "2"], "not a row", [], ...Array.from({ length: 9 }, () => ["x", "y", "z", "w", "v"])] },
    }));
    expect(table?.columns).toEqual(["a", "b", "c", "d"]);
    expect(table?.rows[0]).toEqual(["1", "2", "", ""]);
    expect(table?.rows).toHaveLength(6);
  });

  it("shows two extras at most, dropping the table first", () => {
    const all = parse('{"tldr": "ok", "stats": [{"label": "a", "value": "1"}], "points": ["p"], "table": {"columns": ["x", "y"], "rows": [["1", "2"]]}}');
    expect(all.table).toBeUndefined();
    expect(all.stats).toHaveLength(1);
    expect(all.points).toEqual(["p"]);
    expect(parse('{"tldr": "ok", "points": ["p"], "table": {"columns": ["x", "y"], "rows": [["1", "2"]]}}').table).toBeDefined();
  });

  it("leaves out a table with one column", () => {
    expect(parse('{"tldr": "ok", "table": {"columns": ["only"], "rows": [["a"]]}}').table).toBeUndefined();
  });

  it("fails when there's nothing to show", () => {
    expect(() => parse("   ")).toThrow(/empty/);
    expect(() => parse('{"points": ["a"]}')).toThrow(/TL;DR/);
  });
});

describe("chat titles", () => {
  it("takes the first line, without quotes, markup, a label or a final period", () => {
    expect(parseTitle('"Retry logic for fetch helper."')).toBe("Retry logic for fetch helper");
    expect(parseTitle("\n**Title:** Uncommitted changes and open PRs\nmore")).toBe("Uncommitted changes and open PRs");
    expect(parseTitle("`spawnShim` quoting fix")).toBe("`spawnShim` quoting fix");
    expect(parseTitle("`fetchJson`")).toBe("fetchJson");
  });

  it("cuts a runaway title and refuses an empty one", () => {
    expect(parseTitle("x".repeat(80))).toHaveLength(64);
    expect(() => parseTitle(" \n ")).toThrow(/empty/);
  });
});

describe("model labels", () => {
  it("reads a model id the way people say it", () => {
    expect(textModelLabel("gpt-6-luna")).toBe("GPT-6 Luna");
    expect(textModelLabel("gpt-6.1-sol")).toBe("GPT-6.1 Sol");
    expect(textModelLabel("codex-auto-review")).toBe("Codex Auto Review");
    expect(textModelLabel("o4")).toBe("O4");
  });

  it("joins a dashed version and leaves out a vendor prefix", () => {
    expect(textModelLabel("claude-haiku-4-5")).toBe("Claude Haiku 4.5");
    expect(textModelLabel("anthropic/claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
    expect(textModelLabel("haiku")).toBe("Haiku");
    expect(textModelLabel("claude-haiku-4-5-20251001")).toBe("Claude Haiku 4.5 20251001");
  });

  it("names the agent when it runs its own default", () => {
    expect(textModelName({ provider: "claude", model: "" })).toBe("Claude Code");
    expect(textModelName({ provider: "claude", model: "haiku" })).toBe("haiku");
  });
});

describe("text model settings", () => {
  it("keeps settings from before the agent was a choice on Codex", () => {
    expect(textModelSettings(undefined, "gpt-6.1-sol")).toEqual({ textProvider: "codex", textModel: "gpt-6.1-sol" });
    expect(textModelSettings(undefined, undefined)).toEqual({ textProvider: "codex", textModel: "gpt-6-luna" });
    expect(textModelSettings("codex", "  ")).toEqual({ textProvider: "codex", textModel: "gpt-6-luna" });
  });

  it("takes any agent, and its default model when none is set", () => {
    expect(textModelSettings("claude", undefined)).toEqual({ textProvider: "claude", textModel: "haiku" });
    expect(textModelSettings("opencode", "")).toEqual({ textProvider: "opencode", textModel: "" });
    expect(textModelSettings("pi", " gemini-3-flash ")).toEqual({ textProvider: "pi", textModel: "gemini-3-flash" });
  });

  it("falls back to Codex for an agent it doesn't know", () => {
    expect(textModelSettings("toString", "x")).toEqual({ textProvider: "codex", textModel: "x" });
    expect(textModelSettings(42, undefined)).toEqual({ textProvider: "codex", textModel: "gpt-6-luna" });
  });
});

describe("text model sessions", () => {
  it("keeps Codex and Claude Code asks out of their history, at low effort", () => {
    for (const provider of ["codex", "claude"] as const) {
      expect(textSessionOptions(provider, "m", "Be brief.")).toMatchObject({
        provider,
        permissionMode: "read-only",
        model: "m",
        reasoningEffort: "low",
        systemPrompt: "Be brief.",
        mcpServers: [],
        providerOptions: { ephemeral: true, textOnly: true },
      });
    }
    expect(textSessionOptions("pi", "gemini-3-flash", "Be brief.")).toMatchObject({
      provider: "pi",
      permissionMode: "read-only",
      model: "gemini-3-flash",
      systemPrompt: "Be brief.",
      mcpServers: [],
      providerOptions: { ephemeral: true, textOnly: true },
    });
  });

  it("gives the other agents only options they understand", () => {
    const options = textSessionOptions("opencode", "", "Be brief.");
    expect(options).toMatchObject({ provider: "opencode", systemPrompt: "Be brief.", mcpServers: [] });
    expect(options).not.toHaveProperty("model");
    expect(options).not.toHaveProperty("reasoningEffort");
    expect(options).not.toHaveProperty("providerOptions");
    // Cursor has no system prompt: the instructions ride in the prompt.
    expect(textSessionOptions("cursor", "auto", "Be brief.")).not.toHaveProperty("systemPrompt");
  });
});
