// "Install the CLI" (⌘K): puts `klein` on the user's PATH, for `klein .`,
// `klein chat` and `klein serve` from any terminal. The Arch package ships
// /usr/bin/klein already; everywhere else a launcher goes in a folder of the
// user's own, and the folder onto their shell's PATH if it isn't there.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, chmod, lstat, mkdir, readFile, readlink, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import type { CliInstallResult } from "../shared/ipc.js";

/** Marks a launcher as Klein's, so installing again may replace it. */
const MARKER = "Klein's command line";
/** Marks the line added to a shell's startup file, so it's added once. */
const PATH_MARKER = "Added by Klein for the klein command";

export interface CliEnvironment {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  /** The Electron binary, which runs the command line as Node. */
  execPath: string;
  /** resources/app.asar when packaged; apps/klein in a checkout. */
  appPath: string;
}

export type CliLauncher = { kind: "symlink"; target: string } | { kind: "script"; content: string };

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** What `klein` should be here: the AppImage itself, or a script running the app's cli.js with its own Electron. */
export function cliLauncher(environment: CliEnvironment): CliLauncher {
  const { platform, env, execPath, appPath } = environment;
  // An AppImage is one file that mounts itself anew each run: link to the file,
  // and the app hands `klein chat` and `klein serve` to its command line.
  if (platform === "linux" && env["APPIMAGE"]) return { kind: "symlink", target: env["APPIMAGE"] };
  const cli = join(appPath, "dist", "cli.js");
  if (platform === "win32") {
    return {
      kind: "script",
      content: `@echo off\r\nrem ${MARKER}, installed by Klein (Install the CLI).\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${execPath}" "${cli}" %*\r\n`,
    };
  }
  return {
    kind: "script",
    content: `#!/bin/sh\n# ${MARKER}, installed by Klein (Install the CLI).\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} ${shellQuote(cli)} "$@"\n`,
  };
}

/** Where the launcher goes. */
export function cliDirectory(environment: CliEnvironment): string {
  if (environment.platform === "win32") {
    return join(environment.env["LOCALAPPDATA"] ?? join(environment.home, "AppData", "Local"), "Klein", "bin");
  }
  return join(environment.home, ".local", "bin");
}

/** The startup file a login shell of this kind reads, and the line that puts `dir` on its PATH. */
export function pathSetup(environment: CliEnvironment, dir: string): { file: string; text: string } {
  const { home, env, platform } = environment;
  const shell = basename(env["SHELL"] ?? "");
  const relative = dir.startsWith(`${home}/`) ? `$HOME${dir.slice(home.length)}` : dir;
  if (shell === "fish") {
    return {
      file: join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "fish", "conf.d", "klein.fish"),
      text: `# ${PATH_MARKER}\nif not contains ${relative} $PATH\n    set -gx PATH ${relative} $PATH\nend\n`,
    };
  }
  const file =
    shell === "zsh"
      ? join(env["ZDOTDIR"] || home, ".zshrc")
      : shell === "bash"
        ? join(home, platform === "darwin" ? ".bash_profile" : ".bashrc")
        : join(home, ".profile");
  return { file, text: `\n# ${PATH_MARKER}\nexport PATH="${relative}:$PATH"\n` };
}

/** The pieces of the system the installer touches, so tests can stand in for them. */
export interface CliIo {
  /** The PATH the user's terminals get: their login shell's, which a desktop launch may not share. */
  shellPath(environment: CliEnvironment): Promise<string | undefined>;
  /** Windows: the user's own PATH, read and written in the registry. */
  windowsUserPath?: { get(): Promise<string>; set(value: string): Promise<void> };
}

