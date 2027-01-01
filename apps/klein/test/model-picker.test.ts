import { describe, expect, it } from "vitest";
import type { ModelInfo, ProviderUsage, UsageWindow } from "@klein-kit/core";
import { catalog, modelFacts, recentModels, searchModels, usualModels, type ModelChoice, type UsedModel } from "../src/renderer/model-picker.js";
import { agentLimit, modelLimit, planWindows } from "../src/renderer/plan-limits.js";

const model = (id: string, displayName: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ id, displayName, ...extra });
const levels = { reasoningEfforts: ["low", "medium", "high", "xhigh"] };
const claude = catalog("claude", [
  model("claude-opus-5-6", "Opus 5.6", { ...levels, isDefault: true, description: "Most capable" }),
  model("claude-haiku-5-5", "Haiku 5.5", { description: "High speed answers" }),
  model("claude-opus-5-5", "Opus 5.5", levels),
]);
const codex = catalog("codex", [model("gpt-6.3-astra", "GPT-6.3-Astra", levels), model("gpt-6.2-astra", "GPT-6.2-Astra", levels), model("gpt-6.2-sol", "GPT-6.2-Sol", levels)], ["gpt-6.2-sol"]);
const cursor = catalog("cursor", [model("grok-high", "Grok 4.7 256K High"), model("grok-low", "Grok 4.7 256K Low")]);
const all = [claude, codex, cursor];
const names = (choices: ModelChoice[]) => choices.map(({ agent, model, effort }) => [agent, model.id, ...(effort != null ? [effort] : [])].join(" "));
const used = (patch: Partial<UsedModel>): UsedModel => ({ provider: "claude", connectionId: "local", model: "claude-opus-5-6", updatedAt: 1, ...patch });

describe("recent models", () => {
  it("lists each model once, latest first, at the level it last ran", () => {
    expect(names(recentModels([
      used({ updatedAt: 1, effort: "low" }),
      used({ updatedAt: 5, effort: "high" }),
      used({ updatedAt: 3, provider: "codex", model: "gpt-6.3-astra" }),
      used({ updatedAt: 2, provider: "cursor", model: "Grok 4.7 256K High" }),
    ], "local", all, 5))).toEqual(["claude claude-opus-5-6 high", "codex gpt-6.3-astra", "cursor grok-high"]);
  });

  it("leaves out agents' own threads, other machines, and models that are gone or hidden", () => {
    expect(recentModels([
      used({ startedBy: "chat" }), used({ spawnedFrom: "chat" }), used({ connectionId: "server" }),
      used({ model: "claude-opus-3" }), used({ provider: "codex", model: "gpt-6.2-sol" }), used({ provider: "pi", model: "x" }),
    ], "local", all, 5)).toEqual([]);
  });

  it("drops a level the model no longer offers and stops at the limit", () => {
    const found = recentModels([used({ updatedAt: 9, effort: "ultra" }), used({ updatedAt: 8, model: "claude-opus-5-5" })], "local", all, 1);
    expect(found).toEqual([{ agent: "claude", model: claude.list.primary[0], effort: null }]);
  });
});

describe("what the picker opens with", () => {
  const usual = (pinned: Parameters<typeof usualModels>[1], chats: UsedModel[], current?: Parameters<typeof usualModels>[3]) => {
    const { pins, others } = usualModels(all, pinned, recentModels(chats, "local", all, 30), current);
    return [names(pins), names(others)];
  };

  it("has one model of every agent before any is used", () => {
    expect(usual([], [])).toEqual([[], ["claude claude-opus-5-6", "codex gpt-6.3-astra", "cursor grok-high"]]);
  });

  it("puts the pins first, then those used lately where their agents always are", () => {
    expect(usual(
      [{ provider: "cursor", model: "grok-low" }, { provider: "codex", model: "gone" }],
      [used({ updatedAt: 1, model: "claude-haiku-5-5" }), used({ updatedAt: 9, provider: "codex", model: "gpt-6.3-astra" }), used({ updatedAt: 2 })],
    )).toEqual([["cursor grok-low"], ["claude claude-opus-5-6", "claude claude-haiku-5-5", "codex gpt-6.3-astra"]]);
  });

  it("shows an older version only while it is in use", () => {
    const chats = [used({ model: "claude-opus-5-5" })];
    expect(usual([], chats)[1]![0]).toBe("claude claude-opus-5-6");
    expect(usual([], chats, { agent: "claude", id: "claude-opus-5-5" })[1]!.slice(0, 2)).toEqual(["claude claude-opus-5-6", "claude claude-opus-5-5"]);
  });
});

