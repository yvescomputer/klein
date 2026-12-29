import { describe, expect, it } from "vitest";
import type { ProviderCapabilities } from "@klein-kit/core";
import { ModelProbeCache } from "../src/main/model-probes.js";
import type { ProviderModels } from "../src/shared/ipc.js";

const CAPS = {
  modelDiscovery: "native",
  midSessionModelChange: "native",
  reasoningControls: "native",
} as ProviderCapabilities;

const SAMPLE: ProviderModels = {
  models: [{ id: "m1", displayName: "Model 1" }],
  modelChangeSupported: true,
  effortSupported: true,
};

describe("ModelProbeCache", () => {
  it("caches successful probes across callers within TTL and deduplicates concurrent calls", async () => {
    let clock = 1_000;
    let spawns = 0;
    const cache = new ModelProbeCache({ ttlMs: 60_000, now: () => clock });
    const spawn = async () => {
      spawns += 1;
      await new Promise((r) => setTimeout(r, 10));
      return SAMPLE;
    };

    // Concurrent calls share a single spawn.
    const burst = await Promise.all([
      cache.probe("local", "claude", "p1", "timeout", spawn),
      cache.probe("local", "claude", "p1", "timeout", spawn),
      cache.probe("local", "claude", "p1", "timeout", spawn),
    ]);
    expect(burst).toEqual([SAMPLE, SAMPLE, SAMPLE]);
    expect(spawns).toBe(1);

    // Subsequent calls (draft tab, @ menu, Settings -> Models, list_agents) hit cache.
    expect(await cache.probe("local", "claude", "p1", "timeout", spawn)).toEqual(SAMPLE);
    expect(await cache.probe("local", "claude", "p1", "timeout", spawn)).toEqual(SAMPLE);
    expect(spawns).toBe(1);

    // After TTL expires, probes again.
    clock += 60_001;
    expect(await cache.probe("local", "claude", "p1", "timeout", spawn)).toEqual(SAMPLE);
    expect(spawns).toBe(2);
  });

  it("reuses a live session instead of spawning a throwaway CLI, falling back if it fails", async () => {
    let spawns = 0;
    let liveCalls = 0;
    let liveShouldFail = false;
    const cache = new ModelProbeCache({
      findLive: (_conn, provider) =>
        provider === "claude"
          ? {
              capabilities: CAPS,
              async listModels() {
                liveCalls += 1;
                if (liveShouldFail) throw new Error("session closed");
                return SAMPLE.models;
              },
            }
          : undefined,
    });
    const spawn = async () => {
      spawns += 1;
      return SAMPLE;
    };

    expect(await cache.probe("local", "claude", "p1", "timeout", spawn)).toEqual(SAMPLE);
    expect(liveCalls).toBe(1);
    expect(spawns).toBe(0);

    // Fallback when live session errors out.
    cache.invalidate("local", "claude");
    liveShouldFail = true;
    expect(await cache.probe("local", "claude", "p1", "timeout", spawn)).toEqual(SAMPLE);
    expect(liveCalls).toBe(2);
    expect(spawns).toBe(1);
  });

  it("uses recorded results from live chats, never caches errors, and prevents stale in-flight writes after invalidate", async () => {
    let spawns = 0;
    const cache = new ModelProbeCache();
    cache.record("local", "codex", "p1", SAMPLE);
    expect(await cache.probe("local", "codex", "p1", "timeout", async () => {
      spawns += 1;
      return SAMPLE;
    })).toEqual(SAMPLE);
    expect(spawns).toBe(0);

    // Errors are never cached.
    let attempt = 0;
    await expect(
      cache.probe("local", "pi", "p1", "timeout", async () => {
        attempt += 1;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await cache.probe("local", "pi", "p1", "timeout", async () => {
      attempt += 1;
      return SAMPLE;
    })).toEqual(SAMPLE);
    expect(attempt).toBe(2);

    // Invalidation during an in-flight probe stops the stale result from populating the cache.
    let release!: (v: ProviderModels) => void;
    const first = cache.probe("local", "antigravity", "p1", "timeout", () => new Promise((r) => { release = r; }));
    cache.invalidate("local", "antigravity");
    // A caller after the reset starts over instead of joining the outdated probe.
    const joined = await cache.probe("local", "antigravity", "p1", "timeout", async () => ({
      ...SAMPLE,
      models: [{ id: "after-reset", displayName: "After reset" }],
    }));
    expect(joined.models[0]?.id).toBe("after-reset");
    cache.invalidate("local", "antigravity");
    release({ ...SAMPLE, models: [{ id: "stale", displayName: "Stale" }] });
    expect((await first).models[0]?.id).toBe("stale");

    const second = await cache.probe("local", "antigravity", "p1", "timeout", async () => ({
      ...SAMPLE,
      models: [{ id: "fresh", displayName: "Fresh" }],
    }));
    expect(second.models[0]?.id).toBe("fresh");
  });

  it("never caches empty model lists from probe() or record()", async () => {
    const empty: ProviderModels = { models: [], modelChangeSupported: true, effortSupported: true };
    const cache = new ModelProbeCache();

    // record() ignores empty lists.
    let spawns = 0;
    cache.record("local", "claude", "p1", empty);
    const afterEmptyRecord = await cache.probe("local", "claude", "p1", "timeout", async () => {
      spawns += 1;
      return empty;
    });
    expect(afterEmptyRecord.models).toEqual([]);
    expect(spawns).toBe(1);

    // probe() also does not cache an empty list, so the next call re-probes.
    const afterRetry = await cache.probe("local", "claude", "p1", "timeout", async () => {
      spawns += 1;
      return SAMPLE;
    });
    expect(afterRetry).toEqual(SAMPLE);
    expect(spawns).toBe(2);

    // Once a non-empty list is cached, subsequent calls hit cache, and record(empty) does not clobber it.
    cache.record("local", "claude", "p1", empty);
    expect(await cache.probe("local", "claude", "p1", "timeout", async () => {
      spawns += 1;
      return SAMPLE;
    })).toEqual(SAMPLE);
    expect(spawns).toBe(2);
  });

  it("keeps one project's models out of another, since agents read project config", async () => {
    const cache = new ModelProbeCache();
    const of = (id: string) => async (): Promise<ProviderModels> => ({ ...SAMPLE, models: [{ id, displayName: id }] });
    expect((await cache.probe("local", "opencode", "p1", "timeout", of("one"))).models[0]?.id).toBe("one");
    expect((await cache.probe("local", "opencode", "p2", "timeout", of("two"))).models[0]?.id).toBe("two");
    expect((await cache.probe("local", "opencode", "p1", "timeout", of("again"))).models[0]?.id).toBe("one");
  });
});
