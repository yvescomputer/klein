// Getting a chat going again from where it stopped: what went wrong in plain
// words, the agent's own words under it, and the one or two things that help.
// Nothing here acts by itself: no other model, agent or account is picked, and
// a message goes out again only when its button is pressed.
import { createContext, useState, type ReactNode } from "react";
import type { ProviderId, ProviderStatus, RateLimit } from "@klein-kit/core";
import { agentReady, agentSteps } from "./agent-setup.js";
import { CHOOSE_MODEL_EVENT } from "./composer-extras.js";
import { Button } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { useMinuteClock } from "./hooks.js";
import { Loader2 } from "./icons/index.js";
import { showMachines } from "./machine-status.js";
import { usePlanWindows } from "./plan-limits.js";
import { spentLimit, startProblem, type Problem, type SpentLimit } from "./problems.js";
import { PROVIDER_LABELS } from "./state.js";

/** Opens the welcome, which has every agent's install and sign-in steps. */
export const SETUP_EVENT = "klein:welcome";

/** The agent a chat runs on, as far as putting it right needs to know. */
export interface RecoveryAgent {
  provider: ProviderId;
  /** What was last found about it on its computer; undefined when that isn't known. */
  status: ProviderStatus | undefined;
  /** The server it runs on; undefined on this computer. */
  machine: string | undefined;
  /** That server is out of reach now. */
  offline?: boolean;
  model: string | null;
  limits?: readonly RateLimit[] | undefined;
  /** The model picker can be opened now. */
  canChooseModel: boolean;
  /** Another agent is already chosen for the next message. */
  next?: ProviderId | undefined;
  /** Look at the agent again, after it was installed or signed into. */
  onRecheck?: (() => Promise<void>) | undefined;
}

/** The agent of the chat whose thread this is, for its failure's row. */
export const RecoveryContext = createContext<RecoveryAgent | undefined>(undefined);

/** What kept this agent from starting, or a message from reaching it. */
export function agentStartProblem(message: string, agent: RecoveryAgent): Problem | undefined {
  return startProblem(message, agent.machine !== undefined ? { offline: agent.offline === true } : undefined);
}

function titleOf(problem: Problem, agent: RecoveryAgent, spent: SpentLimit | undefined): string {
  const name = PROVIDER_LABELS[agent.provider];
  switch (problem) {
    case "install":
      return `${name} isn't installed on ${agent.machine ?? "this computer"}.`;
    case "sign-in":
      return `${name} needs you to sign in${agent.machine !== undefined ? ` on ${agent.machine}` : ""}.`;
    case "model":
      return "This model isn't available to your account.";
    case "limit":
      return spent === undefined ? `${name}'s plan limit is used up.`
        : `${name}'s ${spent.name[0]!.toLowerCase()}${spent.name.slice(1)} ${spent.passed ? "ran out, and should have reset by now"
          : `is used up${spent.resets !== undefined ? `. It ${spent.resets}` : ""}`}.`;
    case "credits":
      return `${name} is out of credits.`;
    case "context":
      return "This chat is too long for its model.";
    case "busy":
      return `${name}'s service is busy.`;
    case "network":
      return `The connection to ${name}'s service failed.`;
    case "server":
      return `Klein can't connect to ${agent.machine ?? "the server"}.`;
  }
}

/** What to do about it, where the buttons don't already say. */
function adviceOf(problem: Problem, agent: RecoveryAgent): string | undefined {
  if (agent.next !== undefined && agent.next !== agent.provider) {
    return `Your next message goes to ${PROVIDER_LABELS[agent.next]}. Retry stays with ${PROVIDER_LABELS[agent.provider]}.`;
  }
  switch (problem) {
    case "credits":
      return "Add credits with the provider, or choose another model.";
    case "context":
      return "Start a new chat, or choose a model with more room.";
    case "busy":
      return "Give it a minute before you try again.";
    case "network":
      return `Check the internet connection${agent.machine !== undefined ? ` of ${agent.machine}` : ""}, then try again.`;
    default:
      return undefined;
  }
}

