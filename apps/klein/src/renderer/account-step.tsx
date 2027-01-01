// The welcome's second step: the accounts people know, and what it takes to use
// each one here. Klein runs an install or sign-in only after showing its command.
import { useEffect, useId, useRef, useState } from "react";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import {
  ACCOUNT_ORDER,
  AGENT_SETUP,
  installCommand,
  setupCommand,
  signInSteps,
  type AgentSetupApi,
  type AgentSetupState,
  type SetupAction,
} from "../shared/agent-setup.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import { canSignIn, isUnfinished, type AccountSignIn } from "../shared/provider-accounts.js";
import { agentConfirmed, agentReady } from "./agent-setup.js";
import { parseAnsi } from "./ansi.js";
import { BrandIcon, type BrandId } from "./brand-icons.js";
import { Button, ButtonLink, Disclosure, Radio } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { Facts } from "./facts.js";
import { Check, ExternalLink, Loader2, Plus, RefreshCw } from "./icons/index.js";
import { useSeveralAccounts } from "./account-standing.js";
import { AccountRows, SwitchingRow, useAccountList, useSignIn } from "./provider-accounts.js";

const ACCOUNT_BRANDS: Record<ProviderId, BrandId> = {
  codex: "openai",
  claude: "claude",
  cursor: "cursor",
  antigravity: "gemini",
  opencode: "opencode",
  pi: "pi",
};

/** Detection can't tell for these; they say when asked. */
const ASKED: ReadonlySet<ProviderId> = new Set(["claude", "antigravity"]);

/** Coming back to Klein looks again, but not on every glance. */
const FOCUS_MS = 3_000;

export const accountName = (provider: ProviderId) => AGENT_SETUP[provider].account;

const busy = (state: AgentSetupState | null) => state?.status === "running" || state?.status === "checking";

export interface Accounts {
  /** Null while Klein is still looking for the first time. */
  list: ProviderStatus[] | null;
  setup: AgentSetupState | null;
  start: (provider: ProviderId, action: SetupAction, command: string) => Promise<void>;
  stop: () => void;
}

