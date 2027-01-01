// What the model picker lists: the models used lately, then every agent's, and
// what a search across all of them finds.
import type { ModelInfo, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { PROVIDER_LABELS, type ChatSummary } from "../shared/ipc.js";
import { namedAgent } from "../shared/model-names.js";
import { EFFORT_LEVELS } from "./composer-extras.js";
import { effortLevels, findModel, modelName, omitModels, organizeModels, type ModelList } from "./model-list.js";

/** One agent as the picker sees it. */
export interface AgentCatalog {
  agent: ProviderId;
  /** Every model it reported, for naming one that Settings hides. */
  offered: ModelList;
  /** The ones to choose from. */
  list: ModelList;
}

export interface ModelChoice {
  agent: ProviderId;
  model: ModelInfo;
  /** Goes along with the model when given; otherwise the level is carried over. */
  effort?: ReasoningEffort | null;
}

export function catalog(agent: ProviderId, models: readonly ModelInfo[], hidden: readonly string[] = []): AgentCatalog {
  const offered = organizeModels(models);
  return { agent, offered, list: omitModels(offered, hidden) };
}

export const modelsOf = ({ list }: AgentCatalog): ModelInfo[] => [...list.primary, ...list.more];

/** A chat keeps the id or the name it ran, depending on the agent. */
function ranModel(entry: AgentCatalog, ran: string): ModelInfo | undefined {
  const model = findModel(entry.offered, ran)
    ?? [...entry.offered.primary, ...entry.offered.more].find((option) => option.displayName === ran || modelName(option) === ran);
  return model !== undefined && modelsOf(entry).includes(model) ? model : undefined;
}

export type UsedModel = Pick<ChatSummary, "provider" | "connectionId" | "model" | "effort" | "updatedAt" | "startedBy" | "spawnedFrom">;

/**
 * The models last chosen here, each with the level it last ran at. Chats an
 * agent started don't count: nobody picked theirs. Models since gone or
 * hidden are left out.
 */
export function recentModels(chats: readonly UsedModel[], connectionId: string, catalogs: readonly AgentCatalog[], limit: number): ModelChoice[] {
  const byAgent = new Map(catalogs.map((entry) => [entry.agent, entry]));
  const seen = new Set<string>();
  const found: ModelChoice[] = [];
  const chosen = chats.filter((chat) =>
    chat.connectionId === connectionId && chat.model !== undefined && chat.startedBy === undefined && chat.spawnedFrom === undefined);
  for (const chat of chosen.sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (found.length === limit) break;
    const key = `${chat.provider}\u0000${chat.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = byAgent.get(chat.provider);
    const model = entry && ranModel(entry, chat.model!);
    if (entry === undefined || model === undefined || seen.has(`${chat.provider}\u0000${model.id}\u0000`)) continue;
    seen.add(`${chat.provider}\u0000${model.id}\u0000`);
    const effort = chat.effort != null && effortLevels(entry.offered, model).includes(chat.effort) ? chat.effort : null;
    found.push({ agent: chat.provider, model, effort });
  }
  return found;
}

/** More than this is a list to read, not one to pick from. */
const USUAL = 5;

/**
 * What the picker opens with: the pinned models, then the ones in use here
 * lately, and one of every agent that has none of those. After the pins they
 * keep the agents' order, not the latest first, so each is where it was. Older
 * versions are only there when pinned or in use now.
 */
export function usualModels(
  catalogs: readonly AgentCatalog[],
  pinned: readonly { provider: ProviderId; model: string }[],
  recent: readonly ModelChoice[],
  current: { agent: ProviderId; id: string } | undefined,
): { pins: ModelChoice[]; others: ModelChoice[] } {
  const pins = pinned.flatMap(({ provider, model: id }): ModelChoice[] => {
    const entry = catalogs.find(({ agent }) => agent === provider);
    const model = entry && modelsOf(entry).find((option) => option.id === id);
    return model === undefined ? [] : [{ agent: provider, model }];
  });
  const has = (list: readonly ModelChoice[], agent: ProviderId, id: string) => list.some((choice) => choice.agent === agent && choice.model.id === id);
  const lately = recent.filter(({ agent, model }) => !has(pins, agent, model.id)
    && catalogs.some((entry) => entry.agent === agent && entry.list.primary.includes(model))).slice(0, USUAL);
  const others = catalogs.flatMap((entry) => {
    const { agent, list, offered } = entry;
    // Trying another one doesn't take it away: only what is pinned or used stands in for it.
    const best = [...pins, ...lately].some((choice) => choice.agent === agent) ? undefined
      : offered.fallback !== undefined && modelsOf(entry).includes(offered.fallback) ? offered.fallback : list.primary[0] ?? list.more[0];
    return modelsOf(entry)
      .filter((model) => model === best || (!has(pins, agent, model.id)
        && (has(lately, agent, model.id) || (current?.agent === agent && current.id === model.id))))
      .map((model): ModelChoice => ({ agent, model }));
  });
  return { pins, others };
}

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

/** The level a word asks for, also while it's being typed: "high", "hi", "xhigh". */
function effortNamed(word: string): ReasoningEffort | undefined {
  return EFFORT_LEVELS.find((level) => level === word) ?? (word.length > 1 ? EFFORT_LEVELS.find((level) => level.startsWith(word)) : undefined);
}

/** How well a model answers one word: its own name, then its id, its agent, and last what is said about it. */
function rankWord(word: string, { agent, model }: ModelChoice): number | undefined {
  const name = wordsOf(modelName(model));
  if (name.includes(word)) return 0;
  if (name.some((part) => part.startsWith(word))) return 1;
  if (wordsOf(model.id).some((part) => part.startsWith(word)) || model.id.toLowerCase().includes(word)) return 2;
  if (namedAgent(word) === agent || wordsOf(PROVIDER_LABELS[agent]).some((part) => part.startsWith(word))) return 3;
  if (model.provider?.toLowerCase().startsWith(word) === true) return 3;
  return word.length > 2 && wordsOf(model.description ?? "").some((part) => part.startsWith(word)) ? 6 : undefined;
}

/**
 * Every agent's models that answer all the words, best first. A word that
 * names a reasoning level and nothing in the model sets the level instead:
 * "astra high". `first` breaks ties, so the models used lately lead.
 */
export function searchModels(catalogs: readonly AgentCatalog[], query: string, first: readonly ModelChoice[] = []): ModelChoice[] {
  const words = wordsOf(query.replace(/extra[\s-]+high/i, "xhigh"));
  if (words.length === 0) return [];
  const lately = (choice: ModelChoice) => {
    const at = first.findIndex((other) => other.agent === choice.agent && other.model.id === choice.model.id);
    return at < 0 ? first.length : at;
  };
  return catalogs
    .flatMap((entry, order) => modelsOf(entry).flatMap((model, at) => {
      const choice: ModelChoice = { agent: entry.agent, model };
      // Only levels it lists itself: an agent that lists none may take none.
      const levels = model.reasoningEfforts ?? [];
      let rank = 0;
      for (const word of words) {
        const own = rankWord(word, choice);
        const level = effortNamed(word);
        // "high" is a level before it's a word in some description, but not before a name that has it.
        if (level !== undefined && (own === undefined || (own > 1 && level === word)) && words.length > 1) {
          if (!levels.includes(level)) return [];
          choice.effort = level;
        } else if (own === undefined) return [];
        else rank += own;
      }
      return [{ choice, rank, old: entry.list.more.includes(model) ? 1 : 0, order, at }];
    }))
    .sort((a, b) => a.rank - b.rank || a.old - b.old || lately(a.choice) - lately(b.choice) || a.order - b.order || a.at - b.at)
    .map(({ choice }) => choice);
}

/** What a model is, in a line: what its agent says of it, then how much it can hold. */
export function modelFacts({ agent, model }: ModelChoice): string {
  const said = model.description?.trim() ?? "";
  const sentence = said === "" || /[.!?]$/.test(said) ? said : `${said}.`;
  const size = model.contextWindow === undefined ? "" : model.contextWindow >= 999_500
    ? `${Number((model.contextWindow / 1e6).toFixed(1))}M context.`
    : `${Math.round(model.contextWindow / 1000)}K context.`;
  return [sentence, size].filter(Boolean).join(" ") || `${PROVIDER_LABELS[agent]} runs it as ${model.id}.`;
}
