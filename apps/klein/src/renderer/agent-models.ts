// Each agent's models, as last heard. Klein only learns them by asking the
// agent, which starts it and takes a moment, so the last lists are kept and
// shown while newer ones load. Shared by the composer's `@` and the model picker.
import { useEffect, useSyncExternalStore } from "react";
import type { ModelInfo, ProviderId } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID } from "../shared/ipc.js";
import { AGENT_NAMES } from "../shared/model-names.js";

export type AgentModels = Partial<Record<ProviderId, readonly ModelInfo[]>>;

export interface KnownModels {
  /** An agent that is ready but listed nothing (yet) has an empty list. */
  agents: AgentModels;
  /** Agents still being asked. */
  asking: readonly ProviderId[];
  loading: boolean;
}

/** This computer's lists outlive the window; another machine's are asked for again. */
const STORAGE_KEY = "klein:mention-models";
/** Asking starts each agent, so not every time a menu opens. */
const FRESH_MS = 10 * 60_000;

const known = new Map<string, KnownModels>();
const askedAt = new Map<string, number>();
const listeners = new Set<() => void>();

function set(connectionId: string, next: KnownModels): void {
  known.set(connectionId, next);
  for (const notify of listeners) notify();
}

function saved(): AgentModels {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(([agent, models]) =>
        Object.hasOwn(AGENT_NAMES, agent) && Array.isArray(models)
        && models.every((model) => typeof model?.id === "string" && typeof model?.displayName === "string")),
    );
  } catch {
    // Unreadable: asked afresh.
    return {};
  }
}

export function knownModels(connectionId: string): KnownModels {
  let entry = known.get(connectionId);
  if (entry === undefined) {
    entry = { agents: connectionId === LOCAL_CONNECTION_ID ? saved() : {}, asking: [], loading: false };
    known.set(connectionId, entry);
  }
  return entry;
}

/** Asks a machine's agents for their models, unless they were asked lately. */
export function loadAgentModels(connectionId: string, projectId: string): void {
  if (Date.now() - (askedAt.get(connectionId) ?? -Infinity) < FRESH_MS) return;
  askedAt.set(connectionId, Date.now());
  const update = (patch: Partial<KnownModels>) => set(connectionId, { ...knownModels(connectionId), ...patch });
  update({ loading: true });
  void (async () => {
    const statuses = await window.klein.detectProviders(connectionId);
    const ready = statuses.filter((status) => status.installed && status.authenticated !== false).map((status) => status.provider);
    // One that's gone goes; the rest keep what they last said until they answer.
    const before = knownModels(connectionId).agents;
    update({ agents: Object.fromEntries(ready.map((agent) => [agent, before[agent] ?? []])), asking: ready });
    await Promise.all(ready.map(async (agent) => {
      // An agent that won't list its models can still be asked, on its default.
      const found = await window.klein.probeModels(connectionId, agent, projectId).catch(() => undefined);
      const { agents, asking } = knownModels(connectionId);
      update({
        agents: found !== undefined ? { ...agents, [agent]: found.models } : agents,
        asking: asking.filter((other) => other !== agent),
      });
    }));
    if (connectionId !== LOCAL_CONNECTION_ID) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(knownModels(connectionId).agents));
    } catch {
      // Not kept; asked again next time.
    }
  })()
    .catch(() => { askedAt.delete(connectionId); })
    .finally(() => update({ loading: false, asking: [] }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What a machine's agents offer; they are asked once a menu that shows it opens (`open`). */
export function useAgentModels(connectionId: string, open: boolean, projectId: string | undefined): KnownModels {
  const read = () => knownModels(connectionId);
  const entry = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (open) loadAgentModels(connectionId, projectId ?? "");
  }, [connectionId, open, projectId]);
  return entry;
}
