// Where Klein Sites go: Cloudflare Pages (wrangler), GitHub Pages (gh and
// git), or this computer over Tailscale (tailscale serve for the tailnet,
// tailscale funnel for anyone). Each host is driven only through its own CLI,
// signed in as the user; Klein keeps no credentials. Every command goes
// through a Runner, so tests drive the hosts without touching the network.

import { execFile } from "node:child_process";
import { access, constants, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { SiteHost } from "../shared/sites.js";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** Runs a command; rejects with code ENOENT when it isn't there, resolves with its exit code otherwise. */
export type Runner = (command: string, args: string[], options?: RunOptions) => Promise<RunResult>;

export const runCommand: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === "ENOENT") return reject(error);
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

/** A host's CLI is missing, or not signed in: the message says exactly what to run. */
export class SiteSetupError extends Error {}

/** What a host keeps about a site it holds, to update or remove it later. */
export interface SiteRemote {
  /** Cloudflare: the Pages project, and the account it's in. */
  project?: string;
  accountId?: string;
  /** GitHub: owner/repo. */
  owner?: string;
  repo?: string;
  /** Tailscale: the https port it's served on, and the path. */
  port?: number;
  path?: string;
}

export interface DeployRequest {
  /** The site's id: the project, repository and path name. */
  id: string;
  title: string;
  /** The finished files (encrypted pages included). */
  dir: string;
  /** Set when updating a site this host already holds. */
  remote?: SiteRemote;
}

export interface DeployResult {
  url: string;
  remote: SiteRemote;
  /** Something the user should know (GitHub Pages takes a minute to go live). */
  note?: string;
}

export interface HostAdapter {
  /** The CLI is there and signed in; throws SiteSetupError saying what to run. */
  check(): Promise<void>;
  deploy(request: DeployRequest): Promise<DeployResult>;
  /** Takes the site down; returns a note when it could only do part of it. */
  remove(remote: SiteRemote, id: string): Promise<string | undefined>;
}

// ---- finding the CLIs ------------------------------------------------------------------------

const ENV_OVERRIDES: Record<string, string> = { wrangler: "KLEIN_WRANGLER", gh: "KLEIN_GH", tailscale: "KLEIN_TAILSCALE", git: "KLEIN_GIT" };

/** Where a CLI is: an override, PATH, then the places its installers put it. */
export async function findCli(name: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const override = env[ENV_OVERRIDES[name] ?? ""];
  if (override) return override;
  const home = homedir();
  const extra =
    name === "wrangler"
      ? [join(home, ".bun", "bin"), join(home, ".cache", ".bun", "bin"), join(home, ".npm-global", "bin"), join(home, ".local", "bin")]
      : name === "tailscale"
        ? ["/Applications/Tailscale.app/Contents/MacOS", "/usr/local/bin", "/opt/homebrew/bin"]
        : ["/usr/local/bin", "/opt/homebrew/bin"];
  const dirs = [...(env["PATH"] ?? "").split(delimiter).filter(Boolean), ...extra];
  const names = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : name === "tailscale" && process.platform === "darwin" ? [name, "Tailscale"] : [name];
  for (const dir of dirs) {
    for (const file of names) {
      const path = join(dir, file);
      if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
    }
  }
  return undefined;
}

export type CliFinder = (name: string) => Promise<string | undefined>;

const INSTALL: Record<string, string> = {
  wrangler: "Install it with `npm install -g wrangler`, then run `wrangler login`.",
  gh: "Install the GitHub CLI (https://cli.github.com), then run `gh auth login`.",
  git: "Install git, then publish again.",
  tailscale: "Install Tailscale (https://tailscale.com/download), then run `tailscale up`.",
};

async function need(find: CliFinder, name: string): Promise<string> {
  const path = await find(name);
  if (path === undefined) throw new SiteSetupError(`${name} isn't installed. ${INSTALL[name] ?? ""}`.trim());
  return path;
}

function output(result: RunResult): string {
  return `${result.stderr}\n${result.stdout}`
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^[▲✘⛅️─-]+\s*$/u.test(line))
    .slice(-6)
    .join("\n");
}

function failed(what: string, result: RunResult): Error {
  const detail = output(result);
  return new Error(detail ? `${what}: ${detail}` : `${what} (exit ${result.code}).`);
}

// ---- Cloudflare Pages ------------------------------------------------------------------------

