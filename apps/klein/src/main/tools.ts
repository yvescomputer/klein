import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, opendirSync, openSync, readFileSync, realpathSync, type Dir } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { clipboard, shell } from "electron";
import type { FileLinkAction, RunEnd, RunOutput, RunState } from "../shared/ipc.js";

export { findCommands, findFiles, frontmatter } from "./finder.js";

// ---- editor & terminal ----------------------------------------------------------------------

const PATH_CACHE_TTL_MS = 60_000;
let cachedPathEnv: string | undefined;
let cachedPathDirs: string[] = [];
let cachedEditorName: { key: string; at: number; value: string | undefined } | undefined;
let cachedTerminalName: { key: string; at: number; value: string | undefined } | undefined;

/** Clear cached default-editor / default-terminal lookups (for tests). */
export function clearToolPathCache(): void {
  cachedPathEnv = undefined;
  cachedPathDirs = [];
  cachedEditorName = undefined;
  cachedTerminalName = undefined;
}

function onPath(command: string): boolean {
  if (command.includes("/")) return existsSync(command);
  const currentPath = process.env["PATH"] ?? "";
  if (currentPath !== cachedPathEnv) {
    cachedPathEnv = currentPath;
    cachedPathDirs = currentPath.split(delimiter).filter(Boolean);
  }
  const extensions = process.platform === "win32" ? ["", ".cmd", ".exe", ".bat"] : [""];
  return cachedPathDirs.some((dir) =>
    extensions.some((extension) => existsSync(join(dir, command + extension))),
  );
}

/** Split a settings command line ("code --reuse-window") into program and arguments. */
function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((part) => part.replace(/^["']|["']$/g, ""));
}

/** How long a launched program has to fail for that to count as not starting. */
const EARLY_EXIT_MS = 400;

function launch(program: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(program, args, {
      cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      shell: process.platform === "win32",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      // Launchers hand off and exit 0 at once; exiting non-zero (or on a
      // signal) that quickly means nothing was opened.
      const settled = setTimeout(() => {
        child.removeAllListeners("exit");
        resolvePromise();
      }, EARLY_EXIT_MS);
      child.once("exit", (code, signal) => {
        clearTimeout(settled);
        if (code === 0) resolvePromise();
        else reject(new Error(`${basename(program)} exited straight away (${signal ?? `code ${code}`}).`));
      });
    });
  });
}

const EDITORS = ["cursor", "code", "zed", "windsurf", "subl", "codium"];
/** Terminal editors worth offering. Klein only opens a terminal for one on Linux. */
const OFFERED_TERMINAL_EDITORS = ["nvim", "helix", "hx", "micro", "vim"];

/** The code editors installed here, by command, the likeliest first. */
export function installedEditors(): string[] {
  return [...EDITORS, ...(process.platform === "linux" ? OFFERED_TERMINAL_EDITORS : [])].filter(onPath);
}

/** Editors that draw in a terminal, and so need one opened for them. */
const TERMINAL_EDITORS = new Set(["nvim", "vim", "vi", "nano", "micro", "hx", "helix", "kak", "fresh", "ne", "joe", "mg"]);

export function needsTerminal(command: readonly string[]): boolean {
  const [program, ...args] = command;
  if (program === undefined) return false;
  const name = basename(program);
  if (TERMINAL_EDITORS.has(name)) return true;
  return (
    (name === "emacs" || name === "emacsclient")
    && args.some((arg) => ["-nw", "-t", "--tty", "--no-window-system"].includes(arg))
  );
}

/**
 * The editor used when none is set. On Linux that is the one the desktop
 * picked: Omarchy's default (its launcher opens terminal editors in a
 * terminal), else $VISUAL. Then the first GUI editor installed, and on Linux
 * $EDITOR after it: distros set it for git and the like, often to nano. With
 * none of those, a terminal editor that happens to be there.
 */
