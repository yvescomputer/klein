// Klein Computer on Omarchy: what the rest of the desktop sees of it.
//
// - ~/.local/state/klein/computer/<pid>.json: who is using the computer
//   right now, one file per running Klein (an installed one and a dev build
//   each have their own), written atomically on every change, for the
//   klein.computer bar widget (resources/omarchy-plugin) and anything else
//   that wants to know. A Klein that never used the computer writes none.
// - Notifications through `omarchy notification send` (one per chat,
//   replaced in place as its state changes), or Electron's when Omarchy is
//   not there.
// - The theme's accent, which the live view draws the agent's cursor in.
// - Two offers in Settings > Computer, never acted on without the user's
//   click: the Super+Shift+Escape stop key in their Hyprland bindings, and
//   the bar widget.
//
// Nothing here writes to the user's config on its own: the bind and the
// plugin are only ever added from their buttons.
//
// KLEIN_OMARCHY=0 turns all of it off (test and dev instances on the user's
// desktop: no state file, no notifications on their screen).

import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { chmod, copyFile, cp, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { findExecutable, liveStartTime, luaString, runFile, shellQuote } from "@klein-kit/computer";
import type { Hypr, Runner } from "@klein-kit/computer";
import type { ComputerOmarchy } from "../shared/ipc.js";

/** The bar widget's plugin id (resources/omarchy-plugin/klein.computer). */
export const PLUGIN_ID = "klein.computer";

/** The stop key Klein offers to bind. */
export const STOP_KEYS = "SUPER + SHIFT + ESCAPE";
const STOP_MODMASK = 64 | 1;

/** One chat using the computer, as the state file lists it. */
export interface ComputerSession {
  chatId: string;
  chatTitle: string;
  /** The app the agent last worked in. */
  app?: string;
  lastAction?: string;
  /** When the chat started using the computer (ISO). */
  since: string;
  state: "working" | "waiting" | "paused" | "stopped" | "user" | "idle";
  waitingForUser: boolean;
}

/** ~/.local/state/klein/computer/<pid>.json. */
export interface ComputerStateFile {
  version: 1;
  /** Some chat is using the computer (its agent works, waits for the user, or has a desktop). */
  active: boolean;
  /** Stopped for every chat. */
  paused: boolean;
  updatedAt: string;
  /** The Klein that wrote it (also the file's name): the bar widget ignores the file once it is gone. */
  pid: number;
  /**
   * That Klein's start time (clock ticks since boot, /proc/<pid>/stat): with
   * the pid it names the process, so a crashed Klein's file isn't taken for
   * live once another process reuses its pid.
   */
  started?: string;
  /** The command that reaches this Klein: append `--computer-show=<chat>` or `--computer-stop[=<chat>]`. */
  klein: string[];
  sessions: ComputerSession[];
}

export interface OmarchyOptions {
  /** The user's home (tests use a temp dir). */
  home?: string;
  env?: NodeJS.ProcessEnv;
  run?: Runner;
  /** Finds a program on PATH (default: @klein-kit/computer's findExecutable). */
  which?: (name: string) => Promise<string | undefined>;
  /** The user's compositor, for the bind's conflict check; undefined without Hyprland. */
  host?: () => Hypr | undefined;
  /** The klein.computer plugin folder Klein ships. */
  pluginSource: string;
  /** The command that starts or reaches Klein (e.g. ["/usr/bin/klein"]). */
  klein: readonly string[];
  /** Whether the user wants notifications at all (default yes). */
  notifications?: () => boolean;
  /** Notifications when Omarchy's are not there. */
  fallbackNotify?: (headline: string, body: string, chatId: string) => void;
  /** Debounce for the state file (default 150 ms). */
  writeDelayMs?: number;
}

/** The stop key in Settings > Computer (defined with the IPC payload it travels in). */
export type BindStatus = ComputerOmarchy["bind"];

/** The bar widget in Settings > Computer. */
export type PluginStatus = ComputerOmarchy["plugin"];

/** Whether Klein's Omarchy integration is on (KLEIN_OMARCHY=0 turns it off). */
export function omarchyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["KLEIN_OMARCHY"] !== "0";
}

