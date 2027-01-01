// Getting a chat going again from where it stopped: what went wrong in one
// plain line, and the one or two things that help. The agent's own words, and
// what only sometimes helps, wait behind "Show details".
// Nothing here acts by itself: no other model, agent or account is picked, and
// a message goes out again only when its button is pressed. (The engine goes on
// with the next account by itself, where that is the setting; then nothing failed.)
import { createContext, useId, useState, type ReactNode } from "react";
import type { ProviderId, ProviderStatus, RateLimit } from "@klein-kit/core";
import { agentReady, agentSteps } from "./agent-setup.js";
import { CHOOSE_MODEL_EVENT } from "./composer-extras.js";
import { Button } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { revealId, useReveal } from "./find-reveal.js";
import { canSignIn, isFree } from "../shared/provider-accounts.js";
import { useStanding } from "./account-standing.js";
import { useMinuteClock } from "./hooks.js";
import { Loader2 } from "./icons/index.js";
import { showMachines } from "./machine-status.js";
import { usePlanWindows } from "./plan-limits.js";
import { isBrief, saidReset, spentLimit, startProblem, type Problem, type SpentLimit } from "./problems.js";
import { PROVIDER_LABELS } from "./state.js";
import { openAccounts } from "./open-accounts.js";

/** Opens the welcome, which has every agent's install and sign-in steps. */
export const SETUP_EVENT = "klein:welcome";

/** The agent a chat runs on, as far as putting it right needs to know. */
export interface RecoveryAgent {
  provider: ProviderId;
  /** What was last found about it on its computer; undefined when that isn't known. */
  status: ProviderStatus | undefined;
  /** The server it runs on; undefined on this computer. */
  machine: string | undefined;
  /** The same as its connection; left out, this computer. */
  connectionId?: string | undefined;
  /** That server is out of reach now. */
  offline?: boolean;
  model: string | null;
  limits?: readonly RateLimit[] | undefined;
  /** The model picker can be opened now. */
  canChooseModel: boolean;
  /** Another agent is already chosen for the next message. */
  next?: ProviderId | undefined;
  /** The provider account the chat runs on, of several. */
  account?: string | undefined;
  /** A turn that stopped goes on with this account, from where it stopped. */
  onContinueWith?: ((account: string) => void) | undefined;
  /** Look at the agent again, after it was installed or signed into. */
  onRecheck?: (() => Promise<void>) | undefined;
}

/** The agent of the chat whose thread this is, for its failure's row. */
export const RecoveryContext = createContext<RecoveryAgent | undefined>(undefined);

/** What kept this agent from starting, or a message from reaching it. */
export function agentStartProblem(message: string, agent: RecoveryAgent): Problem | undefined {
  return startProblem(message, agent.machine !== undefined ? { offline: agent.offline === true } : undefined);
}

/** The whole of it in a line. On a server, installing and signing in go on with their command. */
function titleOf(problem: Problem, agent: RecoveryAgent, spent: SpentLimit | undefined, message: string | undefined, account?: string): string {
  const name = PROVIDER_LABELS[agent.provider];
  switch (problem) {
    case "install":
      return `${name} isn't installed.`;
    case "sign-in":
      return `${name} is signed out.`;
    case "model":
      return "This model isn't available.";
    case "limit": {
      const limit = spent === undefined ? "plan limit" : `${spent.name[0]!.toLowerCase()}${spent.name.slice(1)}`;
      if (spent?.passed === true) return `${name}'s ${limit} should have reset by now.`;
      const used = `${name}'s ${limit}${account !== undefined ? ` on ${account}` : ""} is used up.`;
      const said = message !== undefined ? saidReset(message) : undefined;
      const resets = spent?.resets ?? said;
      if (resets === undefined) return used;
      // "In 2 hours" in its message counts from when it was said, which may be a while ago.
      if (spent?.resets === undefined && /\bin\s+(?:\d|an?\b)/i.test(resets)) return `${used} It said “${resets}”.`;
      return `${used} ${resets[0]!.toUpperCase()}${resets.slice(1)}.`;
    }
    case "credits":
      return `${name} is out of credits.`;
    case "context":
      return "This chat is too long. Start a new one, or choose a model with more room.";
    case "busy":
      return `${name} is busy. Try again in a minute.`;
    case "network":
      return `${name} couldn't connect. Check the internet connection${agent.machine !== undefined ? ` on ${agent.machine}` : ""}.`;
    case "server":
      return `Can't reach ${agent.machine ?? "the server"}.`;
  }
}