export function defaultEditorCommand(env: NodeJS.ProcessEnv = process.env): string[] {
  const fromEnv = (name: string) => {
    const command = splitCommand(env[name]?.trim() ?? "");
    return command[0] !== undefined && onPath(command[0]) ? command : undefined;
  };
  const linux = process.platform === "linux";
  if (linux && onPath("omarchy-launch-editor")) return ["omarchy-launch-editor"];
  const visual = linux ? fromEnv("VISUAL") : undefined;
  if (visual !== undefined) return visual;
  const detected = EDITORS.find(onPath);
  if (detected !== undefined) return [detected];
  return (linux ? fromEnv("EDITOR") : undefined) ?? installedEditors().slice(0, 1);
}

/** What the settings show as the default editor, e.g. "nvim". */
export function defaultEditorName(): string | undefined {
  const key = `${process.env["PATH"] ?? ""}\0${process.env["VISUAL"] ?? ""}\0${process.env["EDITOR"] ?? ""}`;
  const now = Date.now();
  if (cachedEditorName !== undefined && cachedEditorName.key === key && now - cachedEditorName.at <= PATH_CACHE_TTL_MS) {
    return cachedEditorName.value;
  }
  const [program] = defaultEditorCommand();
  let value: string | undefined;
  if (program === undefined) value = undefined;
  else if (program !== "omarchy-launch-editor") value = basename(program);
  else {
    try {
      const chosen = readFileSync(join(homedir(), ".local", "state", "omarchy", "defaults", "editor"), "utf8");
      value = basename(chosen.split("\n")[0]?.trim() || "nvim");
    } catch {
      value = "nvim";
    }
  }
  cachedEditorName = { key, at: now, value };
  return value;
}

/**
 * A command line that runs `command` in a new terminal window: the terminal
 * from the settings, the desktop's (xdg-terminal-exec, $TERMINAL), or the
 * first one installed.
 */
function inTerminal(command: string[], dir: string, configured: string): string[] | undefined {
  const runArgs = (program: string) =>
    LINUX_TERMINALS.find(([name]) => name === basename(program))?.[2] ?? ["-e"];
  const [setting, ...settingArgs] = splitCommand(configured.trim());
  if (setting !== undefined) return [setting, ...settingArgs, ...runArgs(setting), ...command];
  if (onPath("xdg-terminal-exec")) return ["xdg-terminal-exec", ...command];
  const preferred = process.env["TERMINAL"];
  if (preferred && onPath(preferred)) return [preferred, ...runArgs(preferred), ...command];
  const found = LINUX_TERMINALS.find(([program]) => onPath(program));
  return found !== undefined ? [found[0], ...found[1](dir), ...found[2], ...command] : undefined;
}

/** `file.ts:42` or `file.ts:42:7`, as file links in replies name a line, unless a file is really called that. */
export function splitLine(target: string): { file: string; line?: string } {
  const match = /^(.+?):(\d+(?::\d+)?)$/.exec(target);
  if (!match?.[1] || !match[2] || existsSync(target)) return { file: target };
  return { file: match[1], line: match[2] };
}

export async function openInEditor(
  dir: string,
  path: string | undefined,
  configured: string,
  terminal: string,
): Promise<void> {
  // Agent-reported paths can already be absolute.
  const { file: target, line } = splitLine(path === undefined ? dir : isAbsolute(path) ? path : join(dir, path));
  if (await launchEditor(dir, target, line, path !== undefined, configured, terminal)) return;
  // A file can still open in whatever the system has for it; a folder
  // would open in the file manager, which isn't an editor.
  if (path === undefined) throw new Error("No editor found. Set one in Settings.");
  const failure = await shell.openPath(target);
  if (failure) throw new Error(failure);
}

/**
 * Files the system's default handler would run rather than show: programs,
 * installers, scripts and launchers. A reply's link never opens one that way.
 */
const RUNNABLE =
  /\.(?:exe|msi|msix|appx|appxbundle|bat|cmd|com|scr|pif|cpl|msc|lnk|url|ps1|psm1|vbs|vbe|js|jse|mjs|wsf|wsh|hta|reg|inf|jar|app|command|tool|terminal|pkg|mpkg|dmg|scpt|workflow|action|desktop|sh|bash|zsh|fish|csh|ksh|py|pyw|rb|pl|php|run|bin|appimage|deb|rpm|apk|snap|flatpakref|flatpak|xpi|crx)$/i;

