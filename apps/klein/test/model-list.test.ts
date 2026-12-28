import { describe, expect, it } from "vitest";
import type { ModelInfo } from "@klein-kit/core";
import {
  DEFAULT_EFFORTS,
  draftAgent,
  effortLevels,
  fastModeEnabled,
  findModel,
  fitEffort,
  fitModelSettings,
  mixesProviders,
  modelName,
  omitModels,
  organizeModels,
  reportedEfforts,
  resolveDraftModel,
} from "../src/renderer/model-list.js";

const claude: ModelInfo[] = [
  { id: "default", displayName: "Default (recommended)", resolvedId: "claude-opus-5-5", isDefault: true },
  { id: "opus", displayName: "Opus 5.5", resolvedId: "claude-opus-5-5" },
  { id: "fable", displayName: "Fable 5.1", resolvedId: "claude-fable-5-1" },
  { id: "sonnet", displayName: "Sonnet 5.5", resolvedId: "claude-sonnet-5-5" },
  { id: "haiku", displayName: "Haiku 4.5", resolvedId: "claude-haiku-4-5-20251001" },
  { id: "claude-sonnet-5", displayName: "Sonnet 5", resolvedId: "claude-sonnet-5" },
  { id: "claude-opus-4-8", displayName: "Opus 4.8", resolvedId: "claude-opus-4-8" },
];

const names = (models: ModelInfo[]) => models.map((model) => model.displayName);

describe("draftAgent", () => {
  const preferred = { provider: "codex", model: "gpt-6" } as const;
  const statuses = [{ provider: "claude", installed: true }, { provider: "codex", installed: true }] as const;
  const chats = [{ connectionId: "local", provider: "claude" }] as const;
  it("uses a configured provider before recent history but keeps an explicit pick", () => {
    expect(draftAgent(undefined, preferred, statuses, chats, "local")).toBe("codex");
    expect(draftAgent("claude", preferred, statuses, chats, "local")).toBe("claude");
    expect(draftAgent(undefined, null, statuses, chats, "local")).toBe("claude");
  });
  it("falls back on connections where the default is unavailable", () => {
    expect(draftAgent(undefined, preferred, [statuses[0]], chats, "remote")).toBe("claude");
    expect(draftAgent(undefined, preferred, [statuses[0], { ...statuses[1], authenticated: false }], chats, "local")).toBe("claude");
  });
});

describe("resolveDraftModel", () => {
  it("uses the preference before and after discovery until the user picks a model", () => {
    expect(resolveDraftModel(null, "sonnet", undefined)).toBe("sonnet");
    expect(resolveDraftModel(null, "sonnet", claude)).toBe("sonnet");
    expect(resolveDraftModel("custom", "sonnet", claude)).toBe("custom");
    expect(resolveDraftModel("opus", "sonnet", claude)).toBe("opus");
  });

  it("leaves the model up to the agent when unset or unavailable on this connection", () => {
    expect(resolveDraftModel(null, undefined, claude)).toBeNull();
    expect(resolveDraftModel(null, "retired", claude)).toBeNull();
    expect(resolveDraftModel(null, "sonnet", [])).toBeNull();
    expect(resolveDraftModel(null, "sonnet", [{ id: "sonnet", displayName: "Sonnet", hidden: true }])).toBeNull();
  });
});

describe("organizeModels", () => {
  it("folds a default alias into the model it resolves to", () => {
    const list = organizeModels(claude);
    expect(list.fallback?.id).toBe("opus");
    expect(names(list.primary)).not.toContain("Default (recommended)");
    expect(names(list.more)).not.toContain("Default (recommended)");
  });

  it("keeps the newest of each family up front, default first", () => {
    const list = organizeModels(claude);
    expect(names(list.primary)).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 4.5"]);
    expect(names(list.more)).toEqual(["Sonnet 5", "Opus 4.8"]);
  });

  it("keeps unversioned and distinct names up front", () => {
    const list = organizeModels([
      { id: "a", displayName: "Claude Opus (max)", isDefault: true },
      { id: "b", displayName: "Ling 3.0 Flash Fin Free" },
      { id: "c", displayName: "Ling 3.1 Flash Free" },
    ]);
    expect(list.fallback?.id).toBe("a");
    expect(list.more).toEqual([]);
    expect(list.primary).toHaveLength(3);
  });

  it("keeps a default with no alias target as itself", () => {
    const list = organizeModels([
      { id: "x", displayName: "Big Pickle", isDefault: true },
      { id: "y", displayName: "Space Bunny" },
    ]);
    expect(list.fallback?.id).toBe("x");
    expect(names(list.primary)).toEqual(["Big Pickle", "Space Bunny"]);
  });

  it("leaves out models the user hid and keeps the agent's default", () => {
    const full = organizeModels(claude);
    const list = omitModels(full, ["haiku", "claude-sonnet-5"]);
    expect(names(list.primary)).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5.5"]);
    expect(names(list.more)).toEqual(["Opus 4.8"]);
    expect(list.fallback?.id).toBe("opus");
    const hiddenDefault = omitModels(full, ["opus"]);
    expect(names(hiddenDefault.primary)).not.toContain("Opus 5.5");
    expect(hiddenDefault.fallback?.id).toBe("opus");
    expect(omitModels(full, [])).toBe(full);
    expect(omitModels(full, ["not-listed"])).toBe(full);
  });

  it("caps the front list and moves the rest behind More", () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ id: `m${index}`, displayName: `Model ${String.fromCharCode(65 + index)}` }));
    const list = organizeModels(many);
    expect(list.primary).toHaveLength(8);
    expect(list.more).toHaveLength(3);
  });
});