function run(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 8_000, env, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

export const systemIo: CliIo = {
  async shellPath({ env }) {
    const shell = env["SHELL"];
    if (!shell) return undefined;
    // Interactive too: zsh and bash read their rc files (where PATH is usually set) only then.
    const print = basename(shell) === "fish" ? 'printf "\\n__KLEIN_PATH__=%s\\n" (string join : $PATH)' : 'printf "\\n__KLEIN_PATH__=%s\\n" "$PATH"';
    try {
      // Not as Node: what the shell starts must be itself.
      const { ELECTRON_RUN_AS_NODE: _node, ...clean } = env;
      const output = await run(shell, ["-lic", print], clean);
      return /__KLEIN_PATH__=(.*)/.exec(output)?.[1];
    } catch {
      return undefined;
    }
  },
  windowsUserPath: {
    get: () => run("powershell.exe", ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('Path','User')"], process.env).then((out) => out.trim()),
    set: (value) =>
      run(
        "powershell.exe",
        ["-NoProfile", "-Command", `[Environment]::SetEnvironmentVariable('Path', '${value.replace(/'/g, "''")}', 'User')`],
        process.env,
      ).then(() => undefined),
  },
};

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** Whether what's at `path` is a `klein` Klein put there (and may replace). */
async function ours(path: string): Promise<boolean> {
  const stats = await lstat(path).catch(() => undefined);
  if (stats === undefined) return false;
  if (stats.isSymbolicLink()) {
    const target = await readlink(path).catch(() => "");
    return /klein[^/\\]*\.appimage$/i.test(target);
  }
  const text = await readFile(path, "utf8").catch(() => "");
  return text.includes(MARKER);
}

/** The first `klein` a terminal would find on this PATH. */
function firstOnPath(path: string, platform: NodeJS.Platform): string | undefined {
  const names = platform === "win32" ? ["klein.cmd", "klein.exe", "klein.bat"] : ["klein"];
  for (const dir of path.split(platform === "win32" ? ";" : delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function sameDir(a: string, b: string, platform: NodeJS.Platform): boolean {
  const clean = (value: string) => value.replace(/[\\/]+$/, "");
  return platform === "win32" ? clean(a).toLowerCase() === clean(b).toLowerCase() : clean(a) === clean(b);
}

/** Install (or refresh) the `klein` command, and see that terminals find it. */
export async function installCli(environment: CliEnvironment, io: CliIo = systemIo): Promise<CliInstallResult> {
  const { platform, home } = environment;
  const display = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

  // The Arch package's /usr/bin/klein is Klein's own, and stays the package's to update.
  if (platform === "linux" && !environment.env["APPIMAGE"] && environment.execPath.startsWith("/opt/")) {
    const system = "/usr/bin/klein";
    const text = await readFile(system, "utf8").catch(() => "");
    if (text.includes("dist/cli.js")) return { status: "present", path: system, onPath: true };
  }

  const dir = cliDirectory(environment);
  const path = join(dir, platform === "win32" ? "klein.cmd" : "klein");
  const launcher = cliLauncher(environment);
  await mkdir(dir, { recursive: true });

  let status: CliInstallResult["status"] = "installed";
  if (await exists(path)) {
    if (!(await ours(path))) {
      throw new Error(`${display(path)} is another program's, so Klein left it alone. Move it aside and try again.`);
    }
    const same =
      launcher.kind === "symlink"
        ? (await readlink(path).catch(() => "")) === launcher.target
        : (await readFile(path, "utf8").catch(() => "")) === launcher.content;
    status = same ? "present" : "updated";
  }
  if (status !== "present") {
    if (launcher.kind === "symlink") {
      await unlink(path).catch(() => undefined);
      await symlink(launcher.target, path);
    } else {
      // Written whole and swapped in, so a running `klein` never reads half a file.
      const temp = join(dirname(path), `.klein-${process.pid}.tmp`);
      await writeFile(temp, launcher.content, { mode: 0o755 });
      await chmod(temp, 0o755);
      await rename(temp, path);
    }
  }

  // Terminals find it once the folder is on their PATH.
  let pathAddedTo: string | undefined;
  let searchPath: string | undefined;
  if (platform === "win32" && io.windowsUserPath !== undefined) {
    const current = await io.windowsUserPath.get();
    const entries = current.split(";").filter(Boolean);
    if (!entries.some((entry) => sameDir(entry, dir, platform))) {
      await io.windowsUserPath.set([...entries, dir].join(";"));
      pathAddedTo = "your user PATH";
    }
    searchPath = [...(environment.env["PATH"] ?? "").split(";"), ...entries, dir].join(";");
  } else if (platform !== "win32") {
    searchPath = (await io.shellPath(environment)) ?? environment.env["PATH"] ?? "";
    if (!searchPath.split(delimiter).some((entry) => sameDir(entry, dir, platform))) {
      const setup = pathSetup(environment, dir);
      const before = await readFile(setup.file, "utf8").catch(() => "");
      if (!before.includes(PATH_MARKER)) {
        await mkdir(dirname(setup.file), { recursive: true });
        await appendFile(setup.file, setup.text);
      }
      pathAddedTo = display(setup.file);
      searchPath = `${searchPath}${delimiter}${dir}`;
    }
  }

  // Another `klein` earlier on the PATH would be the one that runs.
  const first = searchPath !== undefined ? firstOnPath(searchPath, platform) : undefined;
  const shadowedBy = first !== undefined && !sameDir(dirname(first), dir, platform) ? first : undefined;
  return {
    status,
    path: display(path),
    onPath: pathAddedTo === undefined,
    ...(pathAddedTo !== undefined ? { pathAddedTo } : {}),
    ...(shadowedBy !== undefined ? { shadowedBy } : {}),
  };
}

/** What happened, short enough for the chip in the bar that reports it. */
export function describeInstall(result: CliInstallResult): string {
  if (result.shadowedBy !== undefined) return `Installed ${result.path}, but ${result.shadowedBy} runs first`;
  if (result.pathAddedTo !== undefined) return `Installed klein · open a new terminal (PATH set in ${result.pathAddedTo})`;
  if (result.status === "present") return `klein is installed (${result.path}) · try klein chat`;
  return `${result.status === "updated" ? "Updated" : "Installed"} klein (${result.path}) · try klein chat`;
}
