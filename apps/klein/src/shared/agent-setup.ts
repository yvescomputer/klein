// The fixed commands that install each agent and sign in to it. The window shows
// one and asks; main looks the same one up here and runs nothing else.
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import { antigravityHasLogin } from "./provider-accounts.js";

export type SetupAction = "install" | "signIn";

export interface AgentRecipe {
  /** The account people have, which isn't always the name of the program Klein drives. */
  account: string;
  install: string;
  /** Windows PowerShell's, where the other one is for sh. */
  windowsInstall?: string;
  /** What a person types in a terminal: a command, then anything to enter inside it. */
  signIn: string[];
  /**
   * The provider's own sites its sign-in page may be on. Set only where the
   * sign-in finishes in the browser: Klein runs those itself and never sees a
   * password or key. The others ask questions in a terminal.
   */
  signInHosts?: string[];
}

export const AGENT_SETUP: Record<ProviderId, AgentRecipe> = {
  codex: {
    account: "ChatGPT",
    install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    windowsInstall: "irm https://chatgpt.com/codex/install.ps1 | iex",
    signIn: ["codex login"],
    signInHosts: ["openai.com", "chatgpt.com"],
  },
  claude: {
    account: "Claude",
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    windowsInstall: "irm https://claude.ai/install.ps1 | iex",
    signIn: ["claude auth login"],
    signInHosts: ["claude.ai", "claude.com", "anthropic.com"],
  },
  cursor: {
    account: "Cursor",
    install: "curl https://cursor.com/install -fsS | bash",
    windowsInstall: "irm 'https://cursor.com/install?win32=true' | iex",
    signIn: ["agent login"],
    signInHosts: ["cursor.com", "x.ai", "grok.com"],
  },
  antigravity: {
    account: "Google",
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    windowsInstall: "irm https://antigravity.google/cli/install.ps1 | iex",
    signIn: ["agy"],
    signInHosts: ["accounts.google.com", "antigravity.google"],
  },
  opencode: { account: "OpenCode", install: "npm i -g opencode-ai", signIn: ["opencode auth login"] },
  pi: { account: "Pi", install: "npm i -g @earendil-works/pi-coding-agent", signIn: ["pi", "/login"] },
};

/** The accounts most people have, first. */
export const ACCOUNT_ORDER = Object.keys(AGENT_SETUP) as ProviderId[];

export function installCommand(provider: ProviderId, platform: string | undefined): string {
  const recipe = AGENT_SETUP[provider];
  return (platform === "win32" ? recipe.windowsInstall : undefined) ?? recipe.install;
}

/** Cursor's CLI is `agent`, or only `cursor-agent` where that name was taken or came first. */
export function signInSteps(status: Pick<ProviderStatus, "provider" | "path" | "version">): string[] {
  const steps = AGENT_SETUP[status.provider].signIn;
  if (status.provider === "antigravity" && antigravityHasLogin(status)) return ["agy login"];
  return status.provider === "cursor" && /[\\/]cursor-agent(?:\.\w+)?$/.test(status.path ?? "")
    ? ["cursor-agent login"]
    : steps;
}

/** The one command Klein may run for this step here; undefined when it's for a terminal. */
export function setupCommand(
  action: SetupAction,
  status: Pick<ProviderStatus, "provider" | "path" | "version">,
  platform: string | undefined,
): string | undefined {
  if (action === "install") return installCommand(status.provider, platform);
  const [step] = signInSteps(status);
  // Started without a terminal, `agy` alone has nowhere to ask.
  return AGENT_SETUP[status.provider].signInHosts === undefined || step === "agy" ? undefined : step;
}

export interface AgentSetupRequest {
  provider: ProviderId;
  action: SetupAction;
  /** The command that was on screen when the person agreed to it. */
  command: string;
}

export interface AgentSetupState extends AgentSetupRequest {
  /** `checking`: the command ended well, and Klein is looking whether it worked. */
  status: "running" | "checking" | "done" | "failed" | "stopped";
  /** The newest of what it printed. Shown on request, never saved. */
  output: string;
  /** The provider's sign-in page, for when the browser didn't open by itself. */
  url?: string;
  error?: string;
}

export interface AgentSetupApi {
  state(): Promise<AgentSetupState | null>;
  /** Runs the command that was confirmed; refuses one that isn't what Klein would run. */
  start(request: AgentSetupRequest): Promise<void>;
  stop(): Promise<void>;
  subscribe(listener: (state: AgentSetupState) => void): () => void;
  /** Asks an agent that detection can't tell about. Undefined when it won't say. */
  signedIn(provider: ProviderId): Promise<boolean | undefined>;
  /** Makes the next look for agents a real one, not the answer from a moment ago. */
  forget(): Promise<void>;
}
