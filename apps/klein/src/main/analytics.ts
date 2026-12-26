import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROVIDER_IDS, type AgentEvent, type ProviderId } from "@klein-kit/core";
import { releaseChannel } from "../shared/releases.js";
import { TokenAccounting } from "./token-accounting.js";

// Public ingestion token, never a personal API key. Use only the two public
// HTTP endpoints. No renderer SDK, autocapture, replay, stack traces or logs.
const host = "https://ph.yves.computer";
const apiKey = "phc_nrqLjPQC5V5SHhbKBdADot8VMdGd746EiZBv5BRm333x";
const flags = ["klein-composer-suggestions", "klein-generated-titles"] as const;
type Flag = typeof flags[number];
const features = [
  "usage", "workflow", "import", "summary", "suggestions", "generated_title",
  "retry", "interrupt", "handoff", "cancel_queued", "steer",
] as const;
type Feature = typeof features[number];
type Metric = "app_opened" | "onboarding_completed" | "renderer_crashed" | "feature_used"
  | "agent_turn_started" | "agent_turn_finished" | "agent_session_failed" | "$feature_flag_called";

interface Options {
  profile: string;
  version: string;
  packaged: boolean;
  request?: typeof fetch;
}

export class Analytics {
  readonly #file: string;
  readonly #options: Options;
  readonly #allowed: boolean;
  #id: string | undefined;
  #active: AbortController | undefined;
  #flags = new Map<Flag, boolean>();
  #exposed = new Map<Flag, boolean>();
  #timer: NodeJS.Timeout | undefined;
  #optedOut = false;

