// How much of each agent's plan is used, for choosing which one to work with.
// Providers report it for the whole account; asked for when the picker opens.
import { useEffect, useSyncExternalStore } from "react";
import type { ProviderId, ProviderUsage, UsageWindow } from "@klein-kit/core";

export type PlanWindows = Partial<Record<ProviderId, readonly UsageWindow[]>>;

const FRESH_MS = 3 * 60_000;
let windows: PlanWindows = {};
let askedAt = -Infinity;
const listeners = new Set<() => void>();

const fullest = (list: readonly UsageWindow[]) => Math.max(0, ...list.map((window) => window.usedPercent));

/** An agent with several accounts works on whichever has room, so the emptiest speaks for it. */
export function planWindows(usage: readonly ProviderUsage[]): PlanWindows {
  const found: PlanWindows = {};
  for (const { provider, plan, accounts } of usage) {
    const plans = (accounts ?? []).filter(({ account }) => account.enabled).map((entry) => entry.plan);
    const read = (plans.length > 0 ? plans : [plan]).filter((entry) => entry.state === "ok" && entry.windows.length > 0);
    const best = read.sort((a, b) => fullest(a.windows) - fullest(b.windows))[0];
    if (best !== undefined) found[provider] = best.windows;
  }
  return found;
}

/** "Weekly limit (Fable)" is for one model; "(included)" is still the plan's. */
function modelOf(window: UsageWindow): string | undefined {
  const name = /\(([^)]+)\)$/.exec(window.label)?.[1];
  return name !== undefined && !/^included/i.test(name) ? name.toLowerCase() : undefined;
}

const tightest = (list: readonly UsageWindow[]) =>
  list.reduce<UsageWindow | undefined>((most, window) => (most === undefined || window.usedPercent > most.usedPercent ? window : most), undefined);

/** The agent's own limit closest to running out. */
export function agentLimit(list: readonly UsageWindow[] | undefined): UsageWindow | undefined {
  return tightest((list ?? []).filter((window) => modelOf(window) === undefined));
}

/** A limit that holds for this model alone. */
export function modelLimit(list: readonly UsageWindow[] | undefined, name: string): UsageWindow | undefined {
  const words = name.toLowerCase().split(/[\s-]+/);
  return tightest((list ?? []).filter((window) => {
    const model = modelOf(window);
    return model !== undefined && model.split(/[\s-]+/).every((word) => words.includes(word));
  }));
}

function load(): void {
  if (Date.now() - askedAt < FRESH_MS || typeof window.klein.fetchPlans !== "function") return;
  askedAt = Date.now();
  void window.klein.fetchPlans().then(
    (usage) => {
      windows = planWindows(usage);
      for (const notify of listeners) notify();
    },
    () => { askedAt = -Infinity; },
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Plans of the agents on this computer (`local`); another machine may be signed in to others. */
export function usePlanWindows(open: boolean, local: boolean): PlanWindows {
  const all = useSyncExternalStore(subscribe, () => windows, () => windows);
  useEffect(() => {
    if (open && local) load();
  }, [open, local]);
  return local ? all : NONE;
}

const NONE: PlanWindows = {};
