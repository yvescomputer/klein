import { useEffect, useId, useRef, useState } from "react";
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
  Sun,
  Terminal,
  Volume2,
} from "./icons/index.js";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import type { AgentSetupApi } from "../shared/agent-setup.js";
import { AccountStep, accountName, useAccounts } from "./account-step.js";
import { Facts } from "./facts.js";
import { Button, Checkbox, ItemButton, Radio } from "./controls.js";
import { Select } from "./select.js";
import { editorName } from "../shared/editors.js";
import type { Settings, ThemeSetting } from "../shared/ipc.js";
import { agentConfirmed, agentReady } from "./agent-setup.js";
import { editorIcon } from "./editor-icons.js";
import { useModal } from "./hooks.js";
import { KleinMark } from "./klein-mark.js";
import { Pigment } from "./pigment.js";
import { keysFor } from "./shortcuts.js";

// The way in is two steps: the privacy choice, then an account. Someone already
// signed in can chat from the first one. Folders, editor and command line are
// extras behind their own button. “Show welcome” in the command palette reopens it.
type StepName = "Welcome" | "Account" | "Extras";
const STEPS: readonly StepName[] = ["Welcome", "Account", "Extras"];
const EXTRAS = STEPS.length - 1;

export interface OnboardingProps {
  /** What this computer has installed; null while it is still looking. */
  providers: ProviderStatus[] | null;
  onRecheck: () => Promise<void>;
  /** Installs agents and signs in to them, once the person has agreed to the command. */
  agentSetup: AgentSetupApi;
  /** Where to begin: at the accounts, for someone who came to connect one. */
  initialStep?: StepName;
  /** Opened over a chat that goes on afterwards: finishing leads back to it, not to a new one. */
  resume?: boolean;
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
  /** Done (or skipped): the welcome won't show again on its own. With an agent: chat with that one. */
  onFinish: (provider?: ProviderId) => void;
}