export function cloudflareHost(run: Runner, find: CliFinder): HostAdapter {
  const account = async (wrangler: string): Promise<string | undefined> => {
    const who = await run(wrangler, ["whoami", "--json"], { timeoutMs: 60_000 });
    let info: { loggedIn?: boolean; accounts?: Array<{ id?: string }> } | undefined;
    try {
      info = JSON.parse(who.stdout) as typeof info;
    } catch {
      info = undefined;
    }
    if (info?.loggedIn !== true) throw new SiteSetupError("wrangler isn't signed in to Cloudflare. Run `wrangler login`, then publish again.");
    return info.accounts?.[0]?.id;
  };
  return {
    async check() {
      await account(await need(find, "wrangler"));
    },
    async deploy({ id, dir, remote }) {
      const wrangler = await need(find, "wrangler");
      const accountId = remote?.accountId ?? (await account(wrangler));
      const env: Record<string, string> = { WRANGLER_SEND_METRICS: "false", ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}) };
      const project = remote?.project ?? id;
      if (remote?.project === undefined) {
        const created = await run(wrangler, ["pages", "project", "create", project, "--production-branch", "main"], { env, timeoutMs: 60_000 });
        if (created.code !== 0) throw failed("Cloudflare didn't create the Pages project", created);
      }
      const deployed = await run(
        wrangler,
        ["pages", "deploy", dir, "--project-name", project, "--branch", "main", "--commit-dirty=true", "--commit-message", "Published from Klein"],
        { env, timeoutMs: 600_000 },
      );
      if (deployed.code !== 0) throw failed("Cloudflare didn't take the deployment", deployed);
      // The project's own *.pages.dev name: Cloudflare adds a suffix when the plain one is taken.
      let domain = `${project}.pages.dev`;
      const listed = await run(wrangler, ["pages", "project", "list", "--json"], { env, timeoutMs: 60_000 });
      try {
        const projects = JSON.parse(listed.stdout) as Array<Record<string, string>>;
        const found = projects.find((entry) => entry["Project Name"] === project)?.["Project Domains"];
        const pagesDev = found?.split(",").map((part) => part.trim()).find((part) => part.endsWith(".pages.dev"));
        if (pagesDev) domain = pagesDev;
      } catch {
        // The usual name, then.
      }
      return { url: `https://${domain}/`, remote: { project, ...(accountId ? { accountId } : {}) } };
    },
    async remove(remote) {
      if (remote.project === undefined) return undefined;
      const wrangler = await need(find, "wrangler");
      const env: Record<string, string> = { WRANGLER_SEND_METRICS: "false", ...(remote.accountId ? { CLOUDFLARE_ACCOUNT_ID: remote.accountId } : {}) };
      const removed = await run(wrangler, ["pages", "project", "delete", remote.project, "--yes"], { env, timeoutMs: 120_000 });
      if (removed.code !== 0 && !/not found|could not find|8000007/i.test(output(removed))) {
        throw failed("Cloudflare didn't delete the Pages project", removed);
      }
      return undefined;
    },
  };
}

// ---- GitHub Pages ----------------------------------------------------------------------------

