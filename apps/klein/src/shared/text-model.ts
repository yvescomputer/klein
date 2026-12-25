import type { ProviderId } from "@klein-kit/core";

/** The agent a fresh install asks for titles and summaries. */
export const DEFAULT_TEXT_PROVIDER: ProviderId = "codex";

/** The text model a fresh install uses for titles and summaries: small and quick. */
export const DEFAULT_TEXT_MODEL = "gpt-6-luna";

/**
 * The model the text model starts on when the user picks an agent: each
 * agent's small, quick one where it has a stable name for it. `""` runs
 * whichever model the agent itself defaults to.
 */
export const TEXT_MODEL_DEFAULTS: Record<ProviderId, string> = {
  codex: DEFAULT_TEXT_MODEL,
  claude: "haiku",
  opencode: "",
  cursor: "",
  pi: "",
  antigravity: "",
};

/** Where what takes more judgment goes instead, and happens rarely: what a request allows. */
const STRONGER_MODELS: Partial<Record<ProviderId, string>> = { codex: "gpt-6.2-sol", claude: "sonnet" };

/**
 * The model that decides whether what the user asked for allows a step (Auto
 * mode). Never the small one: in tests GPT-6 Luna now and then let through a
 * delete nobody asked for. With no stable name for a stronger one, the
 * agent's own default does it.
 */
export function permissionModel<T extends { provider: ProviderId; model: string }>(text: T): T {
  return { ...text, model: STRONGER_MODELS[text.provider] ?? "" };
}

/** Longer than any model id an agent lists. */
const MAX_TEXT_MODEL_LENGTH = 200;

/**
 * The text model's agent and model from saved or incoming settings. An
 * unknown agent falls back to Codex; a missing model to the agent's default
 * pick, and settings from before the agent was a choice stay on Codex.
 */
export function textModelSettings(provider: unknown, model: unknown): { textProvider: ProviderId; textModel: string } {
  const textProvider = typeof provider === "string" && Object.hasOwn(TEXT_MODEL_DEFAULTS, provider)
    ? (provider as ProviderId)
    : DEFAULT_TEXT_PROVIDER;
  const textModel = typeof model === "string" && model.length <= MAX_TEXT_MODEL_LENGTH ? model.trim() : TEXT_MODEL_DEFAULTS[textProvider];
  // Codex has no "agent's default" text model setting; an empty one there is the old default.
  return { textProvider, textModel: textModel === "" && textProvider === "codex" ? DEFAULT_TEXT_MODEL : textModel };
}

/**
 * A model id as people say it: `gpt-6-luna` → "GPT-6 Luna", `gpt-6.1-sol` →
 * "GPT-6.1 Sol", `claude-haiku-4-5` → "Claude Haiku 4.5". A vendor prefix
 * (`anthropic/claude-haiku-4-5`) is left out.
 */
export function textModelLabel(id: string): string {
  const name = id.slice(id.lastIndexOf("/") + 1);
  const parts = name.split("-").filter(Boolean);
  if (parts.length === 0) return id;
  const [head, ...rest] = parts;
  const lead = head!.toLowerCase() === "gpt" && rest.length > 0 ? `GPT-${rest.shift()!}` : capitalize(head!);
  // A version written with dashes (`4-5`) reads as one (`4.5`).
  const words: string[] = [];
  for (const part of rest) {
    const last = words[words.length - 1];
    if (/^\d{1,2}$/.test(part) && last !== undefined && /^\d{1,2}(\.\d{1,2})*$/.test(last)) words[words.length - 1] = `${last}.${part}`;
    else words.push(capitalize(part));
  }
  return [lead, ...words].join(" ");
}

function capitalize(word: string): string {
  return /^[a-z]/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}
