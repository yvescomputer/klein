import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  ExternalLink,
  Image as ImageIcon,
  Gauge,
  Info,
  Loader2,
  Lock,
  MessageSquarePlus,
  MonitorSmartphone,
  Network,
  Palette,
  Plug,
  Plus,
  RadioTower,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Trash2,
  Wrench,
  X,
} from "./icons/index.js";
import type { ModelInfo, PermissionMode, ProviderId, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import { TEXT_MODEL_DEFAULTS } from "../shared/text-model.js";
import { releaseChannel, RELEASES_URL } from "../shared/releases.js";
import { CLASS_SETTING, normalizeSite, withAppAccess, withSiteAccess } from "@klein-kit/computer/settings";
import type { AppAccess, ConfirmRisky, SiteAccess } from "@klein-kit/computer/settings";
import { Button, Disclosure, IconButton, Row, Segmented, TextArea, TextField, Toggle } from "./controls.js";
import { Facts } from "./facts.js";
import { CopyButton } from "./copy-button.js";
import { WorkspaceDialog } from "./dialog.js";
import {
  LOCAL_CONNECTION_ID,
  PROVIDER_LABELS,
  type AboutInfo,
  type BrowserOverview,
  type ComputerApp,
  type ComputerOmarchy,
  type ComputerOverview,
  type ComputerSettings,
  type ConnectionInfo,
  type McpServerSetting,
  type MobileStatus,
  type Project,
  type Settings,
  type NotificationStyle,
  type ThemeSetting,
  type UpdateStatus,
} from "../shared/ipc.js";
import { joinCommandLine, mcpProblems, splitCommandLine, type McpProblem } from "../shared/mcp.js";
import { agentReady, agentSteps } from "./agent-setup.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { EFFORT_LEVELS, effortLabel } from "./composer-extras.js";
import { locateInChunks, matchLabel, type ChunkMatch, type TextChunk } from "./find.js";
import { mixesProviders, modelName, organizeModels } from "./model-list.js";
import { useMediaQuery } from "./hooks.js";
import { ConfirmDialog } from "./menu.js";
import { KleinMcpSection } from "./mcp-host.js";
import { HelpSection, helpSearchEntries } from "./help.js";
import { Select, type SelectOption } from "./select.js";
import { ConnectionsSection, remoteAccessHint } from "./servers.js";
import { MachinesSection } from "./machines.js";
import { MACHINE_PAGES, showMachines, type MachineSection } from "./machine-status.js";
import { MODE_LABELS } from "./state.js";
import { UsageSection } from "./usage.js";
import { SITES_BLURB, SitesIcon, SitesSection } from "./sites.js";
import { backdropActive } from "../shared/presets.js";
import { AppearancePresets } from "./presets.js";
import { CustomThemes, ThemePicker } from "./theme-picker.js";
import { PetSection } from "./pet-settings.js";
import type { PetInfo } from "../shared/pets.js";
import { findTheme, forcedMode, type ThemeInfo } from "../shared/themes.js";
import { LIVE_UI_STARTERS, type LiveUiState } from "../shared/live-ui.js";
import { LiveUiSection } from "./live-ui-settings.js";
import type { UiActionRunner } from "./live-ui-frame.js";

/** Every agent, in the labels' order: the core package's index is Node-only. */
const PROVIDER_ORDER = Object.keys(PROVIDER_LABELS) as ProviderId[];

const NOTIFICATIONS_HINT = "Get alerts when a background chat needs an answer, fails or hits a limit.";
const FINISHED_HINT = "Off, finished chats wait quietly under Ready to review.";
const FINISHED_MORE = "To hear about just one chat, right-click it and choose Tell me when it’s done.";
const AUTO_SUMMARY_HINT = "Put a TL;DR over long replies. Each reply is sent to that agent.";
const PRIVACY_HINT = "Sends usage and crash counts to PostHog. Never prompts, replies or files.";
const PRIVACY_MORE = "Klein sends a random installation ID, app version, platform, feature use, crash counts, agent outcomes, token counts and reported cost. Turning this off also stops feature checks.";
const HISTORY_HINT = "Exports are unencrypted JSON, so keep them private.";
const HISTORY_MORE = "Export saves titles and messages, including archived chats. Restore adds text copies to Archived from a trusted export. Files, settings and sessions stay separate.";

function ChatHistorySettings() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const run = async (action: "export" | "restore") => {
    setBusy(true);
    setMessage("");
    setFailure("");
    try {
      if (action === "export") {
        const result = await window.klein.exportChatHistory();
        if (result) setMessage(`Saved ${result.count} ${result.count === 1 ? "chat" : "chats"} to ${result.name}.`);
      } else {
        const count = await window.klein.restoreChatHistory();
        if (count) setMessage(`Added ${count} ${count === 1 ? "chat" : "chats"} to Archived. Open the command palette to find them.`);
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Couldn't complete the chat history request.");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <Row title="Chat history" hint={HISTORY_HINT} more={HISTORY_MORE}>
      {(label) => (
        <>
          <Button aria-describedby={label["aria-describedby"]} disabled={busy} onClick={() => void run("export")}>Export…</Button>
          <Button aria-describedby={label["aria-describedby"]} disabled={busy} onClick={() => void run("restore")}>Restore…</Button>
        </>
      )}
    </Row>
    {message && <p role="status" className="settings-note">{message}</p>}
    {failure && <p role="alert" className="dialog-error">{failure}</p>}
  </>;
}

/** One line on where updates stand, for the About row. */
function updateText(status: UpdateStatus): string {
  const at = status.checkedAt !== undefined
    ? ` Checked ${new Date(status.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
    : "";
  switch (status.state) {
    case "unsupported":
      return status.note ?? "Updates are off.";
    case "checking":
      return "Checking for updates…";
    case "current":
      return `Up to date.${at}`;
    case "downloading":
      return `Downloading ${status.version ?? "an update"}…`;
    case "ready":
      return `${status.version ?? "An update"} is ready. Restart to install it.`;
    case "available":
      return `${status.version !== undefined ? `Klein ${status.version}` : "A newer Klein"} is out. Install its package to update.`;
    case "error":
      return status.error ?? "Couldn’t check for updates.";
    default:
      return "Checks for updates in the background.";
  }
}

/** The running version, and the app's own updates where it has any. */
function About() {
  const [about, setAbout] = useState<AboutInfo | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void window.klein.about().then((info) => {
      if (!alive) return;
      setAbout(info);
      setStatus((current) => current ?? info.update);
    });
    const off = window.klein.onUpdateStatus(setStatus);
    return () => {
      alive = false;
      off();
    };
  }, []);
  if (about === null || status === null) return null;
  const busy = status.state === "checking" || status.state === "downloading";
  const channel = releaseChannel(about.version);
  const track = channel === "next" ? "Nightly" : channel === "latest" ? "Stable" : "Custom build";
  return (
    <section className="settings-section">
      <Row hint={updateText(status)} title={<Facts text={`Klein ${about.version} · ${track}`} />}>
        {(label) => status.state === "ready" ? (
          <Button variant="primary" aria-describedby={label["aria-describedby"]} onClick={() => void window.klein.installUpdate()}>
            <RefreshCw size={14} />
            Restart to update
          </Button>
        ) : status.state === "available" && status.url !== undefined ? (
          // Opens in the browser: main sends the window's links there.
          <Button aria-describedby={label["aria-describedby"]} onClick={() => window.open(status.url)}>
            <ExternalLink size={14} />
            Releases
          </Button>
        ) : status.state !== "unsupported" ? (
          <Button
            aria-describedby={label["aria-describedby"]}
            disabled={busy}
            onClick={() => void window.klein.checkForUpdates().then(setStatus)}
          >
            <RefreshCw className={status.state === "checking" ? "spin" : undefined} size={14} />
            Check now
          </Button>
        ) : null}
      </Row>
      {status.state !== "available" && (
        <Row title="Release history" hint="Back up your workspace before downgrading." more="Download a previous version or switch channels.">
          {(label) => (
            <Button aria-describedby={label["aria-describedby"]} onClick={() => window.open(RELEASES_URL)}>
              <ExternalLink size={14} />
              Releases
            </Button>
          )}
        </Row>
      )}
    </section>
  );
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) env[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return env;
}

/**
 * One server. The command line, URL and environment are edited as text and
 * parsed into the draft on every change, so Save always stores what is shown.
 * The text outlives a switch between Command and URL, so switching back
 * restores it.
 */
function McpEditor({
  server,
  problem,
  autoFocus,
  onChange,
  onRemove,
}: {
  server: McpServerSetting;
  problem: McpProblem | undefined;
  autoFocus: boolean;
  onChange: (server: McpServerSetting) => void;
  onRemove: () => void;
}) {
  const remote = server.url !== undefined;
  const [commandLine, setCommandLine] = useState(() => joinCommandLine(server.command, server.args));
  const [url, setUrl] = useState(server.url ?? "");
  const [envText, setEnvText] = useState(() =>
    Object.entries(server.env ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
  );
  // Keys in the order settings are stored, so an edit undone compares equal again.
  const stdio = (line: string): McpServerSetting => {
    const { command: _command, args: _args, url: _url, env, ...rest } = server;
    const [command = "", ...args] = splitCommandLine(line);
    return { ...rest, command, args, ...(env !== undefined ? { env } : {}) };
  };
  const card = useRef<HTMLDivElement>(null);
  // The name field's autoFocus only brings itself into view; show the whole new card.
  useEffect(() => {
    if (autoFocus) card.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const invalid = (field: McpProblem["field"]) => (problem?.field === field ? true : undefined);
  const errorId = useId();
  const described = (field: McpProblem["field"]) => (problem?.field === field ? errorId : undefined);
  return (
    <div className="mcp-server" data-enabled={server.enabled ? "true" : "false"} ref={card}>
      <div className="mcp-head">
        <Toggle
          aria-label={`Enable ${server.name || "server"}`}
          checked={server.enabled}
          onChange={(enabled) => onChange({ ...server, enabled })}
        />
        <TextField
          aria-describedby={described("name")}
          aria-invalid={invalid("name")}
          aria-label="Server name"
          autoFocus={autoFocus}
          className="mcp-name"
          placeholder="name"
          value={server.name}
          onChange={(event) => onChange({ ...server, name: event.target.value.replace(/\s+/g, "-") })}
        />
        <Segmented
          aria-label="Server type"
          options={[
            { value: "stdio", label: "Command" },
            { value: "http", label: "URL" },
          ]}
          value={remote ? "http" : "stdio"}
          onChange={(kind) => {
            const { command: _command, args: _args, url: _url, ...rest } = server;
            onChange(kind === "http" ? { ...rest, url } : stdio(commandLine));
          }}
        />
        <IconButton danger aria-label="Remove server" onClick={onRemove} title="Remove">
          <Trash2 size={14} />
        </IconButton>
      </div>
      {remote ? (
        <TextField
          aria-describedby={described("url")}
          aria-invalid={invalid("url")}
          aria-label="Server URL"
          placeholder="https://example.com/mcp"
          spellCheck={false}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            onChange({ ...server, url: event.target.value });
          }}
        />
      ) : (
        <>
          <TextField
            mono
            aria-describedby={described("command")}
            aria-invalid={invalid("command")}
            aria-label="Command"
            placeholder="npx -y @modelcontextprotocol/server-filesystem ."
            spellCheck={false}
            value={commandLine}
            onChange={(event) => {
              setCommandLine(event.target.value);
              onChange(stdio(event.target.value));
            }}
          />
          <TextArea
            mono
            aria-label="Environment"
            placeholder={"Environment, one per line\nLOG_LEVEL=info"}
            rows={2}
            spellCheck={false}
            value={envText}
            onChange={(event) => {
              setEnvText(event.target.value);
              const env = parseEnv(event.target.value);
              const { env: _env, ...rest } = server;
              onChange(Object.keys(env).length > 0 ? { ...rest, env } : rest);
            }}
          />
        </>
      )}
      {problem !== undefined && (
        <div className="mcp-error" id={errorId}>
          {problem.message}
        </div>
      )}
    </div>
  );
}




/**
 * Settings > Computer use, Omarchy rows: the bar widget and the stop key, each
 * until it is added. Both change the user's own config, so each is a button, and
 * the key bind shows the exact lines and the file before anything is written.
 */
function OmarchyRows() {
  const [status, setStatus] = useState<ComputerOmarchy | null>(null);
  const [busy, setBusy] = useState<"bind" | "plugin" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    void window.klein.computerOmarchy().then(setStatus, () => undefined);
  }, []);
  const run = (which: "bind" | "plugin", work: () => Promise<ComputerOmarchy>) => {
    setBusy(which);
    setFailure(null);
    void work()
      .then(setStatus, (error: unknown) =>
        setFailure(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error)),
      )
      .finally(() => setBusy(null));
  };
  const bind = status?.bind;
  const plugin = status?.plugin;
  const addWidget = plugin?.state === "available" || (plugin?.state === "installed" && (plugin.outdated || !plugin.enabled));
  if (bind?.state !== "available" && !addWidget && failure === null) return null;
  return (
    <>
      <h4 className="settings-subhead">Your desktop</h4>
      {bind?.state === "available" && (
        <Row hint="Super+Shift+Esc stops every agent, from anywhere." more="Klein shows the lines it adds to your Hyprland bindings first." title="Stop key">
          {() => (
            <Button disabled={busy !== null} onClick={() => setConfirm(true)}>
              {busy === "bind" ? "Adding…" : "Add the key"}
            </Button>
          )}
        </Row>
      )}
      {addWidget && (
        <Row hint="Shows in your Omarchy bar while an agent uses the computer, with Watch and Stop for each chat." title="Bar widget">
          {() => (
            <Button disabled={busy !== null} onClick={() => run("plugin", () => window.klein.installComputerPlugin())}>
              {busy === "plugin" ? "Installing…" : plugin?.state === "installed" ? (plugin.outdated ? "Update" : "Enable") : "Add to the bar"}
            </Button>
          )}
        </Row>
      )}
      {failure !== null && <p className="settings-note computer-alert" role="alert">{failure}</p>}
      {confirm && bind?.state === "available" && (
        <ConfirmDialog
          title="Add the stop key to your Hyprland bindings?"
          body={
            <>
              Klein appends these lines to <code>{bind.file}</code> and keeps a backup next to it. Hyprland reloads the file when it changes.
              <pre className="computer-diff">
                {bind.lines
                  .split("\n")
                  .filter((line, index, lines) => line !== "" || (index > 0 && index < lines.length - 1))
                  .map((line) => `+ ${line}`)
                  .join("\n")}
              </pre>
            </>
          }
          confirmLabel="Add the key"
          cancelDefault
          onClose={() => setConfirm(false)}
          onConfirm={() => run("bind", () => window.klein.addComputerStopBind())}
        />
      )}
    </>
  );
}

type MacPermission = "accessibility" | "screen_recording";

const MAC_PERMISSIONS: Array<{ id: MacPermission; title: string; missing: string }> = [
  {
    id: "accessibility",
    title: "Accessibility",
    missing: "Needed for everything: Klein Computer reads your apps' windows and acts in them through it. macOS lists it as Klein Computer.",
  },
  {
    id: "screen_recording",
    title: "Screen Recording",
    missing: "Needed for screenshots of the window an agent works in (only that window, never your screen). Without it, agents see only each window's elements.",
  },
];

/**
 * Settings > Computer use, macOS rows: Klein Computer's two permissions until
 * they are granted, each with macOS's own prompt and a link to its list in System Settings. The
 * helper reads Accessibility live; a Screen Recording grant counts once it
 * starts again, which Check again does.
 */
function MacPermissionRows({ support, onCheck }: { support: NonNullable<ComputerOverview["support"]["macos"]>; onCheck: () => void }) {
  const [failure, setFailure] = useState<string | null>(null);
  const run = (work: Promise<unknown>) => {
    setFailure(null);
    void work.then(onCheck, (error: unknown) => setFailure(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error)));
  };
  if (!support.helper) return null;
  const granted = { accessibility: support.accessibility, screen_recording: support.screenRecording };
  return (
    <>
      {MAC_PERMISSIONS.filter((permission) => !granted[permission.id]).map((permission) => (
        <Row hint={permission.missing} key={permission.id} title={permission.title}>
          {() => (
            <div className="computer-buttons">
              <Button aria-label={`Request ${permission.title}`} onClick={() => run(window.klein.requestComputerPermission(permission.id))}>
                Request
              </Button>
              <Button aria-label={`Open System Settings for ${permission.title}`} onClick={() => run(window.klein.openComputerPrivacy(permission.id))}>
                Open System Settings
              </Button>
            </div>
          )}
        </Row>
      ))}
      {!(support.accessibility && support.screenRecording) && (
        <Row hint="Accessibility counts at the next check. A Screen Recording grant counts once Klein Computer starts again, which Check again does." title="Turned it on?">
          {() => (
            <Button onClick={onCheck}>
              Check again
            </Button>
          )}
        </Row>
      )}
      {failure !== null && <p className="settings-note computer-alert" role="alert">{failure}</p>}
    </>
  );
}

/**
 * Settings > Computer use: the master switch, whether the agent's confirm_action
 * asks, the user's browser, and which apps the agent may use. What this machine
 * is missing and what is running show only while there is something to do about
 * them. How agent desktops run (size, number, idle close) is Klein's to decide.
 */
function ComputerSection({ value, onChange }: { value: ComputerSettings; onChange: (next: ComputerSettings) => void }) {
  const [overview, setOverview] = useState<ComputerOverview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const set = <K extends keyof ComputerSettings>(key: K, next: ComputerSettings[K]) =>
    onChange({ ...value, [key]: next, ...(key === "enabled" && !next ? { allowPaired: false } : {}) });

  const load = () =>
    window.klein.computerOverview().then(setOverview, (error: unknown) => setFailure(error instanceof Error ? error.message : String(error)));
  useEffect(() => {
    void load();
    return window.klein.onComputer((event) => {
      if (event.type === "state") setOverview((current) => (current ? { ...current, state: event.state } : current));
      if (event.type === "browser") void load();
    });
  }, []);

  const act = (work: Promise<unknown>) => {
    setFailure(null);
    void work.then(load, (error: unknown) => setFailure(error instanceof Error ? error.message : String(error)));
  };

  const support = overview?.support;
  /** macOS: the helper on the user's own apps, not agent desktops. */
  const mac = support?.macos;
  const unsupported = support !== undefined && (mac ? !mac.helper : support.dependencies.length === 0);
  const browserAvailable = overview?.browser !== undefined;
  const agentDesktops = !unsupported && !mac;
  const missing = support?.dependencies.filter((dep) => !dep.found).length ?? 0;
  const state = overview?.state;
  const running = state?.chats.filter((chat) => chat.desktop !== undefined).length ?? 0;
  const active = running > 0 || state?.chats.some((chat) => chat.busy) === true;
  return (
    <section className="settings-section computer-settings">
      <Row
        hint={
          unsupported
            ? "In your browser through the Klein extension, signed in as you. Agents ask before each new website. Native app control is unavailable on this platform."
            : mac
            ? "In the background, in your own apps. Klein waits until you pause typing and clicking, never moves your pointer, and asks before each app."
            : "In the background, on a private desktop. Your cursor, windows and clipboard stay yours."
        }
        title={unsupported && browserAvailable ? "Let agents use your browser" : "Let agents use this computer"}
      >
        {(label) => unsupported && !browserAvailable ? (
          <span className="computer-done">Unavailable</span>
        ) : (
          <Toggle {...label} checked={value.enabled} onChange={(enabled) => set("enabled", enabled)} />
        )}
      </Row>
      {value.enabled && (
        <Row
          title="Allow paired computers"
          hint="Paired desktops can ask to see and control apps here. You approve each one." more="Needs Remote Access. You approve each connection on this screen. Turning this off ends all incoming sessions."
        >
          {(label) => <Toggle {...label} checked={value.allowPaired === true} onChange={(next) => set("allowPaired", next)} />}
        </Row>
      )}
      {value.enabled && (!unsupported || browserAvailable) && (
        <Row hint="Before deleting, sending, installing or changing settings." more="What you ask for in a chat allows the steps it takes: ask for a website and its DNS records are included. Payments and final submissions (exams, applications) always ask. So does entering credentials you didn't ask it to use." title="Ask before risky actions">
          {(label) => (
            <Select<ConfirmRisky>
              {...label}
              options={[
                { value: "uncovered", label: "When I didn't ask for it" },
                { value: "always", label: "Every time" },
                { value: "never", label: "Never" },
              ]}
              value={value.confirmRisky}
              onChange={(confirmRisky) => set("confirmRisky", confirmRisky)}
            />
          )}
        </Row>
      )}
      {overview?.state.chats.filter((entry) => entry.pairedFrom).map((entry) => (
        <Row key={entry.chatId} title={`Connected from ${entry.pairedFrom}`} hint={entry.pairedViewing ? "Sharing live view" : entry.lastAction ?? "Paired Computer session"}>
          {() => <Button onClick={() => act(window.klein.stopComputer(entry.chatId, true))}>End access</Button>}
        </Row>
      ))}
      {support !== undefined && support.reason !== undefined && (!support.available || mac) && !unsupported && <p className="settings-note computer-alert">{support.reason}</p>}
      {failure !== null && <p className="settings-note computer-alert" role="alert">{failure}</p>}
      {mac && <MacPermissionRows support={mac} onCheck={() => void load()} />}

      {support && agentDesktops && missing > 0 && (
        <Disclosure title="System requirements" hint={`${missing} missing`} open>
          <div className="computer-deps">
            {support.dependencies.filter((dep) => !dep.found).map((dep) => (
              <div className="computer-dep" data-found="false" key={dep.id}>
                <span className="computer-dot" />
                <span className="computer-dep-name">{dep.label}</span>
                <span className="computer-dep-need">{`Needed for ${dep.needed}`}</span>
                {dep.install !== undefined && (
                  <>
                    <code className="computer-command">{dep.install}</code>
                    <CopyButton label="Copy the install command" text={dep.install} />
                  </>
                )}
                {dep.install === undefined && <span className="computer-dep-need">{dep.detail}</span>}
              </div>
            ))}
            {missing > 1 && overview?.installMissing !== undefined && (
              <div className="computer-install">
                <span>Everything missing:</span>
                <code className="computer-command">{overview.installMissing}</code>
                <CopyButton label="Copy the install command" text={overview.installMissing} />
              </div>
            )}
          </div>
        </Disclosure>
      )}

      {value.enabled && (state?.paused || active) && (
        <Row
          title={running > 0 ? "Agent desktops" : "Agents"}
          hint={
            state?.paused
              ? "Stopped. Agents cannot use this computer until you resume."
              : running > 0
                ? `${running} running.`
                : "An agent is using your apps or browser."
          }
        >
          {() => (
            <div className="computer-buttons">
              {state?.paused ? (
                <Button onClick={() => act(window.klein.resumeComputer())}>Resume</Button>
              ) : (
                <Button onClick={() => act(window.klein.stopComputer())}>Stop all</Button>
              )}
              {agentDesktops && running > 0 && (
                <Button onClick={() => act(window.klein.stopComputer(undefined, true))}>Stop and close</Button>
              )}
            </div>
          )}
        </Row>
      )}
      {value.enabled && (mac || (unsupported && browserAvailable)) && (state?.suspended ?? []).map((entry) => (
        <Row
          hint={`Klein stopped acting on it: ${entry.reason}. Agents leave it alone until you resume it.`}
          key={entry.pid}
          title={`Suspended: ${entry.name ?? overview?.apps.find((app) => app.id === entry.appId)?.name ?? entry.appId ?? `process ${entry.pid}`}`}
        >
          {() => <Button onClick={() => act(window.klein.resumeComputerApp(entry.pid))}>Resume</Button>}
        </Row>
      ))}

      {overview?.browser !== undefined && (
        <BrowserRows browser={overview.browser} value={value} onChange={onChange} onBrowser={(browser) => browser && setOverview((current) => (current ? { ...current, browser } : current))} />
      )}

      {value.enabled && !unsupported && (
        <AppsRows
          apps={overview?.apps}
          mac={mac !== undefined}
          profiles={agentDesktops ? overview?.profiles ?? [] : []}
          value={value}
          onChange={onChange}
          onReset={(profile) => act(window.klein.resetComputerProfile(profile))}
          onFailure={setFailure}
        />
      )}
      {value.enabled && agentDesktops && <OmarchyRows />}
    </section>
  );
}

/**
 * Settings > Computer use > Apps: what the user answered for an app, to change
 * it, and the agent's own logins in each. Nothing here needs doing: agents ask.
 */
function AppsRows({
  apps,
  mac,
  profiles,
  value,
  onChange,
  onReset,
  onFailure,
}: {
  apps: readonly ComputerApp[] | undefined;
  mac: boolean;
  profiles: readonly string[];
  value: ComputerSettings;
  onChange: (next: ComputerSettings) => void;
  onReset: (profile: string) => void;
  onFailure: (message: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [resetting, setResetting] = useState<string | null>(null);
  // On macOS the agent uses the user's own apps: their setting is the "user" one.
  // On Linux the list edits either the agent desktop's copies or the user's own windows.
  const [linuxScope, setLinuxScope] = useState<"agent" | "user">("agent");
  const scope = mac ? "user" : linuxScope;
  const saved = Object.keys(value.apps).length;
  const asking = [
    ...(value.allowTerminals ? [] : ["terminals"]),
    ...(value.allowFileManagers ? [] : ["file managers"]),
    ...(value.allowSystemSettings ? [] : ["system settings"]),
  ];
  const needle = filter.trim().toLowerCase();
  const shown = (apps ?? []).filter((app) => !needle || app.name.toLowerCase().includes(needle) || app.id.toLowerCase().includes(needle));
  const setAccess = (app: ComputerApp, access: AppAccess) => {
    try {
      onChange(withAppAccess(value, app.id, scope, access));
    } catch (error) {
      // An id Klein cannot save a setting under (the settings file would drop it).
      onFailure(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <Disclosure title="Apps" hint={saved ? `${saved} saved` : "Ask on first use"}>
      {!mac && (
        <Segmented<"agent" | "user">
          aria-label="Which windows the list is for"
          options={[
            { value: "agent", label: "Agent desktop" },
            { value: "user", label: "Your windows" },
          ]}
          value={linuxScope}
          onChange={setLinuxScope}
        />
      )}
      <p className="settings-note">
        {mac || linuxScope === "agent"
          ? "Agents ask the first time they use an app in each chat."
          : "Your own open windows. Agents never use your mouse or keyboard there, and leave the window you are using alone."}
        {asking.length > 0 && ` They ask in every chat for ${new Intl.ListFormat("en").format(asking)}.`} Password managers are never used.
      </p>
      <TextField
        className="computer-filter"
        aria-label="Filter apps"
        placeholder="Filter apps"
        spellCheck={false}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <div className="computer-apps">
        {shown.map((app) => {
          // Saving "Allow" for one of these does nothing: Klein asks in every chat.
          const asks = app.kind !== undefined && !value[CLASS_SETTING[app.kind]];
          const access = value.apps[app.id]?.[scope] ?? "ask";
          return (
            <div className="computer-app" data-blocked={app.blocked !== undefined ? "true" : "false"} key={app.id}>
              <span className="computer-app-name" title={app.id}>
                {app.name}
              </span>
              {app.blocked !== undefined ? (
                <span className="computer-app-locked" title={app.blocked}>
                  <Lock size={12} /> Blocked
                </span>
              ) : (
                <Segmented<AppAccess>
                  aria-label={`Access to ${app.name}`}
                  options={[
                    { value: "ask", label: "Ask" },
                    ...(asks ? [] : [{ value: "allow" as const, label: "Allow" }]),
                    { value: "never", label: "Never" },
                  ]}
                  value={asks && access === "allow" ? "ask" : access}
                  onChange={(next) => setAccess(app, next)}
                />
              )}
            </div>
          );
        })}
        {apps !== undefined && shown.length === 0 && <div className="settings-note">No apps match.</div>}
      </div>
      {profiles.length > 0 && (
        <div className="computer-profiles">
          <div className="settings-label">
            <span>Agent logins</span>
            <small>The agent's own logins and history in each app. Resetting one signs it out there.</small>
          </div>
          {profiles.map((profile) => (
            <div className="computer-profile" key={profile}>
              <span>{profile}</span>
              <Button
                aria-label={`${resetting === profile ? "Click again to reset" : "Reset"} ${profile}`}
                onClick={() => {
                  if (resetting !== profile) return setResetting(profile);
                  setResetting(null);
                  onReset(profile);
                }}
              >
                {resetting === profile ? "Click again to reset" : "Reset"}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Disclosure>
  );
}

/**
 * Settings > Computer use > Your browser: agents in the user's own
 * browser through the Klein extension. Set up writes the native-messaging
 * host for the browsers here; the user then loads the extension once.
 */
function BrowserRows({
  browser,
  value,
  onChange,
  onBrowser,
}: {
  browser: BrowserOverview;
  value: ComputerSettings;
  onChange: (next: ComputerSettings) => void;
  onBrowser: (next: BrowserOverview | undefined) => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [site, setSite] = useState("");
  const connection = browser.connections[0];
  const { setup } = browser;

  const run = (work: Promise<BrowserOverview | undefined>) => {
    setFailure(null);
    setWorking(true);
    void work.then(
      (next) => {
        setWorking(false);
        onBrowser(next);
      },
      (error: unknown) => {
        setWorking(false);
        setFailure(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error));
      },
    );
  };

  const sites = Object.entries(value.sites).sort(([a], [b]) => a.localeCompare(b));
  const addSite = (access: SiteAccess) => {
    const normalized = normalizeSite(site);
    if (!normalized) return setFailure(`${JSON.stringify(site.trim())} is not a website.`);
    setFailure(null);
    setSite("");
    onChange(withSiteAccess(value, normalized, access));
  };

  return (
    <>
      <h4 className="settings-subhead">Your browser</h4>
      <Row
        hint={
          browser.busy
            ? "Another Klein running beside this one has the browser connection."
            : connection
              ? `Connected: ${connection.browser}, extension ${connection.version}. Agents work signed in as you, in a tab group of their own, and ask before each new site.`
              : setup.setUp
                ? "Set up. Load the extension in your browser (below) and it connects by itself."
                : "Agents can work in your own browser, signed in as you (your mail, accounts, internal tools), in a tab group of their own, asking before each new site. Set up connects Klein to the browsers on this computer."
        }
        title="Agents in your browser"
      >
        {() =>
          connection ? (
            setup.setUp ? (
              <Button disabled={working} title="Removes Klein's connector. The extension stays until you remove it in your browser." onClick={() => run(window.klein.uninstallComputerBrowser())}>
                Disconnect
              </Button>
            ) : (
              <span className="computer-done">
                <span className="computer-dot" /> Connected
              </span>
            )
          ) : (
            <div className="computer-buttons">
              {setup.setUp && <Button disabled={working} onClick={() => run(window.klein.uninstallComputerBrowser())}>Remove</Button>}
              <Button disabled={working || browser.busy === true || setup.browsers.length === 0} onClick={() => run(window.klein.installComputerBrowser())}>
                {setup.setUp ? "Set up again" : "Set up"}
              </Button>
            </div>
          )
        }
      </Row>
      {setup.browsers.length === 0 && <p className="settings-note">No Chromium, Chrome, Brave, Edge or Vivaldi profile on this computer.</p>}
      {failure !== null && <p className="settings-note computer-alert" role="alert">{failure}</p>}
      {setup.setUp && !connection && (
        <ol className="browser-steps">
          <li>
            <span>
              Open your browser's extensions page and turn on <strong>Developer mode</strong>.
            </span>
            <span className="computer-buttons">
              {setup.browsers
                .filter((entry) => entry.installed)
                .map((entry) => (
                  <Button key={entry.id} onClick={() => void window.klein.openBrowserExtensions(entry.id).catch(() => undefined)}>
                    {entry.name}
                  </Button>
                ))}
            </span>
          </li>
          <li>
            <span>
              Choose <strong>Load unpacked</strong> and pick this folder:
            </span>
            <span className="computer-buttons">
              <code className="computer-command">{setup.extensionDir}</code>
              <CopyButton label="Copy the folder" text={setup.extensionDir} />
            </span>
          </li>
          <li>
            <span>Klein connects by itself. Pin the Klein icon to see when an agent is working, and to stop it.</span>
          </li>
        </ol>
      )}
      <Disclosure title="Websites" hint={sites.length ? `${sites.length} saved` : "Ask on first use"} open={sites.length > 0}>
        <p className="settings-note">
          Agents ask the first time they use a site in each chat. Saved answers cover a site's subdomains. Password vaults and extension stores are never used.
        </p>
        {sites.map(([entry, access]) => (
          <div className="computer-profile" key={entry}>
            <span>{entry}</span>
            <span className="computer-buttons">
              <Segmented<SiteAccess>
                aria-label={`Access to ${entry}`}
                options={[
                  { value: "allow", label: "Allow" },
                  { value: "never", label: "Never" },
                ]}
                value={access}
                onChange={(next) => onChange(withSiteAccess(value, entry, next))}
              />
              <IconButton size="xs" aria-label={`Forget ${entry}`} onClick={() => onChange(withSiteAccess(value, entry, "ask"))} title="Ask again">
                <X size={12} />
              </IconButton>
            </span>
          </div>
        ))}
        <div className="computer-profile browser-site-add">
          <TextField
            aria-label="Website domain"
            placeholder="example.com"
            spellCheck={false}
            value={site}
            onChange={(event) => setSite(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && site.trim()) addSite("allow");
            }}
          />
          <span className="computer-buttons">
            <Button disabled={!site.trim()} onClick={() => addSite("allow")}>
              Allow
            </Button>
            <Button disabled={!site.trim()} onClick={() => addSite("never")}>
              Never
            </Button>
          </span>
        </div>
      </Disclosure>
    </>
  );
}

type CatalogEntry = "loading" | { error: string } | ModelInfo[];

function catalogError(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "Couldn't load models.";
}

/**
 * Agents on this computer, and the models each one lists. Asked the first
 * time Models is opened; a later visit reuses it. Probing starts an agent,
 * so it waits until the section is actually shown.
 */
function useModelCatalog(active: boolean, projectId: string): {
  agents: ProviderStatus[] | "failed" | null;
  models: Partial<Record<ProviderId, CatalogEntry>>;
  reloadAgents: () => void;
  reloadModels: (provider: ProviderId) => void;
} {
  const [agents, setAgents] = useState<ProviderStatus[] | "failed" | null>(null);
  const [models, setModels] = useState<Partial<Record<ProviderId, CatalogEntry>>>({});
  // Bumped when a reload should drop an answer that was already in flight.
  const epoch = useRef(0);
  const nonce = useRef<Partial<Record<ProviderId, number>>>({});

  useEffect(() => {
    if (!active || agents !== null) return undefined;
    const started = epoch.current;
    let live = true;
    window.klein.detectProviders(LOCAL_CONNECTION_ID).then(
      (found) => {
        if (live && epoch.current === started) setAgents(found);
      },
      () => {
        if (live && epoch.current === started) setAgents("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [active, agents]);

  useEffect(() => {
    if (!Array.isArray(agents)) return;
    setModels((current) => {
      let changed = false;
      const next = { ...current };
      for (const status of agents) {
        if (status.installed && next[status.provider] === undefined) {
          next[status.provider] = "loading";
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [agents]);

  useEffect(() => {
    if (!Array.isArray(agents)) return undefined;
    const pending = agents.filter((status) => status.installed && models[status.provider] === "loading");
    if (pending.length === 0) return undefined;
    let live = true;
    for (const status of pending) {
      const provider = status.provider;
      const startedEpoch = epoch.current;
      const startedNonce = nonce.current[provider] ?? 0;
      void window.klein.probeModels(LOCAL_CONNECTION_ID, provider, projectId).then(
        (found) => {
          if (!live || epoch.current !== startedEpoch || (nonce.current[provider] ?? 0) !== startedNonce) return;
          setModels((current) => ({ ...current, [provider]: found.models }));
        },
        (error: unknown) => {
          if (!live || epoch.current !== startedEpoch || (nonce.current[provider] ?? 0) !== startedNonce) return;
          setModels((current) => ({ ...current, [provider]: { error: catalogError(error) } }));
        },
      );
    }
    return () => {
      live = false;
    };
  }, [agents, models, projectId]);

  return {
    agents,
    models,
    reloadAgents: () => {
      epoch.current += 1;
      nonce.current = {};
      setAgents(null);
      setModels({});
    },
    reloadModels: (provider) => {
      nonce.current[provider] = (nonce.current[provider] ?? 0) + 1;
      setModels((current) => ({ ...current, [provider]: "loading" }));
    },
  };
}

function ProviderModels({
  provider,
  status,
  entry,
  defaultModel,
  onDefaultModel,
  hiddenIds,
  onToggle,
  onShowAll,
  onHideAll,
  onRetry,
}: {
  provider: ProviderId;
  status: ProviderStatus | undefined;
  entry: CatalogEntry | undefined;
  defaultModel: string;
  onDefaultModel: (model: string) => void;
  hiddenIds: readonly string[];
  onToggle: (id: string, shown: boolean) => void;
  onShowAll: () => void;
  onHideAll: (ids: readonly string[]) => void;
  onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const label = PROVIDER_LABELS[provider];
  const installed = status?.installed === true;
  const list = Array.isArray(entry) ? organizeModels(entry) : undefined;
  const listed = list !== undefined ? [...list.primary, ...list.more] : [];
  const hidden = new Set(hiddenIds);
  const hiddenCount = listed.filter((model) => hidden.has(model.id)).length;
  const needle = query.trim().toLowerCase();
  const matches = (model: ModelInfo) =>
    needle === ""
    || modelName(model).toLowerCase().includes(needle)
    || model.id.toLowerCase().includes(needle)
    || (model.provider ?? "").toLowerCase().includes(needle);
  const primary = list?.primary.filter(matches) ?? [];
  const more = list?.more.filter(matches) ?? [];
  const tagged = list !== undefined && mixesProviders(list);
  const options = listed.map((model) => ({
    value: model.id,
    label: tagged && model.provider ? `${modelName(model)} · ${model.provider}` : modelName(model),
  }));
  const missing = defaultModel !== "" && !listed.some((model) => model.id === defaultModel);
  if (missing) options.unshift({ value: defaultModel, label: defaultModel });
  options.unshift({ value: "", label: "Agent default" });
  const hintFor = (model: ModelInfo) => {
    const parts = [
      tagged && model.provider !== undefined ? model.provider : undefined,
      model === list?.fallback ? "Agent default" : undefined,
    ].filter((part) => part !== undefined);
    return parts.length > 0 ? parts.join(" · ") : undefined;
  };

  const pick = (model: ModelInfo) => (
    <Row key={model.id} title={modelName(model)} hint={hintFor(model)}>
      {(field) => (
        <Toggle {...field} title={model.id} checked={!hidden.has(model.id)} onChange={(shown) => onToggle(model.id, shown)} />
      )}
    </Row>
  );

  return (
    <div className="model-provider">
      <div className="model-default">
        <h4 className="settings-subhead">
          <BrandIcon brand={PROVIDER_BRANDS[provider]} size={16} />
          {label}
        </h4>
        {(listed.length > 0 || defaultModel !== "") && (
          <Select aria-label={`Default chat model for ${label}`} value={defaultModel} options={options} onChange={onDefaultModel} />
        )}
      </div>
      {missing && Array.isArray(entry) && <p className="settings-note">This model is unavailable. New chats use the agent default.</p>}
      {!installed && <p className="settings-note">Not installed on this computer.</p>}
      {installed && (entry === undefined || entry === "loading") && (
        <div className="settings-row settings-loading">
          <Loader2 className="spin" size={14} />
          Asking {label} for its models…
        </div>
      )}
      {installed && entry !== undefined && !Array.isArray(entry) && entry !== "loading" && (
        <Row title="Couldn't load models" hint={entry.error}>
          {() => <Button onClick={onRetry}>Try again</Button>}
        </Row>
      )}
      {installed && Array.isArray(entry) && listed.length === 0 && (
        <p className="settings-note">{label} doesn't list its models.</p>
      )}
      {listed.length > 0 && (
        <Disclosure title="Models in menu" hint={`${listed.length - hiddenCount} of ${listed.length} shown`}>
          <div className="model-picks-actions">
            {listed.length > 8 && (
              <TextField
                aria-label={`Filter ${label} models`}
                placeholder="Filter models"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            {hiddenIds.length > 0 && <Button size="sm" variant="link" onClick={onShowAll}>Show all</Button>}
            {hiddenCount < listed.length && (
              <Button size="sm" variant="link" onClick={() => onHideAll(listed.map((model) => model.id))}>
                Hide all
              </Button>
            )}
          </div>
          {primary.length === 0 && more.length === 0 ? (
            <p className="settings-note">No models match.</p>
          ) : (
            <div className="settings-group model-picks">
              {primary.map(pick)}
              {more.length > 0 && primary.length > 0 && <h5 className="model-picks-more">More models</h5>}
              {more.map(pick)}
            </div>
          )}
        </Disclosure>
      )}
    </div>
  );
}

/** What to run to get an agent going: its install command, or once it's there, how to sign in. */
function AgentSetupRow({ status }: { status: ProviderStatus }) {
  const label = PROVIDER_LABELS[status.provider];
  const steps = agentSteps(status);
  return (
    <Row
      title={<span className="agent-setup-name"><BrandIcon brand={PROVIDER_BRANDS[status.provider]} size={14} />{label}</span>}
      hint={status.installed ? "Installed, not signed in. Run this in a terminal." : "Not installed. Run this in a terminal, then sign in."}
    >
      {() => steps.map((step) => (
        <span className="computer-buttons" key={step}>
          <code className="computer-command">{step}</code>
          <CopyButton label={status.installed ? `Copy the sign-in step for ${label}` : `Copy the install command for ${label}`} text={step} />
        </span>
      ))}
    </Row>
  );
}

function ModelsSection({
  hidden,
  defaults,
  onDefaultsChange,
  agents,
  models,
  onChange,
  onRetryAgents,
  onRetryModels,
}: {
  hidden: Settings["hiddenModels"];
  defaults: Settings["defaultModels"];
  onDefaultsChange: (defaults: Settings["defaultModels"]) => void;
  agents: ProviderStatus[] | "failed" | null;
  models: Partial<Record<ProviderId, CatalogEntry>>;
  onChange: (hidden: Settings["hiddenModels"]) => void;
  onRetryAgents: () => void;
  onRetryModels: (provider: ProviderId) => void;
}) {
  const setHidden = (provider: ProviderId, ids: readonly string[]) => {
    const next = { ...hidden };
    if (ids.length === 0) delete next[provider];
    else next[provider] = [...ids];
    onChange(next);
  };
  if (agents === null) {
    return (
      <section className="settings-section">
        <div className="settings-group">
          <div className="settings-row settings-loading">
            <Loader2 className="spin" size={14} />
            Looking for agents…
          </div>
        </div>
      </section>
    );
  }
  if (agents === "failed") {
    return (
      <section className="settings-section">
        <div className="settings-group">
          <div className="settings-row">
            <div className="settings-label">
              <span>Couldn't look for agents on this computer.</span>
            </div>
            <div className="settings-control">
              <Button onClick={onRetryAgents}>
                Try again
              </Button>
            </div>
          </div>
        </div>
      </section>
    );
  }
  // One that isn't signed in has only its setup row, unless there are models to choose from all the same.
  const available = PROVIDER_ORDER.filter((provider) => {
    const entry = models[provider];
    return defaults[provider] || agents.some((status) => status.provider === provider
      && (agentReady(status) || (status.installed && Array.isArray(entry) && entry.length > 0)));
  });
  const waiting = PROVIDER_ORDER
    .map((provider): ProviderStatus => agents.find((status) => status.provider === provider) ?? { provider, installed: false })
    .filter((status) => !agentReady(status));
  return (
    <section className="settings-section">
      {available.map((provider) => (
        <ProviderModels
          entry={models[provider]}
          defaultModel={defaults[provider] ?? ""}
          onDefaultModel={(model) => {
            const next = { ...defaults };
            if (model === "") delete next[provider];
            else next[provider] = model;
            onDefaultsChange(next);
          }}
          hiddenIds={hidden[provider] ?? []}
          key={provider}
          provider={provider}
          status={agents.find((status) => status.provider === provider)}
          onHideAll={(ids) => setHidden(provider, [...new Set([...(hidden[provider] ?? []), ...ids])])}
          onRetry={() => onRetryModels(provider)}
          onShowAll={() => setHidden(provider, [])}
          onToggle={(id, shown) => {
            const current = hidden[provider] ?? [];
            const next = shown ? current.filter((entry) => entry !== id) : current.includes(id) ? current : [...current, id];
            setHidden(provider, next);
          }}
        />
      ))}
      {waiting.length > 0 && (
        <div className="settings-group agent-setup">
          <div className="model-default">
            <h4 className="settings-subhead">Not set up yet</h4>
            <Button onClick={onRetryAgents}>Check again</Button>
          </div>
          {waiting.map((status) => <AgentSetupRow key={status.provider} status={status} />)}
        </div>
      )}
    </section>
  );
}

export type SettingsSection =
  | "general"
  | "appearance"
  | "chats"
  | "models"
  | "tools"
  | "computer"
  | "machines"
  | "usage"
  | "help";

/** The agents installed here for the text model menu; the one set stays listed while they load, or if it's gone. */
function textProviderOptions(agents: ProviderStatus[] | "failed" | null, current: ProviderId): SelectOption<ProviderId>[] {
  const installed = new Set(Array.isArray(agents) ? agents.filter((agent) => agent.installed).map((agent) => agent.provider) : []);
  installed.add(current);
  return PROVIDER_ORDER.filter((provider) => installed.has(provider)).map((provider) => ({
    value: provider,
    label: PROVIDER_LABELS[provider],
  }));
}

const SUGGESTIONS_HINT = "Sends the last prompt and reply to that agent. Press Tab to insert its suggestion.";

/** What the text model's agent does, or why it can't. */
function textModelHint(provider: ProviderId, agents: ProviderStatus[] | "failed" | null): string {
  return Array.isArray(agents) && !agents.some((agent) => agent.provider === provider && agentReady(agent))
    ? `${PROVIDER_LABELS[provider]} isn't available on this computer. Until you pick another agent, chats keep their first message as the title.`
    : "A small, quick model of this agent.";
}

const SECTIONS: Array<{ id: SettingsSection; group: string; label: string; icon: typeof Server; blurb?: string }> = [
  { id: "general", group: "Preferences", label: "General", icon: SlidersHorizontal },
  { id: "appearance", group: "Preferences", label: "Appearance", icon: Palette },
  { id: "chats", group: "Agents", label: "New chats", icon: MessageSquarePlus },
  {
    id: "models", group: "Agents",
    label: "Models",
    icon: Bot,
    blurb: "Each agent’s default model, which ones its menu shows, and how to set up more agents.",
  },
  { id: "tools", group: "Agents", label: "Tools and MCP", icon: Wrench },
  { id: "machines", group: "Connections", label: "Machines", icon: Network },
  { id: "computer", group: "Connections", label: "Computer use", icon: MonitorSmartphone },
  { id: "usage", group: "Klein", label: "Usage", icon: Gauge },
  { id: "help", group: "Klein", label: "Help and about", icon: CircleHelp },
];

/**
 * MCP servers edit a local copy: a row half typed in is shown, with its
 * problems once the user moves on, and only a list without problems is saved.
 */
function McpServersSection({
  servers,
  onChange,
}: {
  servers: McpServerSetting[];
  onChange: (servers: McpServerSetting[]) => void;
}) {
  const [draft, setDraft] = useState(servers);
  // Server rows keep their own text, so each has a key that stays with it
  // when a row above is removed.
  const [keys, setKeys] = useState(() => servers.map((_server, index) => index));
  const nextKey = useRef(servers.length);
  const [added, setAdded] = useState<number | null>(null);
  const [checked, setChecked] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const problems = checked ? mcpProblems(draft) : [];
  const change = (next: McpServerSetting[]) => {
    setDraft(next);
    if (mcpProblems(next).length === 0) onChange(next);
  };
  return (
    <section
      className="settings-section"
      ref={list}
      onBlur={(event) => {
        // Leaving a row (not moving within it) is when its problems show.
        const row = (event.target as HTMLElement).closest(".mcp-server");
        if (row === null || !row.contains(event.relatedTarget as Node | null)) setChecked(true);
      }}
    >
      <p className="settings-note">
        Saved as plain text in the workspace and its backups, so keep secrets in your keychain and use a launcher that reads them.
      </p>
      {draft.map((server, index) => (
        <McpEditor
          autoFocus={keys[index] === added}
          key={keys[index]}
          problem={problems.find((problem) => problem.index === index)}
          server={server}
          onChange={(next) => change(draft.map((entry, at) => (at === index ? next : entry)))}
          onRemove={() => {
            setKeys((current) => current.filter((_key, at) => at !== index));
            change(draft.filter((_entry, at) => at !== index));
            // The button goes with its row; keep focus on the row that took its place.
            requestAnimationFrame(() => {
              const next = list.current?.querySelectorAll<HTMLElement>(".mcp-name")[index];
              (next ?? addButton.current)?.focus();
            });
          }}
        />
      ))}
      <Button
        variant="primary"
        ref={addButton}
        onClick={() => {
          // A fresh row isn't wrong yet; its problems wait until it's left.
          setChecked(false);
          const key = nextKey.current++;
          setKeys((current) => [...current, key]);
          setAdded(key);
          setDraft([...draft, { name: "", command: "", args: [], enabled: true }]);
        }}
      >
        <Plus size={14} />
        Add MCP server
      </Button>
    </section>
  );
}

/** Highlight names for Settings search, styled by ::highlight() in styles.css. */
const SETTINGS_FIND_ALL = "klein-settings-find";
const SETTINGS_FIND_CURRENT = "klein-settings-find-current";

const SETTINGS_SKIP = "svg, script, style, .visually-hidden, .mc-log, .mc-terminal";
const SETTINGS_BLOCK =
  "summary, .disclosure-title, div, p, li, pre, tr, td, th, h1, h2, h3, h4, h5, h6, blockquote, br, hr, section, header, label, button, small, dt, dd, .settings-label > span, .theme-card-name, .theme-card-meta, .server-label, .server-meta, .computer-app-name, .computer-dep-name, .computer-dep-need";
const SETTINGS_TITLE_SELECTOR =
  ".disclosure-title, .labeled-field > span, .settings-label > span, .settings-subhead, .settings-section > h3, .theme-card-name, .server-label, .computer-app-name, .computer-dep-name, .usage-card-head h2";
const SETTINGS_ITEM_SELECTOR =
  "summary, .labeled-field, .settings-row, .theme-card, .mcp-server, .server-row, .usage-card, .computer-app, .computer-dep, .computer-profile, .theme-custom, .settings-subhead, .settings-blurb, .settings-note, .settings-empty";

export interface SettingsSearchEntry {
  section: SettingsSection;
  machinePage?: MachineSection;
  title: string;
  text: string;
}

export interface SettingsSearchInput {
  settings: Settings;
  themes?: readonly ThemeInfo[] | undefined;
  pets?: readonly PetInfo[] | undefined;
  efforts?: readonly ReasoningEffort[] | undefined;
  defaultTerminal?: string | undefined;
  defaultEditor?: string | undefined;
  mobile?: MobileStatus | undefined;
  connections?: readonly ConnectionInfo[] | undefined;
  catalogModels?: Partial<Record<ProviderId, CatalogEntry>> | undefined;
}

const isWordStart = (text: string, at: number): boolean => at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1] ?? "");

/**
 * Ranks how well `needle` fits `text`:
 * 4 = exact title match, 3 = title prefix or word-start match,
 * 2 = substring in title, 1 = substring in body/hint text, 0 = no match.
 */
export function textMatchTier(text: string, needle: string, isTitle: boolean): number {
  const lower = text.toLowerCase();
  if (needle === "" || !lower.includes(needle)) return 0;
  if (!isTitle) return 1;
  if (lower === needle) return 4;
  if (lower.startsWith(needle)) return 3;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + 1)) {
    if (isWordStart(lower, at)) return 3;
  }
  return 2;
}