  constructor(options: Options) {
    this.#options = options;
    // pnpm app is a supported way to run Klein. Keep automated source runs out of usage data.
    const env = process.env;
    this.#allowed = env["KLEIN_DISABLE_TELEMETRY"] !== "1" && env["DO_NOT_TRACK"] !== "1"
      && (options.packaged || (!env["CI"] && env["NODE_ENV"] !== "test"));
    this.#file = join(options.profile, "analytics-preference");
    try {
      const value = readFileSync(this.#file, "utf8");
      // A damaged preference must never turn collection back on.
      if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)) this.#id = value;
      else this.#optedOut = true;
    } catch (error) {
      this.#optedOut = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  get optedOut(): boolean { return this.#optedOut; }

  // Independent of workspace backups. Opting back in starts a fresh identity.
  #persist(value: string): void {
    const temp = this.#file + ".tmp";
    writeFileSync(temp, value, { mode: 0o600, flush: true });
    renameSync(temp, this.#file);
  }

  choose(enabled: boolean): void {
    if (!enabled) {
      this.stop();
      this.#optedOut = true;
      this.#id = undefined;
      this.#persist("off");
    } else if (this.#optedOut) {
      const id = randomUUID();
      this.#persist(id);
      this.#id = id;
      this.#optedOut = false;
    }
  }

  start(onboarding = false): void {
    if (this.#active || this.#optedOut || !this.#allowed) return;
    if (!this.#id) {
      const id = randomUUID();
      try { this.#persist(id); } catch { return; }
      this.#id = id;
    }
    this.#active = new AbortController();
    this.#capture("app_opened");
    if (onboarding) this.#capture("onboarding_completed");
    void this.#refresh();
    this.#timer = setInterval(() => void this.#refresh(), 15 * 60_000);
    this.#timer.unref();
  }

  stop(): void {
    this.#active?.abort();
    this.#active = undefined;
    clearInterval(this.#timer);
    this.#flags.clear();
    this.#exposed.clear();
  }

  async #post(path: string, body: object): Promise<Response | undefined> {
    const active = this.#active;
    if (!active) return;
    const options: RequestInit = {
      method: "POST", headers: { "Content-Type": "application/json" },
      redirect: "error", credentials: "omit",
      body: JSON.stringify({ api_key: apiKey, distinct_id: this.#id, ...body }),
      signal: AbortSignal.any([active.signal, AbortSignal.timeout(5000)]),
    };
    const request = this.#options.request ?? fetch;
    try {
      return await request(host + path, options);
    } catch {
      // Drop failed requests. Never retry, queue or redirect analytics.
      return;
    }
  }

  #capture(event: Metric, fields: Record<string, string | boolean | number> = {}): void {
    if (!this.#active) return;
    const { version } = this.#options;
    const channel = releaseChannel(version);
    void this.#post("/i/v0/e/", { event, properties: {
      $process_person_profile: false, $geoip_disable: true, $ip: null,
      platform: process.platform, app_version: channel ? version : "development",
      channel: !this.#options.packaged ? "source" : channel === "latest" ? "stable" : channel ?? "development", ...fields,
    } }).then((response) => response?.body?.cancel()).catch(() => undefined);
  }

  async #refresh(): Promise<void> {
    const active = this.#active;
    const response = await this.#post("/flags/?v=2", { geoip_disable: true });
    if (!response?.ok) return;
    try {
      const data = await response.json();
      if (!active || this.#active !== active || data?.errorsWhileComputingFlags || !data?.flags) return;
      for (const key of flags) {
        const enabled = data.flags[key]?.enabled;
        if (typeof enabled === "boolean") this.#flags.set(key, enabled);
        // PostHog omits an inactive flag from a successful evaluation.
        else if (!(key in data.flags)) this.#flags.set(key, false);
      }
    } catch { /* Retain last valid in-memory decisions while offline. */ }
  }

  allows(key: Flag): boolean {
    const enabled = this.#flags.get(key);
    if (enabled === undefined) return true; // Existing local behavior without analytics.
    if (this.#exposed.get(key) !== enabled) {
      this.#exposed.set(key, enabled);
      this.#capture("$feature_flag_called", { $feature_flag: key, $feature_flag_response: enabled });
    }
    return enabled;
  }

  feature(feature: Feature): void {
    if (features.includes(feature)) this.#capture("feature_used", { feature });
  }
  sessionFailed(provider: ProviderId): void {
    this.#capture("agent_session_failed", { provider: PROVIDER_IDS.includes(provider) ? provider : "other" });
  }
  crash(): void { this.#capture("renderer_crashed"); }

  // A session owns its own counters. Never serialize an AgentEvent, even for
  // errors, and don't forward session/turn IDs, arguments, custom model names or paths.
  session(provider: ProviderId, resumed: boolean): (event: AgentEvent) => void {
    const label = PROVIDER_IDS.includes(provider) ? provider : "other";
    let active = this.#active;
    let usage = new TokenAccounting(provider, resumed);
    let turn: { id: string | undefined; tools: number; approvals: number; failures: number } | undefined;
    return (event) => {
      if (!this.#active || event.subagentId !== undefined) return;
      if (this.#active !== active) {
        active = this.#active;
        usage = new TokenAccounting(provider, true);
        turn = undefined;
      }
      if (event.type === "session.error") this.sessionFailed(provider);
      if (event.type === "turn.started") {
        turn = { id: event.turnId, tools: 0, approvals: 0, failures: 0 };
        this.#capture("agent_turn_started", { provider: label });
        return;
      }
      if (!turn || (event.turnId !== undefined && turn.id !== event.turnId)) return;
      if (event.type === "tool.started") turn.tools++;
      if (event.type === "tool.completed" && event.outcome === "error") turn.failures++;
      if (event.type === "permission.requested") turn.approvals++;
      if (event.type !== "turn.completed" && event.type !== "turn.failed") return;
      if (event.type === "turn.failed" && event.error.code === "QUEUE_CANCELED") return;
      const result = event.type === "turn.completed" ? event.result : undefined;
      const reason = result?.stopReason;
      const outcome = reason === "completed" || reason === "interrupted" || reason === "error" || reason === "limit"
        ? reason : "failed";
      this.#capture("agent_turn_finished", {
        provider: label, outcome, tools_used: turn.tools, tool_errors: turn.failures,
        approval_requests: turn.approvals, ...usage.finish(result?.usage),
      });
      turn = undefined;
    };
  }
}
