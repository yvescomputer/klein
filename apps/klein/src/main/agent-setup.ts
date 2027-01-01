// Installs an agent or signs in to it from the welcome. Only the commands in
// shared/agent-setup.ts ever run, one at a time, and only as confirmed. Sign-in
// happens on the provider's page in the browser: nothing typed in Klein reaches
// the command, and what it prints is neither logged nor saved.
import { execFile, spawn as spawnProcess, type ChildProcess } from "node:child_process";
import { delimiter, dirname } from "node:path";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import {
  AGENT_SETUP,
  setupCommand,
  type AgentSetupRequest,
  type AgentSetupState,
  type SetupAction,
} from "../shared/agent-setup.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";

const OUTPUT_MAX = 20_000;
const FLUSH_MS = 120;
const STOP_GRACE_MS = 3_000;
const TIME_LIMIT_MS: Record<SetupAction, number> = { install: 20 * 60_000, signIn: 10 * 60_000 };

/** These don't say in detection, but have a command that does. */
const ASKED: readonly ProviderId[] = ["claude", "antigravity"];

export interface AgentSetupOptions {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  /** Looks for the agents now, not from a cache. */
  detect: () => Promise<ProviderStatus[]>;
  emit: (state: AgentSetupState) => void;
  /** Windows: the user's PATH as saved, which an installer may just have changed. */
  userPath?: () => Promise<string>;
  spawn?: typeof spawnProcess;
  /** Whether Claude Code has an account, from its own status command. */
  claudeStatus?: (path: string) => Promise<string>;
  /** Whether Antigravity has one. */
  antigravityStatus?: () => Promise<boolean | undefined>;
}

/** How a fixed command is started: through the shell it was written for. */
export function setupSpawn(command: string, platform: NodeJS.Platform): { file: string; args: string[] } {
  return platform === "win32"
    ? { file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command] }
    : { file: "/bin/sh", args: ["-c", command] };
}

/** The last whole address in the output that is on one of the provider's own sites. */
export function signInUrl(output: string, hosts: readonly string[]): string | undefined {
  // Only one with something after it: the rest of the last one may still be on its way.
  // oxlint-disable-next-line no-control-regex
  const links = output.match(/https:\/\/[^\s\x00-\x1f\x7f"'<>]+(?=[\s\x00-\x1f])/g) ?? [];
  return links.findLast((link) => {
    const url = URL.canParse(link) ? new URL(link) : undefined;
    return url !== undefined && url.username === "" && url.password === "" && url.port === ""
      && hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  });
}

/** Ends a command and whatever it started: gently, then not. */
export function endProcess(child: ChildProcess, platform: NodeJS.Platform, running: () => boolean): void {
  if (child.pid === undefined) return;
  if (platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, name);
    } catch {
      // Already gone.
    }
  };
  signal("SIGTERM");
  setTimeout(() => {
    if (running()) signal("SIGKILL");
  }, STOP_GRACE_MS).unref();
}

function claudeAuthStatus(path: string): Promise<string> {
  return new Promise((resolve) => {
    // It leaves with 1 when signed out and still prints its answer.
    execFile(path, ["auth", "status", "--json"], { timeout: 8_000, windowsHide: true }, (_error, stdout) => resolve(stdout));
  });
}

export class AgentSetup {
  #state: AgentSetupState | null = null;
  #child: ChildProcess | undefined;
  #busy = false;
  #stopped = false;
  #timer: NodeJS.Timeout | undefined;
  #flush: NodeJS.Timeout | undefined;

  constructor(private readonly options: AgentSetupOptions) {}

  get state(): AgentSetupState | null {
    return this.#state;
  }

  get installing(): boolean {
    return this.#busy && this.#state?.action === "install";
  }

  async start(request: AgentSetupRequest): Promise<void> {
    const { provider, action, command } = request;
    if (!Object.hasOwn(AGENT_SETUP, provider) || (action !== "install" && action !== "signIn")) {
      throw new Error("Klein doesn't know that setup step.");
    }
    if (this.#busy) throw new Error("Another setup step is still running.");
    this.#busy = true;
    this.#stopped = false;
    try {
      const status = await this.#look(provider);
      if (action === "signIn" && !status.installed) throw new Error(`${PROVIDER_LABELS[provider]} isn't installed yet.`);
      if (setupCommand(action, status, this.options.platform) !== command) {
        throw new Error("The command changed. Check it and try again.");
      }
      this.#state = null;
      this.#set({ provider, action, command, status: "running", output: "" });
      // Stopped, or quit, while Klein was still looking.
      if (this.#stopped) return this.#end({ status: "stopped" });
      this.#run(status);
    } catch (error) {
      this.#busy = false;
      throw error;
    }
  }

  stop(): void {
    if (!this.#busy) return;
    this.#stopped = true;
    this.#kill();
  }

  /** Claude Code and Antigravity: the others say in detection, or can't without starting a session. */
  async signedIn(provider: ProviderId): Promise<boolean | undefined> {
    return ASKED.includes(provider) ? this.#signedIn(await this.#look(provider)) : undefined;
  }

  dispose(): void {
    this.stop();
  }

  async #look(provider: ProviderId): Promise<ProviderStatus> {
    return (await this.options.detect()).find((status) => status.provider === provider) ?? { provider, installed: false };
  }

  async #signedIn(status: ProviderStatus): Promise<boolean | undefined> {
    if (!status.installed || status.path === undefined) return undefined;
    if (status.provider === "antigravity") return this.options.antigravityStatus?.().catch(() => undefined);
    return status.provider === "claude" ? this.#claudeSignedIn(status.path) : undefined;
  }

  async #claudeSignedIn(path: string): Promise<boolean | undefined> {
    try {
      const answer = JSON.parse(await (this.options.claudeStatus ?? claudeAuthStatus)(path)) as { loggedIn?: unknown };
      return typeof answer.loggedIn === "boolean" ? answer.loggedIn : undefined;
    } catch {
      // An older Claude Code has no such command.
      return undefined;
    }
  }

