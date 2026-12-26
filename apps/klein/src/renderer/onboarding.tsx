import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CodeXml,
  Download,
  FolderPlus,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Terminal,
  Volume2,
} from "./icons/index.js";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import { Facts } from "./facts.js";
import { Button, Checkbox, ItemButton, Radio } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { Select } from "./select.js";
import { editorName } from "../shared/editors.js";
import type { Settings, ThemeSetting } from "../shared/ipc.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { agentReady, agentSteps } from "./agent-setup.js";
import { editorIcon } from "./editor-icons.js";
import { useModal } from "./hooks.js";
import { KleinMark } from "./klein-mark.js";
import { Pigment } from "./pigment.js";
import { keysFor } from "./shortcuts.js";

// Show the privacy choice before any path out, including Skip. Every step
// is optional and “Show welcome” in the command palette reopens the tour.
const STEPS = ["Welcome", "Agents", "Workspace"] as const;

/** Shown first, in this order; any other agent found follows. */
const FIRST_CLASS: readonly ProviderId[] = ["claude", "codex", "opencode", "cursor", "pi", "antigravity"];

export interface OnboardingProps {
  /** What this computer has installed; null while it is still looking. */
  providers: ProviderStatus[] | null;
  onRecheck: () => Promise<void>;
  settings: Settings;
  onTheme: (theme: ThemeSetting) => void;
  onTelemetry: (enabled: boolean) => void;
  /** Editors found here, by command, and the one used while none is picked. */
  editors: readonly string[];
  defaultEditor: string | undefined;
  onEditor: (command: string) => void;
  saveError: string | null;
  projectNames: readonly string[];
  onAddProject: () => Promise<string | undefined>;
  onImport: () => void;
  onInstallCli: () => Promise<string>;
  /** Done (or skipped): the welcome won't show again on its own. */
  onFinish: () => void;
}

