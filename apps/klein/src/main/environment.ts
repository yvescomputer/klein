import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";

const START = "__KLEIN_ENV_START__";
const END = "__KLEIN_ENV_END__";

/**
 * Variables worth taking from the login shell when the app was started
 * without them: agent credentials and config homes, toolchain managers,
 * proxies and certificates. Shell bookkeeping (PWD, SHLVL, _) never is.
 */
const ADOPTED = [
  /_API_KEY$/,
  /^(ANTHROPIC|OPENAI|CLAUDE|CODEX|OPENCODE|CURSOR|GEMINI|MISE|XDG)_/,
  /^(NVM_DIR|BUN_INSTALL|PNPM_HOME|CARGO_HOME|RUSTUP_HOME|GOPATH|EDITOR|VISUAL)$/,
  /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|all_proxy|no_proxy)$/,
  /^(SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS)$/,
];

/**
 * What the login shell runs: its environment between markers. PATH is printed
 * on its own too, so it still comes through where `env` has no `-0`.
 */
export const SHELL_PROBE = `printf '\\n${START}\\n'; printf 'PATH=%s\\0' "$PATH"; env -0 2>/dev/null; printf '\\n${END}\\n'`;

/**
 * The environment a login shell printed between our markers. Anything an rc
 * file echoes around them (greetings, title escapes) is ignored.
 */
export function parseShellEnv(stdout: string): Record<string, string> | undefined {
  const start = stdout.indexOf(`${START}\n`);
  const end = stdout.lastIndexOf(`\n${END}`);
  if (start < 0 || end < start) return undefined;
  const env: Record<string, string> = {};
  for (const entry of stdout.slice(start + START.length + 1, end).split("\0")) {
    const equals = entry.indexOf("=");
    if (equals > 0) env[entry.slice(0, equals)] = entry.slice(equals + 1);
  }
  return env;
}

/** What to copy into this process: PATH always, the allow-list only where it isn't set already. */
export function adoptableEnv(
  shell: Record<string, string>,
  current: NodeJS.ProcessEnv,
): Record<string, string> {
  const adopted: Record<string, string> = {};
  if (shell["PATH"]) adopted["PATH"] = shell["PATH"];
  for (const [name, value] of Object.entries(shell)) {
    if (current[name] === undefined && ADOPTED.some((pattern) => pattern.test(name))) adopted[name] = value;
  }
  return adopted;
}

