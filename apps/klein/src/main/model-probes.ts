import type { AgentSession, ProviderId } from "@klein-kit/core";
import type { ProviderModels } from "../shared/ipc.js";
import { withDeadline } from "./deadline.js";

/** How long a successful model list is reused before asking the agent again. */
export const MODEL_PROBE_TTL_MS = 10 * 60_000;

export interface ModelProbeCacheOptions {
  /** Returns an already-live session of that agent in that project, so we don't spawn a throwaway CLI. */
  findLive?: (connectionId: string, provider: ProviderId, projectId: string) => Pick<AgentSession, "capabilities" | "listModels"> | undefined;
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

interface CachedEntry {
  value: ProviderModels;
  expiresAt: number;
}

/**
 * Shares model-list probes across draft tabs, `@` mentions, Settings › Models,
 * `list_agents`, and live chats: reuses an open session before spawning a
 * throwaway CLI, deduplicates concurrent probes, and caches successful lists
 * until TTL expiry or explicit invalidation (setup/account/server changes).
 * Lists are kept per project: agents such as OpenCode and Pi read project config.
 */
export class ModelProbeCache {
  readonly #findLive: ModelProbeCacheOptions["findLive"];
  readonly #ttlMs: number;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  readonly #cached = new Map<string, CachedEntry>();
  readonly #inFlight = new Map<string, Promise<ProviderModels>>();
  readonly #generation = new Map<string, number>();

  constructor(options: ModelProbeCacheOptions = {}) {
    this.#findLive = options.findLive;
    this.#ttlMs = options.ttlMs ?? MODEL_PROBE_TTL_MS;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#now = options.now ?? Date.now;
  }

  probe(
    connectionId: string,
    provider: ProviderId,
    projectId: string,
    timedOutMessage: string,
    spawnAndProbe: () => Promise<ProviderModels>,
  ): Promise<ProviderModels> {
    const key = keyOf(connectionId, provider, projectId);
    const cached = this.#cached.get(key);
    if (cached !== undefined && cached.expiresAt > this.#now()) {
      return Promise.resolve(cached.value);
    }

    const pending = this.#inFlight.get(key);
    if (pending !== undefined) return pending;

    const gen = this.#generation.get(key) ?? 0;
    const work = (async (): Promise<ProviderModels> => {
      const live = this.#findLive?.(connectionId, provider, projectId);
      if (live !== undefined) {
        try {
          return {
            models:
              live.capabilities.modelDiscovery !== "none"
                ? await withDeadline(live.listModels(), this.#timeoutMs, timedOutMessage)
                : [],
            modelChangeSupported: live.capabilities.midSessionModelChange !== "none",
            effortSupported: live.capabilities.reasoningControls !== "none",
          };
        } catch {
          // A live session that closed or errored mid-probe falls back to a fresh throwaway probe.
        }
      }
      return spawnAndProbe();
    })().then((result) => {
      if (result.models.length > 0 && (this.#generation.get(key) ?? 0) === gen) {
        this.#cached.set(key, { value: result, expiresAt: this.#now() + this.#ttlMs });
      }
      return result;
    });

    this.#inFlight.set(key, work);
    void work
      .finally(() => {
        if (this.#inFlight.get(key) === work) this.#inFlight.delete(key);
      })
      .catch(() => undefined);
    return work;
  }

  /** Seed the cache from a live chat's own `session:list-models` result. */
  record(connectionId: string, provider: ProviderId, projectId: string, result: ProviderModels): void {
    if (result.models.length === 0) return;
    const key = keyOf(connectionId, provider, projectId);
    this.#cached.set(key, { value: result, expiresAt: this.#now() + this.#ttlMs });
  }

  /** Drops lists for one provider or a whole connection; a probe already running is neither joined nor kept. */
  invalidate(connectionId: string, provider?: ProviderId): void {
    const prefix = provider !== undefined ? `${connectionId}:${provider}:` : `${connectionId}:`;
    for (const key of new Set([...this.#cached.keys(), ...this.#inFlight.keys()])) {
      if (!key.startsWith(prefix)) continue;
      this.#cached.delete(key);
      this.#inFlight.delete(key);
      this.#bump(key);
    }
  }

  #bump(key: string): void {
    this.#generation.set(key, (this.#generation.get(key) ?? 0) + 1);
  }
}

function keyOf(connectionId: string, provider: ProviderId, projectId: string): string {
  return `${connectionId}:${provider}:${projectId}`;
}