export function Onboarding(props: OnboardingProps) {
  const { providers, onFinish } = props;
  // Before the steps: a moment that asks for nothing.
  const [opening, setOpening] = useState(true);
  const [reaching, setReaching] = useState(false);
  const [muted, setMuted] = useState(false);
  // The first step waits for the pigment to get out of its way.
  const [arriving, setArriving] = useState(true);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [leaving, setLeaving] = useState(false);
  const step = STEPS[index]!;
  const ready = providers?.filter(agentReady).map((status) => status.provider) ?? [];
  const readyCount = ready.length;
  const finishTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(finishTimer.current), []);
  const finish = () => {
    if (finishTimer.current !== undefined) return;
    setLeaving(true);
    const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    finishTimer.current = window.setTimeout(onFinish, quick ? 0 : 180);
  };
  // Escape can't leave from the opening: the privacy choice comes after it.
  const rootRef = useModal(() => opening ? setOpening(false) : finish());
  const stageRef = useRef<HTMLElement>(null);
  const go = (next: number) => {
    if (leaving || next < 0 || next >= STEPS.length || next === index) return;
    setArriving(false);
    setDirection(next > index ? "forward" : "back");
    setIndex(next);
  };
  const last = index === STEPS.length - 1;
  const next = () => opening ? setOpening(false) : last ? finish() : go(index + 1);
  const primary = last ? "Open Klein" : step === "Welcome" ? "Get started"
    : readyCount === 0 && providers !== null ? "Set up later" : "Continue";

  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, [index, opening]);

  return (
    <div
      aria-label="Welcome to Klein"
      aria-modal="true"
      className="onb"
      data-leaving={leaving ? "true" : "false"}
      data-arriving={arriving ? "true" : "false"}
      data-reaching={reaching ? "true" : "false"}
      onPointerMove={opening && !reaching ? () => setReaching(true) : undefined}
      ref={rootRef}
      onKeyDown={(event) => {
        // Keep Enter and arrows native on controls and in the import dialog.
        if (event.target !== stageRef.current || event.nativeEvent.isComposing || event.repeat ||
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (event.key === "Enter") next();
        else if (event.key === "ArrowLeft") go(index - 1);
        else return;
        event.preventDefault();
      }}
      role="dialog"
      tabIndex={-1}
    >
      <Pigment step={opening ? "Opening" : step} ready={ready} muted={muted} />
      <div className="onb-drag" />

      {opening ? (
        <main aria-label="Klein" className="onb-opening" ref={stageRef} tabIndex={-1}>
          <Button size="lg" className="onb-begin" onClick={next}>Begin</Button>
          <Button size="sm" variant="ghost" className="onb-sound" onClick={() => setMuted(!muted)}>
            <Volume2 size={16} /> {muted ? "Sound off" : "Sound on"}
          </Button>
        </main>
      ) : <>
      <header className="onb-top">
        <nav className="onb-progress" aria-label="Setup steps">
          {STEPS.map((id, at) => (
            <ItemButton
              kind="tile"
              aria-current={at === index ? "step" : undefined}
              className="onb-progress-seg"
              data-state={at < index ? "done" : at === index ? "current" : "todo"}
              disabled={at >= index}
              key={id}
              onClick={() => go(at)}
            >
              <span className="onb-progress-label">{id}</span>
            </ItemButton>
          ))}
        </nav>
        {!last && (
          <Button size="sm" variant="ghost" className="onb-skip" onClick={finish}>
            Skip setup
          </Button>
        )}
      </header>

      <main
        aria-label={`${step}, step ${index + 1} of ${STEPS.length}`}
        className="onb-stage"
        data-direction={direction}
        key={step}
        tabIndex={-1}
        ref={stageRef}
      >
        {step === "Welcome" && <WelcomeStep {...props} />}
        {step === "Agents" && <AgentsStep providers={providers} readyCount={readyCount} onRecheck={props.onRecheck} />}
        {step === "Workspace" && <ProjectsStep {...props} />}
      </main>

      {props.saveError !== null && (
        <div className="onb-error" role="alert">Couldn’t save your preferences. Check Settings after setup.</div>
      )}
      <footer className="onb-foot">
        <div className="onb-foot-start">
          {index > 0 && (
            <Button variant="ghost" onClick={() => go(index - 1)}>
              <ArrowLeft size={16} /> Back
            </Button>
          )}
        </div>
        <Button size="lg" variant="primary" onClick={next}>
          {primary}
          <ArrowRight size={16} />
          <kbd className="onb-kbd" aria-hidden="true">↵</kbd>
        </Button>
      </footer>
      </>}
    </div>
  );
}

function StepHead({ eyebrow, title, muted }: { eyebrow: string; title: string; muted: string }) {
  return (
    <div className="onb-head onb-rise" style={{ "--rise": 0 } as React.CSSProperties}>
      <div className="onb-eyebrow"><Facts text={eyebrow} /></div>
      <h1 className="onb-title">{title}</h1>
      <p className="onb-title-muted">{muted}</p>
    </div>
  );
}

function WelcomeStep({ settings, onTheme, onTelemetry }: OnboardingProps) {
  const description = useId();
  const title = useId();
  return (
    <div className="onb-welcome">
      <div className="onb-mark-wrap onb-rise">
        <KleinMark className="onb-mark" size={64} />
      </div>
      <h1 className="onb-hero onb-rise" style={{ "--rise": 1 } as React.CSSProperties}>
        Welcome to Klein.
      </h1>
      <p className="onb-lede onb-rise" style={{ "--rise": 2 } as React.CSSProperties}>
        Use your coding agents side by side, with chats and files grouped by project.
      </p>
      <label className="onb-sharing onb-rise" aria-labelledby={title} style={{ "--rise": 3 } as React.CSSProperties}>
        <Checkbox
          aria-labelledby={title}
          aria-describedby={description}
          checked={settings.telemetryEnabled}
          onChange={(event) => onTelemetry(event.currentTarget.checked)}
        />
        <span>
          <span className="onb-sharing-title" id={title}>Share usage data and check feature flags</span>
          <span className="onb-sharing-detail" id={description}>
            Klein sends a random installation ID, usage events, token counts and reported costs to our PostHog server.
            Prompts and replies stay out of analytics. You can change this in Settings.
          </span>
        </span>
      </label>
      <Appearance settings={settings} onTheme={onTheme} />
    </div>
  );
}