async function isRunnable(file: string): Promise<boolean> {
  // A link named like a document can point at a program.
  const real = await realpath(file);
  if (RUNNABLE.test(file) || RUNNABLE.test(real)) return true;
  const info = await stat(real);
  return process.platform !== "win32" && info.isFile() && (info.mode & 0o111) !== 0;
}

/** Text, by its first 8 KB: no NUL bytes, and not a PDF (which can be all ASCII). */
async function isText(file: string): Promise<boolean> {
  if (!(await stat(file)).isFile()) return false;
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    const head = buffer.subarray(0, bytesRead);
    return !head.includes(0) && !head.subarray(0, 5).equals(Buffer.from("%PDF-"));
  } finally {
    await handle.close();
  }
}

/**
 * A file link in a reply, wherever the file is. `open` takes text and code
 * to the editor, at the link's line, and anything else (a PDF, an image) to
 * the system's app for it; `editor`, `app`, `folder` and `copy` are the
 * link's menu. The agent wrote the link, so the system's handler never gets
 * a program, script or launcher: that is shown in its folder instead.
 */
export async function openFileLink(
  dir: string,
  link: string,
  configured: string,
  terminal = "",
  action: FileLinkAction = "open",
): Promise<void> {
  // A `//host/share` path would reach out to that host before anything else.
  if (/^[\\/]{2}/.test(link)) throw new Error("That link points at another computer.");
  const { file, line } = splitLine(isAbsolute(link) ? link : join(dir, link));
  if (!existsSync(file)) throw new Error(`${link} doesn't exist.`);
  if (action === "copy") {
    clipboard.writeText(resolve(file));
    return;
  }
  if (action === "folder") {
    shell.showItemInFolder(resolve(file));
    return;
  }
  if (action === "editor" || (action === "open" && (line !== undefined || (await isText(file))))) {
    if (await launchEditor(dir, file, line, true, configured, terminal)) return;
    if (action === "editor") throw new Error("No editor found. Set one in Settings.");
  }
  if (await isRunnable(file)) {
    shell.showItemInFolder(resolve(file));
    if (action === "app") throw new Error(`${basename(file)} would run as a program, so Klein shows it in its folder instead.`);
    return;
  }
  const failure = await shell.openPath(resolve(file));
  if (failure) throw new Error(failure);
}

/**
 * Opens a file (or the folder) in the configured or default editor, in a
 * terminal when it draws in one; false when there's no editor.
 */
async function launchEditor(
  dir: string,
  target: string,
  line: string | undefined,
  isFile: boolean,
  configured: string,
  terminal: string,
): Promise<boolean> {
  const [program, ...args] = configured.trim() ? splitCommand(configured) : defaultEditorCommand();
  if (program === undefined) return false;
  // VS Code-family editors open the folder as a workspace and jump to the
  // file; they, Zed and Sublime take a line as `file:line`.
  const name = basename(program);
  const vscodeLike = ["code", "cursor", "windsurf", "codium"].includes(name);
  const at = line !== undefined && (vscodeLike || name === "zed" || name === "subl") ? `${target}:${line}` : target;
  const targetArgs = isFile && vscodeLike ? [dir, "--goto", at] : [at];
  const command = [program, ...args, ...targetArgs];
  if (process.platform === "linux" && needsTerminal(command)) {
    const wrapped = inTerminal(command, dir, terminal);
    if (wrapped?.[0] === undefined) {
      throw new Error(`${name} runs in a terminal, and no terminal was found. Set one in Settings.`);
    }
    await launch(wrapped[0], wrapped.slice(1), dir);
    return true;
  }
  await launch(program, [...args, ...targetArgs], dir);
  return true;
}