/** Installing or signing in: the steps for a terminal, and what looking again found. */
function SetupSteps({ problem, agent, children }: { problem: "install" | "sign-in"; agent: RecoveryAgent; children?: ReactNode }) {
  const [look, setLook] = useState<"none" | "looking" | "looked">("none");
  const { provider, status, machine, onRecheck } = agent;
  const name = PROVIDER_LABELS[provider];
  // Signed out is what the error said, whatever was found before it.
  const steps = agentSteps({ ...(status ?? { provider }), installed: problem !== "install" });
  const recheck = () => {
    if (look === "looking" || onRecheck === undefined) return;
    setLook("looking");
    void onRecheck().finally(() => setLook("looked"));
  };
  const found = look !== "looked" ? ""
    : status === undefined ? `Klein couldn't check ${name}.`
      : !status.installed ? `Klein still can't find ${name}.`
        : !agentReady(status) ? `${name} still says it isn't signed in.`
          : status.authenticated === true ? `${name} is signed in now.`
            : `${name} is installed. Klein can't see whether it's signed in, so just try it.`;
  return (
    <>
      <p className="recovery-steps">
        {machine === undefined ? "In a terminal, run " : `In a terminal on ${machine}, run `}
        {steps.map((step, index) => (
          <span key={step}>
            {index > 0 && ", then "}
            <code>{step}</code>
          </span>
        ))}
        <CopyButton size="sm" label="Copy command" text={steps[0]!} />
      </p>
      <div className="recovery-actions">
        {onRecheck !== undefined && (
          // Not disabled while it looks: that would drop the focus.
          <Button size="sm" aria-disabled={look === "looking"} onClick={recheck}>
            {look === "looking" && <Loader2 aria-hidden="true" className="spin" size={12} />}
            {look === "looking" ? "Checking…" : "Check again"}
          </Button>
        )}
        {children}
        {/* The welcome lists the agents of this computer only. */}
        {machine === undefined && (
          <Button size="sm" variant="ghost" onClick={() => window.dispatchEvent(new Event(SETUP_EVENT))}>
            Open setup
          </Button>
        )}
        <span className="recovery-found" role="status">{found}</span>
      </div>
    </>
  );
}

/**
 * A failure and the way on. `detail` is the agent's own message; `children` are
 * the buttons its place already has (Retry, Try again), which stay first unless
 * something has to be put right before them.
 */
export function Recovery({ problem, agent, detail, before, title, children }: {
  /** Undefined when the message says all there is: it then stands alone. */
  problem: Problem | undefined;
  agent: RecoveryAgent;
  detail?: ReactNode;
  /** What the turn did before it failed. */
  before?: string | undefined;
  /** In place of the usual one, where nothing has failed yet. */
  title?: string;
  children?: ReactNode;
}) {
  useMinuteClock();
  const capped = problem === "limit" || problem === "busy";
  const plans = usePlanWindows(problem === "limit", agent.machine === undefined);
  const spent = capped ? spentLimit(agent.limits, problem === "limit" ? plans[agent.provider] : undefined, agent.model) : undefined;
  // "Too many requests" with a limit used up is that limit.
  const shown = problem === "busy" && spent !== undefined ? "limit" : problem;
  const advice = shown !== undefined ? adviceOf(shown, agent) : undefined;
  const otherModel = shown === "model" || shown === "limit" || shown === "credits" || shown === "context";
  return (
    <div className="recovery" data-problem={shown}>
      {shown !== undefined && <div className="recovery-title">{title ?? titleOf(shown, agent, spent)}</div>}
      {detail}
      {advice !== undefined && <p className="recovery-advice">{advice}</p>}
      {before !== undefined && (
        <p className="recovery-advice">It {before} before that. They stay as they are, and a retry sends the whole message again.</p>
      )}
      {shown === "install" || shown === "sign-in" ? <SetupSteps agent={agent} problem={shown}>{children}</SetupSteps> : (
        <div className="recovery-actions">
          {otherModel && agent.canChooseModel && (
            <Button size="sm" onClick={() => window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT))}>Choose a model</Button>
          )}
          {children}
          {shown === "limit" && (
            <Button size="sm" variant="ghost" onClick={() => window.dispatchEvent(new Event("klein:usage"))}>See usage</Button>
          )}
          {shown === "server" && (
            <Button size="sm" variant="ghost" onClick={() => showMachines({ section: "Connections" })}>Open connections</Button>
          )}
        </div>
      )}
    </div>
  );
}
