// Whether an agent is ready to start a chat, and how to get one that isn't going.
import { useState } from "react";
import type { ProviderStatus } from "@klein-kit/core";
import { installCommand, signInSteps } from "../shared/agent-setup.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { Button, ItemButton } from "./controls.js";
import { Loader2 } from "./icons/index.js";
import { PROVIDER_LABELS } from "./state.js";

export { AGENT_SETUP } from "../shared/agent-setup.js";

/** Signed in or not knowing otherwise: an agent a chat can start with. */
export function agentReady(status: ProviderStatus): boolean {
  return status.installed && status.authenticated !== false;
}

/** Klein knows this one is signed in. Some agents don't say until a chat starts. */
export function agentConfirmed(status: ProviderStatus): boolean {
  return status.installed && status.authenticated === true;
}

/** The step that gets an agent going: its install command, else how to sign in. */
export function agentSteps(status: ProviderStatus): string[] {
  return status.installed ? signInSteps(status) : [installCommand(status.provider, document.body.dataset["platform"])];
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
  onSetUp,
}: {
  providers: readonly ProviderStatus[];
  onRecheck: (() => Promise<void>) | undefined;
  /** Opens the guided setup, for agents on this computer. */
  onSetUp?: (() => void) | undefined;
}) {
  const [checking, setChecking] = useState(false);
  return (
    <div className="agent-help">
      <div className="agent-help-title">
        {providers.length === 0 ? "No agents reachable." : "Set up an agent to chat."}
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
      <div className="agent-help-actions">
        {onSetUp !== undefined && (
          <Button size="sm" onClick={onSetUp}>Connect an account</Button>
        )}
        {onRecheck !== undefined && (
          <Button
            size="sm"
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