export function entryMatchTier(entry: SettingsSearchEntry, query: string): number {
  const needle = query.trim().toLowerCase();
  if (needle === "") return 0;
  return Math.max(textMatchTier(entry.title, needle, true), textMatchTier(entry.text, needle, false));
}

const EFFORT_HINT = "Default leaves it to each model.";

/** Keep the saved level visible even if no connected agent reports it. */
function defaultEffortChoices(efforts: readonly ReasoningEffort[], saved: ReasoningEffort | null) {
  return EFFORT_LEVELS.filter((effort) => efforts.includes(effort) || effort === saved);
}

/**
 * Searchable entries across every Settings section, so typing a query can
 * jump straight to the section holding the best match without mounting all
 * sections at once.
 */
export function settingsSearchEntries({
  settings,
  themes = [],
  pets = [],
  efforts = EFFORT_LEVELS,
  defaultTerminal,
  defaultEditor,
  mobile,
  connections = [],
  catalogModels,
}: SettingsSearchInput): SettingsSearchEntry[] {
  const theme = findTheme(themes, settings.colorTheme);
  const themeForces = forcedMode(theme);
  const entries: SettingsSearchEntry[] = [
    // General
    { section: "general", title: "General", text: "" },
    { section: "general", title: "Export chat history", text: `${HISTORY_HINT} ${HISTORY_MORE} Backup` },
    { section: "general", title: "Restore chat history", text: "Import backup" },
    { section: "general", title: "Share usage data and check feature flags", text: `Privacy telemetry analytics diagnostics ${PRIVACY_HINT} ${PRIVACY_MORE}` },
    { section: "general", title: "Notifications", text: NOTIFICATIONS_HINT },
    ...(settings.notifications ? [{ section: "general" as const, title: "Notify when chats finish", text: `${FINISHED_HINT} ${FINISHED_MORE}` }] : []),
    { section: "general", title: "Notification style", text: "Choose Island to approve requests at the bottom of your screen. Island or system." },

    // Appearance
    { section: "appearance", title: "Appearance", text: "" },
    {
      section: "appearance",
      title: "Presets",
      text: "Save the current theme, mode, wallpaper and pet together. Save current",
    },
    ...settings.presets.map((preset) => ({
      section: "appearance" as const,
      title: preset.name,
      text: "preset theme background",
    })),
    {
      section: "appearance",
      title: "Theme",
      text: "Add a custom .json file or Omarchy colors.toml. Open themes folder",
    },
    ...themes.map((entry) => ({
      section: "appearance" as const,
      title: entry.name,
      text: `${entry.id} ${entry.following ?? ""}`,
    })),
    {
      section: "appearance",
      title: "Mode",
      text: `${themeForces !== undefined ? `${theme.name} only comes in ${themeForces}.` : "Follow your system or choose a light or dark appearance."} System Light Dark`,
    },
    {
      section: "appearance",
      title: "Background",
      text: "Wallpaper image ASCII blur turn off background solid theme color Choose… Change…",
    },
    {
      section: "appearance",
      title: "Pet",
      text: "A character on the composer that acts out what the chat is doing. Codex pets. Create with Claude… Add from file… Open folder",
    },
    ...pets.map((pet) => ({ section: "appearance" as const, title: pet.name, text: `pet ${pet.description}` })),
    ...(settings.pet.id === "" ? [] : [
      { section: "appearance" as const, title: "Show", text: "All the time, or only while a chat is working or needs you. Always While working" },
      { section: "appearance" as const, title: "Size", text: "Pet size Small Medium Large" },
      { section: "appearance" as const, title: "In the chat list", text: "Pets beside chats that are working, need you, or finished unseen." },
      { section: "appearance" as const, title: "Per agent", text: `Pet per agent ${Object.values(PROVIDER_LABELS).join(" ")}` },
    ]),
    {
      section: "appearance",
      title: "Live UI",
      text: "Custom styles, buttons, modals, banners and widgets agents add to Klein. Starters Elements Add element… Open folder",
    },
    {
      section: "appearance",
      title: "Pause all custom UI",
      text: "Safe mode: hides every custom style and element without removing them.",
    },
    ...LIVE_UI_STARTERS.map((starter) => ({
      section: "appearance" as const,
      title: starter.name,
      text: `Live UI starter ${starter.description}`,
    })),

    // New chats
    { section: "chats", title: "New chats", text: "Composer and agent defaults for chats you start from now on." },
    {
      section: "chats",
      title: "Vim mode",
      text: "Press i to type and Esc for Normal mode. Enter sends, Shift+Enter adds a line.",
    },
    {
      section: "chats",
      title: "Filter swear words",
      text: "Replaces swear words in your prompt with stars (*) before sending. Profanity censor.",
    },
    { section: "chats", title: "Permission mode", text: Object.values(MODE_LABELS).join(" ") },
    {
      section: "chats",
      title: "Reasoning effort",
      text: `${EFFORT_HINT} ${defaultEffortChoices(efforts, settings.defaultEffort).map(effortLabel).join(" ")}`,
    },
    {
      section: "chats",
      title: "Work in a git worktree",
      text: "Each chat gets its own branch, so parallel chats never collide. Right-click a project for files to copy and a setup command.",
    },
    {
      section: "chats",
      title: "Titles and summaries",
      text: `Written by. Which agent on this computer writes chat titles, TL;DR summaries and suggested follow-ups. Text model. ${PROVIDER_LABELS[settings.textProvider]}`,
    },
    { section: "chats", title: "Summarize long replies", text: AUTO_SUMMARY_HINT },
    { section: "chats", title: "Composer suggestions", text: SUGGESTIONS_HINT },

    // Models
    { section: "models", title: "Default chat model", text: `Default model for new chats. Agent default. ${Object.values(settings.defaultModels ?? {}).join(" ")}` },
    {
      section: "models",
      title: "Models",
      text: `Which models each agent offers in the menu. A chat already using one you hide keeps it, and you can still type its id. Show all Hide all Filter models ${PROVIDER_ORDER.map((provider) => PROVIDER_LABELS[provider]).join(" ")}`,
    },
    {
      section: "models",
      title: "Set up an agent",
      text: `Not set up yet. Install or sign in to an agent. Run this in a terminal. Check again ${PROVIDER_ORDER.map((provider) => PROVIDER_LABELS[provider]).join(" ")}`,
    },
    ...PROVIDER_ORDER.flatMap((provider) => {
      const catalogEntry = catalogModels?.[provider];
      const list = Array.isArray(catalogEntry) ? catalogEntry : [];
      return list.map((model) => ({
        section: "models" as const,
        title: modelName(model),
        text: `${model.id} ${model.provider ?? ""} ${PROVIDER_LABELS[provider]}`,
      }));
    }),

    // Tools
    { section: "tools", title: "Tools", text: "The apps Klein opens your projects in." },
    {
      section: "tools",
      title: "Editor command",
      text: `${
        defaultEditor !== undefined
          ? `Leave empty to use your default editor (${defaultEditor}).`
          : "Leave empty to use the first one found (Cursor, VS Code, Zed…)."
      } ${settings.editorCommand} ${defaultEditor ?? "code"}`,
    },
    {
      section: "tools",
      title: "Terminal",
      text: `${
        defaultTerminal !== undefined
          ? `Leave empty to use your default terminal (${defaultTerminal}).`
          : "No terminal found. Set the command that opens one."
      } ${settings.terminalCommand}`,
    },

    // Computer
    { section: "computer", title: "Computer use", text: "" },
    { section: "computer", title: "Your browser", text: "Let agents use your browser Chrome Windows macOS Linux extension connector connection status Set up Websites Disconnect" },
    {
      section: "computer",
      title: "Let agents use this computer",
      text: "Agents open apps in the background, on a private desktop. Your cursor, windows and clipboard stay yours. System requirements Hyprland Accessibility Screen Recording",
    },
    ...(settings.computer.enabled
      ? [
          { section: "computer" as const, title: "Allow paired computers", text: "Remote Access watch live desktop browser approve screen control End access" },
          {
            section: "computer" as const,
            title: "Ask before risky actions",
            text: "Always confirm before deleting, sending, installing or changing settings: when I didn't ask for it, every time or never. Payments and final submissions (exams, applications) always ask. So does entering credentials you didn't ask it to use.",
          },
          { section: "computer" as const, title: "Apps", text: "Agent desktop Your windows Filter apps Ask Allow Never terminals file managers system settings Agent logins Reset" },
        ]
      : []),

    // MCP servers
    {
      section: "tools",
      title: "MCP servers",
      text: "Attached to new Claude Code and Codex chats on this computer. Chats already open keep the servers they started with. A server that fails to start is reported in the chat. Add MCP server",
    },
    ...settings.mcpServers.map((server) => ({
      section: "tools" as const,
      title: server.name || "Server",
      // Commands, URLs and environment values can all contain credentials.
      text: `Command URL environment ${Object.keys(server.env ?? {}).join(" ")}`,
    })),

    // Machines. Never index pair codes, tokens, command drafts or output.
    { section: "machines", title: "Machines", text: "remote computers" },
    ...MACHINE_PAGES.map((page) => ({
      section: "machines" as const, machinePage: page.value, title: page.label, text: page.keywords,
    })),
    {
      section: "machines", machinePage: "Connections", title: "Servers",
      text: "Saved computers Add computer Connect Reconnect Edit connection Remove",
    },
    {
      section: "machines", machinePage: "Connections", title: "Remote Access",
      text: `Mobile iPhone iPad iOS phone pair a device QR code Tailscale manage access ${remoteAccessHint(mobile)}`,
    },
    {
      section: "machines", machinePage: "Screen", title: "Let me control this computer from my devices",
      text: "Remote control. See this screen, type and click from your iPhone or another Klein. Recent sessions",
    },
    ...connections.filter((connection) => connection.kind === "remote").map((connection) => ({
      section: "machines" as const,
      machinePage: "Connections" as const,
      title: connection.label,
      text: connection.url ?? "",
    })),
    {
      section: "machines", machinePage: "Connections", title: "Add connection",
      text: "Name Address Token Certificate SHA-256 Host one with klein serve Paste a klein:// link",
    },

    // Klein MCP, which runs on a server
    ...(connections.some((connection) => connection.kind === "remote")
      ? [
          {
          section: "tools" as const,
          title: "Klein MCP",
          text: "Let MCP clients like Claude, ChatGPT or Cursor run the coding agents on one of your servers. Sessions they start show up in Klein like any other.",
          },
          { section: "tools" as const, title: "Server", text: "Each server has its own endpoint and keys." },
          {
            section: "tools" as const,
            title: "Serve MCP clients",
            text: "Answer MCP clients that present one of the keys below.",
          },
          { section: "tools" as const, title: "Address", text: "Through the public URL. As the server binds it." },
          {
            section: "tools" as const,
            title: "Public URL",
            text: "Where clients reach it instead, e.g. through a reverse proxy.",
          },
          {
            section: "tools" as const,
            title: "API keys",
            text: "Every key can read the sessions. What it can run is capped by its mode; sessions started from the Klein app in a wider mode can be watched, not driven. Create",
          },
        ]
      : []),

    // Sites
    {
      section: "machines", machinePage: "Sites",
      title: "Sites",
      text: `${SITES_BLURB} Publish pages Cloudflare Pages GitHub Pages Tailscale Funnel password protected Unpublish Change password Copy link`,
    },

    // Usage
    {
      section: "usage",
      title: "Usage",
      text: `Provider accounts Add account multiple subscriptions automatic switching rate limits credential environment Plan limits from each provider, and tokens from each agent's logs here. Last 30 days on this computer Input Output Cache read Cache write ${PROVIDER_ORDER.map((provider) => PROVIDER_LABELS[provider]).join(" ")}`,
    },

    ...helpSearchEntries(),

    // About
    {
      section: "help",
      title: "About",
      text: "Klein version updates Check now Release history Releases recovery rollback Stable Nightly Next preview channel Restart to update Up to date. Checks for updates in the background.",
    },
  ];
  return entries;
}

