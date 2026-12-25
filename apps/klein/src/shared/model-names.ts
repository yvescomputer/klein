// What people call agents and models: "Claude", "Astra", "opus 5.5". Shared by
// the composer's `@` menu, which offers these names, and the thread tools,
// which take them where an agent repeats what the user said.
import type { ModelInfo, ProviderId } from "@klein-kit/core";

/** Agents that take Klein's thread tools, so they can hand work on. Cursor's print mode takes no MCP servers. */
export function canDelegate(provider: ProviderId | undefined): boolean {
  return provider !== undefined && provider !== "cursor";
}

/** An agent as the user says it, where that isn't its product name. */
export const AGENT_NAMES: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
};

const AGENT_ALIASES: Record<string, ProviderId> = {
  claude: "claude", claudecode: "claude", anthropic: "claude",
  codex: "codex", gpt: "codex", chatgpt: "codex", openai: "codex",
  antigravity: "antigravity", agy: "antigravity", gemini: "antigravity", google: "antigravity",
  cursor: "cursor", cursoragent: "cursor",
  opencode: "opencode",
  pi: "pi",
};

/** The agent a name stands for, by its id, its product or its vendor. */
export function namedAgent(name: string): ProviderId | undefined {
  const key = name.toLowerCase().replace(/[^a-z]+/g, "");
  return Object.hasOwn(AGENT_ALIASES, key) ? AGENT_ALIASES[key] : undefined;
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean);
}

/** The version in a model's name: "GPT-6.3-Astra" is [6, 3]. */
export function modelVersion(name: string): number[] {
  return (/\d+(?:\.\d+)*/.exec(name)?.[0] ?? "").split(".").filter(Boolean).map(Number);
}

/** Newer first. */
export function byVersion(a: string, b: string): number {
  const left = modelVersion(a);
  const right = modelVersion(b);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const difference = (right[at] ?? 0) - (left[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The name a model goes by once its vendor and version are left out: "Astra"
 * for "GPT-6.3-Astra", "Opus" for "Claude Opus 5.5". Undefined when that isn't
 * one plain word, where the whole name says more ("GPT-6", "Orchestrator (Neon)").
 */
export function shortModelName(name: string): string | undefined {
  const rest = name
    .replace(/^(?:claude|chatgpt|gpt|gemini|openai|anthropic|google)(?=[\s\d_-])/i, "")
    .replace(/\d+(?:\.\d+)*/g, " ")
    .replace(/[\s_-]+/g, " ")
    .trim();
  return /^\p{L}{2,}$/u.test(rest) ? rest[0]!.toUpperCase() + rest.slice(1) : undefined;
}

/**
 * The model `name` means in an agent's list: its id, its full name, or enough
 * of it to tell ("astra", "gpt 6.3 astra", "opus 5.5"). Several versions fit a
 * bare family name; the newest is meant.
 */
export function findNamedModel(models: readonly ModelInfo[], name: string): ModelInfo | undefined {
  const lower = name.trim().toLowerCase();
  const exact = models.find((model) => model.id.toLowerCase() === lower) ?? models.find((model) => model.resolvedId?.toLowerCase() === lower);
  if (exact !== undefined) return exact;
  const wanted = words(name);
  if (wanted.length === 0) return undefined;
  const said = wanted.join(" ");
  const rank = (model: ModelInfo) =>
    words(model.displayName).join(" ") === said ? 0 : shortModelName(model.displayName)?.toLowerCase() === said ? 1 : 2;
  return models
    .filter((model) => model.hidden !== true)
    .filter((model) => {
      const own = new Set([...words(model.displayName), ...words(model.id)]);
      return wanted.every((word) => own.has(word));
    })
    .sort((a, b) => rank(a) - rank(b) || byVersion(a.displayName, b.displayName))[0];
}