/** Whether process `pid` still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Someone else's process: it runs.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** `accent = "#39c5bb"` from an Omarchy theme's colors.toml. */
export function parseAccent(colorsToml: string): string | undefined {
  let color4: string | undefined;
  for (const line of colorsToml.split("\n")) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*["']?(#[0-9A-Fa-f]{6})\b/.exec(line);
    if (!match) continue;
    if (match[1] === "accent") return match[2]!.toLowerCase();
    if (match[1] === "color4") color4 = match[2]!.toLowerCase();
  }
  // As Omarchy's shell does: themes without an accent use color4.
  return color4;
}

/** The lines the stop key adds to bindings.lua. */
export function stopBindLines(klein: readonly string[]): string {
  const command = [...klein, "--computer-stop"].map(shellQuote).join(" ");
  return [
    "",
    "-- Klein Computer: stop every agent using this computer (added by Klein).",
    `o.bind(${luaString(STOP_KEYS)}, ${luaString("Stop Klein Computer")}, ${luaString(command)})`,
    "",
  ].join("\n");
}

/**
 * Writes `path` so a reader never sees half a file: a temp file next to it,
 * renamed over it. `path` must not be a symlink (the link would be
 * replaced, not written through): resolve it first.
 */
export async function writeAtomic(path: string, data: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, data, { mode });
    // Exactly `mode`, whatever the umask.
    await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

interface HyprBind {
  modmask: number;
  key: string;
  description?: string;
  dispatcher?: string;
  arg?: string;
  submap?: string;
}

export class Omarchy {
  readonly #options: OmarchyOptions;
  readonly #home: string;
  readonly #run: Runner;
  readonly #which: (name: string) => Promise<string | undefined>;
  #omarchy: Promise<string | undefined> | undefined;
  /** Each chat's notification id, so its next state replaces it. */
  readonly #notifications = new Map<string, number>();
  /** Each chat's notification being sent: the next waits for its id. */
  readonly #sending = new Map<string, Promise<void>>();
  /** What each chat was last notified about, so one state gets one notification. */
  readonly #lastNotice = new Map<string, string>();
  #pending: ComputerStateFile | undefined;
  #timer: NodeJS.Timeout | undefined;
  #writing: Promise<void> = Promise.resolve();
  #lastWritten = "";
  /** This Klein has written its state file (and must take it away at quit). */
  #wrote = false;

  constructor(options: OmarchyOptions) {
    this.#options = options;
    this.#home = options.home ?? homedir();
    this.#run = options.run ?? runFile;
    this.#which = options.which ?? ((name) => findExecutable(name));
  }

  get #env(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  /** ~/.local/state/klein/computer (XDG_STATE_HOME honoured): one file per running Klein. */
  get stateDir(): string {
    return join(this.#env["XDG_STATE_HOME"] || join(this.#home, ".local", "state"), "klein", "computer");
  }

  /** This Klein's file in stateDir. */
  get stateFile(): string {
    return join(this.stateDir, `${process.pid}.json`);
  }

  get #configHome(): string {
    return this.#env["XDG_CONFIG_HOME"] || join(this.#home, ".config");
  }