/**
 * Finds all sections that match `query` (in sidebar order) and the single best
 * section to navigate to automatically.
 */
export function searchSettingsSections(
  entries: readonly SettingsSearchEntry[],
  query: string,
): { matchingSections: SettingsSection[]; firstSection: SettingsSection | null; machinePage?: MachineSection } {
  const needle = query.trim().toLowerCase();
  if (needle === "") return { matchingSections: [], firstSection: null };
  let machinePage: MachineSection | undefined;
  const sectionTier = new Map<SettingsSection, number>();
  for (const entry of entries) {
    const tier = entryMatchTier(entry, needle);
    if (tier > (sectionTier.get(entry.section) ?? 0)) {
      sectionTier.set(entry.section, tier);
      if (entry.section === "machines") machinePage = entry.machinePage;
    }
  }
  const matchingSections = SECTIONS.map((section) => section.id).filter((id) => (sectionTier.get(id) ?? 0) > 0);
  let firstSection: SettingsSection | null = null;
  let bestTier = 0;
  for (const id of matchingSections) {
    const tier = sectionTier.get(id) ?? 0;
    if (tier > bestTier) {
      bestTier = tier;
      firstSection = id;
    }
  }
  return { matchingSections, firstSection, ...(machinePage && { machinePage }) };
}