/** Each terminal: how to start it in a folder, and what goes before a command for it to run. */
const LINUX_TERMINALS: [string, (dir: string) => string[], string[]][] = [
  ["ghostty", (dir) => [`--working-directory=${dir}`], ["-e"]],
  ["kitty", (dir) => ["--directory", dir], []],
  ["alacritty", (dir) => ["--working-directory", dir], ["-e"]],
  ["foot", (dir) => ["--working-directory", dir], []],
  ["wezterm", (dir) => ["start", "--cwd", dir], ["--"]],
  ["gnome-terminal", (dir) => [`--working-directory=${dir}`], ["--"]],
  ["konsole", (dir) => ["--workdir", dir], ["-e"]],
  ["xfce4-terminal", (dir) => [`--working-directory=${dir}`], ["-x"]],
  ["x-terminal-emulator", () => [], ["-e"]],
  ["xterm", () => [], ["-e"]],
];

export async function openTerminal(dir: string, configured: string): Promise<void> {
  if (configured.trim()) {
    const [program, ...args] = splitCommand(configured);
    if (program !== undefined) return launch(program, args, dir);
  }
  const [program, ...args] = defaultTerminalCommand(dir) ?? [];
  if (program === undefined) throw new Error("No terminal found. Set one in Settings.");
  return launch(program, args, dir);
}

/** The terminal opened when none is set, as the command that opens it in `dir`. */
function defaultTerminalCommand(dir: string): string[] | undefined {
  if (process.platform === "darwin") return ["open", "-a", "Terminal", dir];
  if (process.platform === "win32") {
    return onPath("wt") ? ["wt", "-d", dir] : ["cmd", "/c", "start", "cmd", "/K", `cd /d "${dir}"`];
  }
  const preferred = process.env["TERMINAL"];
  if (preferred && onPath(preferred)) return [preferred];
  const found = LINUX_TERMINALS.find(([program]) => onPath(program));
  return found !== undefined ? [found[0], ...found[1](dir)] : undefined;
}

/** What the settings show as the default terminal, e.g. "ghostty". */
export function defaultTerminalName(): string | undefined {
  if (process.platform === "darwin") return "Terminal";
  const key = `${process.env["PATH"] ?? ""}\0${process.env["TERMINAL"] ?? ""}`;
  const now = Date.now();
  if (cachedTerminalName !== undefined && cachedTerminalName.key === key && now - cachedTerminalName.at <= PATH_CACHE_TTL_MS) {
    return cachedTerminalName.value;
  }
  const [program] = defaultTerminalCommand("") ?? [];
  const value = program !== undefined ? basename(program) : undefined;
  cachedTerminalName = { key, at: now, value };
  return value;
}

// ---- run panel ---------------------------------------------------------------------------------

/** How much of a run's output is kept, to replay into a panel opened after it started. */
const RUN_BUFFER = 400_000;
/** How long a stopped run gets to exit on SIGTERM before it is killed outright. */
const STOP_GRACE_MS = 3_000;
/** How long quitting waits on SIGTERM; it must fit inside main's quit timeout. */
const QUIT_GRACE_MS = 2_000;
/** How long to wait for a run to end once it has been sent SIGKILL. */
const KILL_WAIT_MS = 500;
/** Output reaches the window at most this often, so a chatty command doesn't flood it. */
const FLUSH_MS = 40;

interface Run {
  runId: string;
  dir: string;
  /** The project it was started for, so the window can mark a project with a command running. */
  projectId: string | undefined;
  command: string;
  child: ChildProcess;
  emit: (output: RunOutput) => void;
  /** What has reached the window, newest last. */
  output: string;
  /** What hasn't yet. */
  pending: string;
  flush?: ReturnType<typeof setTimeout> | undefined;
  /** Set by a Stop: the timer that escalates to SIGKILL. */
  stopping?: ReturnType<typeof setTimeout>;
  end?: RunEnd;
  /** Its folder went away: drop it once it ends. */
  forget?: boolean;
  ended: Promise<void>;
  settle: () => void;
}

/** Live runs, and the last finished one in each folder until another replaces it. */
const runs = new Map<string, Run>();

/** The newest `max` characters of `text`, from a line start so no escape sequence is cut in half. */
export function keepTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.length - max;
  const line = text.indexOf("\n", cut);
  return text.slice(line === -1 ? cut : line + 1);
}

