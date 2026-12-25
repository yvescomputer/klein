// The models and computers the composer's `@` offers, by the names people use
// for them.
import { useMemo, useRef } from "react";
import type { ModelInfo, ProviderId } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, PROVIDER_LABELS } from "../shared/ipc.js";
import type { MachineView } from "../shared/machines.js";
import { AGENT_NAMES, byVersion, shortModelName } from "../shared/model-names.js";
import type { Mention } from "../shared/references.js";
import { useAgentModels, type AgentModels } from "./agent-models.js";
import { machineBrief, machineState, useMachines } from "./machine-status.js";
import { modelName, omitModels, organizeModels } from "./model-list.js";
import { threadSource } from "./thread-mentions.js";

export type ModelMention = Extract<Mention, { mention: "model" }>;
export type MachineMention = Extract<Mention, { mention: "machine" }>;

/** The vendors' own agents first: a plain "Opus" is Claude's before it's one Antigravity resells. */
export const AGENT_ORDER: readonly ProviderId[] = ["claude", "codex", "antigravity", "cursor", "opencode", "pi"];

/**
 * Every model as a mention. The newest of a family goes by the family alone
 * ("Astra"), older ones by their full name; a name two agents share says whose
 * it is on the second. Each agent itself comes after its models, for its default.
 */
export function modelMentions(agents: AgentModels, hidden: Partial<Record<ProviderId, readonly string[]>> = {}): ModelMention[] {
  const taken = new Set<string>();
  const claim = (...names: (string | undefined)[]) => {
    const label = names.find((name) => name !== undefined && !taken.has(name.toLowerCase()));
    if (label !== undefined) taken.add(label.toLowerCase());
    return label;
  };
  // An agent's name is its own, whatever a model is called.
  for (const provider of AGENT_ORDER) if (agents[provider] !== undefined) taken.add(AGENT_NAMES[provider].toLowerCase());
  const mentions: ModelMention[] = [];
  for (const agent of AGENT_ORDER) {
    const listed = agents[agent];
    if (listed === undefined) continue;
    const { primary, more } = omitModels(organizeModels(listed), hidden[agent] ?? []);
    const models = [...primary, ...more];
    const newest = new Map<string, ModelInfo>();
    for (const model of models) {
      const family = shortModelName(modelName(model));
      if (family === undefined) continue;
      const best = newest.get(family);
      if (best === undefined || byVersion(modelName(model), modelName(best)) < 0) newest.set(family, model);
    }
    for (const model of models) {
      const name = modelName(model);
      const family = shortModelName(name);
      const label = claim(family !== undefined && newest.get(family) === model ? family : undefined, name, `${name} (${AGENT_NAMES[agent]})`);
      if (label !== undefined) mentions.push({ mention: "model", label, agent, model: model.id, name });
    }
    mentions.push({ mention: "model", label: AGENT_NAMES[agent], agent, name: PROVIDER_LABELS[agent] });
  }
  return mentions;
}

/** Shown for a bare `@`: a couple from each agent, so every vendor is in sight. */
const MODELS_AT_REST = 6;
const MODEL_MATCHES = 8;
const MACHINES = 5;

/** A name starts with the query, or one of its words does. 0 is best; undefined is no match. */
function rankName(name: string, needle: string): number | undefined {
  const lower = name.toLowerCase();
  if (lower === needle) return 0;
  if (lower.startsWith(needle)) return 1;
  return lower.split(/[^\p{L}\p{N}.]+/u).some((word) => word.startsWith(needle)) ? 2 : undefined;
}

/** The models an `@query` offers, best first. */
export function matchModels(mentions: readonly ModelMention[], query: string): ModelMention[] {
  if (query.includes("/")) return [];
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    const byAgent = new Map<ProviderId, ModelMention[]>();
    for (const mention of mentions) {
      if (mention.model !== undefined) byAgent.set(mention.agent, [...(byAgent.get(mention.agent) ?? []), mention]);
    }
    const lists = [...byAgent.values()];
    const each = Math.max(1, Math.floor(MODELS_AT_REST / Math.max(1, lists.length)));
    return lists.flatMap((list) => list.slice(0, each)).slice(0, MODELS_AT_REST);
  }
  return mentions
    .flatMap((mention) => {
      const label = rankName(mention.label, needle);
      const name = rankName(mention.name, needle);
      // "gemini" and "gpt" find what their agent runs, after anything actually called that.
      const agent = rankName(PROVIDER_LABELS[mention.agent], needle);
      const rank = label ?? (name !== undefined ? name + 3 : agent !== undefined ? 6 : undefined);
      return rank !== undefined ? [{ mention, rank }] : [];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MODEL_MATCHES)
    .map((entry) => entry.mention);
}

export interface MachineOption {
  mention: MachineMention;
  /** Its load, or why work can't go there now. */
  hint: string;
}

/** Paired computers; the one Klein runs on needs no naming. */
export function machineOptions(machines: readonly MachineView[], shareWith: readonly string[] | undefined): MachineOption[] {
  return machines.flatMap((machine) => {
    const { connection } = machine;
    if (connection.kind === "local" || connection.label.trim() === "") return [];
    const hint = connection.status === "connected" && shareWith !== undefined && !shareWith.includes(connection.id)
      ? "Not shared with this project"
      : connection.status === "connected" ? machineBrief(machine) : machineState(machine);
    return [{ mention: { mention: "machine" as const, label: connection.label.replace(/\s+/g, " ").trim(), machine: connection.id }, hint }];
  });
}

export function matchMachines(options: readonly MachineOption[], query: string): MachineOption[] {
  if (query.includes("/")) return [];
  const needle = query.trim().toLowerCase();
  return options
    .flatMap((option) => {
      const rank = needle === "" ? 0 : rankName(option.mention.label, needle);
      return rank !== undefined ? [{ option, rank }] : [];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MACHINES)
    .map((entry) => entry.option);
}

const NO_MODELS: ModelMention[] = [];
const NO_MACHINES: readonly MachineOption[] = [];

/**
 * What `@` can hand work to from this chat; empty where its agent couldn't
 * (`enabled`). The agents are asked once a menu opens (`open`).
 */
export function useMentionCatalog(enabled: boolean, open: boolean, projectId: string | undefined) {
  const { agents, loading } = useAgentModels(LOCAL_CONNECTION_ID, enabled && open, projectId);
  const machines = useMachines(enabled && open);
  const hidden = threadSource()?.hiddenModels?.();
  const models = useMemo(() => (enabled ? modelMentions(agents, hidden) : NO_MODELS), [enabled, agents, hidden]);
  // Kept once the menu closes, so a name typed out is still known.
  const computers = useRef(NO_MACHINES);
  if (!enabled) computers.current = NO_MACHINES;
  else if (open && machines !== undefined) {
    computers.current = machineOptions(
      machines.machines,
      projectId !== undefined ? machines.settings.projects[projectId]?.shareWith ?? [] : undefined,
    );
  }
  return { models, machines: computers.current, loading };
}