export function Onboarding(props: OnboardingProps) {
  const { providers, onFinish, settings } = props;
  // Opening an account directly from a chat skips the first-run scene.
  const [opening, setOpening] = useState((props.initialStep ?? "Welcome") === "Welcome");
  const [reaching, setReaching] = useState(false);
  const [muted, setMuted] = useState(false);
  const [arriving, setArriving] = useState(opening);
  const [index, setIndex] = useState(STEPS.indexOf(props.initialStep ?? "Welcome"));
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [leaving, setLeaving] = useState(false);
  const step = STEPS[index]!;
  const accounts = useAccounts(props.agentSetup, providers, props.onRecheck);
  const usable = accounts.list?.filter(agentReady) ?? [];
  const ready = usable.map((status) => status.provider);
  const confirmed = usable.filter(agentConfirmed);
  const [picked, setPicked] = useState<ProviderId>();
  // Whoever just connected an account means to use it.
  const connected = accounts.setup?.status === "done" && accounts.setup.action === "signIn" ? accounts.setup.provider : undefined;
  // One Klein can't tell about may work too, but never goes before one it is sure of.
  const startable = confirmed.length > 0 ? confirmed : usable;
  const chosen = [picked, connected, settings.defaultModel?.provider]
    .map((provider) => startable.find((status) => status.provider === provider))
    .find((status) => status !== undefined) ?? startable[0];
  const finishTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(finishTimer.current), []);
  const finish = (provider?: ProviderId) => {
    if (finishTimer.current !== undefined) return;
    setLeaving(true);
    const quick = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    finishTimer.current = window.setTimeout(() => onFinish(provider), quick ? 0 : 180);
  };
  const rootRef = useModal(() => opening ? setOpening(false) : finish());
  const stageRef = useRef<HTMLElement>(null);
  const go = (next: number) => {
    if (leaving || next < 0 || next >= STEPS.length || next === index) return;
    setArriving(false);
    setDirection(next > index ? "forward" : "back");
    setIndex(next);
  };
  // Straight from the first step only for a sign-in Klein is sure of.
  const first = step === "Welcome" && confirmed.length === 0;
  const chat = first || props.resume ? undefined : chosen?.provider;
  const next = () => opening ? setOpening(false) : first ? go(index + 1) : finish(chat);
  const primary = first ? "Get started" : props.resume ? "Back to chat"
    : chat !== undefined ? `Chat with ${accountName(chat)}` : "Set up later";

  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, [index, opening]);

  // The button just pressed gave way to the next thing to do: the keyboard goes on there.
  useEffect(() => {
    if (step !== "Account" || document.activeElement !== document.body) return;
    const root = rootRef.current;
    (root?.querySelector<HTMLElement>('.onb-agent[data-open="true"] [data-next]:not(:disabled)')
      ?? root?.querySelector<HTMLElement>(".onb-foot [data-next]"))?.focus({ preventScroll: true });
  });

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
          {STEPS.slice(0, Math.max(EXTRAS, index + 1)).map((id, at) => (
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
        {step === "Welcome" && (
          <Button size="sm" variant="ghost" className="onb-skip" onClick={() => finish()}>
            Skip setup
          </Button>
        )}
      </header>

      <main
        aria-label={index === EXTRAS ? "Extras, optional" : `${step}, step ${index + 1} of ${EXTRAS}`}
        className="onb-stage"
        data-direction={direction}
        key={step}
        tabIndex={-1}
        ref={stageRef}
      >
        {step === "Welcome" && <WelcomeStep {...props} accounts={accounts.list} confirmed={confirmed} />}
        {step === "Account" && (
          <AccountStep
            accounts={accounts}
            startable={startable}
            chosen={props.resume ? undefined : chosen?.provider}
            onChoose={setPicked}
            onRecheck={props.onRecheck}
            head={(title, muted) => <StepHead eyebrow="Step 2 · Account" title={title} muted={muted} />}
          />
        )}
        {step === "Extras" && <ExtrasStep {...props} />}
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
        {step === "Welcome" && !first && (
          <Button size="lg" variant="ghost" onClick={() => go(1)}>Accounts</Button>
        )}
        {step === "Account" && (
          <Button size="lg" variant="ghost" onClick={() => go(EXTRAS)}>Extras</Button>
        )}
        <Button
          size="lg"
          variant={step === "Welcome" || confirmed.length > 0 ? "primary" : "secondary"}
          data-next
          onClick={next}
        >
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

function WelcomeStep({ settings, onTheme, onTelemetry, accounts, confirmed }: OnboardingProps & {
  accounts: readonly ProviderStatus[] | null;
  confirmed: readonly ProviderStatus[];
}) {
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
        Chat with the AI accounts you already have, in one window.
      </p>
      <output className="onb-found onb-rise" style={{ "--rise": 2 } as React.CSSProperties}>
        {accounts === null ? (
          <><Loader2 className="spin" size={14} /> Looking for accounts on this computer…</>
        ) : confirmed.length > 0 ? (
          <><Check className="onb-ready" size={14} /> Signed in to {confirmed.map((status) => accountName(status.provider)).join(", ")}. You can start right away.</>
        ) : "Next, connect an account like ChatGPT, Claude or Cursor."}
      </output>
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
            PostHog receives random IDs, system country or region, usage events, token counts and reported costs.
            Prompts and replies stay out of analytics.
          </span>
        </span>
      </label>
      <Appearance settings={settings} onTheme={onTheme} />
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

function ExtrasStep({ projectNames, onAddProject, onImport, onInstallCli, settings, editors, defaultEditor, onEditor }: OnboardingProps) {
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
      <StepHead eyebrow="Extras" title="Extras, if you want them." muted="None of this is needed to chat. All of it is in Klein later." />
      <div className="onb-list onb-rise" style={{ "--rise": 1 } as React.CSSProperties}>
        <div className="onb-row">
          <span className="onb-row-icon"><FolderPlus size={20} /></span>
          <span className="onb-row-text">
            <span className="onb-row-name">Open a folder</span>
            <output className="onb-row-detail">
              {failed ? "Couldn’t open that folder. Try again." : latest !== undefined ? (
                <><span className="onb-ready"><Check size={14} /> {selected ? "Added" : "Available"}</span><span><Facts text={` · ${projectNames.length > 1 ? `${latest} and ${projectNames.length - 1} more` : latest}`} /></span></>
              ) : (
                "Agents can read and edit files here."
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
            <span className="onb-row-detail">From Claude Code or Codex.</span>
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
            </span>
            <Select className="onb-select" aria-labelledby={editorLabel} options={choices} value={settings.editorCommand} onChange={onEditor} />
          </div>
        )}
        <div className="onb-row">
          <span className="onb-row-icon"><Terminal size={20} /></span>
          <span className="onb-row-text">
            <span className="onb-row-name">Open folders with <code className="onb-code">klein .</code></span>
            <span className="onb-row-detail" data-tone={cli.failed ? "error" : undefined} role={cli.failed ? "alert" : "status"}>
              {cli.message ?? "Setup may change your shell profile or PATH."}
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
        <p>Revisit setup with <kbd className="onb-kbd">{keysFor("search")}</kbd> → Show welcome.</p>
      </div>
    </div>
  );
}