/** A disclosure for what someone looking into a failure needs: its button, and the panel with `text` and `more` it opens. */
export function useDetails(text: string | undefined, { findId, more }: { findId?: string | undefined; more?: ReactNode } = {}): { toggle: ReactNode; panel: ReactNode } {
  const [open, setOpen] = useState(false);
  const id = useId();
  useReveal(findId !== undefined ? revealId.details(findId) : undefined, () => setOpen(true));
  if (text === undefined && !more) return { toggle: null, panel: null };
  return {
    toggle: (
      <Button size="sm" variant="ghost" aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide details" : "Show details"}
      </Button>
    ),
    panel: open && (
      <div className="recovery-details" id={id}>
        {text !== undefined && (
          <div className="recovery-raw">
            <div className="recovery-message" data-find={findId}>{text}</div>
            <CopyButton size="sm" label="Copy details" text={text} />
          </div>
        )}
        {more}
      </div>
    ),
  };
}

/** Looks at the agent again, and says what it found. */
function Recheck({ agent }: { agent: RecoveryAgent }) {
  const [look, setLook] = useState<"none" | "looking" | "looked">("none");
  const { status, onRecheck } = agent;
  if (onRecheck === undefined) return null;
  const recheck = () => {
    if (look === "looking") return;
    setLook("looking");
    void onRecheck().finally(() => setLook("looked"));
  };
  const found = look !== "looked" ? ""
    : status === undefined ? "Couldn't check"
      : !status.installed ? "Still not found"
        : !agentReady(status) ? "Still signed out"
          : status.authenticated === true ? "Signed in"
            : "Installed";
  return (
    <>
      {/* Not disabled while it looks: that would drop the focus. */}
      <Button size="sm" aria-disabled={look === "looking"} onClick={recheck}>
        {look === "looking" && <Loader2 aria-hidden="true" className="spin" size={12} />}
        {look === "looking" ? "Checking…" : "Check again"}
      </Button>
      <span className="recovery-found" role="status">{found}</span>
    </>
  );
}

/** What to run to install or sign in. */
function Command({ problem, agent }: { problem: "install" | "sign-in"; agent: RecoveryAgent }) {
  // Signed out is what the error said, whatever was found before it.
  const steps = agentSteps({ ...(agent.status ?? { provider: agent.provider }), installed: problem !== "install" });
  return (
    <>
      {"Run "}
      {steps.map((step, index) => (
        <span key={step}>
          {index > 0 && ", then "}
          <code>{step}</code>
          {index === 0 && <CopyButton size="sm" label="Copy command" text={step} />}
        </span>
      ))}
      {` in a terminal${agent.machine !== undefined ? ` on ${agent.machine}` : ""}.`}
    </>
  );
}

/**
 * A failure and the way on. `message` is the agent's own, `children` the button
 * its place already has (Retry, Try again).
 */