  /** ~/.config/hypr/bindings.lua, Omarchy's file for the user's own key binds. */
  get bindingsFile(): string {
    return join(this.#configHome, "hypr", "bindings.lua");
  }

  get pluginTarget(): string {
    return join(this.#configHome, "omarchy", "plugins", PLUGIN_ID);
  }

  /** The `omarchy` command, when this is Omarchy. */
  omarchy(): Promise<string | undefined> {
    this.#omarchy ??= this.#which("omarchy").catch(() => undefined);
    return this.#omarchy;
  }

  // -------------------------------------------------------------------------
  // The state file

  /** Queues `state` for the state file; only the latest of a burst is written. */
  writeState(sessions: ComputerSession[], paused: boolean): void {
    this.#pending = {
      version: 1,
      active: sessions.length > 0,
      paused,
      updatedAt: new Date().toISOString(),
      pid: process.pid,
      klein: [...this.#options.klein],
      sessions,
    };
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.flush();
    }, this.#options.writeDelayMs ?? 150);
    this.#timer.unref?.();
  }

  /** Writes what is queued now. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const state = this.#pending;
    this.#pending = undefined;
    if (!state) return this.#writing;
    // Nothing in here may leave the chain rejected: every later write, and close(), waits on it.
    this.#writing = this.#writing
      .then(async () => {
        // A Klein that never used the computer has nothing to say.
        if (!this.#wrote && state.sessions.length === 0) return;
        // The time alone changing is not news to the bar.
        const content = JSON.stringify({ ...state, updatedAt: "" });
        if (content === this.#lastWritten) return;
        this.#lastWritten = content;
        if (!this.#wrote) await this.#sweep();
        this.#wrote = true;
        const started = await liveStartTime(process.pid);
        await writeAtomic(this.stateFile, `${JSON.stringify(started !== undefined ? { ...state, started } : state, null, 2)}\n`);
      })
      .catch((error: unknown) => {
        this.#lastWritten = "";
        console.warn("klein computer: could not save the state file.");
      });
    return this.#writing;
  }

  /**
   * Files of Kleins that are gone (they crashed): removed. A file's Klein is
   * gone when its pid is, or when the pid now names a process started at
   * another time (a recycled pid).
   */
  async #sweep(): Promise<void> {
    const names = await readdir(this.stateDir).catch(() => [] as string[]);
    for (const name of names) {
      const pid = Number(/^([0-9]+)\.json$/.exec(name)?.[1]);
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      const file = join(this.stateDir, name);
      let gone = !alive(pid);
      if (!gone) {
        const started = await readFile(file, "utf8").then((text) => (JSON.parse(text) as { started?: unknown }).started, () => undefined);
        gone = typeof started === "string" && (await liveStartTime(pid)) !== started;
      }
      // One that cannot go (not a file, not ours to remove) stays; it never stops this Klein's own file.
      if (gone) await rm(file, { force: true }).catch(() => {});
    }
  }

