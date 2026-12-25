import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Folders named on a command line: `klein .`, `klein ~/code/app`, or the
 * desktop entry's file arguments (paths, or file:// URIs from launchers that
 * pass %U). The first entry is the executable; `appPath` is the app folder
 * when run as `electron .`, dropped wherever it lands — Chromium moves the
 * switches it adds to a second instance's argv ahead of it. Those switches
 * are dropped too, as is anything that isn't an existing folder.
 */
export function folderArgs(argv: readonly string[], cwd: string, appPath?: string): string[] {
  const folders: string[] = [];
  const app = appPath !== undefined ? resolve(appPath) : undefined;
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith("-")) continue;
    let path: string;
    try {
      path = arg.startsWith("file://") ? fileURLToPath(arg) : arg;
    } catch {
      continue;
    }
    if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
    path = resolve(cwd, path);
    try {
      if (path !== app && statSync(path).isDirectory() && !folders.includes(path)) folders.push(path);
    } catch {
      // Not there; ignore it.
    }
  }
  return folders;
}

/** What `klein …` on a command line asks for (see src/cli.ts). */
export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "serve"; args: string[] }
  /** `klein chat …`: a coding agent in this terminal (src/chat). */
  | { kind: "chat"; args: string[] }
  | {
      kind: "open";
      /** Absolute folders, each to open in a new chat. */
      folders: string[];
      /** Anything else that looks like a switch, handed to Klein (Chromium's own flags). */
      switches: string[];
      /** klein:// links, handed to Klein as given. */
      links?: string[];
      /** Stay attached to the terminal instead of detaching from it. */
      foreground: boolean;
      /** Said on stderr, but not worth stopping for. */
      notes: string[];
    }
  | { kind: "error"; message: string };

/**
 * Read `klein`'s arguments (without node and the script). `serve` is
 * @klein-kit/server's command, so `klein serve` behaves the same whichever
 * `klein` is first on PATH; a folder named "serve" is `klein ./serve`, and
 * one named "chat" `klein ./chat`.
 * Folders are checked here, where a typo can still be reported to the
 * terminal: the app itself skips what it can't open without a word.
 */
export function parseCommandLine(args: readonly string[], cwd: string): CliCommand {
  if (args[0] === "serve") return { kind: "serve", args: args.slice(1) };
  if (args[0] === "chat") return { kind: "chat", args: args.slice(1) };
  if (args[0] === "help") return { kind: "help" };
  const folders: string[] = [];
  const switches: string[] = [];
  const notes: string[] = [];
  const links: string[] = [];
  let foreground = false;
  let positional = false;
  for (const arg of args) {
    if (!positional && arg.startsWith("-")) {
      if (arg === "--") positional = true;
      else if (arg === "-h" || arg === "--help") return { kind: "help" };
      else if (arg === "-v" || arg === "--version") return { kind: "version" };
      else if (arg === "--foreground") foreground = true;
      else if (arg === "--new-window") {
        const note = "Klein has a single window, so --new-window does nothing: each folder opens as a new chat in it.";
        if (!notes.includes(note)) notes.push(note);
      } else switches.push(arg);
      continue;
    }
    if (/^klein:/i.test(arg)) {
      if (!links.includes(arg)) links.push(arg);
      continue;
    }
    const path = resolve(cwd, arg);
    let isDirectory: boolean;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      return { kind: "error", message: `no such folder: ${arg}` };
    }
    if (!isDirectory) return { kind: "error", message: `${arg} is not a folder; Klein opens folders as projects.` };
    if (!folders.includes(path)) folders.push(path);
  }
  return { kind: "open", folders, ...(links.length > 0 ? { links } : {}), switches, foreground, notes };
}

/**
 * `klein serve …` or `klein chat …` that reached the app itself rather than
 * the command line (an AppImage on PATH, /opt/Klein/klein, `electron . serve`):
 * the arguments from the command on, for src/cli.ts to run. Undefined for an
 * ordinary launch.
 */
export function cliArgs(argv: readonly string[], appPath?: string): string[] | undefined {
  const app = appPath !== undefined ? resolve(appPath) : undefined;
  const index = argv.findIndex((arg, i) => i > 0 && !arg.startsWith("-") && (app === undefined || resolve(arg) !== app));
  return index > 0 && (argv[index] === "serve" || argv[index] === "chat") ? argv.slice(index) : undefined;
}