interface DomSearchMatch {
  range: Range | null;
  element: HTMLElement;
  container: HTMLElement;
  tier: number;
}

function drawnSettingsText(root: HTMLElement): { chunks: TextChunk[]; nodes: Text[] } {
  const chunks: TextChunk[] = [];
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let block: Element | null = null;
  let position = 0;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null) continue;
    const skipped = parent.closest(SETTINGS_SKIP);
    if (skipped !== null && root.contains(skipped)) continue;
    const text = node as Text;
    const value = text.data;
    if (value === "") continue;
    const nearest = parent.closest(SETTINGS_BLOCK);
    const inner = nearest !== null && root.contains(nearest) ? nearest : root;
    const breakBefore = block !== null && inner !== block;
    block = inner;
    chunks.push({ text: value, at: position, breakBefore });
    nodes.push(text);
    position += value.length;
  }
  return { chunks, nodes };
}

function toSettingsRange(nodes: readonly Text[], match: ChunkMatch): Range {
  const range = document.createRange();
  range.setStart(nodes[match.startChunk]!, match.startOffset);
  range.setEnd(nodes[match.endChunk]!, match.endOffset);
  return range;
}

function setSettingsHighlight(name: string, ranges: Range[]): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
}

function clearSettingsHighlights(): void {
  setSettingsHighlight(SETTINGS_FIND_ALL, []);
  setSettingsHighlight(SETTINGS_FIND_CURRENT, []);
}