  #run(status: ProviderStatus): void {
    const { action, command, provider } = this.#state!;
    const { platform, home } = this.options;
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = this.options.env;
    // The agent Klein found may be in a folder that isn't on PATH.
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    if (status.path !== undefined) env[pathKey] = [dirname(status.path), env[pathKey]].filter(Boolean).join(delimiter);
    const { file, args } = setupSpawn(command, platform);
    const child = (this.options.spawn ?? spawnProcess)(file, args, {
      cwd: home,
      // No terminal to ask in: installers skip their questions and colors.
      env: { ...env, CODEX_NON_INTERACTIVE: "1", NO_COLOR: "1", TERM: "dumb" },
      detached: platform !== "win32",
      windowsHide: true,
      // Sign-in keeps an input that stays silent. Closed, some take it as an answer and give up.
      stdio: [action === "signIn" ? "pipe" : "ignore", "pipe", "pipe"],
    });
    this.#child = child;
    child.stdin?.on("error", () => undefined);
    const hosts = AGENT_SETUP[provider].signInHosts;
    const read = (chunk: string) => {
      const state = this.#state!;
      state.output = (state.output + chunk).slice(-OUTPUT_MAX);
      const url = action === "signIn" && hosts !== undefined ? signInUrl(state.output, hosts) : undefined;
      if (url !== undefined) state.url = url;
      this.#flush ??= setTimeout(() => {
        this.#flush = undefined;
        this.#set({});
      }, FLUSH_MS);
    };
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", read);
    let timedOut = false;
    this.#timer = setTimeout(() => {
      timedOut = true;
      this.#kill();
    }, TIME_LIMIT_MS[action]);
    let settled = false;
    const settle = (code: number | null, failure?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(this.#timer);
      this.#child = undefined;
      if (this.#stopped) return this.#end({ status: "stopped" });
      if (timedOut) return this.#end({ status: "failed", error: "This took too long." });
      if (failure !== undefined || code !== 0) {
        return this.#end({ status: "failed", error: failure ?? this.#explain(code) });
      }
      void this.#verify();
    };
    child.once("error", (error) => settle(null, error.message));
    child.once("close", (code) => settle(code));
  }

  #explain(code: number | null): string {
    const { action, command } = this.#state!;
    if (command.startsWith("npm ") && (code === 127 || code === 9009)) {
      return "Install Node.js from nodejs.org first.";
    }
    return action === "install" ? "The install failed." : "Sign-in didn't finish.";
  }

  /** The command said it worked. Say so only once Klein can see that it did. */
  async #verify(): Promise<void> {
    const { provider, action } = this.#state!;
    this.#set({ status: "checking" });
    try {
      if (action === "install" && this.options.platform === "win32") await this.#adoptUserPath();
      const status = await this.#look(provider);
      if (this.#stopped) return this.#end({ status: "stopped" });
      if (!status.installed) {
        return this.#end({
          status: "failed",
          // A failed download leaves the shell behind the pipe with nothing to do, which it does well.
          error: /^curl: \(\d+\)/m.test(this.#state!.output)
            ? "The download failed. Check your connection."
            : `Klein can't find ${PROVIDER_LABELS[provider]}. Try restarting Klein.`,
        });
      }
      const known = status.authenticated ?? await this.#signedIn(status);
      if (action === "signIn" && known === false) return this.#end({ status: "failed", error: "Sign-in didn't finish." });
      this.#end({ status: "done", output: "" });
    } catch {
      this.#end({ status: "failed", error: "Klein couldn't check that. Check again." });
    }
  }

  async #adoptUserPath(): Promise<void> {
    const saved = await this.options.userPath?.().catch(() => "");
    if (!saved) return;
    const { env } = this.options;
    const have = (env["PATH"] ?? "").split(";");
    const added = saved.split(";").filter((entry) => entry !== "" && !have.includes(entry));
    if (added.length > 0) env["PATH"] = [...have, ...added].join(";");
  }

  #kill(): void {
    const child = this.#child;
    if (child !== undefined) endProcess(child, this.options.platform, () => this.#child === child);
  }

  #end(patch: Partial<AgentSetupState>): void {
    this.#busy = false;
    delete this.#state?.url;
    this.#set(patch);
  }

  #set(patch: Partial<AgentSetupState>): void {
    clearTimeout(this.#flush);
    this.#flush = undefined;
    this.#state = { ...this.#state!, ...patch };
    this.options.emit(this.#state);
  }
}