describe("findModel", () => {
  it("prefers an exact id, then a resolved id", () => {
    const list = organizeModels(claude);
    expect(findModel(list, "sonnet")?.displayName).toBe("Sonnet 5.5");
    expect(findModel(list, "claude-opus-5-5")?.displayName).toBe("Opus 5.5");
    expect(findModel(list, null)).toBeUndefined();
  });
});

describe("upstream providers", () => {
  const opencode: ModelInfo[] = [
    { id: "anthropic/claude-sonnet-4-5", displayName: "Claude Sonnet 4.5", provider: "anthropic", isDefault: true },
    { id: "anthropic/claude-sonnet-4", displayName: "Claude Sonnet 4", provider: "anthropic" },
    { id: "openrouter/anthropic/claude-sonnet-4.5", displayName: "Claude Sonnet 4.5", provider: "openrouter", isDefault: true },
  ];

  it("keeps each provider's newest of a family up front", () => {
    const list = organizeModels(opencode);
    expect(list.primary.map((model) => model.id)).toEqual([
      "anthropic/claude-sonnet-4-5",
      "openrouter/anthropic/claude-sonnet-4.5",
    ]);
    expect(list.more.map((model) => model.id)).toEqual(["anthropic/claude-sonnet-4"]);
    expect(mixesProviders(list)).toBe(true);
    expect(mixesProviders(organizeModels(claude))).toBe(false);
  });

  it("names no default when every provider flags its own", () => {
    expect(organizeModels(opencode).fallback).toBeUndefined();
  });
});

describe("modelName", () => {
  it("writes a name that only respells the id the way an id is written", () => {
    expect(modelName({ id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol" })).toBe("GPT-6.1 Sol");
    expect(modelName({ id: "gpt-6.1-sol", displayName: "gpt-6.1-sol" })).toBe("GPT-6.1 Sol");
  });

  it("keeps a name that says more than the id", () => {
    expect(modelName({ id: "opus", displayName: "Opus 5.5" })).toBe("Opus 5.5");
    expect(modelName({ id: "codex-auto-review", displayName: "Codex Auto Review" })).toBe("Codex Auto Review");
  });
});

describe("Codex speed", () => {
  const models: ModelInfo[] = [
    { id: "quick", displayName: "Quick", isDefault: true, supportsFastMode: true, defaultFastMode: true },
    { id: "standard", displayName: "Standard", supportsFastMode: false },
  ];

  it("shows the configured default without turning it into a saved override", () => {
    expect(fastModeEnabled(undefined, models[0])).toBe(true);
    expect(fastModeEnabled(false, models[0])).toBe(false);
    expect(fitModelSettings({ effort: null }, models, null)).not.toHaveProperty("fastMode");
  });

  it("keeps the choice during discovery and clears Fast on a standard-only model", () => {
    const picked = { effort: "high" as const, fastMode: true };
    expect(fitModelSettings(picked, null, null)).toEqual(picked);
    expect(fitModelSettings(picked, models, null)).toEqual(picked);
    expect(fitModelSettings(picked, models, "standard")).toEqual({ effort: "high", fastMode: false });
  });
});

describe("reasoning effort", () => {
  const models: ModelInfo[] = [
    { id: "opus", displayName: "Opus 5.5", isDefault: true, reasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "sonnet", displayName: "Sonnet 5.5", reasoningEfforts: ["low", "medium", "high"] },
    { id: "haiku", displayName: "Haiku 4.5" },
  ];

  it("offers a model's own levels, none when only others list them, the common three when nobody does", () => {
    const list = organizeModels(models);
    expect(effortLevels(list, findModel(list, "sonnet"))).toEqual(["low", "medium", "high"]);
    expect(effortLevels(list, findModel(list, "haiku"))).toEqual([]);
    expect(effortLevels(list, undefined)).toBe(DEFAULT_EFFORTS);
    const silent = organizeModels([{ id: "a", displayName: "A" }]);
    expect(effortLevels(silent, silent.primary[0])).toBe(DEFAULT_EFFORTS);
  });

  it("keeps a level the next model has and drops one it lacks", () => {
    expect(fitEffort("max", models, "opus")).toBe("max");
    expect(fitEffort("max", models, "sonnet")).toBeNull();
    expect(fitEffort("high", models, "sonnet")).toBe("high");
    expect(fitEffort("high", models, "haiku")).toBeNull();
    // The default model stands in when none is picked.
    expect(fitEffort("max", models, null)).toBe("max");
  });

  it("leaves the level alone when nothing says otherwise", () => {
    expect(fitEffort("max", null, "sonnet")).toBe("max");
    expect(fitEffort("max", models, "some-unlisted-id")).toBe("max");
    expect(fitEffort("xhigh", [{ id: "a", displayName: "A" }], "a")).toBe("xhigh");
    expect(fitEffort(null, models, "sonnet")).toBeNull();
  });

  it("collects every reported level in order for the default setting", () => {
    const order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
    expect(reportedEfforts([models, null], order)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(reportedEfforts([null, []], order)).toBe(DEFAULT_EFFORTS);
  });
});