function clearDomSearchMarks(root: HTMLElement): void {
  for (const element of root.querySelectorAll<HTMLElement>("[data-search-match], [data-search-current]")) {
    element.removeAttribute("data-search-match");
    element.removeAttribute("data-search-current");
  }
}

function collectDomMatches(root: HTMLElement, query: string): DomSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const drawn = drawnSettingsText(root);
  const onScreen = locateInChunks(drawn.chunks, needle);
  const matches: DomSearchMatch[] = [];
  const matchedContainers = new Set<HTMLElement>();

  for (const found of onScreen) {
    const range = toSettingsRange(drawn.nodes, found);
    const element = drawn.nodes[found.startChunk]?.parentElement ?? root;
    const titleEl = element.closest<HTMLElement>(SETTINGS_TITLE_SELECTOR);
    const inTitle = titleEl !== null && root.contains(titleEl);
    const tier = inTitle ? textMatchTier(titleEl.textContent ?? "", needle, true) : 1;
    const itemEl = element.closest<HTMLElement>(SETTINGS_ITEM_SELECTOR);
    const container = itemEl !== null && root.contains(itemEl) ? itemEl : element;
    matchedContainers.add(container);
    matches.push({ range, element, container, tier: Math.max(1, tier) });
  }

  for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    if (input.type === "password" || input.matches(".settings-search-input, .mcp-server :not(.mcp-name), .mc-panel *")) continue;
    const text = `${input.value} ${input.placeholder}`.toLowerCase();
    if (!text.includes(needle)) continue;
    const itemEl = input.closest<HTMLElement>(SETTINGS_ITEM_SELECTOR);
    const container = itemEl !== null && root.contains(itemEl) ? itemEl : input;
    if (matchedContainers.has(container)) continue;
    matchedContainers.add(container);
    matches.push({ range: null, element: input, container, tier: 2 });
  }

  // A summary may repeat a setting inside it. Step directly between the
  // actionable rows, keeping a summary match when it's the only one.
  return matches.filter(({ element }) => {
    const group = element.closest(".disclosure-hint")?.closest("details");
    const body = group?.querySelector(".disclosure-body");
    return !body || !matches.some((match) => body.contains(match.element));
  });
}