describe("searching every agent", () => {
  it("finds a family across agents, the newest first", () => {
    expect(names(searchModels(all, "astra"))).toEqual(["codex gpt-6.3-astra", "codex gpt-6.2-astra"]);
    expect(names(searchModels(all, "opus"))).toEqual(["claude claude-opus-5-6", "claude claude-opus-5-5"]);
  });

  it("takes a level after the name, but not from a name that has it", () => {
    expect(names(searchModels(all, "astra high"))).toEqual(["codex gpt-6.3-astra high", "codex gpt-6.2-astra high"]);
    expect(names(searchModels(all, "opus extra high"))[0]).toBe("claude claude-opus-5-6 xhigh");
    expect(names(searchModels(all, "grok high"))).toEqual(["cursor grok-high"]);
    // Haiku here lists no levels, and its description isn't an answer to one.
    expect(searchModels(all, "haiku high")).toEqual([]);
  });

  it("finds by agent and by version, puts recent ones first, and nothing for nonsense", () => {
    expect(names(searchModels(all, "gpt 6.2"))).toEqual(["codex gpt-6.2-astra"]);
    expect(names(searchModels(all, "claude")).length).toBe(3);
    expect(names(searchModels(all, "grok", [{ agent: "cursor", model: cursor.list.primary[1]! }]))[0]).toBe("cursor grok-low");
    expect(searchModels(all, "zzz")).toEqual([]);
    expect(searchModels(all, "  ")).toEqual([]);
  });
});

it("says what a model is", () => {
  expect(modelFacts({ agent: "claude", model: model("a", "A", { description: "Most capable", contextWindow: 1_000_000 }) })).toBe("Most capable. 1M context.");
  expect(modelFacts({ agent: "codex", model: model("a", "A", { description: "Fast.", contextWindow: 272_000 }) })).toBe("Fast. 272K context.");
  expect(modelFacts({ agent: "antigravity", model: model("gemini-4-neon", "Gemini 4 Neon") })).toBe("Antigravity runs it as gemini-4-neon.");
});

describe("plan limits", () => {
  const window = (label: string, usedPercent: number): UsageWindow => ({ id: label, label, usedPercent });
  const windows = [window("5-hour limit", 10), window("Weekly limit", 40), window("Weekly limit (Fable)", 95), window("Weekly limit (included)", 20)];

  it("keeps one model's limit off the agent's heading and on its row", () => {
    expect(agentLimit(windows)?.label).toBe("Weekly limit");
    expect(modelLimit(windows, "Fable 5.2")?.usedPercent).toBe(95);
    expect(modelLimit(windows, "Opus 5.6")).toBeUndefined();
    expect(agentLimit(undefined)).toBeUndefined();
  });

  it("reads the enabled account with the most room, and nothing from a plan that failed", () => {
    const ok = (percent: number) => ({ state: "ok" as const, windows: [window("Weekly limit", percent)], spend: [] });
    const account = (id: string, enabled: boolean, percent: number) => ({ account: { id, provider: "codex" as const, name: id, enabled }, plan: ok(percent) });
    const usage = [
      { provider: "codex", installed: true, plan: ok(99), accounts: [account("default", true, 99), account("b", true, 30), account("c", false, 1)], fetchedAt: 0 },
      { provider: "claude", installed: true, plan: { state: "signed-out", windows: [], spend: [] }, fetchedAt: 0 },
    ] as unknown as ProviderUsage[];
    expect(planWindows(usage)).toEqual({ codex: [window("Weekly limit", 30)] });
  });
});