export function miseDataDir(env: NodeJS.ProcessEnv): string {
  return (
    env["MISE_DATA_DIR"] ?? join(env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"), "mise")
  );
}

/**
 * `mise activate` puts the versions for the folder the shell started in
 * (home, so the global ones) ahead of its shims. Children of this app start
 * all over the place, so the shims — which pick the version for wherever they
 * run — go first; the install folders stay behind them for anything without
 * a shim (e.g. an `npm i -g` that was never reshimmed).
 */
export function preferMiseShims(path: string, dataDir: string, separator = ":"): string {
  const entries = path.split(separator);
  // PATH-style mise folders only exist on POSIX systems.
  const shims = posix.join(dataDir, "shims");
  const installs = posix.join(dataDir, "installs");
  const shimAt = entries.indexOf(shims);
  const firstInstall = entries.findIndex((entry) => entry.startsWith(`${installs}/`));
  if (shimAt < 0 || firstInstall < 0 || shimAt < firstInstall) return path;
  entries.splice(shimAt, 1);
  entries.splice(firstInstall, 0, shims);
  return entries.join(separator);
}

const INTERACTIVE_TIMEOUT_MS = 10_000;
const LOGIN_TIMEOUT_MS = 5_000;
const RETRY_COOLDOWN_MS = 10_000;
/** Max age for a cached login shell environment when rc file mtimes still match. */
const SHELL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SHELL_CACHE_VERSION = 1;

interface ShellEnvCacheEntry {
  version: number;
  platform: NodeJS.Platform;
  shell: string;
  updatedAt: number;
  rcFingerprint: string;
  env: Record<string, string>;
}

/** Shell startup files whose modification invalidates the cached login shell environment. */
export function shellRcFiles(shell: string, home: string, env: NodeJS.ProcessEnv): string[] {
  const name = basename(shell).toLowerCase();
  const xdgConfig = env["XDG_CONFIG_HOME"] || join(home, ".config");
  const files: string[] = [
    join(xdgConfig, "mise", "config.toml"),
    join(home, ".profile"),
  ];
  if (name.includes("zsh")) {
    const zdotdir = env["ZDOTDIR"] || home;
    files.push(
      join(zdotdir, ".zshenv"),
      join(zdotdir, ".zprofile"),
      join(zdotdir, ".zshrc"),
      join(zdotdir, ".zlogin"),
    );
  } else if (name.includes("bash")) {
    files.push(
      join(home, ".bash_profile"),
      join(home, ".bash_login"),
      join(home, ".bashrc"),
    );
  } else if (name.includes("fish")) {
    files.push(join(xdgConfig, "fish", "config.fish"));
  }
  return files;
}

async function fingerprintFiles(
  files: readonly string[],
  statFile: (path: string) => Promise<{ mtimeMs: number; size: number } | undefined>,
): Promise<string> {
  const stats = await Promise.all(files.map((file) => statFile(file)));
  let out = "";
  for (let i = 0; i < files.length; i += 1) {
    const info = stats[i];
    out += info !== undefined ? `${i}:${Math.trunc(info.mtimeMs)}:${info.size}|` : `${i}:-|`;
  }
  return out;
}

async function defaultStatFile(path: string): Promise<{ mtimeMs: number; size: number } | undefined> {
  try {
    const info = await stat(path);
    return { mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return undefined;
  }
}

async function defaultReadCache(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function defaultWriteCache(path: string, content: string): Promise<void> {
  const dir = dirname(path);
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, path);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    // Best-effort cache write; startup never fails on cache I/O.
  }
}

/**
 * Common user and package-manager bin directories used only when both login
 * shell probes fail (for example during a broken rc file or boot timeout), so
 * GUI launches aren't stuck on launchd's bare `/usr/bin:/bin:/usr/sbin:/sbin`.
 */
export function fallbackPath(
  currentPath: string | undefined,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const existing = (currentPath ?? "").split(":").filter(Boolean);
  const extras = [
    posix.join(home, ".local", "bin"),
    posix.join(home, ".bun", "bin"),
    ...(platform === "darwin" ? ["/opt/homebrew/bin", "/opt/homebrew/sbin"] : []),
    "/usr/local/bin",
    posix.join(home, ".cargo", "bin"),
  ];
  const seen = new Set(existing);
  const merged = [...existing];
  for (const dir of extras) {
    if (!seen.has(dir)) {
      seen.add(dir);
      merged.push(dir);
    }
  }
  return merged.join(":");
}

export interface LoginShellProbeRuntime {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home(): string;
  now(): number;
  run(shell: string, args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<string | undefined>;
  /** Optional disk cache file for the login shell's adoptable env, keyed by shell + rc file mtimes. */
  cachePath?: string;
  statFile?(path: string): Promise<{ mtimeMs: number; size: number } | undefined>;
  readCache?(path: string): Promise<string | undefined>;
  writeCache?(path: string, content: string): Promise<void>;
}

export function runShellProbe(
  shell: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env },
      (_error, out) => {
        // Keep stdout whenever both markers were printed, even if the shell
        // exited non-zero afterwards (e.g. from ~/.zlogout or an exit trap).
        resolve(typeof out === "string" && out.length > 0 ? out : undefined);
      },
    );
    // Close stdin immediately so an rc script waiting for input gets EOF
    // instead of hanging until timeout.
    child.stdin?.end();
  });
}

export interface LoginShellAdopter {
  adopt(options?: { force?: boolean; cachePath?: string }): Promise<void>;
  readonly adoptedInteractive: boolean;
}

/**
 * GUI-launched apps inherit launchd's bare PATH (macOS), or whatever the
 * desktop session exported (Linux launchers), so provider binaries installed
 * via npm/homebrew/mise (`codex`, `claude`, …) fail to spawn with ENOENT and
 * keys exported in ~/.zshrc never reach them. Adopt the login shell's PATH and
 * a few known variables; if the interactive shell times out (for example during
 * a cold macOS login), fall back to a non-interactive login shell and retry the
 * interactive probe on later detections.
 *
 * When `cachePath` is configured, validated rc-file fingerprints let warm
 * launches adopt the exact environment in <1ms without spawning an interactive
 * shell on the critical boot path.
 */