export function Recovery({ problem, agent, message, findId, before, title, children }: {
  /** Undefined when the message isn't recognised: a brief one then is the line. */
  problem: Problem | undefined;
  agent: RecoveryAgent;
  message?: string;
  /** The message's segment for find in chat, which opens the details for a match there. */
  findId?: string;
  /** What the turn did before it failed. */
  before?: string | undefined;
  /** In place of the usual one: where nothing has failed yet, or for a long message nobody recognised. */
  title?: string | undefined;
  children?: ReactNode;
}) {
  useMinuteClock();
  const capped = problem === "limit" || problem === "busy";
  const plans = usePlanWindows(problem === "limit", agent.machine === undefined);
  const spent = capped ? spentLimit(agent.limits, problem === "limit" ? plans[agent.provider] : undefined, agent.model) : undefined;
  // "Too many requests" with a limit used up is that limit.
  const shown = problem === "busy" && spent !== undefined ? "limit" : problem;
  const setup = shown === "install" || shown === "sign-in" ? shown : undefined;
  const byAccount = shown === "limit" || shown === "credits" || shown === "sign-in";
  const standing = useStanding(byAccount && children !== undefined && agent.onContinueWith !== undefined ? agent.provider : undefined, { anew: true, connectionId: agent.connectionId });
  const accounts = (standing?.accounts.length ?? 0) > 1 ? standing!.accounts : [];
  const current = accounts.find((account) => account.id === agent.account) ?? accounts.find((account) => account.preferred);
  const now = Date.now();
  // The one picked since it stopped, or the next with something left.
  const free = accounts.filter((account) => isFree(account, now) && (shown !== "sign-in" || account !== current));
  const onward = free.find((account) => account === current) ?? free[0];
  const otherModel = shown === "model" || shown === "limit" || shown === "credits" || shown === "context";
  const said = shown === undefined && message !== undefined && isBrief(message);
  // The welcome sets up the agents of this computer only. Elsewhere there is the command.
  const guided = setup !== undefined && agent.machine === undefined;
  const command = setup !== undefined && <Command agent={agent} problem={setup} />;
  const recheck = setup !== undefined && agent.onRecheck !== undefined && <Recheck agent={agent} />;
  // Setup looks by itself, and trying again finds out; looking again leads only where neither is there.
  const recheckLeads = !guided && children === undefined;
  const more = (guided || shown === "limit" || onward !== undefined || (recheck && !recheckLeads)) && (
    <>
      {guided && <p>{command}</p>}
      {(shown === "limit" || onward !== undefined || (recheck && !recheckLeads)) && (
        <div className="recovery-actions">
          {/* Trying the same account again is the lesser choice then. */}
          {onward !== undefined && children}
          {shown === "limit" && <Button size="sm" onClick={() => window.dispatchEvent(new Event("klein:usage"))}>See usage</Button>}
          {!recheckLeads && recheck}
        </div>
      )}
    </>
  );
  const details = useDetails(said ? undefined : message, { findId: said ? undefined : findId, more });
  const elsewhere = agent.next !== undefined && agent.next !== agent.provider
    ? `Retry stays with ${PROVIDER_LABELS[agent.provider]}. Your next message goes to ${PROVIDER_LABELS[agent.next]}.`
    : undefined;
  return (
    <div className="recovery" data-problem={shown}>
      <div className="recovery-text">
        <p className="recovery-title" {...(said ? { "data-find": findId } : {})}>
          {said ? message : title ?? (shown !== undefined ? titleOf(shown, agent, spent, message, current !== undefined && current !== onward && !isFree(current, now) ? current.name : undefined) : `${PROVIDER_LABELS[agent.provider]} stopped with an error.`)}
          {!guided && command && <>{" "}{command}</>}
        </p>
        {before !== undefined && onward === undefined && <p className="recovery-note">A retry may repeat its {before}.</p>}
        {elsewhere !== undefined && <p className="recovery-note">{elsewhere}</p>}
      </div>
      <div className="recovery-actions">
        {onward !== undefined && (
          <Button size="sm" variant="primary" onClick={() => agent.onContinueWith!(onward.id)}>Continue with {onward.name}</Button>
        )}
        {onward === undefined && (shown === "limit" || shown === "credits") && agent.machine === undefined && canSignIn(agent.provider) && (
          <Button size="sm" onClick={() => openAccounts(agent.provider)}>Add another account</Button>
        )}
        {otherModel && agent.canChooseModel && (
          <Button size="sm" onClick={() => window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT))}>Choose a model</Button>
        )}
        {shown === "server" && (
          <Button size="sm" onClick={() => showMachines()}>Open Machines</Button>
        )}
        {guided && (
          <Button size="sm" onClick={() => window.dispatchEvent(new Event(SETUP_EVENT))}>Open setup</Button>
        )}
        {onward === undefined && children}
        {recheckLeads && recheck}
        {details.toggle}
      </div>
      {details.panel}
    </div>
  );
}