function flushRun(run: Run): void {
  clearTimeout(run.flush);
  run.flush = undefined;
  if (!run.pending) return;
  const chunk = run.pending;
  run.pending = "";
  run.output = keepTail(run.output + chunk, RUN_BUFFER);
  run.emit({ runId: run.runId, chunk });
}

function endRun(run: Run, end: RunEnd): void {
  if (run.end !== undefined) return;
  flushRun(run);
  clearTimeout(run.stopping);
  run.end = run.stopping !== undefined ? { ...end, stopped: true } : end;
  run.emit({ runId: run.runId, ...run.end });
  if (run.forget) runs.delete(run.runId);
  run.settle();
}

function signalRun(run: Run, signal: "SIGTERM" | "SIGKILL"): void {
  const pid = run.child.pid;
  if (pid === undefined) return;
  try {
    if (process.platform === "win32") {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      process.kill(-pid, signal);
    }
  } catch {
    run.child.kill(signal);
  }
}

/**
 * Run a shell command in `dir`, streaming its output; returns an id to stop it
 * with. `projectEnv` is the folder's own environment (its mise tools and [env]).
 */
/** Canonical directory key so symlinked and real paths share one run slot, lookup, and stop target. */
function canonicalRunDir(dir: string): string {
  try {
    // Match fs.promises.realpath used by approvals, including Windows 8.3 aliases.
    return process.platform === "win32" ? realpathSync.native(dir) : realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

export const WINDOWS_VERIFIED_RUN_SCRIPT = [
  'const fs = require("node:fs");',
  'const cp = require("node:child_process");',
  "const [dev, ino, command] = process.argv.slice(1);",
  'const st = fs.statSync(".");',
  "if (!st.isDirectory() || String(st.dev) !== dev || String(st.ino) !== ino) {",
  '  process.stderr.write("That command was approved for a different directory, so it did not run.\\n");',
  "  process.exit(126);",
  "}",
  "const env = { ...process.env };",
  "delete env.ELECTRON_RUN_AS_NODE;",
  'const root = (env.SystemRoot || env.WINDIR || "C:\\\\Windows").replace(/[\\\\/]+$/, "");',
  'const cmdExe = `${root}\\\\System32\\\\cmd.exe`;',
  'const r = cp.spawnSync(cmdExe, ["/d", "/s", "/c", command], { stdio: "inherit", windowsHide: true, env });',
  "process.exit(r.status ?? 1);",
].join("\n");

function windowsSystemCmd(env: NodeJS.ProcessEnv): string {
  const root = (env["SystemRoot"] || env["WINDIR"] || "C:\\Windows").replace(/[\\/]+$/, "");
  return `${root}\\System32\\cmd.exe`;
}

export interface VerifiedSpawnSpec {
  file: string;
  args: string[];
  cwd: string;
  detached: boolean;
  windowsHide?: boolean;
  env: NodeJS.ProcessEnv;
}

/** Builds the platform-specific spawn invocation that enforces the verified directory identity at execution time. */
export function buildVerifiedChildSpec(
  platform: NodeJS.Platform,
  params: {
    command: string;
    cwd: string;
    shell: string;
    nodeExecPath: string;
    baseEnv: NodeJS.ProcessEnv;
    projectEnv: Record<string, string>;
    verifiedIdentity?: { dev: number; ino: number };
    pinnedFd?: number;
  },
): VerifiedSpawnSpec {
  const { command, cwd, shell, nodeExecPath, baseEnv, projectEnv, verifiedIdentity, pinnedFd } = params;
  if (platform === "win32") {
    if (verifiedIdentity !== undefined) {
      return {
        file: nodeExecPath,
        args: ["-e", WINDOWS_VERIFIED_RUN_SCRIPT, "--", String(verifiedIdentity.dev), String(verifiedIdentity.ino), command],
        cwd,
        detached: false,
        windowsHide: true,
        env: { ...baseEnv, ...projectEnv, ELECTRON_RUN_AS_NODE: "1" },
      };
    }
    return {
      file: windowsSystemCmd(baseEnv),
      args: ["/d", "/s", "/c", command],
      cwd,
      detached: false,
      windowsHide: true,
      env: { ...baseEnv, ...projectEnv },
    };
  }
  const posixEnv: NodeJS.ProcessEnv = { ...baseEnv, ...projectEnv, FORCE_COLOR: "0", TERM: "dumb" };
  if (platform === "linux" && pinnedFd !== undefined) {
    return {
      file: shell,
      args: ["-lc", command],
      cwd: `/proc/self/fd/${pinnedFd}`,
      detached: true,
      env: posixEnv,
    };
  }
  if (verifiedIdentity !== undefined) {
    // Non-Linux POSIX (macOS/BSD): verify the child's already-entered kernel cwd vnode `(dev, ino)`
    // before exec'ing the login shell, eliminating any TOCTOU swap window between parent check and chdir.
    const statCmd = platform === "darwin" ? '/usr/bin/stat -f "%d:%i" .' : 'stat -c "%d:%i" .';
    return {
      file: "/bin/sh",
      args: [
        "-c",
        `test "$(${statCmd})" = "$1" || { printf "%s\\n" "That command was approved for a different directory, so it did not run." >&2; exit 126; }; exec "$2" -lc "$3"`,
        "_",
        `${verifiedIdentity.dev}:${verifiedIdentity.ino}`,
        shell,
        command,
      ],
      cwd,
      detached: true,
      env: posixEnv,
    };
  }
  return {
    file: shell,
    args: ["-lc", command],
    cwd,
    detached: true,
    env: posixEnv,
  };
}

export function runCommand(
  dir: string,
  command: string,
  emit: (output: RunOutput) => void,
  projectId?: string,
  projectEnv: Record<string, string> = {},
  expectedRealDir?: string,
  expectedIdentity?: { dev: number; ino: number },
  beforeSpawn?: () => void,
  pinnedFd?: number,
  presetRunId?: string,
): string {
  let keyDir: string;
  let ownedFd: number | undefined;
  let activeFd: number | undefined = pinnedFd;
  let ownedWinDir: Dir | undefined;
  let verifiedIdentity: { dev: number; ino: number } | undefined = expectedIdentity;
  if (expectedRealDir !== undefined) {
    if (process.platform !== "win32") {
      if (activeFd !== undefined) {
        // Caller already pinned and verified the directory descriptor (e.g. executeVerifiedRun).
        let st;
        try {
          st = fstatSync(activeFd);
        } catch {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        if (!st.isDirectory()) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        if (expectedIdentity !== undefined && (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        verifiedIdentity = { dev: st.dev, ino: st.ino };
        keyDir = expectedRealDir;
      } else {
        // Strict canonical verification with NO lexical fallback: fails if path is missing, unreadable, or retargeted.
        let resolved: string;
        try {
          resolved = realpathSync(dir);
        } catch {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        if (resolved !== expectedRealDir) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        // Pin the approved directory inode via an open directory fd (O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        // and verify fstatSync(fd) before spawning so a concurrent directory swap cannot retarget `cwd`.
        const openFlags =
          fsConstants.O_RDONLY
          | (fsConstants.O_DIRECTORY ?? 0)
          | (fsConstants.O_NOFOLLOW ?? 0)
          | ((fsConstants as Record<string, number>)["O_CLOEXEC"] ?? 0);
        try {
          ownedFd = openSync(resolved, openFlags);
        } catch {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        try {
          const st = fstatSync(ownedFd);
          if (!st.isDirectory()) {
            throw new Error("That command was approved for a different directory, so it did not run.");
          }
          if (expectedIdentity !== undefined && (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)) {
            throw new Error("That command was approved for a different directory, so it did not run.");
          }
          if (process.platform === "linux" && expectedIdentity === undefined) {
            let fdReal: string;
            try {
              fdReal = realpathSync(`/proc/self/fd/${ownedFd}`);
            } catch {
              throw new Error("That command was approved for a different directory, so it did not run.");
            }
            if (fdReal !== expectedRealDir) {
              throw new Error("That command was approved for a different directory, so it did not run.");
            }
          }
          verifiedIdentity = { dev: st.dev, ino: st.ino };
          activeFd = ownedFd;
        } catch (err) {
          closeSync(ownedFd);
          throw err;
        }
        keyDir = resolved;
      }
    } else {
      // Windows: open a directory handle (`opendirSync`) first to lock the directory and its ancestors
      // against rename/delete across verification and spawn, then verify canonical path + (dev, ino) while locked,
      // AND verify `statSync(".")` in the child before launching `cmd.exe`.
      let resolved: string;
      try {
        resolved = realpathSync.native(dir);
      } catch {
        throw new Error("That command was approved for a different directory, so it did not run.");
      }
      if (resolved !== expectedRealDir) {
        throw new Error("That command was approved for a different directory, so it did not run.");
      }
      try {
        ownedWinDir = opendirSync(resolved);
      } catch {
        throw new Error("That command was approved for a different directory, so it did not run.");
      }
      try {
        if (realpathSync.native(dir) !== expectedRealDir) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        const st = lstatSync(resolved);
        if (!st.isDirectory()) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        if (expectedIdentity !== undefined && (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)) {
          throw new Error("That command was approved for a different directory, so it did not run.");
        }
        verifiedIdentity = { dev: st.dev, ino: st.ino };
      } catch (err) {
        try {
          ownedWinDir.closeSync();
        } catch {
          // Ignore close errors during rejection.
        }
        throw err;
      }
      keyDir = resolved;
    }
  } else {
    keyDir = canonicalRunDir(dir);
  }
  const spawnChild = () => {
    const previous = [...runs.values()].find((run) => run.dir === keyDir && !run.forget);
    if (previous !== undefined && previous.end === undefined) {
      throw new Error("A command is already running here. Stop it first.");
    }
    if (previous !== undefined) runs.delete(previous.runId);
    beforeSpawn?.();
    // No stdin: a prompt (npm init, a password) reads end-of-file and fails
    // instead of waiting on input nothing can type.
    const stdio: ["ignore", "pipe", "pipe"] = ["ignore", "pipe", "pipe"];
    const spec = buildVerifiedChildSpec(process.platform, {
      command,
      cwd: keyDir,
      shell: process.env["SHELL"] ?? "/bin/sh",
      nodeExecPath: process.execPath,
      baseEnv: process.env,
      projectEnv,
      ...(verifiedIdentity !== undefined ? { verifiedIdentity } : {}),
      ...(activeFd !== undefined ? { pinnedFd: activeFd } : {}),
    });
    return spawn(spec.file, spec.args, {
      cwd: spec.cwd,
      detached: spec.detached,
      ...(spec.windowsHide !== undefined ? { windowsHide: spec.windowsHide } : {}),
      env: spec.env,
      stdio,
    });
  };
  let child: ReturnType<typeof spawnChild>;
  try {
    child = spawnChild();
  } finally {
    if (ownedFd !== undefined) closeSync(ownedFd);
    if (ownedWinDir !== undefined) {
      try {
        ownedWinDir.closeSync();
      } catch {
        // Ignore close errors.
      }
    }
  }
  const runId = presetRunId ?? randomUUID();
  let settle = () => {};
  const ended = new Promise<void>((resolve) => (settle = resolve));
  const run: Run = { runId, dir: keyDir, projectId, command, child, emit, output: "", pending: "", ended, settle };
  runs.set(runId, run);
  const forward = (text: string) => {
    run.pending += text;
    run.flush ??= setTimeout(() => flushRun(run), FLUSH_MS);
  };
  // Decoded per stream, so a character split across two reads stays whole.
  child.stdout.setEncoding("utf8").on("data", forward);
  child.stderr.setEncoding("utf8").on("data", forward);
  child.on("error", (error) => {
    forward(`${error.message}\n`);
    // With no pid it never started, and no "close" may follow.
    if (child.pid === undefined) endRun(run, { exitCode: null, failed: true });
  });
  child.once("close", (code, signal) => endRun(run, { exitCode: code, signal }));
  return runId;
}

/** Stop a run: SIGTERM, then SIGKILL if it's still there after a grace period or a second Stop. */
export function killRun(runId: string): void {
  const run = runs.get(runId);
  if (run === undefined || run.end !== undefined) return;
  if (run.stopping !== undefined) {
    signalRun(run, "SIGKILL");
    return;
  }
  run.stopping = setTimeout(() => {
    if (run.end === undefined) signalRun(run, "SIGKILL");
  }, STOP_GRACE_MS);
  run.stopping.unref();
  signalRun(run, "SIGTERM");
}

/** The latest run in `dir`, live or finished. */
export function currentRun(dir: string): RunState | null {
  const keyDir = canonicalRunDir(dir);
  const run = [...runs.values()].find((candidate) => candidate.dir === keyDir && !candidate.forget);
  if (run === undefined) return null;
  return {
    runId: run.runId,
    command: run.command,
    output: run.output,
    stopping: run.stopping !== undefined && run.end === undefined,
    ...(run.end !== undefined ? { end: run.end } : {}),
  };
}

/** How a run ended, once it has; undefined for a run that isn't known. */
export async function runEnded(runId: string): Promise<RunEnd | undefined> {
  const run = runs.get(runId);
  if (run === undefined) return undefined;
  await run.ended;
  return run.end;
}

/** Forget a finished run's output. */
export function clearRun(runId: string): void {
  if (runs.get(runId)?.end !== undefined) runs.delete(runId);
}

/** The projects with a command still running, in their own folder or one of their worktrees. */
export function liveRunProjects(): string[] {
  const live = [...runs.values()].filter((run) => run.end === undefined && !run.forget);
  return [...new Set(live.flatMap((run) => (run.projectId !== undefined ? [run.projectId] : [])))];
}

/**
 * Stop `live` runs and wait for them to end: SIGTERM, then SIGKILL for what
 * is still there after `graceMs`, then a moment for that to land.
 */
async function stopAndWait(live: Run[], graceMs: number): Promise<void> {
  if (live.length === 0) return;
  for (const run of live) killRun(run.runId);
  const ended = Promise.all(live.map((run) => run.ended));
  if (await settles(ended, graceMs)) return;
  for (const run of live) if (run.end === undefined) signalRun(run, "SIGKILL");
  await settles(ended, KILL_WAIT_MS);
}

/** Whether `promise` settles within `ms`. */
async function settles(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    promise.then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  clearTimeout(timer);
  return done;
}

/**
 * A folder is going away (its project or worktree was removed): stop what
 * runs there and wait until it has, so nothing still writes into the folder
 * (or, on Windows, holds it as its working directory) while it's deleted.
 */
export async function stopRunsIn(dir: string, graceMs = QUIT_GRACE_MS): Promise<void> {
  const keyDir = canonicalRunDir(dir);
  await stopRuns([...runs.values()].filter((run) => run.dir === keyDir), graceMs);
}

/**
 * A whole worktree is going away: stop what runs in it or in any folder
 * inside it (a subfolder project's Run panel works in one), both sides
 * compared as real paths.
 */
export async function stopRunsUnder(folder: string, graceMs = QUIT_GRACE_MS): Promise<void> {
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  const top = await real(folder);
  const inside = top.endsWith(sep) ? top : `${top}${sep}`;
  const matching: Run[] = [];
  for (const run of [...runs.values()]) {
    const dir = await real(run.dir);
    if (dir === top || dir.startsWith(inside)) matching.push(run);
  }
  await stopRuns(matching, graceMs);
}

/** Forget the finished ones of `matching`, and stop the rest and wait for them. */
async function stopRuns(matching: Run[], graceMs: number): Promise<void> {
  const live: Run[] = [];
  for (const run of matching) {
    if (run.end !== undefined) {
      runs.delete(run.runId);
    } else {
      run.forget = true;
      live.push(run);
    }
  }
  await stopAndWait(live, graceMs);
}

/** Commands still running in the run panel. */
export function activeRunCount(): number {
  return [...runs.values()].filter((run) => run.end === undefined).length;
}

/** On quit: stop every run, and kill what is still there after a short grace, so nothing outlives the app. */
export async function killAllRuns(graceMs = QUIT_GRACE_MS): Promise<void> {
  await stopAndWait(
    [...runs.values()].filter((run) => run.end === undefined),
    graceMs,
  );
}

/** A folder exists to run in; a stale worktree path falls back to the project. */
export async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
}