export function createLoginShellAdopter(
  runtime: LoginShellProbeRuntime = {
    platform: process.platform,
    env: process.env,
    home: homedir,
    now: Date.now,
    run: runShellProbe,
  },
): LoginShellAdopter {
  let interactiveAdopted = runtime.platform === "win32";
  let inFlight: Promise<void> | undefined;
  let lastAttemptAt = 0;
  let configuredCachePath = runtime.cachePath;

  const statFile = runtime.statFile ?? defaultStatFile;
  const readCache = runtime.readCache ?? defaultReadCache;
  const writeCache = runtime.writeCache ?? defaultWriteCache;

  const applyParsed = (parsed: Record<string, string>): void => {
    Object.assign(runtime.env, adoptableEnv(parsed, runtime.env));
    if (runtime.env["PATH"]) {
      runtime.env["PATH"] = preferMiseShims(runtime.env["PATH"], miseDataDir(runtime.env));
    }
  };

  const probe = async (shell: string, flag: string, timeoutMs: number, env: NodeJS.ProcessEnv) => {
    const stdout = await runtime.run(shell, [flag, SHELL_PROBE], timeoutMs, env);
    return stdout !== undefined ? parseShellEnv(stdout) : undefined;
  };

  const runAttempt = async (): Promise<void> => {
    const shell = runtime.env["SHELL"] || "/bin/zsh";
    const cachePath = configuredCachePath;
    let rcFingerprint: string | undefined;

    if (cachePath !== undefined) {
      const rcFiles = shellRcFiles(shell, runtime.home(), runtime.env);
      const [fp, rawCached] = await Promise.all([
        fingerprintFiles(rcFiles, statFile),
        readCache(cachePath),
      ]);
      rcFingerprint = fp;
      if (rawCached !== undefined) {
        try {
          const parsed = JSON.parse(rawCached) as Partial<ShellEnvCacheEntry> | null;
          if (
            parsed !== null
            && typeof parsed === "object"
            && parsed.version === SHELL_CACHE_VERSION
            && parsed.platform === runtime.platform
            && parsed.shell === shell
            && parsed.rcFingerprint === fp
            && typeof parsed.updatedAt === "number"
            && runtime.now() - parsed.updatedAt <= SHELL_CACHE_TTL_MS
            && runtime.now() >= parsed.updatedAt - 60_000
            && parsed.env !== null
            && typeof parsed.env === "object"
          ) {
            const cachedEnv: Record<string, string> = {};
            for (const [k, v] of Object.entries(parsed.env)) {
              if (typeof v === "string") cachedEnv[k] = v;
            }
            applyParsed(cachedEnv);
            interactiveAdopted = true;
            return;
          }
        } catch {
          // Corrupt cache; fall through to live probe.
        }
      }
    }

    const probeEnv = { ...runtime.env, DISABLE_AUTO_UPDATE: "true" };

    const interactive = await probe(shell, "-ilc", INTERACTIVE_TIMEOUT_MS, probeEnv);
    if (interactive !== undefined) {
      // Cache only the adoptable allow-list + PATH (never arbitrary shell state).
      const toCache = adoptableEnv(interactive, {});
      applyParsed(interactive);
      interactiveAdopted = true;
      if (cachePath !== undefined && rcFingerprint !== undefined) {
        const entry: ShellEnvCacheEntry = {
          version: SHELL_CACHE_VERSION,
          platform: runtime.platform,
          shell,
          updatedAt: runtime.now(),
          rcFingerprint,
          env: toCache,
        };
        void writeCache(cachePath, JSON.stringify(entry));
      }
      return;
    }

    let login = await probe(shell, "-lc", LOGIN_TIMEOUT_MS, probeEnv);
    if (login === undefined && shell !== "/bin/zsh") {
      login = await probe("/bin/zsh", "-lc", LOGIN_TIMEOUT_MS, probeEnv);
    }
    if (login !== undefined) {
      applyParsed(login);
      return;
    }

    // Both probes failed: still add standard user/homebrew bin directories so
    // locally installed CLIs remain discoverable until a later retry succeeds.
    runtime.env["PATH"] = fallbackPath(runtime.env["PATH"], runtime.home(), runtime.platform);
  };

  return {
    get adoptedInteractive() {
      return interactiveAdopted;
    },
    async adopt(options?: { force?: boolean; cachePath?: string }): Promise<void> {
      if (options?.cachePath !== undefined) configuredCachePath = options.cachePath;
      if (interactiveAdopted) return;
      if (inFlight !== undefined) return inFlight;
      if (!options?.force && lastAttemptAt > 0 && runtime.now() - lastAttemptAt < RETRY_COOLDOWN_MS) return;
      inFlight = runAttempt().finally(() => {
        lastAttemptAt = runtime.now();
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}

const defaultAdopter = createLoginShellAdopter();

export function adoptLoginShellEnv(options?: { cachePath?: string }): Promise<void> {
  return defaultAdopter.adopt({ force: true, ...(options?.cachePath !== undefined ? { cachePath: options.cachePath } : {}) });
}

export function ensureLoginShellEnv(): Promise<void> {
  return defaultAdopter.adopt();
}

export interface VerifiedEnvDir {
  expectedRealDir: string;
  expectedIdentity: { dev: number; ino: number };
  /** Linux `/proc/self/fd/<fd>` path for an already-opened, verified directory descriptor. */
  pinnedFdPath?: string;
}

const MISE_ENV_TTL_MS = 30_000;
const MISE_CONFIG_FILES = ["mise.toml", ".mise.toml", "mise.local.toml", ".mise.local.toml", ".tool-versions"] as const;
const miseEnvCache = new Map<string, { at: number; fingerprint: string; pathEnv: string | undefined; env: Record<string, string> }>();
const miseEnvInFlight = new Map<string, Promise<Record<string, string>>>();

/** Clear cached `mise env` lookups (used in tests or after external toolchain changes). */
export function clearMiseEnvCache(): void {
  miseEnvCache.clear();
}

function miseCacheKey(dir: string, verified?: VerifiedEnvDir): string {
  if (verified !== undefined) {
    return `v:${verified.expectedRealDir}:${verified.expectedIdentity.dev}:${verified.expectedIdentity.ino}`;
  }
  return `d:${dir}`;
}

async function miseConfigFingerprint(dir: string): Promise<string> {
  const files = MISE_CONFIG_FILES.map((name) => join(dir, name));
  return fingerprintFiles(files, defaultStatFile);
}

/**
 * The project's own environment under mise (its pinned tool versions on PATH,
 * its `[env]`), or nothing when mise isn't installed or doesn't trust the folder.
 * When `verified` is supplied, binds mise to the verified directory identity so a
 * directory swap during lookup cannot inject environment variables (e.g. PATH).
 */
export async function miseEnv(dir: string, verified?: VerifiedEnvDir): Promise<Record<string, string>> {
  if (process.platform === "win32") return {};
  const key = miseCacheKey(dir, verified);
  const pathEnv = process.env["PATH"];
  const configDir = verified?.pinnedFdPath ?? verified?.expectedRealDir ?? dir;
  const cached = miseEnvCache.get(key);
  const now = Date.now();
  if (cached !== undefined && cached.pathEnv === pathEnv && now - cached.at < MISE_ENV_TTL_MS) {
    const fp = await miseConfigFingerprint(configDir);
    if (fp === cached.fingerprint) return { ...cached.env };
  }
  const existing = miseEnvInFlight.get(key);
  if (existing !== undefined) return { ...(await existing) };

  const probe = (async (): Promise<Record<string, string>> => {
    const fp = await miseConfigFingerprint(configDir);
    const result = await new Promise<Record<string, string>>((resolve) => {
      const parse = (error: Error | null, stdout: string) => {
        if (error) return resolve({});
        try {
          const parsed = JSON.parse(stdout) as unknown;
          if (parsed === null || typeof parsed !== "object") return resolve({});
          resolve(
            Object.fromEntries(
              Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
            ),
          );
        } catch {
          resolve({});
        }
      };
      if (verified?.pinnedFdPath !== undefined) {
        // Linux fd-pinned cwd: enter the exact verified directory inode directly without passing a pathname `-C`.
        execFile("mise", ["env", "--json"], { cwd: verified.pinnedFdPath, timeout: 3000 }, parse);
        return;
      }
      if (verified !== undefined && process.platform === "darwin") {
        // macOS: verify the child's own cwd vnode `(dev, ino)` and canonical `pwd -P` before exec'ing mise.
        execFile(
          "/bin/sh",
          [
            "-c",
            'test "$(/usr/bin/stat -f "%d:%i" .)" = "$1" && test "$(pwd -P)" = "$2" && exec mise env --json',
            "_",
            `${verified.expectedIdentity.dev}:${verified.expectedIdentity.ino}`,
            verified.expectedRealDir,
          ],
          { cwd: verified.expectedRealDir, timeout: 3000 },
          parse,
        );
        return;
      }
      execFile("mise", ["env", "-C", dir, "--json"], { cwd: dir, timeout: 3000 }, parse);
    });
    miseEnvCache.set(key, { at: Date.now(), fingerprint: fp, pathEnv, env: result });
    return result;
  })().finally(() => {
    if (miseEnvInFlight.get(key) === probe) miseEnvInFlight.delete(key);
  });

  miseEnvInFlight.set(key, probe);
  return { ...(await probe) };
}