function scrollSettingsMatchIntoView(match: DomSearchMatch, scroller: HTMLElement | null): void {
  if (scroller === null) return;
  for (
    let node: HTMLElement | null = match.element;
    node !== null && node !== scroller;
    node = node.parentElement
  ) {
    if (node.scrollHeight <= node.clientHeight + 1) continue;
    const style = getComputedStyle(node);
    if (!/auto|scroll/.test(style.overflowY)) continue;
    const rect = (match.range ?? match.element).getBoundingClientRect();
    const box = node.getBoundingClientRect();
    if (box.height > 0 && (rect.top < box.top || rect.bottom > box.bottom)) {
      node.scrollTop += rect.top - box.top - (box.height - rect.height) / 2;
    }
  }
  const targetRect = (match.range ?? match.container).getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height > 0) {
    const top = scrollerRect.top + 16;
    const bottom = scrollerRect.bottom - 16;
    if (targetRect.top < top || targetRect.bottom > bottom) {
      scroller.scrollTop += targetRect.top - (top + Math.max(0, bottom - top - targetRect.height) / 2);
    }
  } else {
    match.container.scrollIntoView?.({ block: "nearest" });
  }
}

/**
 * Settings as a modal over the workspace, which stays mounted so
 * chats keep streaming underneath. Every change applies and saves as it is
 * made; there is nothing to confirm or discard.
 */
