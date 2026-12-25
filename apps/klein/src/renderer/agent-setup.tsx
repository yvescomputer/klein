// Whether an agent is ready to start a chat, and how to get one that isn't going.
import { useState } from "react";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { Button, ItemButton } from "./controls.js";
import { Loader2 } from "./icons/index.js";
import { PROVIDER_LABELS } from "./state.js";

/** Signed in or not knowing otherwise: an agent a chat can start with. */
export function agentReady(status: ProviderStatus): boolean {
  return status.installed && status.authenticated !== false;
}

/** How each agent is installed and signed into, for when none is ready. */
export const AGENT_SETUP: Record<ProviderId, { install: string; signIn: string[] }> = {
  claude: { install: "npm i -g @anthropic-ai/claude-code", signIn: ["claude", "/login"] },
  codex: { install: "npm i -g @openai/codex", signIn: ["codex login"] },
  opencode: { install: "npm i -g opencode-ai", signIn: ["opencode auth login"] },
  cursor: { install: "curl https://cursor.com/install -fsS | bash", signIn: ["agent login"] },
  pi: { install: "npm i -g @earendil-works/pi-coding-agent", signIn: ["pi", "/login"] },
  antigravity: { install: "curl -fsSL https://antigravity.google/cli/install.sh | bash", signIn: ["agy"] },
};

/** Cursor's and Antigravity's scripts are for sh; Windows gets their PowerShell ones. */
const WINDOWS_INSTALL: Partial<Record<ProviderId, string>> = {
  cursor: "irm 'https://cursor.com/install?win32=true' | iex",
  antigravity: "irm https://antigravity.google/cli/install.ps1 | iex",
};

/** The step that gets an agent going: its install command, else how to sign in. */
export function agentSteps(status: ProviderStatus): string[] {
  if (status.installed) return AGENT_SETUP[status.provider].signIn;
  const windows = document.body.dataset["platform"] === "win32";
  return [(windows ? WINDOWS_INSTALL[status.provider] : undefined) ?? AGENT_SETUP[status.provider].install];
}

export function AgentStep({ status }: { status: ProviderStatus }) {
  const steps = agentSteps(status);
  return (
    <>
      {steps.map((step, index) => (
        <span key={step}>
          {index > 0 && ", then "}
          <code>{step}</code>
        </span>
      ))}
    </>
  );
}

/**
 * What to do when no agent on a connection is ready: each one's install or
 * sign-in step, and a way to look again once that's done.
 */
export function AgentHelp({
  providers,
  onRecheck,
}: {
  providers: readonly ProviderStatus[];
  onRecheck: (() => Promise<void>) | undefined;
}) {
  const [checking, setChecking] = useState(false);
  return (
    <div className="agent-help">
      <div className="agent-help-title">
        {providers.length === 0 ? "No agents reachable on this connection." : "No agent is ready to start a chat."}
      </div>
      {providers.length > 0 && (
        <dl className="agent-help-steps">
          {providers.map((status) => (
            <div className="agent-help-step" key={status.provider}>
              <dt>
                <BrandIcon brand={PROVIDER_BRANDS[status.provider]} size={14} />
                {PROVIDER_LABELS[status.provider]}
              </dt>
              <dd>{agentReady(status) ? "Ready" : <AgentStep status={status} />}</dd>
            </div>
          ))}
        </dl>
      )}
      {onRecheck !== undefined && (
        <Button
          size="sm"
          className="agent-help-recheck"
          data-menu-item
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void onRecheck().finally(() => setChecking(false));
          }}
        >
          {checking ? <Loader2 className="spin" size={12} /> : null}
          {checking ? "Checking…" : "Check again"}
        </Button>
      )}
    </div>
  );
}

/** "Check again" as a picker row, for the agent list. */
export function RecheckRow({ onRecheck }: { onRecheck: () => Promise<void> }) {
  const [checking, setChecking] = useState(false);
  return (
    <ItemButton
      kind="row"
      className="picker-row picker-more"
      data-menu-item
      disabled={checking}
      onClick={() => {
        setChecking(true);
        void onRecheck().finally(() => setChecking(false));
      }}
    >
      <span className="picker-row-label">{checking ? "Checking…" : "Check again"}</span>
      {checking && <Loader2 className="spin" size={12} />}
    </ItemButton>
  );
}