function sortedAgents(providers: readonly ProviderStatus[]): ProviderStatus[] {
  const rank = (status: ProviderStatus) => {
    const known = FIRST_CLASS.indexOf(status.provider);
    return known === -1 ? FIRST_CLASS.length : known;
  };
  return [...providers].sort((a, b) => Number(agentReady(b)) - Number(agentReady(a)) ||
    Number(b.installed) - Number(a.installed) || rank(a) - rank(b));
}

function AgentsStep({
  providers,
  readyCount,
  onRecheck,
}: {
  providers: ProviderStatus[] | null;
  readyCount: number;
  onRecheck: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const agents = useMemo(() => (providers === null ? null : sortedAgents(providers)), [providers]);
  // Undefined follows the suggestion, null means the user explicitly closed it.
  const [choice, setChoice] = useState<ProviderId | null>();
  const open = choice === undefined && readyCount === 0 ? agents?.[0]?.provider : choice;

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
      <StepHead
        eyebrow="Step 2 · Agents"
        title={readyCount > 0 ? "Your agents." : "Connect an agent."}
        muted={readyCount > 0 ? "You can switch agents when you start a chat."
          : "Use your own account. Run the commands in a terminal, then check again."}
      />
      <div className="onb-list onb-rise" style={{ "--rise": 1 } as React.CSSProperties}>
        <div className="onb-row onb-row-muted">
          <output>
            {checking || agents === null ? (
              <><Loader2 className="spin" size={16} /> Looking for agents on this computer…</>
            ) : failed || agents.length === 0 ? (
              "Couldn’t check your agents. Try again or set up later."
            ) : readyCount > 0 ? (
              <span className="onb-ready"><Check size={14} /> {readyCount} {readyCount === 1 ? "agent" : "agents"} available</span>
            ) : "Set up one agent to start chatting."}
          </output>
          <Button size="sm" disabled={checking} onClick={() => void recheck()}>
            <RefreshCw size={14} /> Check again
          </Button>
        </div>
        {agents?.map((status, at) => (
          <AgentRow
            key={status.provider}
            open={open === status.provider && !agentReady(status)}
            rise={at}
            status={status}
            onToggle={() => setChoice(open === status.provider ? null : status.provider)}
          />
        ))}
      </div>
    </div>
  );
}

function AgentRow({
  status,
  open,
  rise,
  onToggle,
}: {
  status: ProviderStatus;
  open: boolean;
  rise: number;
  onToggle: () => void;
}) {
  const panelId = useId();
  const ready = agentReady(status);
  const label = PROVIDER_LABELS[status.provider];
  // Offer both commands in one visit, without waiting for another scan.
  const signIn = agentSteps({ ...status, installed: true });
  return (
    <div className="onb-agent" data-open={open ? "true" : "false"} style={{ "--i": rise } as React.CSSProperties}>
      <div className="onb-row">
        <span className="onb-row-icon">
          <BrandIcon brand={PROVIDER_BRANDS[status.provider]} size={20} />
        </span>
        <span className="onb-row-text">
          <span className="onb-row-name">{label}</span>
          <span className="onb-row-detail">
            {ready ? (
              <>
                <span className="onb-ready"><Check size={14} /> {status.authenticated === true ? "Ready" : "Installed"}</span>
                {status.version !== undefined && <span><Facts text={` · v${status.version.replace(/^v/, "")}`} /></span>}
                {status.authMethod !== undefined && <span><Facts text={` · ${status.authMethod}`} /></span>}
              </>
            ) : open ? (
              status.installed ? "Sign in" : "Install and sign in"
            ) : status.installed ? (
              <span><Facts text="Installed · needs sign-in" /></span>
            ) : (
              "Not installed"
            )}
          </span>
        </span>
        {!ready && (
          <Button
            size="sm"
            aria-expanded={open}
            aria-label={open ? `Hide ${label} setup` : `Set up ${label}`}
            aria-controls={panelId}
            onClick={onToggle}
          >
            {open ? "Hide" : "Set up"}
          </Button>
        )}
      </div>
      {!ready && (
        <div className="onb-collapse" id={panelId} aria-hidden={!open} data-open={open ? "true" : "false"}>
          <div className="onb-collapse-inner">
            {open && <ol className="onb-steps">
              {!status.installed && (
                <StepItem n={1} state="current" title={`Install ${label}`} text="Run this in your terminal.">
                  <CommandBlock command={agentSteps(status)[0]!} />
                </StepItem>
              )}
              <StepItem
                n={status.installed ? 1 : 2}
                state={status.installed ? "current" : "todo"}
                title={`Sign in to ${label}`}
                text={signIn.length > 1 ? "Start the agent, then enter the second command inside it." : "Run this command and follow the sign-in instructions."}
              >
                <div className="onb-commands">
                  {signIn.map((command) => <CommandBlock command={command} key={command} />)}
                </div>
              </StepItem>
            </ol>}
          </div>
        </div>
      )}
    </div>
  );
}

