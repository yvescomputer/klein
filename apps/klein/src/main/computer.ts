// Klein Computer in Klein's main process: the host around ComputerService.
// It owns the bridge socket the per-chat klein-computer MCP servers call
// into, attaches that server to local Claude Code and Codex chats while the
// user has the feature on, turns the service's approval prompts into cards
// in the chat (answered from the renderer), persists "Always allow", and is
// where the kill switch lands: the Stop buttons, the menu item, the chat's
// own Interrupt and `klein --computer-stop[=<chat>]` from a global key bind.
//
// On Linux, Windows and macOS it serves the Klein browser extension (BrowserHub): agents
// work in the user's own browser, with their logins, in a tab group per chat.
// Settings > Computer > Browser sets the extension's native-messaging host up
// for the user's browsers.
//
// It also feeds the Computer pane: the live view's frames (LiveView, at the
// rate the pane asks for, never while Klein is hidden), the action log, and
// the user's own input once they take a desktop over; and it tells the rest
// of the desktop (omarchy.ts: the state file the bar widget reads, and
// notifications) who is using the computer.
//
// Only Klein can issue an MCP token. Paired peers use an independent,
// socket-scoped grant confirmed on this desktop (paired-computer.ts).
//
// On macOS the service drives the user's own apps through the helper
// (Klein Computer.app), and agents reach the tools over MCP's HTTP transport
// on 127.0.0.1 (McpHttpServer) instead of the bridge: Klein.app's RunAsNode
// fuse is off there, so its binary cannot run computer-mcp.mjs. The server
// answers a chat's token only over connections from the agent Klein started
// with it, or from what that agent runs (peer.ts): not from the Run panel's
// commands, or the terminal and editor Klein opens, though Klein started those
// too.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import {
  AgentDesktop,
  buildPlugin,
  HyprPlugin,
  selfTest,
  BRIDGE_SOCKET_ENV,
  BRIDGE_TOKEN_ENV,
  BROWSERS,
  BrowserHub,
  BrowserHubBusy,
  browserSetup,
  browserLaunch,
  browserSocketPath,
  installBrowserHost,
  refreshBrowserHost,
  uninstallBrowserHost,
  withSiteAccess,
  blockText,
  BridgeServer,
  bridgeSocketPath,
  ComputerService,
  appClass,
  computerPlatform,
  desktopIdFor,
  entryIdentity,
  hardBlock,
  Hypr,
  hostInstance,
  errorResult,
  instructionsFor,
  listInstances,
  LiveView,
  MacHelper,
  macIdentity,
  macBlockText,
  McpHttpServer,
  MCP_SERVER_NAME,
  normalizeComputerSettings,
  readDesktopRecord,
  realRuntimeDir,
  sweepStale,
  textResult,
  toolsFor,
  withAppAccess,
} from "@klein-kit/computer";
import { PairedComputers, PAIRED_INSTRUCTIONS, PAIRED_TOOLS, type PairingOptions } from "./paired-computer.js";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { RemoteControls } from "./remote-control.js";
import { HANDOFF_MS, SCREEN_INSTRUCTIONS, SCREEN_TOOL } from "./screen-handoff.js";
import type {
  ChatComputerState,
  ComputerAction,
  ComputerPrompt as ServicePrompt,
  ComputerServiceOptions,
  ComputerSettings,
  ComputerPlatform,
  ComputerState,
  LiveWatch,
  PromptAnswer,
  ScreenTarget,
  SweepOptions,
  ToolResult,
} from "@klein-kit/computer";
import type { McpServerConfig } from "@klein-kit/core";
import type { BrowserOverview, ComputerApp, ComputerEvent, ComputerFrame, ComputerInput, ComputerOverview, ComputerPrompt, ComputerWatch } from "../shared/ipc.js";
import { REMOTE_SELF } from "../shared/remote.js";
import type { ComputerSession, Omarchy } from "./omarchy.js";

/** How long a tool call may stay open: a card or a handoff can wait for the user for minutes. */
const TOOL_TIMEOUT_SEC = 30 * 60;

/** Actions kept per chat for the pane's log. */
const LOG_SIZE = 200;

/** What a token stands for; the bridge hands this very object to every call, so a mode change applies at once. */
interface Binding {
  chatId: string;
  readOnly: boolean;
  /** Full access: no cards for apps or sites; confirm_action still asks about what the user didn't ask for. */
  fullAccess: boolean;
  /** The agent CLI's process, once spawned (agentStarted): on macOS the only one, with what it runs, that may use the token. */
  agentPid?: number;
}

export interface ComputerHostOptions {
  pairing?: PairingOptions;
  /** Remote control, which takes agents' handoffs to the user's devices. */
  remote?: () => Pick<RemoteControls, "destination" | "offer"> | undefined;
  /** Where Omarchy's own notifications don't exist: a step waits for the user. */
  notifyTurn?: (chatId: string, title: string, body: string) => void;
  /** How long hand_off_screen waits (tests). */
  handoffMs?: number;
  /** Klein's userData dir. */
  userData: string;
  /** Where the bundled helpers are (dist/native, or resources/native when packaged). */
  nativeDir: string;
  /** dist/computer-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  settings: () => ComputerSettings;
  saveSettings: (computer: ComputerSettings) => void;
  send: (event: ComputerEvent) => void;
  /** The app menu shows Stop or Resume. */
  onPausedChange: (paused: boolean) => void;
  /** Live view frames, on their own channel. */
  sendFrame?: (frame: ComputerFrame) => void;
  /** Whether Klein's window has the user's focus (notifications are for when it has not). */
  focused?: () => boolean;
  /** A chat's title, for notifications and the bar widget. */
  chatTitle?: (chatId: string) => string | undefined;
  /** What the user themselves wrote in a chat: asking for something there allows the steps it takes. */
  userMessages?: (chatId: string) => readonly string[];
  /** The state file, notifications and theme of Omarchy; absent where Klein runs without them (tests). */
  omarchy?: Omarchy;
  /** Where the bridge socket goes (default: $XDG_RUNTIME_DIR); tests use their own. */
  runtimeDir?: string;
  /**
   * What runs the MCP script, as Node (ELECTRON_RUN_AS_NODE): Klein's own
   * binary (default: process.execPath). Under vitest that is plain Node, so
   * the GUI test passes Electron's.
   */
  runtime?: string;
  /** Replaces parts of the service's wiring (tests: a test host, stubbed support and apps). */
  service?: Partial<Omit<ComputerServiceOptions, "settings" | "ask" | "remember" | "onState">>;
  /** For the startup sweep (tests: a /proc lookalike). */
  sweep?: Omit<SweepOptions, "runtimeDir">;
  /** Which backend runs (default: this OS's); null for none, as on an OS Klein Computer does not run on. Tests run either backend anywhere. */
  platform?: ComputerPlatform | null | undefined;
  /** MCP transport: loopback HTTP (default on all OSes, avoids spawning an Electron stdio shim per session) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
  /** macOS: the helper's executable (Klein Computer.app/Contents/MacOS/klein-computer-mac), if this build has one. */
  macHelper?: string | undefined;
  /** Klein's version, which the HTTP MCP server reports (macOS). */
  version?: string;
  /** klein-hypr.cpp, Klein's optional Hyprland plugin, built on the user's machine when they turn it on (Linux). */
  pluginSource?: string;
  /** dist/browser-host.mjs (outside the asar): native-messaging host on Linux and Windows. */
  browserHostScript?: string;
  /** macOS's standalone relay, in Contents/Helpers; independent of app-control permissions. */
  browserNativeHost?: string;
  /** The browser extension's folder (resources/browser-extension), copied for the user to load. */
  browserExtension?: string;
  /** The Hyprland the plugin goes into, and its self-test runs nested in (default: the user's). Tests pass a stand-in. */
  pluginHost?: () => Hypr | undefined;
}

