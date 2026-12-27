import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ProviderId } from "@klein-kit/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Analytics } from "../src/main/analytics.js";

const active: Analytics[] = [];
const profiles: string[] = [];
const canary = "PROMPT_DO_NOT_EXPORT";
function setup(reply = async () => Response.json({ flags: {} }), packaged = true, country = "CH") {
  const profile = mkdtempSync(join(tmpdir(), "klein-metrics-"));
  profiles.push(profile);
  const calls: { url: string; body: Record<string, any>; signal: AbortSignal }[] = [];
  const request: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)), signal: init!.signal! });
    return reply();
  };
  const open = () => {
    const analytics = new Analytics({ profile, version: "0.3.0-next.2", request, packaged, country });
    active.push(analytics);
    return analytics;
  };
  return { analytics: open(), open, calls, profile };
}
beforeEach(() => {
  for (const key of ["KLEIN_INTERNAL", "KLEIN_DISABLE_TELEMETRY", "DO_NOT_TRACK", "CI", "NODE_ENV"]) vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const client of active.splice(0)) client.stop();
  vi.useRealTimers();
  for (const path of profiles.splice(0)) rmSync(path, { recursive: true, force: true });
});

function event(type: AgentEvent["type"], fields: object = {}): AgentEvent {
  return { type, turnId: canary, sessionId: canary, raw: { prompt: canary }, ...fields } as AgentEvent;
}