export function githubHost(run: Runner, find: CliFinder): HostAdapter {
  const signedIn = async (gh: string): Promise<{ login: string; id: number }> => {
    const user = await run(gh, ["api", "user", "--jq", "{login: .login, id: .id}"], { timeoutMs: 60_000 });
    if (user.code !== 0) {
      throw new SiteSetupError("gh isn't signed in to GitHub. Run `gh auth login`, then publish again.");
    }
    try {
      const parsed = JSON.parse(user.stdout) as { login?: string; id?: number };
      if (typeof parsed.login === "string" && typeof parsed.id === "number") return { login: parsed.login, id: parsed.id };
    } catch {
      // Below.
    }
    throw new SiteSetupError("gh didn't say which GitHub account it's signed in to. Run `gh auth status` to check it.");
  };
  return {
    async check() {
      await need(find, "git");
      await signedIn(await need(find, "gh"));
    },
    async deploy({ id, title, dir, remote }) {
      const gh = await need(find, "gh");
      const git = await need(find, "git");
      const user = await signedIn(gh);
      const owner = remote?.owner ?? user.login;
      const repo = remote?.repo ?? id;
      const fresh = remote?.repo === undefined;
      if (fresh) {
        const created = await run(
          gh,
          ["repo", "create", `${owner}/${repo}`, "--public", "--description", `${title.slice(0, 200)} (published with Klein)`],
          { timeoutMs: 60_000 },
        );
        if (created.code !== 0) throw failed("GitHub didn't create the repository", created);
      }
      // A one-commit history each time: the repository holds what's published, not every version.
      await writeFile(join(dir, ".nojekyll"), "");
      const work = await mkdtemp(join(tmpdir(), "klein-site-git-"));
      try {
        const gitEnv: Record<string, string> = {
          GIT_DIR: join(work, "git"),
          GIT_WORK_TREE: dir,
          GIT_AUTHOR_NAME: user.login,
          GIT_AUTHOR_EMAIL: `${user.id}+${user.login}@users.noreply.github.com`,
          GIT_COMMITTER_NAME: user.login,
          GIT_COMMITTER_EMAIL: `${user.id}+${user.login}@users.noreply.github.com`,
          GIT_TERMINAL_PROMPT: "0",
        };
        const step = async (args: string[], what: string) => {
          const result = await run(git, args, { env: gitEnv, cwd: dir, timeoutMs: 300_000 });
          if (result.code !== 0) throw failed(what, result);
        };
        await step(["init", "-q", "-b", "main"], "git couldn't start the repository");
        await step(["add", "-A"], "git couldn't add the files");
        await step(["commit", "-q", "-m", "Published with Klein"], "git couldn't commit the files");
        await step(
          ["-c", "credential.helper=", "-c", `credential.helper=!"${gh}" auth git-credential`, "push", "-q", "--force", `https://github.com/${owner}/${repo}.git`, "HEAD:main"],
          "git couldn't push to GitHub",
        );
      } finally {
        await rm(work, { recursive: true, force: true });
      }
      if (fresh) {
        const pages = await run(gh, ["api", "-X", "POST", `repos/${owner}/${repo}/pages`, "-f", "source[branch]=main", "-f", "source[path]=/"], { timeoutMs: 60_000 });
        if (pages.code !== 0 && !/already/i.test(output(pages))) throw failed("GitHub didn't turn on Pages for the repository", pages);
      }
      let url = `https://${owner.toLowerCase()}.github.io/${repo}/`;
      const info = await run(gh, ["api", `repos/${owner}/${repo}/pages`, "--jq", ".html_url"], { timeoutMs: 60_000 });
      if (info.code === 0 && /^https:\/\//.test(info.stdout.trim())) url = info.stdout.trim().replace(/\/?$/, "/");
      return {
        url,
        remote: { owner, repo },
        note: fresh ? "GitHub Pages takes a minute or so to put a new site up." : "GitHub Pages takes a minute or so to show the new version.",
      };
    },
    async remove(remote) {
      if (remote.owner === undefined || remote.repo === undefined) return undefined;
      const gh = await need(find, "gh");
      const name = `${remote.owner}/${remote.repo}`;
      const deleted = await run(gh, ["repo", "delete", name, "--yes"], { timeoutMs: 60_000 });
      if (deleted.code === 0 || /not found|could not resolve/i.test(output(deleted))) return undefined;
      // Without the delete_repo scope: take the site down at least, and say what's left.
      const off = await run(gh, ["api", "-X", "DELETE", `repos/${name}/pages`], { timeoutMs: 60_000 });
      if (off.code !== 0) throw failed("GitHub didn't delete the repository or turn off its Pages", deleted);
      return `The site is down, but the repository ${name} is still there: gh needs the delete_repo scope to remove it (\`gh auth refresh -s delete_repo\`), or delete it on GitHub.`;
    },
  };
}

// ---- Tailscale -------------------------------------------------------------------------------

/** Funnel only takes 443, 8443 and 10000; 443 is often the user's own. */
export const FUNNEL_PORT = 8443;
/** Tailnet-only sites, on a port of their own so they never meet the user's serve config or Funnel's. */
export const TAILNET_PORT = 8444;

export interface TailscaleOptions {
  /**
   * Where Tailscale proxies a site: Klein's site service (site-service.ts), started
   * if it isn't running. Serving the folder directly would need root.
   */
  target(id: string): Promise<string>;
  tailnetPort?: number;
  funnelPort?: number;
}

const OPERATOR_HINT =
  "Tailscale won't let Klein change what this computer serves. Run `sudo tailscale set --operator=$USER` once, then publish again.";

/** `tailscale serve`/`funnel` arguments that put a site at its own port and path. */
function serveArgs(mode: "tailnet" | "funnel", port: number, path: string, target: string): string[] {
  return [mode === "funnel" ? "funnel" : "serve", "--bg", "--yes", `--https=${port}`, "--set-path", path, target];
}

export function tailscaleHost(run: Runner, find: CliFinder, mode: "tailnet" | "funnel", options: TailscaleOptions): HostAdapter {
  const port = mode === "funnel" ? (options.funnelPort ?? FUNNEL_PORT) : (options.tailnetPort ?? TAILNET_PORT);
  const verb = mode === "funnel" ? "funnel" : "serve";
  const dnsName = async (tailscale: string): Promise<string> => {
    const status = await run(tailscale, ["status", "--json"], { timeoutMs: 30_000 });
    let info: { BackendState?: string; Self?: { DNSName?: string } } | undefined;
    try {
      info = JSON.parse(status.stdout) as typeof info;
    } catch {
      info = undefined;
    }
    if (info?.BackendState !== "Running") {
      throw new SiteSetupError("Tailscale isn't connected on this computer. Run `tailscale up`, then publish again.");
    }
    const name = info.Self?.DNSName?.replace(/\.$/, "");
    if (!name) throw new SiteSetupError("Tailscale has no name for this computer yet. Turn on MagicDNS and HTTPS for your tailnet, then publish again.");
    return name;
  };
  const register = async (tailscale: string, id: string): Promise<void> => {
    const result = await run(tailscale, serveArgs(mode, port, `/${id}`, await options.target(id)), { timeoutMs: 60_000 });
    if (result.code === 0) return;
    const said = output(result);
    if (/access denied|operator/i.test(said)) throw new SiteSetupError(OPERATOR_HINT);
    if (mode === "funnel" && /funnel/i.test(said) && /not (enabled|allowed|available)|attribute|policy/i.test(said)) {
      throw new SiteSetupError(`Funnel isn't turned on for this computer in your tailnet. Run \`tailscale funnel ${port}\` once in a terminal to see how to allow it, then publish again.\n${said}`);
    }
    throw failed(`tailscale ${verb} didn't take the site`, result);
  };
  return {
    async check() {
      await dnsName(await need(find, "tailscale"));
    },
    async deploy({ id }) {
      const tailscale = await need(find, "tailscale");
      const name = await dnsName(tailscale);
      await register(tailscale, id);
      return {
        url: `https://${name}:${port}/${id}/`,
        remote: { port, path: `/${id}` },
        note:
          mode === "funnel"
            ? "It's served from this computer by Klein's background site service, so it's up whenever the computer is on and connected to Tailscale, whether or not Klein is running."
            : "It's served from this computer by Klein's background site service, so it's up for the user's tailnet whenever the computer is on and connected, whether or not Klein is running.",
      };
    },
    async remove(remote, id) {
      const tailscale = await need(find, "tailscale");
      const result = await run(tailscale, [verb, `--https=${remote.port ?? port}`, "--set-path", remote.path ?? `/${id}`, "off"], { timeoutMs: 60_000 });
      if (result.code === 0 || /not found|does not exist|no serve config|nothing to/i.test(output(result))) return undefined;
      if (/access denied|operator/i.test(output(result))) throw new SiteSetupError(OPERATOR_HINT);
      throw failed(`tailscale ${verb} didn't remove the site`, result);
    },
  };
}

/** Points a Tailscale site at `target` again (Klein's site service), keeping its port and path. True when Tailscale took it. */
export async function repointTailscale(run: Runner, find: CliFinder, mode: "tailnet" | "funnel", id: string, remote: SiteRemote, target: string): Promise<boolean> {
  const tailscale = await find("tailscale");
  if (tailscale === undefined) return false;
  const port = remote.port ?? (mode === "funnel" ? FUNNEL_PORT : TAILNET_PORT);
  const result = await run(tailscale, serveArgs(mode, port, remote.path ?? `/${id}`, target), { timeoutMs: 60_000 }).catch(() => undefined);
  return result?.code === 0;
}

export function hostAdapters(run: Runner, find: CliFinder, tailscale: TailscaleOptions): Record<SiteHost, HostAdapter> {
  return {
    cloudflare: cloudflareHost(run, find),
    github: githubHost(run, find),
    tailnet: tailscaleHost(run, find, "tailnet", tailscale),
    funnel: tailscaleHost(run, find, "funnel", tailscale),
  };
}