/** Klein's Hyprland plugin, as Settings > Computer shows it. */
export interface WindowPluginStatus {
  state: "off" | "working" | "on" | "failed";
  detail?: string;
}

/** XDG_DATA_HOME/klein/computer/home: agent profiles outlive Klein's userData (and a reinstall). */
function profilesDir(): string {
  return join(process.env["XDG_DATA_HOME"] || join(homedir(), ".local", "share"), "klein", "computer", "home");
}

/**
 * A script inside app.asar is readable by Electron's own fs but not by a
 * process started from a path, so packaged builds unpack it (asarUnpack).
 */
export function unpackedPath(path: string): string {
  return path.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`);
}

const CHAT_ID = /^[A-Za-z0-9-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `klein --computer-stop[=<chat>]` and `klein --computer-show=<chat>`, as a
 * second instance passes them on. Chromium hands a second instance its
 * switches first, its own ones mixed in, and the positional arguments last
 * (`[exe, --computer-stop, --allow-file-access-from-files, <appdir>, <id>]`),
 * so the id rides on the switch; a separate id is only taken when it is a
 * chat id (a UUID) among the positional arguments.
 */
export function computerCommand(argv: readonly string[]): { command: "stop" | "show"; chatId?: string } | undefined {
  for (const [flag, command] of [
    ["--computer-stop", "stop"],
    ["--computer-show", "show"],
  ] as const) {
    const at = argv.findIndex((arg) => arg === flag || arg.startsWith(`${flag}=`));
    if (at < 0) continue;
    const attached = argv[at]!.startsWith(`${flag}=`) ? argv[at]!.slice(flag.length + 1) : undefined;
    const positional = argv.slice(1).filter((arg) => !arg.startsWith("-") && UUID.test(arg)).at(-1);
    const candidate = attached ?? positional;
    const chatId = candidate !== undefined && CHAT_ID.test(candidate) ? candidate : undefined;
    if (command === "show" && chatId === undefined) return undefined;
    return chatId !== undefined ? { command, chatId } : { command };
  }
  return undefined;
}

/**
 * Modes in which the agent may look but not act: Klein's read-only, and
 * Claude Code's plan mode, which is what read-only becomes there and which
 * the agent also enters by itself (EnterPlanMode), reporting it.
 */
export function looksOnly(mode: string | undefined): boolean {
  return mode === "read-only" || mode === "plan";
}

export class KleinComputer {
  readonly service: ComputerService;
  readonly paired?: PairedComputers;
  readonly #options: ComputerHostOptions;
  /** Where Klein Computer runs at all: Linux and macOS. */
  readonly #platform: ComputerPlatform | undefined;
  /** The agent profiles, whose throwaway ones the startup sweep removes. */
  readonly #homesDir: string;
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  /** macOS: the MCP endpoint agents reach over 127.0.0.1. */
  #http: Promise<McpHttpServer<Binding>> | undefined;
  /** Tokens by session id: revoked when that session ends. */
  readonly #tokens = new Map<string, { token: string; chatId: string }>();
  /** Each issued token's binding, by token. */
  readonly #bindings = new Map<string, Binding>();
  /** Cards on screen, by prompt id. */
  readonly #prompts = new Map<string, {
    prompt: ComputerPrompt;
    answer: (answer: PromptAnswer) => void;
    /** Takes the handoff back from the user's devices. */
    withdraw?: (() => void) | undefined;
  }>();
  /** What the user said with their answer on a device, by prompt id, until the agent has it. */
  readonly #notes = new Map<string, string>();
  /** Chats whose hand_off_screen waits for the user. */
  readonly #handingOff = new Map<string, AbortController>();
  #paused = false;
  readonly #live: LiveView;
  /** What the renderer shows (see watch), and whether Klein's window is seen. */
  #watch: LiveWatch | undefined;
  #visible = true;
  /** Recent actions per chat, oldest first. */
  readonly #log = new Map<string, ComputerAction[]>();
  /** The chat on screen in Klein. */
  #activeChat: string | undefined;
  /** Chats whose agent used the computer in the turn running now. */
  readonly #usedThisTurn = new Set<string>();
  /**
   * Each chat's turn count, for its notifications' keys: Omarchy sends one
   * per key, and a turn's notice skipped while the user looked at the chat
   * must not swallow the next turn's.
   */
  readonly #turns = new Map<string, number>();
  /** When each chat started using the computer, for the bar widget. */
  readonly #since = new Map<string, string>();
  /** The app each chat's agent last worked in. */
  readonly #lastApp = new Map<string, string>();
  #lastState: ComputerState = { paused: false, chats: [] };
  /** klein-hypr while it is loaded in the user's Hyprland. */
  #plugin: HyprPlugin | undefined;
  #pluginStatus: WindowPluginStatus = { state: "off" };
  /** Turning it on or off, one at a time. */
  #pluginWork: Promise<void> = Promise.resolve();
  /** The Klein browser extension's connection, while this Klein serves it. */
  #hub: BrowserHub | undefined;
  #hubStarting: Promise<void> | undefined;
  /** Another Klein serves the browser socket. */
  #hubBusy = false;

  constructor(options: ComputerHostOptions) {
    this.#options = options;
    this.#platform = options.platform === null ? undefined : (options.platform ?? computerPlatform());
    this.#homesDir = options.service?.homesDir ?? profilesDir();
    this.service = new ComputerService({
      host: () => {
        const signature = hostInstance();
        return signature ? new Hypr(signature) : undefined;
      },
      stateDir: join(options.userData, "computer"),
      homesDir: this.#homesDir,
      inputHelper: join(options.nativeDir, "klein-input"),
      noNewPrivsHelper: join(options.nativeDir, "klein-nnp"),
      settings: options.settings,
      ask: (prompt, signal) => this.#ask(prompt, signal),
      enable: () => {
        const next = { ...options.settings(), enabled: true };
        options.saveSettings(next);
        options.send({ type: "settings", computer: next });
        this.settingsChanged();
      },
      remember: (appId, scope, access) => {
        const next = withAppAccess(options.settings(), appId, scope, access);
        options.saveSettings(next);
        options.send({ type: "settings", computer: next });
      },
      onState: (state) => this.#state(state),
      onAction: (action) => this.#action(action),
      platform: this.#platform ?? "linux",
      macHelper: () => {
        const path = options.macHelper;
        if (!path) return undefined;
        // Klein's own process hard-blocks its windows whatever it is called (a development build runs as "Electron").
        return new MacHelper({ path, kleinPids: [process.pid], onLog: () => console.warn("klein computer helper emitted a diagnostic.") });
      },
      windowPlugin: () => this.#plugin,
      browser: () => this.#hub,
      chatTitle: (chatId) => this.paired?.title(chatId) ?? options.chatTitle?.(chatId),
      ...(options.userMessages ? { userMessages: options.userMessages } : {}),
      rememberSite: (site, access) => {
        const next = withSiteAccess(options.settings(), site, access);
        options.saveSettings(next);
        options.send({ type: "settings", computer: next });
      },
      ...options.service,
    });
    if (options.pairing) this.paired = new PairedComputers({
      ...options.pairing,
      platform: this.#platform ?? "browser",
      service: this.service,
      enabled: () => options.settings().enabled,
      sharing: () => options.settings().enabled && options.settings().allowPaired === true,
      changed: () => this.#state(this.service.state()),
      action: (action) => this.#action(action),
      showDesktop: (id) => this.popOut(id, undefined, true),
      forget: (id) => {
        this.#usedThisTurn.delete(id);
        this.#turns.delete(id);
        this.#lastApp.delete(id);
        this.#log.delete(id);
      },
    });
    this.#live = new LiveView({
      frame: (chatId, width) => this.service.liveFrame(chatId, width),
      send: (chatId, frame, seq) =>
        this.#options.sendFrame?.({
          chatId,
          seq,
          image: new Uint8Array(frame.image.buffer, frame.image.byteOffset, frame.image.byteLength),
          width: frame.width,
          height: frame.height,
          ...(frame.pointer ? { pointer: frame.pointer } : {}),
        }),
      stalled: (chatId, reason) => this.#options.send({ type: "stalled", chatId, ...(reason !== undefined ? { reason } : {}) }),
      why: (chatId) => this.service.stalledBy(chatId),
      // macOS: each frame is a ScreenCaptureKit capture of one window by the helper.
      ...(this.service.platform === "macos" ? { fps: { live: 6, thumbnail: 1 } } : {}),
    });
  }

  state(): ComputerState {
    return this.paired?.state(this.service.state()) ?? this.service.state();
  }

  /**
   * The klein-computer MCP server for a new local session of `chatId`, or
   * undefined where it cannot run. Also while the feature is off: the agent
   * then learns it exists, and its first call asks the user to turn it on,
   * rather than it reaching for wtype or ydotool on the user's own seat. The token it
   * carries is bound to the session once it exists (bindSession). In
   * read-only `mode` the agent may look but not act (see setMode).
   */
  async warm(): Promise<void> {
    if (this.#options.platform === null || (this.#platform === undefined && process.platform !== "win32")) return;
    await this.service.support().catch(() => undefined);
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  async attach(chatId: string, mode?: string): Promise<{ config: McpServerConfig; token: string } | undefined> {
    if (this.#options.platform === null || (this.#platform === undefined && process.platform !== "win32")) return undefined;
    const support = await this.service.support();
    if (!support.available && !this.#browserInstall()) return undefined;
    const binding: Binding = { chatId, readOnly: looksOnly(mode), fullAccess: mode === "full-auto" };
    if (this.#options.transport !== "bridge" || this.service.platform === "macos" || process.platform === "win32" || !support.available) {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: { name: MCP_SERVER_NAME, url: http.url(token), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: MCP_SERVER_NAME,
        // Klein's own binary as plain Node: nothing else needs to be installed.
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: { ELECTRON_RUN_AS_NODE: "1", [BRIDGE_SOCKET_ENV]: bridge.path, [BRIDGE_TOKEN_ENV]: token },
        // Klein asks the user itself; the agent must not ask again.
        autoApprove: true,
        toolTimeoutSec: TOOL_TIMEOUT_SEC,
        startupTimeoutSec: 30,
      },
    };
  }

  /**
   * The agent attach()'s server was handed to is spawned: from now on its
   * process, and what it runs, may use the token. Call it before the agent
   * can connect (SessionOptions.onSpawn); until then the token is refused.
   */
  agentStarted(token: string, pid: number): void {
    const binding = this.#bindings.get(token);
    if (binding) binding.agentPid = pid;
  }

  bindSession(sessionId: string, chatId: string, token: string): void {
    this.#tokens.set(sessionId, { token, chatId });
  }

  /**
   * The session's mode changed: Klein's PermissionMode when the user picks
   * one, or the agent's own as it reports it (Claude Code's "plan" when the
   * agent enters plan mode itself). The server is attached with its tools
   * approved (Klein asks the user itself), so the agent's own read-only or
   * plan mode would not stop them: Klein refuses acting tools itself.
   */
  setMode(sessionId: string, mode: string): void {
    const bound = this.#tokens.get(sessionId);
    const binding = bound && this.#bindings.get(bound.token);
    if (!binding) return;
    const was = binding.readOnly;
    binding.readOnly = looksOnly(mode);
    binding.fullAccess = mode === "full-auto";
    // Calls that began while it could act (one waiting on a card, a long text being typed) end too.
    if (binding.readOnly !== was) this.paired?.endOutgoing(bound.chatId);
    if (binding.readOnly && !was) this.service.enforceReadOnly(bound.chatId);
  }

  /** A token that never got a session (it failed to start). */
  revoke(token: string): void {
    const binding = this.#bindings.get(token);
    if (binding) {
      this.paired?.endOutgoing(binding.chatId);
      this.#endHandOff(binding.chatId);
    }
    this.#bindings.delete(token);
    void this.#bridge?.then((bridge) => bridge.revoke(token));
    void this.#http?.then((http) => http.revoke(token));
  }

  /** The session ended or was closed: its token goes, and so does its chat's desktop. */
  async detach(sessionId: string): Promise<void> {
    const bound = this.#tokens.get(sessionId);
    if (!bound) return;
    this.#tokens.delete(sessionId);
    this.revoke(bound.token);
    // Another live session of the same chat keeps its desktop.
    if ([...this.#tokens.values()].some((other) => other.chatId === bound.chatId)) return;
    await this.service.closeChat(bound.chatId);
  }

  /** The chat's Interrupt also ends its computer calls in flight. */
  interrupt(chatId: string): void {
    this.paired?.endOutgoing(chatId);
    this.#endHandOff(chatId);
    this.service.interrupt(chatId);
  }

  async stop(chatId?: string, close = false): Promise<void> {
    const inbound = chatId && this.paired?.incoming(chatId);
    this.paired?.endOutgoing(chatId);
    this.paired?.endIncoming(chatId);
    if (inbound) return;
    this.#endHandOff(chatId);
    await this.service.stop(chatId, { closeDesktops: close });
  }

  resume(chatId?: string): void {
    this.service.resume(chatId);
    this.paired?.resume(chatId);
  }

  /** The user turned the feature off: every desktop ends (tokens stay, so turning it on again needs no restart). */
  async turnedOff(): Promise<void> {
    this.paired?.endIncoming();
    this.paired?.endOutgoing();
    for (const chatId of new Set(this.service.state().chats.map((chat) => chat.chatId))) await this.service.closeChat(chatId);
  }

  /**
   * A card's answer from the renderer. Answering a handoff (Hand back, or
   * I can't) also ends the user's control of the desktop, as the pane's
   * Hand back does: the agent is told it may go on, so its next call must
   * not wait for a second Hand back.
   */
  respond(promptId: string, answer: PromptAnswer, chatId?: string): boolean {
    const pending = this.#prompts.get(promptId);
    if (!pending || (chatId !== undefined && pending.prompt.chatId !== chatId)) return false;
    this.#prompts.delete(promptId);
    pending.withdraw?.();
    this.#options.send({ type: "prompt-closed", chatId: pending.prompt.chatId, id: promptId, answer });
    if (pending.prompt.kind === "handoff" && (answer === "done" || answer === "deny")) this.#handBack(pending.prompt.chatId);
    pending.answer(answer);
    return true;
  }

  owns(promptId: string): boolean {
    return this.#prompts.has(promptId);
  }

  /** The chat has a card open, or something of this or a paired computer that ends with its session. */
  holds(chatId: string): boolean {
    return this.service.holds(chatId)
      || this.paired?.holds(chatId) === true
      || [...this.#prompts.values()].some(({ prompt }) => prompt.chatId === chatId);
  }

  /** Cards still waiting for an answer, for a renderer that (re)loads. */
  pendingPrompts(): ComputerPrompt[] {
    return [...this.#prompts.values()].map((pending) => pending.prompt);
  }

  /** `klein --computer-stop[=<chat>]` / `--computer-show=<chat>`; true when argv was one of them. */
  handleArgv(argv: readonly string[], show: () => void): boolean {
    const command = computerCommand(argv);
    if (!command) return false;
    if (command.command === "stop") {
      // From a global key bind while the user works elsewhere: never raise or focus Klein.
      void this.stop(command.chatId);
    } else if (command.chatId !== undefined) {
      show();
      this.#options.send({ type: "show", chatId: command.chatId });
    }
    return true;
  }

  /**
   * Serves the browser extension's socket or named pipe, unless another Klein does,
   * and refreshes an existing native-messaging setup so it points at this
   * Klein. Once, at startup.
   */
  startBrowser(): Promise<void> {
    if (!["linux", "darwin", "win32"].includes(process.platform)) return Promise.resolve();
    this.#hubStarting ??= (async () => {
      try {
        this.#hub = await BrowserHub.listen({
          path: browserSocketPath(this.#options.runtimeDir),
          onStop: (chatId) => void this.stop(chatId),
          onChange: () => this.#options.send({ type: "browser" }),
        });
      } catch (error) {
        if (error instanceof BrowserHubBusy) this.#hubBusy = true;
        else console.warn("klein computer: could not open the browser socket.");
      }
      const install = this.#browserInstall();
      if (install && !this.#hubBusy) await refreshBrowserHost(install).catch(() => console.warn("klein computer: browser setup failed."));
    })();
    return this.#hubStarting;
  }

  #browserInstall() {
    const { browserHostScript, browserExtension } = this.#options;
    if (!browserHostScript || !browserExtension) return undefined;
    return { runtime: this.#options.runtime ?? process.execPath, hostScript: browserHostScript, extensionSource: browserExtension, ...(this.#options.browserNativeHost ? { nativeHost: this.#options.browserNativeHost } : {}) };
  }

  /** Settings > Computer > Browser. */
  async browserOverview(): Promise<BrowserOverview | undefined> {
    if (!["linux", "darwin", "win32"].includes(process.platform)) return undefined;
    await this.#hubStarting;
    const setup = await browserSetup();
    return {
      serving: this.#hub !== undefined,
      ...(this.#hubBusy ? { busy: true } : {}),
      connections: this.#hub?.connections() ?? [],
      setup,
    };
  }

  /** Sets the native-messaging host up for every browser here (Settings' Set up). */
  async installBrowser(): Promise<BrowserOverview | undefined> {
    const install = this.#browserInstall();
    if (!install) throw new Error("This build of Klein has no browser extension.");
    await installBrowserHost(install);
    return this.browserOverview();
  }

  async uninstallBrowser(): Promise<BrowserOverview | undefined> {
    await uninstallBrowserHost();
    return this.browserOverview();
  }

  /** Opens the browser's extensions page, where the user loads the extension (Settings' button). */
  openBrowserExtensions(browserId: string): void {
    const browser = BROWSERS.find((entry) => entry.id === browserId);
    if (!browser) throw new Error(`unknown browser ${browserId}`);
    const launch = browserLaunch(browserId);
    if (process.platform === "win32") {
      const roots = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((root): root is string => !!root);
      const executable = roots.map((root) => join(root, launch.command)).find(existsSync);
      if (!executable) throw new Error(`${browser.name}'s executable could not be found. Open its extensions page manually.`);
      launch.command = executable;
    }
    const child = spawn(launch.command, launch.args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => console.warn("klein computer: could not start the browser."));
    child.unref();
  }

  /** A card's Show tab: the agent's tab, in front in the user's browser. */
  showBrowserTab(chatId: string, tab: number): Promise<void> {
    return this.service.showBrowserTab(chatId, tab);
  }

  async overview(): Promise<ComputerOverview> {
    if (this.service.platform === "macos") return this.#macOverview();
    const [support, entries, profiles, browser] = await Promise.all([
      this.service.support(true),
      this.service.platform === "linux" && process.platform === "linux" ? this.service.apps(true).catch(() => []) : Promise.resolve([]),
      this.service.profiles(),
      this.browserOverview().catch(() => undefined),
    ]);
    const missing = support.dependencies.filter((dep) => !dep.found && dep.install?.startsWith("sudo pacman -S "));
    const packages = [...new Set(missing.map((dep) => dep.install!.slice("sudo pacman -S ".length)))];
    const apps: ComputerApp[] = entries.map((entry) => {
      const identity = entryIdentity(entry);
      const block = hardBlock(identity);
      const kind = appClass(identity);
      return {
        id: entry.id,
        name: entry.name,
        ...(kind ? { kind } : {}),
        ...(block ? { blocked: `Klein never lets an agent use ${blockText(block)}.` } : {}),
      };
    });
    return {
      support,
      ...(packages.length > 0 ? { installMissing: `sudo pacman -S --needed ${packages.join(" ")}` } : {}),
      state: this.state(),
      apps,
      profiles,
      auditDir: this.service.audit?.dir ?? join(this.#options.userData, "computer", "audit"),
      windowPlugin: this.windowPlugin,
      ...(browser ? { browser } : {}),
    };
  }

  /** Settings > Computer on macOS: the helper's permissions, the apps on this Mac, the suspended ones (in state). */
  async #macOverview(): Promise<ComputerOverview> {
    const support = await this.service.support(true);
    const browser = await this.browserOverview().catch(() => undefined);
    const apps = support.available || support.macos?.helper ? await this.service.mac!.apps().catch(() => []) : [];
    return {
      support,
      state: this.state(),
      apps: apps.map((app) => {
        const kind = appClass(macIdentity(app.app_id, app.name));
        return {
          id: app.app_id,
          name: app.name,
          ...(kind ? { kind } : {}),
          ...(app.block_reason ? { blocked: `Klein never lets an agent use ${macBlockText(app.block_reason)}.` } : {}),
        };
      }),
      profiles: [],
      ...(browser ? { browser } : {}),
      auditDir: this.service.audit?.dir ?? join(this.#options.userData, "computer", "audit"),
    };
  }

  /** macOS: shows macOS's prompt for one of Klein Computer's permissions; from Settings > Computer's button only. */
  async requestPermission(permission: "accessibility" | "screen_recording"): Promise<boolean> {
    const mac = this.service.mac;
    if (!mac) throw new Error("Klein Computer's permissions are a macOS thing.");
    return mac.requestPermission(permission);
  }

  /** macOS: lets Klein act again on an app it suspended (`pid`), or on every one. */
  async resumeApp(pid?: number): Promise<void> {
    await this.service.mac?.resume(pid);
    this.#options.send({ type: "state", state: this.state() });
  }

  resetProfile(profile: string): Promise<void> {
    return this.service.resetProfile(profile);
  }

  /**
   * Cleans up after a Klein that was killed (see sweepStale): agent desktops
   * left running without it, its desktops' files in $XDG_RUNTIME_DIR and
   * their TMPDIRs, its chats' throwaway profiles and its bridge socket. Run
   * once at startup; nothing of a live Klein is touched.
   */
  async sweep(): Promise<void> {
    if (process.platform !== "linux") return;
    const swept = await sweepStale({
      homesDir: this.#homesDir,
      ...this.#options.sweep,
      ...(this.#options.runtimeDir !== undefined ? { runtimeDir: this.#options.runtimeDir } : {}),
    });
    const what = [
      ...(swept.reaped.length > 0 ? [`ended desktops ${swept.reaped.join(", ")}`] : []),
      ...(swept.desktops.length > 0 ? [`removed the files of desktops ${swept.desktops.join(", ")}`] : []),
      ...(swept.tmpDirs.length > 0 ? [`removed temporary directories ${swept.tmpDirs.join(", ")}`] : []),
      ...(swept.profiles.length > 0 ? [`removed throwaway agent profiles ${swept.profiles.join(", ")}`] : []),
      ...(swept.sockets.length > 0 ? [`removed bridge sockets ${swept.sockets.join(", ")}`] : []),
    ];
    if (what.length > 0) console.warn(`klein computer: after a Klein that did not quit cleanly: ${what.join("; ")}`);
  }

  /** Klein is quitting: every desktop ends (closes already under way included), the socket goes. */
  async dispose(): Promise<void> {
    this.paired?.endIncoming();
    this.paired?.endOutgoing();
    this.#endHandOff();
    try {
      // Never left in the user's compositor once Klein is gone.
      await this.#pluginWork.catch(() => {});
      await this.#plugin?.unload().catch(() => {});
      this.#plugin = undefined;
      await this.#live.dispose();
      await this.service.dispose();
      await this.#options.omarchy?.close();
    } finally {
      // The socket goes whatever failed before it.
      const bridge = await this.#bridge?.catch(() => undefined);
      await bridge?.close();
      const http = await this.#http?.catch(() => undefined);
      await http?.close();
      await this.#hubStarting?.catch(() => {});
      await this.#hub?.close().catch(() => {});
    }
  }

  // ---- The Computer pane --------------------------------------------------------------

  /** What the renderer shows now (the pane's live view, while it is open), and its active chat. */
  watch(watch: ComputerWatch | undefined, activeChatId: string | undefined): void {
    this.#activeChat = activeChatId;
    this.#watch =
      watch && CHAT_ID.test(watch.chatId)
        ? { chatId: watch.chatId, mode: watch.mode === "live" ? "live" : "thumbnail", width: Math.max(64, Math.min(4096, Math.round(watch.width) || 0)) }
        : undefined;
    this.#live.watch(this.#watch);
    this.#liveChat();
  }

  /** Klein's window was hidden, minimized or left on a workspace nobody sees: no frames until it shows again. */
  setVisible(visible: boolean): void {
    this.#visible = visible;
    this.#live.setVisible(visible);
    this.#liveChat();
  }

  /** The user saved their settings. */
  settingsChanged(): void {
    if (!this.#options.settings().allowPaired) this.paired?.endIncoming();
    if (!this.#options.settings().enabled) this.paired?.endOutgoing();
    this.service.settingsChanged();
    this.syncPlugin();
  }

  get windowPlugin(): WindowPluginStatus {
    return { ...this.#pluginStatus };
  }

  /**
   * Loads klein-hypr into the user's Hyprland while the setting is on, and
   * unloads it when it goes off. Before any load: built for exactly this
   * Hyprland, and self-tested in a throwaway nested one. A failure turns the
   * setting back off and says why.
   */
  syncPlugin(): Promise<void> {
    this.#pluginWork = this.#pluginWork.catch(() => {}).then(async () => {
      const wanted = this.#options.settings().enabled && this.#options.settings().windowPlugin;
      if (!wanted) {
        if (this.#plugin) await this.#plugin.unload().catch(() => console.warn("klein-hypr: failed to unload the plugin."));
        this.#plugin = undefined;
        this.#pluginStatus = { state: "off" };
        return;
      }
      if (this.#plugin && (await this.#plugin.loaded())) return;
      this.#pluginStatus = { state: "working", detail: "Building and testing Klein's Hyprland plugin…" };
      this.#options.send({ type: "plugin", status: this.windowPlugin });
      try {
        this.#plugin = await this.#enablePlugin();
        this.#pluginStatus = { state: "on" };
      } catch (error) {
        this.#plugin = undefined;
        this.#pluginStatus = { state: "failed", detail: error instanceof Error ? error.message : String(error) };
        const next = { ...this.#options.settings(), windowPlugin: false };
        this.#options.saveSettings(next);
        this.#options.send({ type: "settings", computer: next });
      }
    });
    return this.#pluginWork.then(() => this.#options.send({ type: "plugin", status: this.windowPlugin }));
  }

  async #enablePlugin(): Promise<HyprPlugin> {
    if (this.service.platform !== "linux" || process.platform !== "linux") throw new Error("Klein's Hyprland plugin is for Linux with Hyprland.");
    const host = this.#options.pluginHost ? this.#options.pluginHost() : hostInstance() ? new Hypr(hostInstance()!) : undefined;
    if (!host) throw new Error("Hyprland isn't running.");
    if (!this.#options.pluginSource) throw new Error("This build of Klein has no plugin source.");
    const build = await buildPlugin({ source: this.#options.pluginSource, outDir: join(this.#options.userData, "computer", "plugin") });
    // The self-test runs in a throwaway nested Hyprland, never the user's.
    const test = await AgentDesktop.start({
      host,
      stateDir: join(this.#options.userData, "computer", "plugin-test"),
      homesDir: join(this.#options.userData, "computer", "plugin-test", "homes"),
      idleTimeoutMs: 0,
      size: "1280x800",
      a11yLauncher: null,
    });
    try {
      await selfTest(build, { hypr: new Hypr(test.hypr.instance) });
    } finally {
      await test.stop().catch(() => {});
    }
    const plugin = new HyprPlugin(host, build);
    await plugin.load();
    return plugin;
  }

  /** The open pane's live view wants its desktop drawing (see ComputerService.setLiveChat); a thumbnail does not. */
  #liveChat(): void {
    this.service.setLiveChat(this.#visible && this.#watch?.mode === "live" ? this.#watch.chatId : undefined);
  }

  /** The renderer shows a live view or a thumbnail (frames are wanted while Klein is seen). */
  get watching(): boolean {
    return this.#live.watching;
  }

  log(chatId: string): ComputerAction[] {
    return [...(this.#log.get(chatId) ?? [])];
  }

  pause(chatId: string): void {
    this.service.pause(chatId);
  }

  takeOver(chatId: string): Promise<void> {
    return this.service.takeOver(chatId);
  }

  /** The user gives the desktop back; a handoff card waiting in the chat is answered with it. */
  handBack(chatId: string): Promise<void> {
    const handing = this.service.handBack(chatId);
    for (const { prompt } of [...this.#prompts.values()]) {
      if (prompt.chatId === chatId && prompt.kind === "handoff") this.respond(prompt.id, "done");
    }
    return handing;
  }

  #handBack(chatId: string): void {
    this.service.handBack(chatId).catch(() => {
      console.warn("klein computer: could not hand back the desktop.");
    });
  }

  input(chatId: string, input: ComputerInput): void {
    this.service.userInput(chatId, input).catch(() => {
      console.warn("klein computer: desktop input failed.");
    });
  }

  /**
   * Pop out onto `workspace`, the watch workspace from Settings, or, from a
   * card's Show on my screen while none is chosen, the workspace the user is
   * on (they asked for it on their screen).
   */
  async popOut(chatId: string, workspace?: number, here = false): Promise<number> {
    if (workspace === undefined && here && (this.#options.settings().watchWorkspace ?? null) === null) {
      const signature = hostInstance();
      const active = signature ? await new Hypr(signature).activeWorkspace().catch(() => undefined) : undefined;
      if (active && active.id > 0) workspace = active.id;
    }
    return this.service.popOut(chatId, workspace);
  }

  sendBack(chatId: string): Promise<void> {
    return this.service.sendBack(chatId);
  }

  /** A turn of the chat began: its first computer step will say so (the pane opens, a notification). */
  turnStarted(chatId: string): void {
    this.#usedThisTurn.delete(chatId);
    this.#turns.set(chatId, (this.#turns.get(chatId) ?? 0) + 1);
  }

  /** The chat's turn ended: if it used the computer, the user hears that it is done. */
  turnEnded(chatId: string): void {
    if (!this.#usedThisTurn.delete(chatId)) return;
    const app = this.#lastApp.get(chatId);
    this.#notify(chatId, `finished:${this.#turn(chatId)}`, app ? `Finished in ${app}` : "Finished using the computer", this.#title(chatId));
  }

  #turn(chatId: string): number {
    return this.#turns.get(chatId) ?? 0;
  }

  #title(chatId: string): string {
    return this.paired?.title(chatId) ?? this.#options.chatTitle?.(chatId) ?? "A Klein chat";
  }

  /** Notifications are for when the user is not looking at the chat in Klein. */
  #notify(chatId: string, key: string, headline: string, body: string, urgent = false, yourTurn = false): void {
    const omarchy = this.#options.omarchy;
    if (this.#options.focused?.() && this.#activeChat === chatId) return;
    if (!omarchy) {
      if (yourTurn) this.#options.notifyTurn?.(chatId, headline, body);
      return;
    }
    void omarchy.notify(chatId, key, headline, body, urgent);
  }

  #action(action: ComputerAction): void {
    const log = this.#log.get(action.chatId) ?? [];
    log.push(action);
    if (log.length > LOG_SIZE) log.splice(0, log.length - LOG_SIZE);
    this.#log.set(action.chatId, log);
    this.#options.send({ type: "action", action });
    const app = this.service.state().chats.find((chat) => chat.chatId === action.chatId)?.desktop?.windows.at(-1)?.app;
    if (app) this.#lastApp.set(action.chatId, app);
    // The first step of a turn: the user hears who is using the computer.
    if (action.tool !== "computer_status" && !this.#usedThisTurn.has(action.chatId)) {
      this.#usedThisTurn.add(action.chatId);
      this.#options.send({ type: "first-action", chatId: action.chatId });
      const using = this.#lastApp.get(action.chatId);
      const turn = this.#turn(action.chatId);
      void this.#options.omarchy?.hasStopKey().then((stopKey) =>
        this.#notify(
          action.chatId,
          `using:${turn}`,
          using ? `Klein is using ${using}` : "Klein is using the computer",
          `${this.#title(action.chatId)} · ${stopKey ? "Super+Shift+Esc stops it" : "Stop it from Klein"}`,
        ),
      );
    }
    this.#writeStateFile();
  }

  /** This Klein's ~/.local/state/klein/computer/<pid>.json for the bar widget. */
  #writeStateFile(): void {
    const omarchy = this.#options.omarchy;
    if (!omarchy) return;
    const now = new Date().toISOString();
    const sessions: ComputerSession[] = this.#lastState.chats.map((chat) => {
      const since = this.#since.get(chat.chatId) ?? now;
      this.#since.set(chat.chatId, since);
      const app = this.#lastApp.get(chat.chatId) ?? chat.desktop?.windows.at(-1)?.app;
      return {
        chatId: chat.chatId,
        chatTitle: this.#title(chat.chatId),
        ...(app ? { app } : {}),
        ...(chat.lastAction ? { lastAction: chat.lastAction } : {}),
        since,
        state: sessionState(chat),
        waitingForUser: chat.waiting || chat.control === "user",
      };
    });
    for (const chatId of [...this.#since.keys()]) {
      if (!this.#lastState.chats.some((chat) => chat.chatId === chatId)) {
        this.#since.delete(chatId);
        omarchy.forget(chatId);
      }
    }
    omarchy.writeState(sessions, this.#lastState.paused);
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir);
      return BridgeServer.listen<Binding>({
        path,
        handle: (binding, tool, args, signal) => this.service.call(binding, tool, args, signal),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(process.platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: MCP_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: [
        instructionsFor(this.#platform ?? "browser"), ...(this.paired ? [PAIRED_INSTRUCTIONS] : []), ...(this.#options.remote ? [SCREEN_INSTRUCTIONS] : []),
      ].join("\n"),
      tools: [...toolsFor(this.#platform ?? "browser"), ...(this.paired ? PAIRED_TOOLS : []), ...(this.#options.remote ? [SCREEN_TOOL] : [])],
      // On macOS and Linux, verify the loopback client belongs to the spawned agent process (or its descendants).
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args, signal) => this.call(binding, tool, args, signal),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }

  /** One tool call of a chat's agent, from whichever set the tool is in. */
  async call(binding: { chatId: string; readOnly: boolean; fullAccess: boolean }, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    if (this.#options.remote && tool === SCREEN_TOOL.name) return this.#handOffScreen(binding.chatId, args, signal);
    if (this.paired && PAIRED_TOOLS.some((entry) => entry.name === tool)) return this.paired.call(binding, tool, args, signal);
    const result = await this.service.call(binding, tool, args, signal);
    // What the user wrote on their phone when they handed back.
    const note = tool === "request_handoff" ? this.#takeNote(binding.chatId) : undefined;
    return note === undefined ? result : { ...result, content: [...result.content, { type: "text", text: `The user added: ${note}` }] };
  }

  async #handOffScreen(chatId: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 500) : "";
    if (!reason) return errorResult("INVALID_ARGUMENT", "Say in `reason` what the user should do.");
    if (args.machine !== undefined && typeof args.machine !== "string") return errorResult("INVALID_ARGUMENT", "machine is an id from list_computers.");
    if (this.#handingOff.has(chatId)) return errorResult("FAILED", "The user is already asked to do a step in this chat. Wait for that one.");
    const state = this.service.state();
    if (state.paused || state.chats.some((chat) => chat.chatId === chatId && chat.stopped)) {
      return errorResult("STOPPED_BY_USER", "The user stopped computer use. Ask them in the chat how to go on.");
    }
    const ended = new AbortController();
    this.#handingOff.set(chatId, ended);
    const late = AbortSignal.timeout(this.#options.handoffMs ?? HANDOFF_MS);
    try {
      const where = await this.#options.remote!()?.destination(args.machine || undefined) ?? { reason: "Remote control isn't ready yet. Try again in a moment." };
      if ("reason" in where) return errorResult("DISABLED", `${where.reason} Nobody was asked; tell the user what you need.`);
      const prompt: ComputerPrompt = {
        id: randomUUID(), chatId, kind: "screen", reason, computer: where.computer, computerName: where.name,
      };
      const answer = await this.#card(prompt, AbortSignal.any([signal, ended.signal, late]));
      const note = this.#takeNote(chatId);
      const said = note === undefined ? {} : { user_note: note };
      if (answer === "done") return textResult({ handed_back: true, ...said, note: "The user says it's done. Check the result before you go on." });
      if (signal.aborted || ended.signal.aborted) return errorResult("STOPPED_BY_USER", "The handoff ended before the user answered.");
      if (late.aborted) return textResult({ handed_back: false, timed_out: true, note: "The user didn't answer in time. Tell them what you need, and stop there." });
      return textResult({ handed_back: false, declined: true, ...said, note: "The user can't or won't do this step. Don't try it yourself; ask them how to go on." });
    } finally {
      if (this.#handingOff.get(chatId) === ended) this.#handingOff.delete(chatId);
    }
  }

  #endHandOff(chatId?: string): void {
    for (const [id, controller] of [...this.#handingOff]) if (chatId === undefined || chatId === id) controller.abort();
  }

  #takeNote(chatId: string): string | undefined {
    const note = this.#notes.get(chatId);
    this.#notes.delete(chatId);
    return note;
  }

  /** The private desktop of a chat's agent as a screen the user's phone can open (Linux). */
  async agentScreen(chatId: string): Promise<ScreenTarget | undefined> {
    if (!this.#hasDesktop(chatId)) return undefined;
    const runtime = realRuntimeDir();
    const root = this.#options.service?.desktop?.runtimeDir ?? join(runtime, "klein-computer");
    const pid = (await readDesktopRecord(join(root, desktopIdFor(chatId))))?.hyprland?.pid;
    const nested = pid === undefined ? undefined : (await listInstances()).find((entry) => entry.pid === pid);
    return nested && {
      nested: true,
      env: { XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: nested.wl_socket, HYPRLAND_INSTANCE_SIGNATURE: nested.instance },
    };
  }

  #hasDesktop(chatId: string): boolean {
    return this.service.platform === "linux" && this.service.state().chats.some((chat) => chat.chatId === chatId && chat.desktop !== undefined);
  }

  #ask(prompt: ServicePrompt, signal: AbortSignal): Promise<PromptAnswer> {
    // Its call already ended: a card now would never be answered or taken away.
    if (signal.aborted) return Promise.resolve("deny");
    if (this.paired?.incoming(prompt.chatId)) return this.paired.ask(prompt, signal);
    return this.#card(prompt, signal);
  }

  /** A handoff's card is also on the user's devices while remote control is on. Whichever side answers first settles both. */
  #offer(prompt: ComputerPrompt): (() => void) | undefined {
    if (prompt.kind !== "handoff" && prompt.kind !== "screen") return undefined;
    // A step in a browser tab, or in an app on a Mac, is on the real screen.
    const agent = prompt.kind === "handoff" && prompt.tab === undefined && this.#hasDesktop(prompt.chatId);
    return this.#options.remote?.()?.offer({
      id: prompt.id,
      sessionId: prompt.chatId,
      chatTitle: this.#title(prompt.chatId),
      computer: prompt.kind === "screen" ? prompt.computer : REMOTE_SELF,
      reason: prompt.reason,
      target: agent ? "agent" : "screen",
      ...(prompt.kind === "screen" ? { computerName: prompt.computerName } : {}),
    }, (answer, note) => {
      if (note !== undefined) this.#notes.set(prompt.chatId, note);
      if (this.respond(prompt.id, answer === "done" ? "done" : "deny", prompt.chatId)) return true;
      this.#notes.delete(prompt.chatId);
      return false;
    });
  }

  #card(prompt: ComputerPrompt, signal: AbortSignal): Promise<PromptAnswer> {
    if (signal.aborted) return Promise.resolve("deny");
    return new Promise((resolve) => {
      this.#prompts.set(prompt.id, { prompt, answer: resolve, withdraw: this.#offer(prompt) });
      this.#options.send({ type: "prompt", prompt });
      this.#notify(
        prompt.chatId,
        `prompt:${prompt.id}`,
        prompt.kind === "handoff"
          ? `Your turn: ${prompt.reason}`
          : prompt.kind === "screen"
          ? `Your turn on ${prompt.computerName}: ${prompt.reason}`
          : prompt.kind === "enable"
            ? "Turn on Klein Computer?"
            : prompt.kind === "site"
              ? `Let it use ${prompt.site}?`
              : "Waiting for you: approval",
        prompt.kind === "access" ? `${this.#title(prompt.chatId)} · use ${prompt.app.name}?` : this.#title(prompt.chatId),
        true,
        prompt.kind === "handoff" || prompt.kind === "screen",
      );
      // The call ended without an answer (Stop, interrupt, timeout, the agent gave up): the card goes.
      signal.addEventListener(
        "abort",
        () => {
          const pending = this.#prompts.get(prompt.id);
          if (!this.#prompts.delete(prompt.id)) return;
          pending?.withdraw?.();
          this.#options.send({ type: "prompt-closed", chatId: prompt.chatId, id: prompt.id, answer: "closed" });
          resolve("deny");
        },
        { once: true },
      );
    });
  }

  #state(state: ComputerState): void {
    state = this.paired?.state(state) ?? state;
    this.#lastState = state;
    this.#options.send({ type: "state", state });
    this.#hub?.setChats(state.chats.filter((chat) => chat.browser).map((chat) => ({ chatId: chat.chatId, title: this.#title(chat.chatId), busy: chat.busy })));
    this.#writeStateFile();
    if (state.paused !== this.#paused) {
      this.#paused = state.paused;
      this.#options.onPausedChange(state.paused);
    }
  }
}

const POINTER_BUTTONS = new Set(["left", "right", "middle", "back", "forward"]);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Input from the renderer, checked before it reaches the agent desktop. */
export function validComputerInput(input: unknown): ComputerInput | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  switch (value["type"]) {
    case "move":
      return finite(value["x"]) && finite(value["y"]) ? { type: "move", x: value["x"], y: value["y"] } : undefined;
    case "down":
    case "up":
      return POINTER_BUTTONS.has(value["button"] as string)
        ? { type: value["type"], button: value["button"] as "left" | "right" | "middle" | "back" | "forward" }
        : undefined;
    case "scroll":
      return finite(value["dx"]) && finite(value["dy"]) ? { type: "scroll", dx: value["dx"], dy: value["dy"] } : undefined;
    case "key": {
      const key = value["key"] as Record<string, unknown> | null;
      if (key === null || typeof key !== "object" || typeof key["key"] !== "string" || key["key"].length > 32) return undefined;
      const code = typeof key["code"] === "string" && /^[A-Za-z0-9]{1,32}$/.test(key["code"]) ? { code: key["code"] } : {};
      return {
        type: "key",
        key: { key: key["key"], ...code, ctrl: key["ctrl"] === true, alt: key["alt"] === true, shift: key["shift"] === true, meta: key["meta"] === true },
      };
    }
    default:
      return undefined;
  }
}

/** One chat's state, as the bar widget shows it. */
function sessionState(chat: ChatComputerState): ComputerSession["state"] {
  if (chat.stopped) return "stopped";
  if (chat.control === "user") return "user";
  if (chat.waiting) return "waiting";
  if (chat.paused) return "paused";
  return chat.busy ? "working" : "idle";
}

/** Settings > Computer as saved: normalized, so a hand-edited or older workspace.json cannot break it. */
export function computerSettings(value: unknown): ComputerSettings {
  return normalizeComputerSettings(value);
}