  /** Klein is quitting: its file goes (other Kleins' files are theirs). */
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
    await this.#writing;
    if (!this.#wrote) return;
    this.#wrote = false;
    this.#lastWritten = "";
    await rm(this.stateFile, { force: true }).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // Notifications

  /**
   * Tells the user about a chat's computer use, once per state: a second
   * call with the same `key` for the chat does nothing. Through Omarchy's
   * notifications (replacing the chat's previous one, and opening the chat
   * when clicked), else Electron's.
   */
  notify(chatId: string, key: string, headline: string, body: string, urgent = false): Promise<void> {
    if (this.#lastNotice.get(chatId) === key) return Promise.resolve();
    this.#lastNotice.set(chatId, key);
    if (this.#options.notifications?.() === false) return Promise.resolve();
    // One at a time per chat: each replaces the one before, so it needs that one's id.
    const sending = (this.#sending.get(chatId) ?? Promise.resolve()).then(() => this.#send(chatId, headline, body, urgent)).catch(() => {
      console.warn("klein computer: notification failed.");
    });
    this.#sending.set(chatId, sending);
    void sending.then(() => {
      if (this.#sending.get(chatId) === sending) this.#sending.delete(chatId);
    });
    return sending;
  }

  async #send(chatId: string, headline: string, body: string, urgent: boolean): Promise<void> {
    const omarchy = await this.omarchy();
    if (!omarchy) {
      this.#options.fallbackNotify?.(headline, body, chatId);
      return;
    }
    const previous = this.#notifications.get(chatId);
    const args = [
      "notification",
      "send",
      "--app-name",
      "Klein",
      "-g",
      "󰍹",
      "-u",
      urgent ? "normal" : "low",
      ...(previous !== undefined ? ["-r", String(previous)] : []),
      "-p",
      headline,
      body,
      // Last: everything after it is the click's argv, never re-parsed by a shell.
      "--exec",
      ...this.#options.klein,
      `--computer-show=${chatId}`,
    ];
    const result = await this.#run(omarchy, args, { timeoutMs: 5000 }).catch((error: unknown) => ({
      code: -1,
      stdout: Buffer.alloc(0),
      stderr: (error as Error).message,
    }));
    const id = Number(result.stdout.toString("utf8").trim());
    if (result.code === 0 && Number.isInteger(id) && id > 0) this.#notifications.set(chatId, id);
    else {
      console.warn(`klein computer: omarchy notification failed (exit ${result.code}).`);
      this.#options.fallbackNotify?.(headline, body, chatId);
    }
  }

  /** The chat is done with the computer: its next notification is a new one. */
  forget(chatId: string): void {
    this.#lastNotice.delete(chatId);
    // After one still being sent, which would otherwise bring its id back.
    const sending = this.#sending.get(chatId);
    if (sending) void sending.then(() => this.#notifications.delete(chatId));
    else this.#notifications.delete(chatId);
  }

  // -------------------------------------------------------------------------
  // The theme's accent

  /** Where Omarchy keeps the theme in use (`theme/colors.toml`, `theme.name`). */
  get themeDir(): string {
    return join(this.#env["XDG_STATE_HOME"] || join(this.#home, ".local", "state"), "omarchy", "current");
  }

  /** The current Omarchy theme's accent color ("#39c5bb"), if there is one. */
  async accent(): Promise<string | undefined> {
    const colors = await readFile(join(this.themeDir, "theme", "colors.toml"), "utf8").catch(() => undefined);
    return colors === undefined ? undefined : parseAccent(colors);
  }

  /**
   * Calls `onChange` with the accent whenever the Omarchy theme changes
   * (omarchy theme set rewrites ~/.local/state/omarchy/current). Returns the
   * stop function; a no-op without Omarchy.
   */
  watchAccent(onChange: (accent: string | undefined) => void): () => void {
    let watcher: FSWatcher | undefined;
    let timer: NodeJS.Timeout | undefined;
    let last: string | undefined;
    try {
      watcher = watch(this.themeDir, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          void this.accent().then((accent) => {
            if (accent === last) return;
            last = accent;
            onChange(accent);
          });
        }, 300);
      });
      watcher.on("error", () => watcher?.close());
    } catch {
      return () => {};
    }
    void this.accent().then((accent) => (last = accent));
    return () => {
      clearTimeout(timer);
      watcher?.close();
    };
  }

  // -------------------------------------------------------------------------
  // The stop key

  async #binds(): Promise<HyprBind[] | undefined> {
    const host = this.#options.host?.();
    if (!host) return undefined;
    return host.json<HyprBind[]>("binds").catch(() => undefined);
  }

  /** Whether the user's bindings have Klein's stop key (for the notifications' hint). */
  async hasStopKey(): Promise<boolean> {
    return (await readFile(this.bindingsFile, "utf8").catch(() => "")).includes("--computer-stop");
  }

  /** Whether Super+Shift+Escape can be bound to `klein --computer-stop`, is already, or is taken. */
  async stopBind(): Promise<BindStatus> {
    const file = this.bindingsFile;
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) return { state: "unavailable", reason: `There is no ${file} (Omarchy's Lua key bindings).` };
    if (text.includes("--computer-stop")) return { state: "installed", file };
    const binds = await this.#binds();
    if (binds === undefined) return { state: "unavailable", reason: "Hyprland is not running, so its key bindings cannot be checked." };
    const taken = binds.find((bind) => bind.modmask === STOP_MODMASK && bind.key.toLowerCase() === "escape" && !bind.submap);
    if (taken) {
      const boundTo = taken.description || [taken.dispatcher, taken.arg].filter(Boolean).join(" ") || "something else";
      return { state: "conflict", file, boundTo };
    }
    return { state: "available", file, lines: stopBindLines(this.#options.klein) };
  }

  /**
   * Adds the stop key, after the user confirmed the lines stopBind() showed:
   * a backup first (bindings.lua.bak.<time>), then the lines appended. Hyprland
   * reloads its config on save; if it then reports an error in the file, the
   * backup goes back.
   */
  async addStopBind(): Promise<BindStatus> {
    const status = await this.stopBind();
    if (status.state !== "available") return status;
    // bindings.lua is often a link into the user's dotfiles: write the file it points to, keeping its mode.
    const real = await realpath(status.file);
    const mode = (await stat(real)).mode & 0o7777;
    const text = await readFile(real, "utf8");
    const backup = `${status.file}.bak.${Math.floor(Date.now() / 1000)}`;
    await copyFile(real, backup);
    await writeAtomic(real, `${text.replace(/\n*$/, "\n")}${status.lines}`, mode);
    // Hyprland watches its config and reloads it; give it a moment, then look.
    let applied = false;
    for (let i = 0; i < 20 && !applied; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      applied = ((await this.#binds()) ?? []).some((bind) => bind.modmask === STOP_MODMASK && bind.key.toLowerCase() === "escape");
    }
    const errors = await this.#options
      .host?.()
      ?.request(["configerrors"])
      .catch(() => "");
    if (errors && errors.includes("bindings.lua")) {
      await writeAtomic(real, text, mode);
      throw new Error(`Hyprland reported an error in ${status.file}, so Klein put the old file back: ${errors.trim().slice(0, 300)}`);
    }
    return { state: "installed", file: status.file, applied };
  }

  // -------------------------------------------------------------------------
  // The bar widget

  async #manifestVersion(dir: string): Promise<string | undefined> {
    const manifest = await readFile(join(dir, "manifest.json"), "utf8").catch(() => undefined);
    if (manifest === undefined) return undefined;
    try {
      return String((JSON.parse(manifest) as { version?: unknown }).version ?? "");
    } catch {
      return "";
    }
  }

  async plugin(): Promise<PluginStatus> {
    const omarchy = await this.omarchy();
    if (!omarchy) return { state: "unavailable", reason: "The bar widget needs Omarchy's shell." };
    const target = this.pluginTarget;
    const installed = await this.#manifestVersion(target);
    if (installed === undefined) return { state: "available", target };
    const shipped = await this.#manifestVersion(this.#options.pluginSource);
    const listed = await this.#run(omarchy, ["plugin", "list", "--json"], { timeoutMs: 5000 }).catch(() => undefined);
    let enabled = false;
    try {
      const plugins = JSON.parse(listed?.stdout.toString("utf8") ?? "[]") as Array<{ id?: string; enabled?: boolean }>;
      enabled = plugins.some((plugin) => plugin.id === PLUGIN_ID && plugin.enabled === true);
    } catch {
      // The shell is not running: it still counts as installed.
    }
    return { state: "installed", target, enabled, outdated: shipped !== undefined && shipped !== installed };
  }

  /**
   * Installs the bar widget, on the user's click: validated by Omarchy's
   * own checker, copied to ~/.config/omarchy/plugins/klein.computer and
   * enabled with `omarchy plugin enable`.
   */
  async installPlugin(): Promise<PluginStatus> {
    const omarchy = await this.omarchy();
    if (!omarchy) return { state: "unavailable", reason: "The bar widget needs Omarchy's shell." };
    const source = this.#options.pluginSource;
    const run = async (args: string[], what: string) => {
      const result = await this.#run(omarchy, args, { timeoutMs: 15_000 });
      if (result.code !== 0) throw new Error(`${what} failed: ${(result.stderr || result.stdout.toString("utf8")).trim() || `exit ${result.code}`}`);
      return result;
    };
    await run(["plugin", "validate", source], "Checking the bar widget");
    const target = this.pluginTarget;
    await rm(target, { recursive: true, force: true });
    await mkdir(dirname(target), { recursive: true });
    // Files only: Omarchy refuses plugin folders with symlinks.
    await cp(source, target, { recursive: true, dereference: true });
    // A freshly copied plugin is found on the shell's next scan.
    const shell = await this.#which("omarchy-shell");
    if (shell) await this.#run(shell, ["shell", "rescanPlugins"], { timeoutMs: 10_000 }).catch(() => undefined);
    await run(["plugin", "enable", PLUGIN_ID], "Enabling the bar widget");
    return this.plugin();
  }
}