function StepItem({
  n,
  state,
  title,
  text,
  children,
}: {
  n: number;
  state: "current" | "todo";
  title: string;
  text: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="onb-step" data-state={state}>
      <span className="onb-step-badge" aria-hidden="true">{n}</span>
      <div className="onb-step-body">
        <div className="onb-step-title">{title}</div>
        <div className="onb-step-text">{text}</div>
        {children !== undefined && children !== false && <div className="onb-step-actions">{children}</div>}
      </div>
    </li>
  );
}

function CommandBlock({ command }: { command: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <div className="onb-command">
        <span className="onb-command-prompt" aria-hidden="true">{command.startsWith("/") ? "›" : "$"}</span>
        <code className="onb-command-text">{command}</code>
        <CopyButton
          size="sm"
          variant="ghost"
          appearance="both"
          label="Copy"
          aria-label={`Copy ${command}`}
          text={command} onResult={(copied) => setFailed(!copied)} />
      </div>
      {failed && <span role="alert">Couldn’t copy. Select the command and copy it manually.</span>}
    </div>
  );
}

function Appearance({
  settings,
  onTheme,
}: {
  settings: Settings;
  onTheme: (theme: ThemeSetting) => void;
}) {
  const themes: { id: ThemeSetting; label: string; icon: React.ReactNode }[] = [
    { id: "system", label: "System", icon: <Monitor size={16} /> },
    { id: "light", label: "Light", icon: <Sun size={16} /> },
    { id: "dark", label: "Dark", icon: <Moon size={16} /> },
  ];
  return (
    <fieldset className="onb-group onb-rise" style={{ "--rise": 4 } as React.CSSProperties}>
      <legend className="onb-group-label">Appearance</legend>
      <div className="onb-cards">
        {themes.map((theme) => (
          <label className="onb-card" key={theme.id}>
            <span className="onb-preview" data-theme={theme.id}>
              <span className="onb-preview-bar" />
              <span className="onb-preview-line" />
              <span className="onb-preview-line" data-short />
              <span className="onb-preview-composer" />
            </span>
            <span className="onb-card-label">
              {theme.icon}{theme.label}
              <Radio
                name="onboarding-theme"
                checked={settings.theme === theme.id}
                onChange={() => onTheme(theme.id)}
              />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The editors to pick from, one per name: the default, the others found here, and the one already chosen. */
export function editorOptions(editors: readonly string[], defaultEditor: string | undefined, chosen: string) {
  const byName = new Map<string, string>();
  const name = (command: string) => editorName(command) ?? command;
  if (defaultEditor !== undefined) byName.set(name(defaultEditor), "");
  for (const command of editors) if (!byName.has(name(command))) byName.set(name(command), command);
  if (chosen.trim() !== "") byName.set(name(chosen), chosen);
  return [...byName].map(([label, value]) => ({ label, value }));
}

function ProjectsStep({ projectNames, onAddProject, onImport, onInstallCli, providers, settings, editors, defaultEditor, onEditor }: OnboardingProps) {
  const editorLabel = useId();
  const choices = editorOptions(editors, defaultEditor, settings.editorCommand);
  const EditorIcon = editorIcon(choices.find((choice) => choice.value === settings.editorCommand)?.label ?? "") ?? CodeXml;
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string>();
  const pick = async () => {
    setFailed(false);
    setPicking(true);
    try {
      const name = await onAddProject();
      if (name !== undefined) setSelected(name);
    } catch {
      setFailed(true);
    } finally {
      setPicking(false);
    }
  };
  const [cli, setCli] = useState<{ busy: boolean; message?: string; failed?: boolean }>({ busy: false });
  const installCli = async () => {
    setCli({ busy: true });
    try {
      setCli({ busy: false, message: await onInstallCli() });
    } catch (error) {
      setCli({ busy: false, failed: true, message: error instanceof Error ? error.message : String(error) });
    }
  };
  const latest = selected ?? projectNames[0];
  return (
    <div className="onb-body">
      <StepHead eyebrow="Step 3 · Workspace" title="Bring in your work." muted="Choose a folder for your first chat or open Klein and pick one later." />
      <div className="onb-list onb-rise" style={{ "--rise": 1 } as React.CSSProperties}>
        <div className="onb-row">
          <span className="onb-row-icon"><FolderPlus size={20} /></span>
          <span className="onb-row-text">
            <span className="onb-row-name">Open a folder</span>
            <output className="onb-row-detail">
              {failed ? "Couldn’t open that folder. Try again." : latest !== undefined ? (
                <><span className="onb-ready"><Check size={14} /> {selected ? "Added" : "Available"}</span><span><Facts text={` · ${projectNames.length > 1 ? `${latest} and ${projectNames.length - 1} more` : latest}`} /></span></>
              ) : (
                "Your agent can work with files in the folder you choose."
              )}
            </output>
          </span>
          <Button size="sm" disabled={picking} onClick={pick}>
            {latest === undefined ? "Choose folder…" : "Add another…"}
          </Button>
        </div>
        <div className="onb-row">
          <span className="onb-row-icon"><Download size={20} /></span>
          <span className="onb-row-text">
            <span className="onb-row-name">Import past chats</span>
            <span className="onb-row-detail">Choose chats to bring in from Claude Code or Codex.</span>
          </span>
          <Button size="sm" onClick={onImport}>
            Import…
          </Button>
        </div>
        {choices.length > 0 && (
          <div className="onb-row">
            <span className="onb-row-icon"><EditorIcon size={20} /></span>
            <span className="onb-row-text">
              <span className="onb-row-name" id={editorLabel}>Code editor</span>
              <span className="onb-row-detail">Where Klein opens your folders and files.</span>
            </span>
            <Select className="onb-select" aria-labelledby={editorLabel} options={choices} value={settings.editorCommand} onChange={onEditor} />
          </div>
        )}
        <div className="onb-row">
          <span className="onb-row-icon"><Terminal size={20} /></span>
          <span className="onb-row-text">
            <span className="onb-row-name">Use <code className="onb-code">klein</code> from any terminal</span>
            <span className="onb-row-detail" data-tone={cli.failed ? "error" : undefined} role={cli.failed ? "alert" : "status"}>
              {cli.message ?? "Run klein . to open a folder. This may update your shell profile or PATH."}
            </span>
          </span>
          {cli.message === undefined || cli.failed ? (
            <Button size="sm" disabled={cli.busy} onClick={() => void installCli()}>
              {cli.busy && <Loader2 className="spin" size={14} />}
              {cli.failed ? "Retry" : "Add to PATH"}
            </Button>
          ) : (
            <span className="onb-ready"><Check size={14} /> Done</span>
          )}
        </div>
      </div>
      <div className="onb-hints onb-rise" style={{ "--rise": 2 } as React.CSSProperties}>
        <p>{providers?.some(agentReady)
          ? "Try asking your agent “What does this project do?”"
          : "You can set up an agent from the model menu when you’re ready."}</p>
        <p>To revisit setup, press <kbd className="onb-kbd">{keysFor("search")}</kbd> and choose “Show welcome”.</p>
      </div>
    </div>
  );
}