export function SettingsPage({
  settings,
  themes,
  pets = [],
  onHatchPet,
  section,
  saveError,
  efforts,
  defaultTerminal,
  defaultEditor,
  onChange,
  onSection,
  onShowWelcome,
  onClose,
  onBrowseBackgrounds,
  onSavePreset,
  onRenamePreset,
  projects,
  servers,
  machines,
  liveUi,
  liveUiShielded = false,
  onUiAction,
  notice,
}: {
  /** What must stay in sight on every page: who is controlling this computer. */
  notice?: ReactNode;
  settings: Settings;
  /** The colour themes to pick from. */
  themes: readonly ThemeInfo[];
  /** The pets to pick from. */
  pets?: readonly PetInfo[];
  /** Opens the dialog that has Codex make a new pet. */
  onHatchPet?: () => void;
  section: SettingsSection;
  /** The last save failed with this; cleared by the next one that works. */
  saveError: string | null;
  /** The levels the agents' models report, as the model menu offers them. */
  efforts: readonly ReasoningEffort[];
  /** What "Open in terminal" uses while the field is empty, e.g. "ghostty". */
  defaultTerminal: string | undefined;
  /** What "Open in editor" uses while the field is empty, e.g. "nvim". */
  defaultEditor: string | undefined;
  /** Merges into the current settings and saves shortly after. */
  onChange: (patch: Partial<Settings>) => void;
  onSection: (section: SettingsSection) => void;
  onShowWelcome?: () => void;
  onClose: () => void;
  onBrowseBackgrounds: () => void;
  /** Asks for a name for the theme and background on screen. */
  onSavePreset: () => void;
  onRenamePreset: (id: string) => void;
  projects: readonly Project[];
  servers: Omit<ComponentProps<typeof ConnectionsSection>, "onTerminal" | "revealSetup">;
  machines: Pick<ComponentProps<typeof MachinesSection>, "initial" | "chats" | "agent"> & { request: number };
  /** Klein Live UI, managed under Appearance; left out, the section isn't shown. */
  liveUi?: LiveUiState;
  /** Runs a custom element's action (Open, Run) from the Live UI list. */
  onUiAction?: UiActionRunner;
  /** Klein is asking the user something: custom elements can't be run from here meanwhile. */
  liveUiShielded?: boolean;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [stepPick, setStepPick] = useState<number | "first" | "last" | null>(null);
  // A job notification can arrive while a search is filtering the rail. Clear
  // the old query before rendering the requested machine, job or project.
  const [lastRequest, setLastRequest] = useState(machines.request);
  if (machines.request !== lastRequest) {
    setLastRequest(machines.request);
    if (machines.request !== 0) {
      setSearchQuery("");
      setStepPick(null);
    }
  }
  const [scrollSeq, setScrollSeq] = useState(0);
  const [domMatchState, setDomMatchState] = useState<{ count: number; active: number }>({ count: 0, active: -1 });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const dark = useMediaQuery("(prefers-color-scheme: dark)");
  const themeTitle = useId();
  const theme = findTheme(themes, settings.colorTheme);
  const themeForces = forcedMode(theme);
  const current = SECTIONS.find((entry) => entry.id === section) ?? SECTIONS[0]!;
  const effortChoices = defaultEffortChoices(efforts, settings.defaultEffort);
  // The agents that can write titles: asked when New chats is first opened.
  const [textAgents, setTextAgents] = useState<ProviderStatus[] | "failed" | null>(null);
  useEffect(() => {
    if (section !== "chats" || textAgents !== null) return undefined;
    let live = true;
    window.klein.detectProviders(LOCAL_CONNECTION_ID).then(
      (found) => {
        if (live) setTextAgents(found);
      },
      () => {
        if (live) setTextAgents("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [section, textAgents]);
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    onChange({ [key]: value } as Partial<Settings>);
  const catalogProject = projects.find((project) => project.connectionId === undefined)?.id ?? "";
  const catalog = useModelCatalog(section === "models", catalogProject);
  // A modal like any other: Escape (after any menu or dialog on top) leaves, Tab stays inside.
  const ref = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const searchEntries = useMemo(
    () =>
      settingsSearchEntries({
        settings,
        themes,
        pets,
        efforts,
        defaultTerminal,
        defaultEditor,
        mobile: servers.mobile,
        connections: servers.connections,
        catalogModels: catalog.models,
      }),
    [settings, themes, pets, efforts, defaultTerminal, defaultEditor, servers.mobile, servers.connections, catalog.models],
  );
  const needle = searchQuery.trim().toLowerCase();
  const { matchingSections, machinePage } = useMemo(
    () => searchSettingsSections(searchEntries, searchQuery),
    [searchEntries, searchQuery],
  );
  const matchingSectionSet = useMemo(() => new Set<SettingsSection>(matchingSections), [matchingSections]);

  const handleSearchChange = useCallback(
    (next: string) => {
      setSearchQuery(next);
      setStepPick(null);
      setScrollSeq((seq) => seq + 1);
      const { firstSection } = searchSettingsSections(searchEntries, next);
      if (firstSection !== null && firstSection !== section) {
        onSection(firstSection);
      }
    },
    [onSection, searchEntries, section],
  );

  const lastScrolledSeq = useRef(0);
  const syncHighlights = useCallback(
    (forceScroll: boolean) => {
      const content = contentRef.current;
      if (content === null || needle === "") {
        if (content !== null) clearDomSearchMarks(content);
        clearSettingsHighlights();
        setDomMatchState((prev) => (prev.count === 0 && prev.active === -1 ? prev : { count: 0, active: -1 }));
        return;
      }
      const matches = collectDomMatches(content, needle);
      clearDomSearchMarks(content);
      if (matches.length === 0) {
        clearSettingsHighlights();
        setDomMatchState((prev) => (prev.count === 0 && prev.active === -1 ? prev : { count: 0, active: -1 }));
        return;
      }
      let active = 0;
      if (stepPick === "first") {
        active = 0;
      } else if (stepPick === "last") {
        active = matches.length - 1;
      } else if (typeof stepPick === "number") {
        active = Math.max(0, Math.min(matches.length - 1, stepPick));
      } else {
        for (let i = 1; i < matches.length; i += 1) {
          if (matches[i]!.tier > matches[active]!.tier) active = i;
        }
      }
      for (const match of matches) {
        match.container.setAttribute("data-search-match", "true");
      }
      const currentMatch = matches[active]!;
      // The text index includes closed groups. Reveal only the path to the
      // selected result, leaving other groups and the search field undisturbed.
      let opened = false;
      for (let group = currentMatch.element.closest("details"); group && content.contains(group); group = group.parentElement?.closest("details") ?? null) {
        if (!group.open) {
          group.open = true;
          opened = true;
        }
      }
      currentMatch.container.setAttribute("data-search-current", "true");
      if (currentMatch.element !== currentMatch.container) {
        currentMatch.element.setAttribute("data-search-current", "true");
      }
      const ranges = matches.flatMap((match) => (match.range !== null ? [match.range] : []));
      setSettingsHighlight(SETTINGS_FIND_ALL, ranges);
      setSettingsHighlight(SETTINGS_FIND_CURRENT, currentMatch.range !== null ? [currentMatch.range] : []);
      setDomMatchState((prev) =>
        prev.count === matches.length && prev.active === active ? prev : { count: matches.length, active },
      );
      if (forceScroll || opened) {
        scrollSettingsMatchIntoView(currentMatch, scroller.current);
      }
    },
    [needle, stepPick],
  );

  useLayoutEffect(() => {
    const shouldScroll = scrollSeq !== lastScrolledSeq.current;
    lastScrolledSeq.current = scrollSeq;
    syncHighlights(shouldScroll);
  }, [current.id, needle, scrollSeq, stepPick, syncHighlights]);

  useEffect(() => {
    const content = contentRef.current;
    if (content === null || needle === "") return undefined;
    const observer = new MutationObserver((records) => {
      // Live PTY output is private and changes often. Search only settings.
      if (records.some(({ target }) => !(target instanceof Element ? target : target.parentElement)?.closest(".mc-terminal"))) {
        syncHighlights(false);
      }
    });
    observer.observe(content, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [current.id, needle, syncHighlights]);

  useEffect(() => () => clearSettingsHighlights(), []);

  useEffect(() => {
    if (needle === "") scroller.current?.scrollTo?.({ top: 0 });
  }, [section]);

  const stepSearch = useCallback(
    (direction: 1 | -1) => {
      if (needle === "") return;
      const content = contentRef.current;
      const matches = content !== null ? collectDomMatches(content, needle) : [];
      const count = matches.length;
      const active = domMatchState.active >= 0 && domMatchState.active < count ? domMatchState.active : 0;
      const nextIndex = active + direction;
      if (count > 0 && nextIndex >= 0 && nextIndex < count) {
        setStepPick(nextIndex);
        setScrollSeq((seq) => seq + 1);
        return;
      }
      if (matchingSections.length > 1 || (matchingSections.length === 1 && matchingSections[0] !== current.id)) {
        const at = matchingSections.indexOf(current.id);
        const nextSectionIndex =
          at < 0
            ? 0
            : (at + direction + matchingSections.length) % matchingSections.length;
        const target = matchingSections[nextSectionIndex];
        if (target !== undefined && target !== current.id) {
          setStepPick(direction === 1 ? "first" : "last");
          setScrollSeq((seq) => seq + 1);
          onSection(target);
          return;
        }
      }
      if (count > 0) {
        setStepPick((active + direction + count) % count);
        setScrollSeq((seq) => seq + 1);
      }
    },
    [current.id, domMatchState.active, matchingSections, needle, onSection],
  );

  // ⌘F / Ctrl+F focuses the settings search bar from anywhere on the page.
  useEffect(() => {
    const mac = document.body.dataset["platform"] === "darwin";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      // A stacked confirmation owns the keyboard until it closes.
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"]') !== ref.current) return;
      const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const letter = event.key.toLowerCase();
      if (command && !event.shiftKey && (letter === "f" || (event.code === "KeyF" && !/^[a-z]$/.test(letter)))) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const hasAnyMatch = domMatchState.count > 0 || matchingSections.length > 0;
  const searching = needle !== "" && hasAnyMatch;
  const destinations = searching
    ? SECTIONS.filter(({ id }) => matchingSectionSet.has(id) || (id === current.id && domMatchState.count > 0))
    : SECTIONS;
  const searchCountLabel =
    needle === ""
      ? ""
      : domMatchState.count > 0
        ? matchLabel(domMatchState.active, domMatchState.count)
        : matchingSections.length > 0
          ? `${matchingSections.length} ${matchingSections.length === 1 ? "section" : "sections"}`
          : "No matches";

  return (
    <>
      <WorkspaceDialog
        label="Settings"
        title={current.label}
        closeLabel="Close settings"
        className="settings-page"
        dialogRef={ref}
        scrollRef={scroller}
        onClose={onClose}
        current={current.id}
        entries={destinations}
        filtered={searching}
        onSelect={(id) => {
          setStepPick(null);
          setScrollSeq((seq) => seq + 1);
          if (id !== current.id) onSection(id);
        }}
        sidebar={
          <div aria-label="Search settings" className="settings-search" role="search">
            <Search className="settings-search-icon" size={14} />
            <TextField
              inline
              aria-label="Search settings"
              autoFocus
              className="settings-search-input"
              placeholder="Search settings…"
              ref={searchInputRef}
              spellCheck={false}
              value={searchQuery}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape" && searchQuery !== "") {
                  event.preventDefault();
                  event.stopPropagation();
                  handleSearchChange("");
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  stepSearch(event.shiftKey ? -1 : 1);
                }
              }}
            />
            {needle !== "" && (
              <div className="settings-search-actions">
                <span aria-live="polite" className="settings-search-count">
                  {searchCountLabel}
                </span>
                <IconButton
                  size="sm"
                  aria-label="Previous match"
                  disabled={!hasAnyMatch}
                  onClick={() => stepSearch(-1)}
                  onMouseDown={(event) => event.preventDefault()}
                  title="Previous match  Shift+Enter"
                >
                  <ChevronUp size={14} />
                </IconButton>
                <IconButton
                  size="sm"
                  aria-label="Next match"
                  disabled={!hasAnyMatch}
                  onClick={() => stepSearch(1)}
                  onMouseDown={(event) => event.preventDefault()}
                  title="Next match  Enter"
                >
                  <ChevronDown size={14} />
                </IconButton>
                <IconButton
                  size="sm"
                  aria-label="Clear search"
                  onClick={() => {
                    handleSearchChange("");
                    searchInputRef.current?.focus();
                  }}
                  onMouseDown={(event) => event.preventDefault()}
                  title="Clear  Esc"
                >
                  <X size={14} />
                </IconButton>
              </div>
            )}
          </div>
        }
      >
        <div className="workspace-content settings-content" data-section={current.id} ref={contentRef}>
          {notice}
          {current.blurb !== undefined && <p className="settings-blurb">{current.blurb}</p>}
          {saveError !== null && <div className="dialog-error" role="alert">Couldn't save: {saveError}</div>}

          {current.id === "general" && (
            <section className="settings-section">
              <div className="settings-group">
                <Row hint={NOTIFICATIONS_HINT} title="Notifications">
                  {(label) => (
                    <Segmented<NotificationStyle | "off">
                      {...label}
                      options={[
                        { value: "off", label: "Off" },
                        { value: "island", label: <span title="Approve requests at the bottom of your screen">Island</span> },
                        { value: "system", label: "System" },
                      ]}
                      value={settings.notifications ? settings.notificationStyle : "off"}
                      onChange={(style) => onChange(style === "off"
                        ? { notifications: false }
                        : { notifications: true, notificationStyle: style })}
                    />
                  )}
                </Row>
                {settings.notifications && (
                  <Row hint={FINISHED_HINT} more={FINISHED_MORE} title="Notify when chats finish">
                    {(label) => <Toggle {...label} checked={settings.notifyFinished} onChange={(value) => update("notifyFinished", value)} />}
                  </Row>
                )}
              </div>
              <h3 className="settings-subhead">Privacy and data</h3>
              <div className="settings-group">
                <Row title="Share usage data and check feature flags" hint={PRIVACY_HINT} more={PRIVACY_MORE}>
                  {(label) => (
                    <Toggle {...label} checked={settings.telemetryEnabled} onChange={(value) => update("telemetryEnabled", value)} />
                  )}
                </Row>
                <ChatHistorySettings />
              </div>
            </section>
          )}

          {current.id === "appearance" && (
            <section className="settings-section">
              <div className="settings-group">
                <Row title="Mode" hint={themeForces && `${theme.name} only comes in ${themeForces}.`}>
                  {(label) => themeForces ? (
                    <span className="settings-note">{themeForces === "dark" ? "Dark" : "Light"}</span>
                  ) : (
                    <Segmented<ThemeSetting>
                      {...label}
                      options={[
                        { value: "system", label: "System" },
                        { value: "light", label: "Light" },
                        { value: "dark", label: "Dark" },
                      ]}
                      value={settings.theme}
                      onChange={(mode) => update("theme", mode)}
                    />
                  )}
                </Row>
                <Row title="Background" hint="Show a wallpaper or ASCII art behind chats.">
                  {(label) => (
                    <>
                      <Button aria-describedby={label["aria-describedby"]} onClick={onBrowseBackgrounds}>
                        <ImageIcon size={14} />
                        {settings.backdrop.image === "" ? "Choose…" : "Change…"}
                      </Button>
                      {settings.backdrop.image !== "" && (
                        <Toggle
                          {...label}
                          checked={backdropActive(settings.backdrop)}
                          onChange={(enabled) => update("backdrop", { ...settings.backdrop, enabled })}
                        />
                      )}
                    </>
                  )}
                </Row>
              </div>
              <div className="theme-head">
                <h3 id={themeTitle}>Theme</h3>
                <CustomThemes />
              </div>
              <ThemePicker
                dark={dark}
                labelledBy={themeTitle}
                themes={themes}
                value={settings.colorTheme}
                onChange={(id) => update("colorTheme", id)}
              />
              <AppearancePresets
                dark={dark}
                settings={settings}
                themes={themes}
                onChange={onChange}
                onRename={onRenamePreset}
                onSave={onSavePreset}
              />
              <PetSection
                pets={pets}
                value={settings.pet}
                onChange={(pet) => update("pet", pet)}
                onHatch={() => onHatchPet?.()}
              />
              {liveUi !== undefined && <LiveUiSection liveUi={liveUi} shielded={liveUiShielded} onAction={(action, origin) => onUiAction?.(action, origin)} />}
            </section>
          )}

          {current.id === "chats" && (
            <section className="settings-section">
              <div className="settings-group">
                <Row title="Permission mode">
                  {(label) => (
                    <Select
                      {...label}
                      shield
                      options={(Object.keys(MODE_LABELS) as PermissionMode[]).map((mode) => ({
                        value: mode,
                        label: MODE_LABELS[mode],
                      }))}
                      value={settings.defaultMode}
                      onChange={(mode) => update("defaultMode", mode)}
                    />
                  )}
                </Row>
                <Row hint={EFFORT_HINT} title="Reasoning effort">
                  {(label) => (
                    <Select<ReasoningEffort | "">
                      {...label}
                      options={[null, ...effortChoices].map((effort) => ({
                        value: effort ?? "",
                        label: effort === null ? "Default" : effortLabel(effort),
                      }))}
                      value={settings.defaultEffort ?? ""}
                      onChange={(effort) => update("defaultEffort", effort === "" ? null : effort)}
                    />
                  )}
                </Row>
                <Row
                  hint="Each chat gets its own branch, so parallel chats never collide." more="Right-click a project for files to copy and a setup command."
                  title="Work in a git worktree"
                >
                  {(label) => (
                    <Toggle
                      {...label}
                      checked={settings.worktreeByDefault}
                      onChange={(value) => update("worktreeByDefault", value)}
                    />
                  )}
                </Row>
              </div>
              <h3 className="settings-subhead">Writing</h3>
              <div className="settings-group">
                <Row hint="Press i to type and Esc for Normal mode." more="Enter sends, Shift+Enter adds a line." title="Vim mode">
                  {(label) => (
                    <Toggle {...label} checked={settings.composerVimMode} onChange={(value) => update("composerVimMode", value)} />
                  )}
                </Row>
                <Row hint="Replaces swear words in your prompt with stars (*) before sending." title="Filter swear words">
                  {(label) => (
                    <Toggle {...label} checked={settings.censorSwearWords} onChange={(value) => update("censorSwearWords", value)} />
                  )}
                </Row>
              </div>
              <h3 className="settings-subhead">Titles and summaries</h3>
              <div className="settings-group">
                <Row hint={textModelHint(settings.textProvider, textAgents)} title="Written by">
                  {(label) => (
                    <Select
                      {...label}
                      options={textProviderOptions(textAgents, settings.textProvider)}
                      value={settings.textProvider}
                      onChange={(provider) =>
                        provider !== settings.textProvider &&
                        onChange({ textProvider: provider, textModel: TEXT_MODEL_DEFAULTS[provider] })
                      }
                    />
                  )}
                </Row>
                <Row hint={AUTO_SUMMARY_HINT} title="Summarize long replies">
                  {(label) => <Toggle {...label} checked={settings.autoSummaries} onChange={(value) => update("autoSummaries", value)} />}
                </Row>
                <Row hint={SUGGESTIONS_HINT} title="Composer suggestions">
                  {(label) => (
                    <Toggle {...label} checked={settings.composerSuggestions} onChange={(value) => update("composerSuggestions", value)} />
                  )}
                </Row>
              </div>
            </section>
          )}

          {current.id === "models" && (
            <ModelsSection
              defaults={settings.defaultModels ?? {}}
              onDefaultsChange={(defaultModels) => update("defaultModels", defaultModels)}
              agents={catalog.agents}
              hidden={settings.hiddenModels}
              models={catalog.models}
              onChange={(hiddenModels) => update("hiddenModels", hiddenModels)}
              onRetryAgents={catalog.reloadAgents}
              onRetryModels={catalog.reloadModels}
            />
          )}

          {current.id === "tools" && (
            <>
            <section className="settings-section">
              <div className="settings-group">
                <Row
                  hint={
                    defaultEditor !== undefined
                      ? `Leave empty to use your default editor (${defaultEditor}).`
                      : "Leave empty to use the first one found (Cursor, VS Code, Zed…)."
                  }
                  title="Editor command"
                >
                  {(label) => (
                    <TextField
                      mono
                      {...label}
                      placeholder={defaultEditor ?? "code"}
                      spellCheck={false}
                      value={settings.editorCommand}
                      onChange={(event) => update("editorCommand", event.target.value)}
                    />
                  )}
                </Row>
                <Row
                  hint={
                    defaultTerminal !== undefined
                      ? // Non-breaking hyphens keep a name like xdg-terminal-exec on one line.
                        `Leave empty to use your default terminal (${defaultTerminal.replaceAll("-", "\u2011")}).`
                      : "No terminal found. Set the command that opens one."
                  }
                  title="Terminal"
                >
                  {(label) => (
                    <TextField
                      mono
                      {...label}
                      placeholder={defaultTerminal ?? ""}
                      spellCheck={false}
                      value={settings.terminalCommand}
                      onChange={(event) => update("terminalCommand", event.target.value)}
                    />
                  )}
                </Row>
              </div>
            </section>
            <h3 className="settings-subhead" id="settings-mcp">MCP servers</h3>
            <p className="settings-blurb">Extra tools for new Claude Code and Codex chats on this computer. Open chats keep the ones they started with.</p>
            <McpServersSection servers={settings.mcpServers} onChange={(next) => update("mcpServers", next)} />
            {servers.connections.some((connection) => connection.kind === "remote") && (
              <>
                <h3 className="settings-subhead" id="settings-klein-mcp">Klein MCP</h3>
                <p className="settings-blurb">Lets Claude, ChatGPT or Cursor run the coding agents on one of your servers.</p>
                <KleinMcpSection connections={servers.connections} onAddServer={() => showMachines({ section: "Connections" })} />
              </>
            )}
            </>
          )}

          {current.id === "computer" && (
            <ComputerSection value={settings.computer} onChange={(computer) => update("computer", computer)} />
          )}

          {current.id === "machines" && (
            <MachinesSection
              key={machines.request}
              initial={machines.initial}
              searchPage={machinePage}
              projects={projects}
              chats={machines.chats}
              reconnect={servers.onReconnect}
              agent={machines.agent}
              close={onClose}
              sites={<SitesSection />}
              connections={(onTerminal) => (
                <ConnectionsSection
                  {...servers}
                  onTerminal={onTerminal}
                  revealSetup={/code|manual|klein:\/\/|add (server|computer|connection)|token|certificate|address/.test(needle)}
                />
              )}
            />
          )}

          {current.id === "usage" && <UsageSection />}

          {current.id === "help" && (
            <>
              <About />
              <HelpSection onShowWelcome={onShowWelcome} />
            </>
          )}
        </div>
      </WorkspaceDialog>
    </>
  );
}
