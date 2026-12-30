import type { ModelInfo } from "@klein-kit/core";
import { describe, expect, it } from "vitest";
import { conversationBlock } from "../src/main/handoff.js";
import { mentionContext } from "../src/main/thread-context.js";
import { buildComposerPayload, itemsInText, referenceItem, withContextItem, type ComposerContextItem } from "../src/renderer/composer-context.js";
import { machineOptions, matchMachines, matchModels, modelMentions } from "../src/renderer/mention-catalog.js";
import { threadLabel } from "../src/renderer/thread-mentions.js";
import { findMentions, mentionsIn } from "../src/shared/mentions.js";
import { findNamedModel, namedAgent, shortModelName } from "../src/shared/model-names.js";
import { isReference, withQuotes, type InlineReference, type Mention } from "../src/shared/references.js";
import type { MachineView } from "../src/shared/machines.js";
import { INSTRUCTIONS_HEADLINE, THREADS_INSTRUCTIONS } from "../src/threads-mcp/tools.js";

const model = (id: string, displayName: string, extra: Partial<ModelInfo> = {}) => ({ id, displayName, ...extra }) as ModelInfo;
const CLAUDE = [
  model("default", "Default (recommended)", { isDefault: true, resolvedId: "claude-opus-5-6" }),
  model("opus", "Opus 5.6", { resolvedId: "claude-opus-5-6" }),
  model("fable", "Fable 5.2", { resolvedId: "claude-fable-5-2" }),
  model("claude-opus-5-5", "Opus 5.5"),
];
const CODEX = [
  model("gpt-6.3-astra", "GPT-6.3-Astra", { isDefault: true }),
  model("gpt-6.2-astra", "GPT-6.2-Astra"),
  model("gpt-6.2-sol", "GPT-6.2-Sol"),
  model("gpt-reserve", "GPT-Reserve", { hidden: true }),
];
const GEMINI = [
  model("gemini-4-neon", "Gemini Neon", { isDefault: true }),
  model("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
  model("claude-opus-5-5", "Claude Opus 5.5"),
];
const AGENTS = { antigravity: GEMINI, codex: CODEX, claude: CLAUDE };

const astra: Mention = { mention: "model", label: "Astra", agent: "codex", model: "gpt-6.3-astra", name: "GPT-6.3 Astra" };
const mac: Mention = { mention: "machine", label: "Mac mini", machine: "m-1" };

describe("model names", () => {
  it("shortens a name to its family only when that is one plain word", () => {
    expect(["GPT-6.3-Astra", "Opus 5.6", "Claude Opus 5.5", "Gemini Neon", "GPT-6", "Orchestrator (Neon)"].map(shortModelName))
      .toEqual(["Astra", "Opus", "Opus", "Neon", undefined, undefined]);
  });

  it("finds the model people mean, the newest of a family", () => {
    expect(findNamedModel(CODEX, "astra")?.id).toBe("gpt-6.3-astra");
    expect(findNamedModel(CODEX, "GPT 6.2 Astra")?.id).toBe("gpt-6.2-astra");
    expect(findNamedModel(CLAUDE, "Opus 5.5")?.id).toBe("claude-opus-5-5");
    expect(findNamedModel(CLAUDE, "claude-fable-5-2")?.id).toBe("fable");
    expect(findNamedModel(GEMINI, "neon")?.id).toBe("gemini-4-neon");
    expect(findNamedModel(CODEX, "fable")).toBeUndefined();
    expect(findNamedModel(CODEX, "reserve")).toBeUndefined();
    expect(["Claude Code", "gpt", "Gemini", "fable"].map(namedAgent)).toEqual(["claude", "codex", "antigravity", undefined]);
  });
});

describe("what @ offers", () => {
  const mentions = modelMentions(AGENTS);
  const labels = mentions.map((mention) => mention.label);

  it("names the newest of a family by the family, and never one label for two things", () => {
    expect(mentions.find((mention) => mention.label === "Astra")).toMatchObject({ agent: "codex", model: "gpt-6.3-astra" });
    expect(mentions.find((mention) => mention.label === "Opus")).toMatchObject({ agent: "claude", model: "opus" });
    expect(labels).toEqual(expect.arrayContaining(["GPT-6.2 Astra", "Opus 5.5", "Neon", "Claude", "Codex", "Antigravity"]));
    expect(new Set(labels.map((label) => label.toLowerCase())).size).toBe(labels.length);
    expect(modelMentions(AGENTS, { codex: ["gpt-6.3-astra"] }).find((mention) => mention.label === "Astra")).toMatchObject({ model: "gpt-6.2-astra" });
  });

  it("shows each agent's first models for a bare @, then filters by any name it goes by", () => {
    expect(new Set(matchModels(mentions, "").map((mention) => mention.agent))).toEqual(new Set(["claude", "codex", "antigravity"]));
    expect(matchModels(mentions, "as")[0]?.label).toBe("Astra");
    expect(matchModels(mentions, "gemini").map((mention) => mention.label)).toContain("Neon");
    expect(matchModels(mentions, "claude")[0]).toEqual({ mention: "model", label: "Claude", agent: "claude", name: "Claude Code" });
    expect(matchModels(mentions, "src/as")).toEqual([]);
  });

  it("offers paired computers, saying how each is doing", () => {
    const machine = (id: string, label: string, status: string, kind = "remote") =>
      ({ connection: { id, label, status, kind } }) as unknown as MachineView;
    const attic = { ...machine("m-2", "Attic", "connected"), health: { pressure: "available", reasons: [], agents: 0, compute: false } } as unknown as MachineView;
    const options = machineOptions(
      [machine("local", "desk", "connected", "local"), machine("m-1", "Mac mini", "connected"), attic, machine("m-3", "Old", "disconnected")],
    );
    expect(options.map((option) => [option.mention.label, option.hint])).toEqual([["Mac mini", "Checking…"], ["Attic", "Ready, allows chats only"], ["Old", "Offline"]]);
    expect(matchMachines(options, "min").map((option) => option.mention.machine)).toEqual(["m-1"]);
  });

  it("cuts a long chat title at a word and numbers a second one", () => {
    expect(threadLabel("Fix the login page")).toBe("Fix the login page");
    expect(threadLabel("Rework the composer so that mentions sit inline")).toBe("Rework the composer so that…");
    expect(threadLabel("Plan", ["plan"])).toBe("Plan (2)");
  });
});

describe("mentions in the text", () => {
  const known: InlineReference[] = [astra, mac, { ...astra, label: "Opus" }, { ...astra, label: "Opus 5.5" }, { mention: "file", label: "src/a", path: "src/a" }];
  const found = (text: string) => findMentions(text, known).map((range) => text.slice(range.start, range.end));

  it("finds whole labels, spaces and all, longest first", () => {
    expect(found("Have @Astra review it and build it on @Mac mini.")).toEqual(["@Astra", "@Mac mini"]);
    expect(found("@opus 5.5, then (@Opus) and @Astra's take")).toEqual(["@opus 5.5", "@Opus", "@Astra's".slice(0, 6)]);
  });

  it("leaves words, addresses and longer paths alone", () => {
    expect(found("@Astral me@Astra @Astra-x @src/a.ts @src/ab @Mac")).toEqual([]);
    expect(found("@src/a")).toEqual(["@src/a"]);
  });

  it("counts a picked mention only while its label is in the text", () => {
    const items = [astra, mac].reduce<ComposerContextItem[]>((all, mention) => withContextItem(all, referenceItem(mention)), []);
    expect(itemsInText(items, "ask @Astra")).toHaveLength(1);
    expect(itemsInText(items, "ask")).toHaveLength(0);
    const newer = withContextItem(items, referenceItem({ ...astra, model: "gpt-7-astra" }));
    expect(newer).toHaveLength(2);
    expect(newer.at(-1)).toMatchObject({ reference: { model: "gpt-7-astra" } });
  });

  it("sends the text as typed, with what its mentions stand for", () => {
    const thread = { thread: "t-1", title: "Old plan", label: "Old plan" };
    const items = [astra, thread].reduce<ComposerContextItem[]>((all, reference) => withContextItem(all, referenceItem(reference)), []);
    const text = "Have @Astra read @Old plan";
    expect(buildComposerPayload(items, text, text, [mac])).toEqual({ text, attachments: [], references: [astra, thread, mac] });
    expect(withQuotes(text, [astra, thread, "quoted"])).toBe(`> quoted\n\n${text}`);
    expect(mentionsIn(text, [astra, thread, mac])).toEqual([astra, thread]);
  });

  it("takes only well-formed mentions off the wire", () => {
    expect([astra, mac, { mention: "file", label: "a", path: "a" }].every(isReference)).toBe(true);
    for (const bad of [{ ...astra, agent: "hal" }, { ...astra, label: "a\nb" }, { ...mac, machine: "" }, { mention: "x", label: "a" }, { thread: "t", title: "t", label: 3 }]) {
      expect(isReference(bad)).toBe(false);
    }
  });
});

describe("what the agent is told", () => {
  it("names the tool and the exact arguments for each mention", () => {
    const told = mentionContext([astra, mac, { mention: "file", label: "a", path: "a" }], true);
    expect(told).toContain('start_thread {"agent":"codex","model":"gpt-6.3-astra"}');
    expect(told).toContain('{"machine":"m-1"}');
    expect(told.match(/^- /gm)).toHaveLength(2);
    expect(mentionContext([{ mention: "file", label: "a", path: "a" }, "quote"], true)).toBe("");
    expect(mentionContext([astra], false)).toContain("can't start Klein threads");
  });

  it("doesn't carry over into a fork", () => {
    const block = conversationBlock([{ role: "user", text: "ask @Astra", sent: `${mentionContext([astra], true)}\n\nask @Astra` }]);
    expect(block).toBe("<conversation>\nUser: ask @Astra\n</conversation>");
  });

  // Codex shows its model about this much of a server's instructions, and none of its tools.
  it("says in the first line how to reach another AI", () => {
    const [headline] = THREADS_INSTRUCTIONS.split("\n");
    expect(headline!.length).toBeLessThanOrEqual(INSTRUCTIONS_HEADLINE);
    expect(headline).toMatch(/Claude, GPT, Gemini.*start_thread/);
  });
});
