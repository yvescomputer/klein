import type { ModelInfo, ProviderId, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import type { ChatSummary, Settings } from "../shared/ipc.js";
import { formatModelName } from "./state.js";

/** The model menu's shape: current models first, then older versions. */
export interface ModelList {
  /** The newest model of each family, the agent's default first. */
  primary: ModelInfo[];
  /** Older versions of a primary model's family. */
  more: ModelInfo[];
  /** What the agent runs when no model is picked. */
  fallback: ModelInfo | undefined;
}

/** Short lists are easier to scan whole than to split. */
const PRIMARY_LIMIT = 8;

/** "Opus 4.8" → family "opus", version [4, 8]; names without a number have no version. */
function parseName(name: string): { family: string; version: number[] | undefined } {
  const match = /(\d+(?:\.\d+)*)/.exec(name);
  if (!match) return { family: name.trim().toLowerCase(), version: undefined };
  const family = (name.slice(0, match.index) + name.slice(match.index + match[0].length))
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return { family, version: match[0].split(".").map(Number) };
}

function compareVersions(a: number[], b: number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Agents report flat lists: Claude Code sends a "Default (recommended)" alias
 * next to the model it points at, plus every past version of each family.
 * The alias folds into its target, and only the newest of a family stays up front.
 */
export function organizeModels(models: readonly ModelInfo[] | null): ModelList {
  const visible = (models ?? []).filter((model) => model.hidden !== true);
  // OpenCode flags a default per upstream provider; with several, none of them is *the* default.
  const defaults = visible.filter((model) => model.isDefault === true);
  const flagged = defaults.length === 1 ? defaults[0] : undefined;
  // An alias for another listed model is redundant once that model carries the default.
  const target =
    flagged?.resolvedId !== undefined
      ? visible.find((model) => model !== flagged && model.resolvedId === flagged.resolvedId)
      : undefined;
  const listed = target !== undefined ? visible.filter((model) => model !== flagged) : visible;
  const fallback = target ?? flagged;

  // A family is per upstream provider: OpenRouter's Sonnet doesn't make Anthropic's an old version.
  const familyOf = (model: ModelInfo) => {
    const { family, version } = parseName(model.displayName);
    return { family: `${model.provider ?? ""}\u0000${family}`, version };
  };
  const newest = new Map<string, { model: ModelInfo; version: number[] }>();
  for (const model of listed) {
    const { family, version } = familyOf(model);
    if (version === undefined) continue;
    const best = newest.get(family);
    if (best === undefined || compareVersions(version, best.version) > 0) newest.set(family, { model, version });
  }
  const isCurrent = (model: ModelInfo): boolean => {
    const { family, version } = familyOf(model);
    return version === undefined || newest.get(family)?.model === model;
  };

  const current = listed.filter(isCurrent);
  const ordered = fallback !== undefined && current.includes(fallback)
    ? [fallback, ...current.filter((model) => model !== fallback)]
    : current;
  const primary = ordered.slice(0, PRIMARY_LIMIT);
  const more = listed.filter((model) => !primary.includes(model));
  return { primary, more, fallback };
}

/**
 * Takes models the user hid in Settings out of the menu. The agent's own
 * default stays the fallback, so a chat that hasn't picked still names it.
 */
export function omitModels(list: ModelList, hiddenIds: readonly string[]): ModelList {
  if (hiddenIds.length === 0) return list;
  const hidden = new Set(hiddenIds);
  const shown = (model: ModelInfo) => !hidden.has(model.id);
  const primary = list.primary.filter(shown);
  const more = list.more.filter(shown);
  if (primary.length === list.primary.length && more.length === list.more.length) return list;
  return { primary, more, fallback: list.fallback };
}

/** The listed model a chat's model id refers to: an exact id, else whatever resolves to it. */
export function findModel(list: ModelList, id: string | null): ModelInfo | undefined {
  if (id === null) return undefined;
  const all = [...list.primary, ...list.more];
  return all.find((model) => model.id === id) ?? all.find((model) => model.resolvedId === id);
}

/** An explicit choice belongs to the draft. Otherwise only use a default available on this connection. */
export function draftAgent(
  picked: ProviderId | undefined,
  preferred: Settings["defaultModel"],
  statuses: readonly ProviderStatus[] | null | undefined,
  chats: readonly Pick<ChatSummary, "provider" | "connectionId">[],
  connectionId: string,
): ProviderId | undefined {
  if (picked !== undefined || !statuses) return picked;
  const ready = statuses.filter((status) => status.installed && status.authenticated !== false);
  if (preferred && ready.some((status) => status.provider === preferred.provider)) return preferred.provider;
  const last = chats.find((chat) => chat.connectionId === connectionId && ready.some((status) => status.provider === chat.provider));
  return last?.provider ?? ready[0]?.provider ?? statuses.find((status) => status.installed)?.provider;
}

/**
 * A draft keeps only its explicit pick. Follow the preference until then,
 * including before discovery finishes. Another machine may lack this model.
 */
export function resolveDraftModel(
  picked: string | null,
  preferred: string | undefined,
  models: readonly ModelInfo[] | undefined,
): string | null {
  if (picked !== null || preferred === undefined) return picked;
  if (models === undefined) return preferred;
  return models.some((model) => !model.hidden && (model.id === preferred || model.resolvedId === preferred))
    ? preferred
    : null;
}

/** A chat can explicitly turn off an inherited Fast setting. */
export function fastModeEnabled(fastMode: boolean | undefined, model: ModelInfo | undefined): boolean {
  return model?.supportsFastMode !== false && (fastMode ?? model?.defaultFastMode ?? false);
}

/** Models from more than one upstream provider, so rows need to say whose each one is. */
export function mixesProviders(list: ModelList): boolean {
  return new Set([...list.primary, ...list.more].map((model) => model.provider).filter(Boolean)).size > 1;
}

/**
 * What a model is called. A display name that only respells the id
 * (Codex's "GPT-6.1-Sol") is written the way an id is, so a chat shows the
 * same name before and after its model list loads.
 */
export function modelName(option: ModelInfo): string {
  const squash = (text: string) => text.toLowerCase().replace(/[\s_.-]+/g, "");
  const bare = option.id.slice(option.id.lastIndexOf("/") + 1);
  return option.displayName === option.id || squash(option.displayName) === squash(bare)
    ? formatModelName(option.id)
    : option.displayName;
}

// ---- reasoning effort ------------------------------------------------------------------------

/** Offered when an agent takes an effort but doesn't list levels per model. */
export const DEFAULT_EFFORTS: ReasoningEffort[] = ["low", "medium", "high"];

/**
 * The levels a model offers: its own when it lists them. A model listed
 * without any, next to ones that have them, has no effort control; when no
 * model says (or the model isn't known), the common three.
 */
export function effortLevels(list: ModelList, model: ModelInfo | undefined): readonly ReasoningEffort[] {
  const own = model?.reasoningEfforts;
  if (own !== undefined && own.length > 0) return own as ReasoningEffort[];
  if (model !== undefined && [...list.primary, ...list.more].some((other) => (other.reasoningEfforts?.length ?? 0) > 0)) {
    return [];
  }
  return DEFAULT_EFFORTS;
}

/**
 * An effort carried over to another model: kept when that model offers it
 * (or doesn't say), else back to Auto rather than a level it lacks.
 */
export function fitEffort(
  effort: ReasoningEffort | null,
  models: readonly ModelInfo[] | null,
  id: string | null,
): ReasoningEffort | null {
  if (effort === null || models === null) return effort;
  const list = organizeModels(models);
  const model = findModel(list, id) ?? (id === null ? list.fallback : undefined);
  if (model === undefined) return effort;
  const levels = effortLevels(list, model);
  // Agents that list no levels at all take whatever they're given, as before.
  return levels === DEFAULT_EFFORTS || levels.includes(effort) ? effort : null;
}

/** Keep an unset speed inherited. Clear explicit Fast when changing to a model that lacks it. */
export function fitModelSettings(
  selection: { effort: ReasoningEffort | null; fastMode?: boolean | undefined },
  models: readonly ModelInfo[] | null,
  id: string | null,
): { effort: ReasoningEffort | null; fastMode?: boolean } {
  const effort = fitEffort(selection.effort, models, id);
  if (selection.fastMode === undefined) return { effort };
  const list = organizeModels(models);
  const model = id === null ? list.fallback : findModel(list, id);
  return { effort, fastMode: fastModeEnabled(selection.fastMode, model) };
}

/**
 * The levels a default effort can be: every one the agents' models report,
 * lowest first by `order`, or the common three before any has reported.
 */
export function reportedEfforts(
  lists: Iterable<readonly ModelInfo[] | null | undefined>,
  order: readonly ReasoningEffort[],
): ReasoningEffort[] {
  const seen = new Set<string>();
  for (const models of lists) {
    for (const model of models ?? []) for (const level of model.reasoningEfforts ?? []) seen.add(level);
  }
  if (seen.size === 0) return DEFAULT_EFFORTS;
  // Levels outside the known order (an agent's own names) go last.
  const rank = (level: string) => (order.includes(level as ReasoningEffort) ? order.indexOf(level as ReasoningEffort) : order.length);
  return [...seen].sort((a, b) => rank(a) - rank(b)) as ReasoningEffort[];
}