describe("PostHog privacy boundary", () => {
  it("only emits numeric usage, counts and fixed labels for a local turn", () => {
    const { analytics, calls } = setup();
    analytics.start(true);
    const receive = analytics.session("codex", false);
    receive(event("turn.started"));
    receive(event("message.delta", { text: canary }));
    receive(event("permission.requested", { request: { command: canary } }));
    receive(event("tool.started", { tool: { name: canary, input: canary } }));
    receive(event("tool.completed", { result: canary, outcome: "error" }));
    receive(event("turn.completed", { subagentId: canary, result: { usage: { inputTokens: 9999 } } }));
    const end = event("turn.completed", { result: {
      text: canary, filesChanged: [canary], stopReason: "completed",
      usage: { inputTokens: 45, outputTokens: 8, cachedInputTokens: 10, reasoningTokens: 4, costUSD: 0.3, raw: canary },
    } });
    receive(end);
    receive(end);
    expect(calls.map(({ body }) => body.event)).toEqual([
      "app_opened", "onboarding_completed", undefined, "agent_turn_started", "agent_turn_finished",
    ]);
    expect(calls.at(-1)?.body.properties).toEqual({
      $process_person_profile: false, $geoip_disable: true, $ip: null,
      analytics_user_id: calls[0]!.body.distinct_id, analytics_linked: false, app_run_id: expect.any(String),
      device_country: "CH", platform: process.platform, app_version: "0.3.0-next.2", channel: "next",
      provider: "codex", outcome: "completed", tools_used: 1, approval_requests: 1, tool_errors: 1,
      input_tokens: 45, output_tokens: 8, cached_input_tokens: 10, reasoning_tokens: 4, cost_usd: 0.3,
    });
    expect(JSON.stringify(calls)).not.toContain(canary);
    expect(new Set(calls.map(c => c.url))).toEqual(new Set([
      "https://ph.yves.computer/i/v0/e/", "https://ph.yves.computer/flags/?v=2",
    ]));
  });

  it("drops raw errors, IDs, invalid provider names and stop details", () => {
    const { analytics, calls } = setup();
    analytics.start();
    const receive = analytics.session(canary as ProviderId, false);
    receive(event("session.error", { error: { message: canary } }));
    receive(event("turn.started"));
    receive(event("turn.failed", { error: { message: canary, code: canary } }));
    receive(event("turn.started"));
    receive(event("turn.completed", { result: { stopReason: canary, stopDetail: canary, usage: { inputTokens: canary } } }));
    expect(calls.at(-1)?.body.properties).toMatchObject({ provider: "other", outcome: "failed" });
    expect(JSON.stringify(calls)).not.toContain(canary);
  });

  it("sends nothing before setup and fails closed on damaged preferences", () => {
    const { analytics, calls, profile, open } = setup();
    analytics.feature("usage");
    analytics.crash();
    analytics.session("claude", false)(event("turn.started"));
    writeFileSync(join(profile, "analytics-preference"), canary);
    open().start();
    expect(calls).toHaveLength(0);
  });

  it("reports source launches and turns under their own channel and respects a saved opt-out", () => {
    const { analytics, calls, open } = setup(undefined, false);
    analytics.start(true);
    analytics.start();
    analytics.session("codex", false)(event("turn.started"));
    expect(calls.map(({ body }) => body.event)).toEqual([
      "app_opened", "onboarding_completed", undefined, "agent_turn_started",
    ]);
    for (const { body } of calls) {
      if (body.event) expect(body.properties.channel).toBe("source");
    }
    analytics.choose(false);
    open().start();
    expect(calls).toHaveLength(4);
  });

  it.each(["KLEIN_INTERNAL", "KLEIN_DISABLE_TELEMETRY", "DO_NOT_TRACK"])("respects %s on all builds", key => {
    vi.stubEnv(key, "1");
    for (const packaged of [true, false]) {
      const { analytics, calls } = setup(undefined, packaged);
      analytics.start(true);
      expect(calls).toHaveLength(0);
    }
  });

  it.each([["CI", "true"], ["NODE_ENV", "test"]])("skips automated source runs with %s=%s", (key, value) => {
    vi.stubEnv(key, value);
    const { analytics, calls } = setup(undefined, false);
    analytics.start(true);
    expect(calls).toHaveLength(0);
  });

  it("aborts outstanding requests, keeps opt-out through restart and rotates identity on re-enable", async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => { resolve = done; });
    const { analytics, open, calls } = setup(() => pending);
    analytics.start();
    analytics.choose(false);
    expect(calls.every(c => c.signal.aborted)).toBe(true);
    resolve(Response.json({ flags: { "klein-generated-titles": { enabled: false } } }));
    await new Promise(r => setImmediate(r));
    expect(analytics.allows("klein-generated-titles")).toBe(true);
    const next = open();
    next.start();
    next.crash();
    expect(calls).toHaveLength(2);
    next.choose(true);
    next.start();
    expect(calls[2]?.body.distinct_id).not.toBe(calls[0]?.body.distinct_id);
    next.stop();
    open().start();
    expect(calls[4]?.body.distinct_id).toBe(calls[2]?.body.distinct_id);
  });

  it("applies remote booleans, ignores payloads and only records an exposure once", async () => {
    const { analytics, calls } = setup(async () => Response.json({
      flags: { "klein-generated-titles": { enabled: true }, "klein-composer-suggestions": { enabled: false, payload: canary } },
    }));
    analytics.start();
    await vi.waitFor(() => expect(analytics.allows("klein-composer-suggestions")).toBe(false));
    expect(analytics.allows("klein-composer-suggestions")).toBe(false);
    expect(calls.filter(c => c.body.event === "$feature_flag_called")).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(canary);
    analytics.choose(false);
    expect(analytics.allows("klein-composer-suggestions")).toBe(true);
  });

  it("sends only to the dedicated hostname even when DNS fails", async () => {
    const { analytics, calls } = setup(async () => {
      throw new Error("fetch failed", { cause: { code: "ENOTFOUND" } });
    });
    analytics.start();
    await new Promise(r => setImmediate(r));
    expect(calls.map(c => new URL(c.url).hostname)).toEqual([
      "ph.yves.computer", "ph.yves.computer",
    ]);
    expect(calls.every(c => c.body.distinct_id === calls[0]?.body.distinct_id)).toBe(true);
    analytics.choose(false);
    analytics.feature("retry");
    expect(calls).toHaveLength(2);
  });

  it("does not retry after opting out while DNS was pending", async () => {
    const { analytics, calls } = setup(async () => {
      throw new Error("fetch failed", { cause: { code: "ENOTFOUND" } });
    });
    analytics.start();
    analytics.choose(false);
    await new Promise(r => setImmediate(r));
    expect(calls).toHaveLength(2);
  });

  it("sends only the configured region on events and suppresses internal builds", () => {
    for (const country of ["", "ZZ", "en-US", canary]) {
      const { analytics, calls } = setup(undefined, true, country);
      analytics.start();
      expect(calls[0]?.body.properties).not.toHaveProperty("device_country");
      expect(calls[1]?.body).toMatchObject({ geoip_disable: true });
      expect(JSON.stringify(calls)).not.toContain(canary);
    }
    vi.stubEnv("KLEIN_INTERNAL", "1");
    const internal = setup();
    internal.analytics.start();
    internal.analytics.submitted("desktop");
    expect(internal.calls).toHaveLength(0);
  });

  it("links only future usage across installations without sending the code or changing flag identity", () => {
    const a = setup(), b = setup();
    expect(a.analytics.link("create").available).toBe(false);
    a.analytics.start();
    b.analytics.start();
    expect(() => b.analytics.link("join", canary)).toThrow();
    const { code } = a.analytics.link("create");
    expect(code).toBeTruthy();
    b.analytics.link("join", code);
    a.analytics.submitted("mobile");
    b.analytics.submitted("desktop");
    const user = a.calls[2]!.body.properties.analytics_user_id;
    expect(user).toMatch(/^[0-9a-f]{64}$/);
    expect(b.calls[2]?.body).toMatchObject({
      event: "user_prompt_submitted", distinct_id: b.calls[0]!.body.distinct_id,
      properties: { analytics_user_id: user, analytics_linked: true, source: "desktop" },
    });
    expect(a.calls[2]?.body.distinct_id).not.toBe(b.calls[2]?.body.distinct_id);
    expect(a.calls[2]?.body.properties.source).toBe("mobile");
    expect(JSON.stringify([...a.calls, ...b.calls])).not.toContain(code!.slice("klein-analytics-".length));
    b.analytics.stop();
    const resumed = b.open();
    resumed.start();
    expect(b.calls[3]?.body.properties.analytics_user_id).toBe(user);
    resumed.link("unlink");
    resumed.submitted("desktop");
    expect(b.calls.at(-1)?.body.properties.analytics_user_id).toBe(b.calls[0]!.body.distinct_id);
    a.analytics.choose(false);
    a.analytics.choose(true);
    a.analytics.start();
    expect(a.analytics.link("status").linked).toBe(false);
    expect(a.calls.at(-2)?.body.properties.analytics_user_id).not.toBe(user);
  });

  it("retries transient failures with stable timestamps and IDs but never retries flags or permanent errors", async () => {
    vi.useFakeTimers();
    const { analytics, calls } = setup(async () => { throw new Error(canary); });
    analytics.start();
    expect(analytics.allows("klein-generated-titles")).toBe(true);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[2]?.body).toEqual(calls[0]?.body);
    expect(calls[2]?.body.uuid).toBeTruthy();
    expect(calls[2]?.body.timestamp).toBeTruthy();
    await vi.advanceTimersByTimeAsync(800_000);
    expect(calls).toHaveLength(5);
    analytics.stop();
    const bad = setup(async () => new Response(null, { status: 400 }));
    bad.analytics.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bad.calls).toHaveLength(2);
  });

  it("bounds pending events and drops them on identity changes or opt-out", async () => {
    vi.useFakeTimers();
    const { analytics, calls } = setup(async () => new Response(null, { status: 503 }));
    analytics.start();
    for (let i = 0; i < 110; i++) analytics.submitted("desktop");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(212);
    analytics.link("create");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(212);
    analytics.crash();
    await vi.advanceTimersByTimeAsync(1);
    analytics.choose(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(213);
  });
});