/** What detection found, plus what Claude Code and Antigravity say themselves about their sign-in, plus the setup step at work. */
export function useAccounts(
  api: AgentSetupApi,
  providers: ProviderStatus[] | null,
  onRecheck: () => Promise<void>,
): Accounts {
  const [known, setKnown] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [setup, setSetup] = useState<AgentSetupState | null>(null);
  const working = useRef(false);
  working.current = busy(setup);
  const recheck = useRef(onRecheck);
  recheck.current = onRecheck;

  useEffect(() => {
    let live = true;
    let heard = false;
    const off = api.subscribe((state) => {
      heard = true;
      setSetup(state);
    });
    // One started before the welcome was closed and opened again.
    void api.state().then((state) => { if (live && !heard && busy(state)) setSetup(state); }, () => undefined);
    return () => { live = false; off(); };
  }, [api]);

  useEffect(() => {
    let live = true;
    for (const { provider, installed, authenticated } of providers ?? []) {
      if (!ASKED.has(provider) || !installed || authenticated !== undefined) continue;
      void api.signedIn(provider).then((answer) => { if (live && answer !== undefined) setKnown((before) => ({ ...before, [provider]: answer })); }, () => undefined);
    }
    return () => { live = false; };
  }, [api, providers]);

  // Set up in a terminal, or signed in on a page: back here, Klein looks by itself.
  useEffect(() => {
    let last = 0;
    const look = () => {
      if (working.current || Date.now() - last < FOCUS_MS) return;
      last = Date.now();
      void recheck.current().catch(() => undefined);
    };
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  return {
    list: providers === null ? null : ACCOUNT_ORDER.flatMap((provider) => {
      const status = providers.find((entry) => entry.provider === provider);
      if (status === undefined) return [];
      const answer = known[provider];
      return status.installed && status.authenticated === undefined && answer !== undefined ? [{ ...status, authenticated: answer }] : [status];
    }),
    setup,
    start: (provider, action, command) => api.start({ provider, action, command }),
    stop: () => void api.stop().catch(() => undefined),
  };
}

export function AccountStep({ accounts, startable, chosen, onChoose, onRecheck, head }: {
  accounts: Accounts;
  /** The accounts a first chat may start with. */
  startable: readonly ProviderStatus[];
  /** The account the first chat starts with; undefined when this leads back to a chat that has one. */
  chosen: ProviderId | undefined;
  onChoose: (provider: ProviderId) => void;
  onRecheck: () => Promise<void>;
  head: (title: string, muted: string) => React.ReactNode;
}) {
  const { list, setup } = accounts;
  const signIn = useSignIn();
  const several = useSeveralAccounts(ACCOUNT_ORDER);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  // Undefined follows the suggestion, null means the person closed it.
  const [choice, setChoice] = useState<ProviderId | null>();
  const ready = startable.some(agentConfirmed);
  const names = startable.map((status) => accountName(status.provider)).join(", ");
  const working = busy(setup) ? setup!.provider : undefined;
  // Nothing ready: the one that only needs signing in is the shortest way.
  const suggested = ready ? undefined : list?.find((status) => status.installed && !agentReady(status))?.provider;
  const open = working ?? (choice === undefined ? suggested : choice);

  const recheck = async () => {
    setChecking(true);
    setFailed(false);
    try {
      await onRecheck();
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="onb-body">
      {ready
        ? head("You’re ready to chat.", chosen === undefined ? "Go back, or connect another account." : "Start now, or connect another account.")
        : head("Which account do you use?", "Pick one to start. You can add others at any time.")}
      <div className="onb-list onb-rise" style={{ "--rise": 1 } as React.CSSProperties}>
        <div className="onb-row onb-row-muted">
          <output>
            {checking || list === null ? (
              <><Loader2 className="spin" size={16} /> Looking for accounts on this computer…</>
            ) : failed || list.length === 0 ? (
              "Couldn’t check your accounts. Try again or set up later."
            ) : ready ? `Signed in to ${names}.`
              : startable.length > 0 ? `${names}: installed. Klein can’t confirm the sign-in until you chat.` : "No account is signed in on this computer yet."}
          </output>
          <Button size="sm" disabled={checking || working !== undefined} onClick={() => void recheck()}>
            <RefreshCw size={14} /> Check again
          </Button>
        </div>
        {list?.map((status, at) => (
          <AccountRow
            key={status.provider}
            accounts={accounts}
            signIn={signIn}
            // One choice is no choice: the button below already names it.
            chosen={chosen !== undefined && startable.length > 1 && startable.includes(status) ? chosen === status.provider : undefined}
            main={!ready}
            open={open === status.provider && !agentConfirmed(status)}
            rise={at}
            status={status}
            switching={several === status.provider}
            onChoose={() => onChoose(status.provider)}
            onToggle={() => setChoice(open === status.provider ? null : status.provider)}
          />
        ))}
      </div>
    </div>
  );
}

function AccountRow({ accounts, signIn, status, switching, chosen, main, open, rise, onChoose, onToggle }: {
  accounts: Accounts;
  /** One more account on its way, of whichever provider. */
  signIn: AccountSignIn | null;
  status: ProviderStatus;
  /** Ask here what happens once an account is used up. It goes for every provider, and is asked once. */
  switching: boolean;
  chosen: boolean | undefined;
  /** Connecting one is the thing to do next; once one is ready, chatting is. */
  main: boolean;
  open: boolean;
  rise: number;
  onChoose: () => void;
  onToggle: () => void;
}) {
  const panelId = useId();
  const { provider } = status;
  const account = accountName(provider);
  const agent = PROVIDER_LABELS[provider];
  const through = agent === account ? "" : `${agent} · `;
  const confirmed = agentConfirmed(status);
  const working = busy(accounts.setup) ? accounts.setup!.provider : undefined;
  const more = confirmed && canSignIn(provider);
  const list = useAccountList(provider, signIn, more);
  const others = list.accounts?.filter((entry) => !isUnfinished(entry)) ?? [];
  // One account is the row itself. From the second on, or while one is added, they are listed.
  const listed = more && (others.length > 1 || list.error !== undefined || signIn?.provider === provider);
  const version = status.version === undefined ? "" : ` ${status.version.replace(/^v/, "")}`;
  const offer = status.installed ? "Sign in" : "Set up";
  return (
    <div className="onb-agent" data-open={open ? "true" : "false"} style={{ "--i": rise } as React.CSSProperties}>
      <div className="onb-row">
        <span className="onb-row-icon"><BrandIcon brand={ACCOUNT_BRANDS[provider]} color size={20} /></span>
        <span className="onb-row-text">
          <span className="onb-row-name">{account}</span>
          <span className="onb-row-detail">
            {confirmed ? (
              <>
                <span className="onb-ready"><Check size={14} /> Signed in</span>
                <span><Facts text={` · ${agent}${version}`} /></span>
                {status.authMethod !== undefined && status.authMethod.toLowerCase() !== account.toLowerCase() && <span><Facts text={` · ${status.authMethod}`} /></span>}
              </>
            ) : (
              <span><Facts text={through + (!status.installed ? "Not installed"
                : status.authenticated === false ? "Installed, needs sign-in" : "Installed, sign-in not confirmed")} /></span>
            )}
          </span>
        </span>
        {!confirmed && (
          <Button
            size="sm"
            variant={open ? "ghost" : "secondary"}
            aria-expanded={open}
            aria-label={open ? `Hide ${account} setup` : status.installed ? `Sign in to ${account}` : `Set up ${account}`}
            aria-controls={panelId}
            // The step at work stays in view, and only one runs at a time.
            disabled={working !== undefined}
            onClick={onToggle}
          >
            {open ? "Hide" : offer}
          </Button>
        )}
        {more && signIn?.provider !== provider && (
          <Button size="sm" variant="ghost" aria-label={`Add another ${account} account`} disabled={signIn !== null || working !== undefined} onClick={() => list.start()}>
            <Plus size={14} /> Add another
          </Button>
        )}
        {chosen !== undefined && (
          <Radio name="onboarding-account" aria-label={`Start with ${account}`} checked={chosen} onChange={onChoose} />
        )}
      </div>
      {listed && <div className="onb-accounts"><AccountRows list={list} /></div>}
      {switching && <div className="onb-switching"><SwitchingRow /></div>}
      {!confirmed && (
        <div className="onb-collapse" id={panelId} aria-hidden={!open} data-open={open ? "true" : "false"}>
          <div className="onb-collapse-inner">
            {open && <SetupSteps accounts={accounts} status={status} main={main} />}
          </div>
        </div>
      )}
    </div>
  );
}

function SetupSteps({ accounts, status, main }: { accounts: Accounts; status: ProviderStatus; main: boolean }) {
  const { provider, installed } = status;
  const account = accountName(provider);
  const agent = PROVIDER_LABELS[provider];
  const platform = document.body.dataset["platform"];
  const install = installCommand(provider, platform);
  const signIn = signInSteps(status);
  const inBrowser = setupCommand("signIn", status, platform);
  const site = install.startsWith("npm ") ? "npm, and needs Node.js" : new URL(/https:[^\s']+/.exec(install)![0]).hostname;
  return (
    <div className="onb-setup">
      <ol className="onb-steps">
        {!installed && (
          <Step n={1} title={`Install ${agent}`} current>
            <p className="onb-step-text">
              {agent === account
                ? `Klein runs this command on your computer. It downloads ${agent} from ${site}.`
                : `Klein reaches ${account} through ${agent}. It runs this command on your computer, which downloads ${agent} from ${site}.`}
            </p>
            <SetupRun accounts={accounts} provider={provider} action="install" command={install} label={`Install ${agent}`} main={main} />
          </Step>
        )}
        <Step n={installed ? undefined : 2} title={`Sign in to ${account}`} current={installed}>
          <p className="onb-step-text">
            {inBrowser === undefined
              ? `${agent} signs you in from a terminal. Run this there${signIn.length > 1 ? ", then enter the second line inside it" : ""}. Klein looks again when you come back.`
              : `Opens ${account}’s own sign-in page in your browser. Klein never sees your password.`}
          </p>
          {installed && (inBrowser === undefined
            ? <Commands commands={signIn} />
            : <SetupRun accounts={accounts} provider={provider} action="signIn" command={inBrowser} label="Sign in" main={main} />)}
        </Step>
      </ol>
      {(!installed || inBrowser !== undefined) && (
        <Disclosure title="Use a terminal instead" className="onb-manual">
          <p className="onb-step-text">Run {installed || signIn.length === 0 ? "this" : "these in order"}. Klein looks again when you come back to this window.</p>
          <Commands commands={installed ? signIn : [install, ...signIn]} />
        </Disclosure>
      )}
    </div>
  );
}

/** One fixed command: what it is, the button that runs exactly that, and how it goes. */
function SetupRun({ accounts, provider, action, command, label, main }: {
  accounts: Accounts;
  provider: ProviderId;
  action: SetupAction;
  command: string;
  label: string;
  main: boolean;
}) {
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState<string>();
  const state = accounts.setup?.provider === provider && accounts.setup.action === action ? accounts.setup : null;
  const running = asked || busy(state);
  const error = refused ?? (state?.status === "failed" ? state.error : undefined);
  const output = state === null ? "" : parseAnsi(state.output).segments.map((segment) => segment.text).join("").trim();
  const run = async () => {
    setAsked(true);
    setRefused(undefined);
    try {
      await accounts.start(provider, action, command);
    } catch (failure) {
      setRefused(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setAsked(false);
    }
  };
  return (
    <div className="onb-step-actions">
      <CommandBlock command={command} />
      <div className="onb-run">
        {running ? (
          <>
            <span className="onb-run-status" role="status">
              <Loader2 className="spin" size={14} />
              {state?.status === "checking" ? "Checking…" : action === "install" ? "Installing…" : "Finish in your browser."}
            </span>
            {state?.url !== undefined && (
              <ButtonLink size="sm" href={state.url} target="_blank" rel="noreferrer">
                Open sign-in page <ExternalLink size={14} />
              </ButtonLink>
            )}
            <Button size="sm" variant="ghost" data-next disabled={state?.status !== "running"} onClick={accounts.stop}>Stop</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant={main ? "primary" : "secondary"} data-next onClick={() => void run()}>{error === undefined ? label : "Try again"}</Button>
            {error !== undefined && <span className="onb-run-error" role="alert">{error}</span>}
            {error === undefined && state?.status === "stopped" && <span className="onb-run-status" role="status">Stopped.</span>}
          </>
        )}
      </div>
      {output !== "" && (
        <Disclosure title="Show output" className="onb-output">
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keys scroll it */}
          <pre tabIndex={0} aria-label={`Output of ${command}`}>{output}</pre>
        </Disclosure>
      )}
    </div>
  );
}

function Step({ n, title, current, children }: { n: number | undefined; title: string; current: boolean; children: React.ReactNode }) {
  return (
    <li className="onb-step" data-state={current ? "current" : "todo"} aria-current={current ? "step" : undefined}>
      {n !== undefined && <span className="onb-step-badge" aria-hidden="true">{n}</span>}
      <div className="onb-step-body">
        <div className="onb-step-title">{title}</div>
        {children}
      </div>
    </li>
  );
}

function Commands({ commands }: { commands: readonly string[] }) {
  return (
    <div className="onb-commands">
      {commands.map((command) => <CommandBlock command={command} copy key={command} />)}
    </div>
  );
}

function CommandBlock({ command, copy = false }: { command: string; copy?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <div className="onb-command" data-copy={copy || undefined}>
        <span className="onb-command-prompt" aria-hidden="true">{command.startsWith("/") ? "›" : "$"}</span>
        <code className="onb-command-text">{command}</code>
        {copy && <CopyButton
          size="sm"
          variant="ghost"
          appearance="both"
          label="Copy"
          aria-label={`Copy ${command}`}
          text={command} onResult={(copied) => setFailed(!copied)} />}
      </div>
      {failed && <span role="alert">Couldn’t copy. Select the command and copy it manually.</span>}
    </div>
  );
}
