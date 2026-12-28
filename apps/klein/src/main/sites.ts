// Klein Sites in the main process: the host around the klein-sites MCP server
// (sites-mcp/), the sites Klein has published, and publishing itself. Every
// chat the user starts locally with Claude Code or Codex gets the server. A
// publish_site call never picks the destination: Klein asks the user in the
// chat (a question card like the agent's own), copies the page or folder into
// its own folder, encrypts every HTML page when the user wants a password,
// and hands the result to the host's CLI (site-hosts.ts). The answer names the
// site, which the chat finds in the call's result and shows as a card under
// the reply (renderer/sites.tsx). Settings › Sites lists them.
//
// What Klein keeps (userData/sites): sites.json with each site's host, access,
// address and the host's own names for it; the copy it published from
// (<id>/source) and what it published (<id>/out), so a new password can be
// applied, and so Tailscale can serve a Tailscale site's folder itself. Never a password the user typed: only
// the key derived from it, encrypted by the OS keyring (safeStorage), so the
// site can be updated without asking again. A password Klein made up is kept
// the same way, for the user to copy.
//
// The transport is the visualizations': a unix socket on Linux, HTTP on
// 127.0.0.1 on macOS and Windows.

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createServer, type AddressInfo } from "node:net";
import { SiteService } from "./site-service.js";
import { BridgeServer, bridgeSocketPath, McpHttpServer, textResult } from "@klein-kit/computer";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { ToolResult } from "@klein-kit/computer";
import type { McpServerConfig } from "@klein-kit/core";
import {
  isSiteId,
  SITE_HOST_LABELS,
  SITES_LIST_TOOL,
  SITES_PUBLISH_TOOL,
  siteResultLine,
  type SiteAccess,
  type SiteHost,
  type SiteQuestion,
  type SiteSummary,
} from "../shared/sites.js";
import { SITES_ACCESS_ENDED, SITES_INSTRUCTIONS, SITES_SERVER_NAME, SITES_SOCKET_ENV, SITES_TOKEN_ENV, SITES_TOOLS } from "../sites-mcp/tools.js";
import { deriveSiteKey, generatePassword, newSalt, sealPage, SITE_KDF_ITERATIONS, unlockPage, type SiteKey } from "./site-crypto.js";
import {
  findCli,
  hostAdapters,
  repointTailscale,
  runCommand,
  SiteSetupError,
  type CliFinder,
  type HostAdapter,
  type Runner,
  type SiteRemote,
} from "./site-hosts.js";

/** Long enough for the user to answer and a deploy to finish. */
const TOOL_TIMEOUT_SEC = 30 * 60;
/** A question nobody answers is given up on, so the call ends. */
const QUESTION_TIMEOUT_MS = 20 * 60 * 1000;
/** Static hosts' own limits are higher (Cloudflare: 20,000 files of 25 MB); a site from a chat is far smaller. */
export const SITE_MAX_FILES = 2000;
export const SITE_MAX_BYTES = 200 * 1024 * 1024;
/** Folders an agent's project has that are never part of a site. */
const SKIPPED = new Set([".git", "node_modules", ".DS_Store", ".klein", ".vercel", ".wrangler"]);

interface Binding {
  chatId: string;
  cwd?: string;
  agentPid?: number;
}

/** A site as sites.json keeps it. */
export interface StoredSite extends SiteSummary {
  remote: SiteRemote;
  /** The KDF's salt and iterations, for a protected site. */
  salt?: string;
  iterations?: number;
  /** The chat that first published it (`chatId` is the one that published it last). */
  publishedBy?: string;
  /** The derived key, encrypted by the keyring. */
  sealedKey?: string;
  /** A password Klein made up, encrypted by the keyring. */
  sealedPassword?: string;
}

interface SitesFile {
  version: 1;
  sites: StoredSite[];
  /** Set by an older Klein whose window served Tailscale sites: they're pointed at the site service once. */
  localPort?: number;
  /** The port Klein's site service serves Tailscale sites on; it stays put, as Tailscale points at it. */
  servicePort?: number;
  /** Every Tailscale site points at the site service (set once they've been moved over). */
  served?: "service";
}

/** The OS keyring, through safeStorage; undefined answers when there's none. */
export interface SecretBox {
  seal(text: string): string | undefined;
  open(sealed: string): string | undefined;
}

/** Klein asking the user, in the chat: the answers by question id, or null when skipped. */
export type AskUser = (question: Omit<SiteQuestion, "id">, signal: AbortSignal) => Promise<Record<string, string[]> | null>;

export interface SitesHostOptions {
  /** userData/sites. */
  root: string;
  /** dist/sites-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  runtime?: string;
  runtimeDir?: string;
  version?: string;
  platform?: NodeJS.Platform;
  /** MCP transport: loopback HTTP (default on all OSes) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
  ask: AskUser;
  /** A read-only chat may list sites, not publish one: updating its own wouldn't ask. */
  looksOnly?: (chatId: string) => boolean;
  secrets: SecretBox;
  /** The list changed (a site published, updated or removed). */
  onChange?: (sites: SiteSummary[]) => void;
  /** Tests: the CLIs. */
  run?: Runner;
  find?: CliFinder;
  /** Tests: the hosts themselves. */
  hosts?: Partial<Record<SiteHost, HostAdapter>>;
  /** Tests: Tailscale ports. */
  tailnetPort?: number;
  funnelPort?: number;
  /** dist/site-server.mjs: what Klein's site service runs. */
  serverScript?: string;
  /** The binary the site service runs it with (Klein's own; the AppImage file for an AppImage). */
  serviceRuntime?: string;
  /** Tests: the site service itself. */
  service?: Pick<SiteService, "ensure" | "remove">;
}

class SiteError extends Error {}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

const HOST_OPTIONS: Array<{ host: SiteHost; label: string; description: string; cli: string }> = [
  {
    host: "cloudflare",
    label: "Cloudflare Pages",
    description: "A *.pages.dev address on your Cloudflare account, through wrangler.",
    cli: "wrangler",
  },
  {
    host: "github",
    label: "GitHub Pages",
    description: "A new public repository on your GitHub account, through gh. Its files are public; protected pages stay encrypted.",
    cli: "gh",
  },
  {
    host: "tailnet",
    label: "Tailscale: my devices",
    description: "Served from this computer to your tailnet only, whenever it's on and connected. Klein needn't be running.",
    cli: "tailscale",
  },
  {
    host: "funnel",
    label: "Tailscale Funnel: anyone",
    description: "Served from this computer to anyone with the link, whenever it's on and connected. Klein needn't be running.",
    cli: "tailscale",
  },
];

const ACCESS_OPTIONS: Array<{ access: SiteAccess; label: string; description: string }> = [
  { access: "public", label: "Anyone with the link", description: "No password." },
  {
    access: "password",
    label: "Password protected",
    description: "Every page is encrypted; visitors type the password in their browser. Images and other files aren't encrypted.",
  },
];

const GENERATE = "Make one up";
const UPDATE = "Update";

/** A name for addresses: the title's words, then a random tail so it can't collide or be guessed. */
export function newSiteId(title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/, "");
  return `${words || "site"}-${randomBytes(3).toString("hex")}`;
}

export class SitesHost {
  readonly #options: SitesHostOptions;
  readonly #platform: NodeJS.Platform;
  readonly #hosts: Record<SiteHost, HostAdapter>;
  readonly #find: CliFinder;
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  #http: Promise<McpHttpServer<Binding>> | undefined;
  readonly #tokens = new Map<string, string>();
  readonly #bindings = new Map<string, Binding>();
  #file: SitesFile | undefined;
  /** One change at a time per site (and to sites.json). */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: SitesHostOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
    this.#find = options.find ?? ((name) => findCli(name));
    const run = options.run ?? runCommand;
    this.#hosts = {
      ...hostAdapters(run, this.#find, {
        target: async (id) => `http://127.0.0.1:${await this.#ensureService()}/${id}`,
        ...(options.tailnetPort !== undefined ? { tailnetPort: options.tailnetPort } : {}),
        ...(options.funnelPort !== undefined ? { funnelPort: options.funnelPort } : {}),
      }),
      ...options.hosts,
    };
  }

  // ---- the MCP server ------------------------------------------------------------------------

  async warm(): Promise<void> {
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  async attach(chatId: string, cwd?: string): Promise<{ config: McpServerConfig; token: string }> {
    const binding: Binding = { chatId, ...(cwd !== undefined ? { cwd } : {}) };
    if (this.#options.transport !== "bridge" || this.#platform === "darwin" || this.#platform === "win32") {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: { name: SITES_SERVER_NAME, url: http.url(token), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: SITES_SERVER_NAME,
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: { ELECTRON_RUN_AS_NODE: "1", [SITES_SOCKET_ENV]: bridge.path, [SITES_TOKEN_ENV]: token },
        // The agent needn't ask: Klein asks the user itself, in the card, before anything goes out.
        autoApprove: true,
        toolTimeoutSec: TOOL_TIMEOUT_SEC,
        startupTimeoutSec: 30,
      },
    };
  }

  agentStarted(token: string, pid: number): void {
    const binding = this.#bindings.get(token);
    if (binding) binding.agentPid = pid;
  }

  bindSession(sessionId: string, token: string): void {
    this.#tokens.set(sessionId, token);
  }

  revoke(token: string): void {
    this.#bindings.delete(token);
    void this.#bridge?.then((bridge) => bridge.revoke(token)).catch(() => undefined);
    void this.#http?.then((http) => http.revoke(token)).catch(() => undefined);
  }

  detach(sessionId: string): void {
    const token = this.#tokens.get(sessionId);
    this.#tokens.delete(sessionId);
    if (token !== undefined) this.revoke(token);
  }

  async close(): Promise<void> {
    const bridge = this.#bridge;
    const http = this.#http;
    this.#bridge = undefined;
    this.#http = undefined;
    await Promise.all([
      bridge?.then((server) => server.close()).catch(() => undefined),
      http?.then((server) => server.close()).catch(() => undefined),
    ]);
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir, process.pid, "sites");
      return BridgeServer.listen<Binding>({
        path,
        ended: SITES_ACCESS_ENDED,
        handle: (binding, tool, args, signal) => this.call(binding.chatId, tool, args, binding.cwd, signal),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(this.#platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: SITES_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: SITES_INSTRUCTIONS,
      tools: SITES_TOOLS,
      ended: SITES_ACCESS_ENDED,
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args, signal) => this.call(binding.chatId, tool, args, binding.cwd, signal),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }

  // ---- tools ---------------------------------------------------------------------------------

  async call(chatId: string, tool: string, args: Record<string, unknown>, cwd?: string, signal: AbortSignal = new AbortController().signal): Promise<ToolResult> {
    try {
      if (tool === SITES_LIST_TOOL) return textResult(await this.#describeAll());
      if (tool !== SITES_PUBLISH_TOOL) return errorResult(`INVALID_ARGUMENT: no tool ${tool}.`);
      if (this.#options.looksOnly?.(chatId) === true) {
        return errorResult("READ_ONLY: this chat is only looking, so it can't publish. Tell the user; they can switch the chat to another permission.");
      }
      return textResult(await this.#publish(chatId, args, cwd, signal));
    } catch (error) {
      if (error instanceof SiteError || error instanceof SiteSetupError) return errorResult(error.message);
      return errorResult(`Publishing failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async #describeAll(): Promise<string> {
    const sites = await this.list();
    if (sites.length === 0) return "No sites have been published from Klein yet.";
    return sites
      .map((site) =>
        [
          `${site.id}: “${site.title}”`,
          `  ${site.url}`,
          `  ${SITE_HOST_LABELS[site.host]}${site.host === "tailnet" ? " (tailnet only)" : ""}, ${site.access === "password" ? "password protected" : "public"}, last published ${new Date(site.publishedAt).toISOString()}`,
        ].join("\n"),
      )
      .join("\n");
  }

  async #publish(chatId: string, args: Record<string, unknown>, cwd: string | undefined, signal: AbortSignal): Promise<string> {
    const title = typeof args["title"] === "string" ? args["title"].replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!title) throw new SiteError("INVALID_ARGUMENT: title is required.");
    const html = typeof args["html"] === "string" ? args["html"] : undefined;
    const path = typeof args["path"] === "string" && args["path"].trim() ? args["path"].trim() : undefined;
    if ((html === undefined) === (path === undefined)) throw new SiteError("INVALID_ARGUMENT: give either html or path, not both.");
    const siteArg = typeof args["site"] === "string" && args["site"].trim() ? args["site"].trim() : undefined;
    let existing: StoredSite | undefined;
    if (siteArg !== undefined) {
      existing = (await this.#load()).sites.find((site) => site.id === siteArg);
      if (existing === undefined) {
        throw new SiteError(`INVALID_ARGUMENT: there is no site ${siteArg} (it may have been unpublished). Call list_sites for the ones there are, or leave out site to publish a new one.`);
      }
    }
    // Checked before the user is asked: a bad path shouldn't cost them an answer.
    const source = await this.#resolveSource(path, html, cwd);

    let host: SiteHost;
    let access: SiteAccess;
    let password: string | undefined;
    let generated = false;
    if (existing !== undefined) {
      host = existing.host;
      access = existing.access;
      // list_sites shows every chat every site: only the chat that published it (or last
      // updated it) replaces it without asking. Any other chat's agent asks the user first.
      if (chatId !== existing.publishedBy && chatId !== existing.chatId) await this.#confirmUpdate(chatId, existing, source.summary, signal);
    } else {
      const picked = await this.#askWhere(chatId, title, source.summary, signal);
      host = picked.host;
      access = picked.access;
    }
    let key: SiteKey | undefined;
    if (access === "password") {
      key = existing !== undefined ? this.#keptKey(existing) : undefined;
      if (key === undefined) {
        const chosen = await this.#askPassword(chatId, title, existing !== undefined, signal);
        generated = chosen.generated;
        password = chosen.password;
        // A site that keeps its salt keeps its address-bar sessions: same password, same key.
        const salt = existing?.salt !== undefined ? Buffer.from(existing.salt, "base64") : newSalt();
        key = await deriveSiteKey(password, salt, existing?.iterations ?? SITE_KDF_ITERATIONS);
      }
    }
    await this.#hosts[host].check();
    return this.#serial(async () => {
      const id = existing?.id ?? newSiteId(title);
      const result = await this.#deploy({ id, title, host, access, chatId, source, existing, key, password: generated ? password : undefined });
      const lines = [
        `${existing !== undefined ? "Updated" : "Published"} “${title}” at ${result.site.url} [${SITE_HOST_LABELS[host]}, ${access === "password" ? "password-protected; do not repeat or guess it" : "public"}]. To update: call publish_site with site: "${id}".`,
        ...(result.note !== undefined ? [result.note] : []),
        siteResultLine({ id, title, host, access, url: result.site.url, updated: existing !== undefined }),
      ];
      return lines.join("\n");
    });
  }

  async #confirmUpdate(chatId: string, site: StoredSite, summary: string, signal: AbortSignal): Promise<void> {
    const answers = await this.#options.ask(
      {
        chatId,
        title: `Update “${site.title}” at ${site.url}?`,
        detail: summary,
        questions: [
          {
            id: "update",
            question: "Another chat published this site. Updating replaces everything it shows with the files above, at the same address.",
            options: [{ label: UPDATE, description: `Keeps its host (${SITE_HOST_LABELS[site.host]}) and ${site.access === "password" ? "its password" : "public access"}.` }],
          },
        ],
      },
      signal,
    );
    if (answers === null || answers["update"]?.[0] !== UPDATE) {
      throw new SiteError("The user chose not to update that site, so it's unchanged. Don't try another way to change it unless they ask.");
    }
  }

  async #askWhere(chatId: string, title: string, summary: string, signal: AbortSignal): Promise<{ host: SiteHost; access: SiteAccess }> {
    const missing = new Map<string, boolean>();
    await Promise.all([...new Set(HOST_OPTIONS.map((option) => option.cli))].map(async (cli) => missing.set(cli, (await this.#find(cli)) === undefined)));
    const answers = await this.#options.ask(
      {
        chatId,
        title: `Publish “${title}”?`,
        detail: summary,
        questions: [
          {
            id: "host",
            header: "Where",
            question: "Where should it go?",
            options: HOST_OPTIONS.map((option) => ({
              label: option.label,
              description: missing.get(option.cli) ? `${option.description} ${option.cli} isn't installed on this computer.` : option.description,
            })),
          },
          {
            id: "access",
            header: "Access",
            question: "Who can open it?",
            options: ACCESS_OPTIONS.map(({ label, description }) => ({ label, description })),
          },
        ],
      },
      signal,
    );
    if (answers === null) throw new SiteError("The user chose not to publish it. Don't try another way to publish it unless they ask.");
    const host = HOST_OPTIONS.find((option) => option.label === answers["host"]?.[0])?.host;
    const access = ACCESS_OPTIONS.find((option) => option.label === answers["access"]?.[0])?.access;
    if (host === undefined || access === undefined) throw new SiteError("The user didn't pick where it goes, so it wasn't published.");
    return { host, access };
  }

  async #askPassword(chatId: string, title: string, again: boolean, signal: AbortSignal): Promise<{ password: string; generated: boolean }> {
    const answers = await this.#options.ask(
      {
        chatId,
        title: `Password for “${title}”`,
        questions: [
          {
            id: "password",
            header: "Password",
            question: again
              ? "Klein doesn't have this site's key any more. Type its password to update it, or make up a new one."
              : "Type a password, or let Klein make one up. Klein keeps one it makes up, for you to copy.",
            options: [{ label: GENERATE, description: "16 letters and digits, kept in your keyring." }],
            allowOther: true,
            secret: true,
          },
        ],
      },
      signal,
    );
    if (answers === null) throw new SiteError("The user chose not to publish it. Don't try another way to publish it unless they ask.");
    const answer = answers["password"]?.[0];
    if (answer === undefined || answer === "") throw new SiteError("The user didn't give a password, so it wasn't published.");
    if (answer === GENERATE) return { password: generatePassword(), generated: true };
    if (answer.length < 4) throw new SiteError("The password the user typed is too short (under 4 characters), so it wasn't published. Ask them to publish again with a longer one.");
    return { password: answer, generated: false };
  }

  #keptKey(site: StoredSite): SiteKey | undefined {
    if (site.sealedKey === undefined || site.salt === undefined) return undefined;
    const raw = this.#options.secrets.open(site.sealedKey);
    if (raw === undefined) return undefined;
    return { key: Buffer.from(raw, "base64"), salt: Buffer.from(site.salt, "base64"), iterations: site.iterations ?? SITE_KDF_ITERATIONS };
  }

  /**
   * What the agent named, checked (a file or folder that has a page to open,
   * within the limits) and summed up for the user's card: where it is, how
   * many files and how big, and the first few of them.
   */
  async #resolveSource(path: string | undefined, html: string | undefined, cwd: string | undefined): Promise<Source> {
    if (html !== undefined) {
      if (!html.trim()) throw new SiteError("INVALID_ARGUMENT: the html is empty.");
      if (Buffer.byteLength(html) > SITE_MAX_BYTES) throw new SiteError("INVALID_ARGUMENT: the html is too large.");
      return { kind: "html", html, summary: `A single page the agent wrote (${formatBytes(Buffer.byteLength(html))}), published as index.html.` };
    }
    const absolute = isAbsolute(path!) ? path! : cwd !== undefined ? resolve(cwd, path!) : undefined;
    if (absolute === undefined) throw new SiteError("INVALID_ARGUMENT: path must be absolute.");
    const info = await stat(absolute).catch(() => undefined);
    if (info === undefined) throw new SiteError(`INVALID_ARGUMENT: ${absolute} doesn't exist.`);
    if (info.isFile()) {
      if (![".html", ".htm"].includes(extname(absolute).toLowerCase())) throw new SiteError("INVALID_ARGUMENT: a file to publish must be an .html page; give its folder to publish other files with it.");
      if (info.size > SITE_MAX_BYTES) throw new SiteError("INVALID_ARGUMENT: the page is too large.");
      return { kind: "file", path: absolute, summary: `${sourceLabel(absolute, cwd)} · 1 page · ${formatBytes(info.size)}` };
    }
    if (!info.isDirectory()) throw new SiteError(`INVALID_ARGUMENT: ${absolute} is neither a file nor a folder.`);
    if (!(await stat(join(absolute, "index.html")).then((entry) => entry.isFile(), () => false))) {
      throw new SiteError(`INVALID_ARGUMENT: ${absolute} has no index.html, so the site would have no first page.`);
    }
    // The walk's limits, before the user is asked; and what the user is shown.
    const files: Array<{ rel: string; size: number }> = [];
    await walk(absolute, async (file, rel) => void files.push({ rel, size: (await stat(file)).size }));
    return { kind: "folder", path: absolute, summary: folderSummary(sourceLabel(absolute, cwd), files) };
  }

  async #deploy(input: {
    id: string;
    title: string;
    host: SiteHost;
    access: SiteAccess;
    chatId?: string;
    source: Source | { kind: "kept" };
    existing: StoredSite | undefined;
    key: SiteKey | undefined;
    password: string | undefined;
  }): Promise<{ site: StoredSite; note?: string }> {
    const { id, title, host, access, existing, key } = input;
    const dir = join(this.#options.root, id);
    const nextSource = join(dir, "source.next");
    const nextOut = join(dir, "out.next");
    await rm(nextSource, { recursive: true, force: true });
    await rm(nextOut, { recursive: true, force: true });
    await mkdir(nextSource, { recursive: true });
    try {
      // The copy it's published from: later edits to the agent's files don't change the site.
      if (input.source.kind === "html") await writeFile(join(nextSource, "index.html"), input.source.html);
      else if (input.source.kind === "file") await copyFile(input.source.path, join(nextSource, "index.html"));
      else if (input.source.kind === "folder") await walk(input.source.path, (file, rel) => copyInto(file, join(nextSource, rel)));
      else await copyTree(join(dir, "source"), nextSource);
      const files = await build(nextSource, nextOut, id, access === "password" ? key : undefined);
      const remote = existing !== undefined ? { remote: existing.remote } : {};
      let deployed: Awaited<ReturnType<HostAdapter["deploy"]>>;
      if (host === "tailnet" || host === "funnel") {
        // Tailscale serves <id>/out itself, so the new files go in place first; if it won't
        // take them, the old ones come back.
        const out = join(dir, "out");
        const old = `${out}.old`;
        await rm(old, { recursive: true, force: true });
        const hadOld = await rename(out, old).then(() => true, () => false);
        await rename(nextOut, out);
        try {
          deployed = await this.#hosts[host].deploy({ id, title, dir: out, ...remote });
        } catch (error) {
          await rm(out, { recursive: true, force: true });
          if (hadOld) await rename(old, out);
          throw error;
        }
        await rm(old, { recursive: true, force: true });
      } else {
        deployed = await this.#hosts[host].deploy({ id, title, dir: nextOut, ...remote });
        await swap(nextOut, join(dir, "out"));
      }
      // Live now: what Klein keeps follows.
      await swap(nextSource, join(dir, "source"));
      const now = Date.now();
      const sealedKey = key !== undefined ? this.#options.secrets.seal(key.key.toString("base64")) : undefined;
      const sealedPassword =
        input.password !== undefined
          ? this.#options.secrets.seal(input.password)
          : key !== undefined && existing?.salt === key.salt.toString("base64")
            ? existing.sealedPassword
            : undefined;
      const publishedBy = existing !== undefined ? (existing.publishedBy ?? existing.chatId) : input.chatId;
      const site: StoredSite = {
        id,
        title,
        host,
        access,
        url: deployed.url,
        createdAt: existing?.createdAt ?? now,
        publishedAt: now,
        ...(input.chatId !== undefined ? { chatId: input.chatId } : existing?.chatId !== undefined ? { chatId: existing.chatId } : {}),
        // The chat that first published it: it (and whichever chat last updated it) may update it without asking.
        ...(publishedBy !== undefined ? { publishedBy } : {}),
        files,
        remote: deployed.remote,
        ...(key !== undefined
          ? {
              salt: key.salt.toString("base64"),
              iterations: key.iterations,
              ...(sealedKey !== undefined ? { sealedKey, keyKept: true } : {}),
              ...(sealedPassword !== undefined ? { sealedPassword, passwordKept: true } : {}),
            }
          : {}),
      };
      await this.#save((file) => ({ ...file, sites: [site, ...file.sites.filter((entry) => entry.id !== id)] }));
      return { site, ...(deployed.note !== undefined ? { note: deployed.note } : {}) };
    } catch (error) {
      await rm(nextSource, { recursive: true, force: true });
      await rm(nextOut, { recursive: true, force: true });
      // A new site that never went up leaves nothing behind.
      if (existing === undefined) await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  // ---- what Settings does ---------------------------------------------------------------------

  async list(): Promise<SiteSummary[]> {
    return (await this.#load()).sites.map(summary);
  }

  async unpublish(id: string): Promise<string | undefined> {
    return this.#serial(async () => {
      const site = (await this.#load()).sites.find((entry) => entry.id === id);
      if (site === undefined) return undefined;
      const note = await this.#hosts[site.host].remove(site.remote, id);
      await this.#save((file) => ({ ...file, sites: file.sites.filter((entry) => entry.id !== id) }));
      await rm(join(this.#options.root, id), { recursive: true, force: true });
      // The last Tailscale site gone: nothing for the site service to serve.
      if ((site.host === "tailnet" || site.host === "funnel") && !(await this.#load()).sites.some((entry) => entry.host === "tailnet" || entry.host === "funnel")) {
        this.#serviceUp = undefined;
        await this.#service()?.remove().catch(() => undefined);
      }
      return note;
    });
  }

  /** A new password for a protected site (a made-up one without `password`): every page encrypted again, and republished. */
  async changePassword(id: string, password?: string): Promise<{ password?: string }> {
    const site = (await this.#load()).sites.find((entry) => entry.id === id);
    if (site === undefined) throw new Error("That site isn't published any more.");
    if (password !== undefined && password.length < 4) throw new Error("Use at least 4 characters.");
    const chosen = password ?? generatePassword();
    // A new salt: the old password's key opens nothing any more, sessions included.
    const key = await deriveSiteKey(chosen, newSalt());
    await this.#hosts[site.host].check();
    await this.#serial(() =>
      this.#deploy({
        id,
        title: site.title,
        host: site.host,
        access: "password",
        source: { kind: "kept" },
        existing: site,
        key,
        password: password === undefined ? chosen : undefined,
      }),
    );
    return password === undefined ? { password: chosen } : {};
  }

  async password(id: string): Promise<string | undefined> {
    const site = (await this.#load()).sites.find((entry) => entry.id === id);
    return site?.sealedPassword !== undefined ? this.#options.secrets.open(site.sealedPassword) : undefined;
  }

  /**
   * At Klein's start, when there are Tailscale sites: the site service brought up to date
   * (Klein's newer server script, its binary's path), and sites an older Klein served from
   * its own window pointed at the service, once.
   */
  async start(): Promise<void> {
    const file = await this.#load();
    const local = file.sites.filter((site) => site.host === "tailnet" || site.host === "funnel");
    if (local.length === 0) return;
    const port = await this.#ensureService().catch(() => undefined);
    if (port === undefined || file.served === "service") return;
    const run = this.#options.run ?? runCommand;
    let all = true;
    for (const site of local) {
      if (!(await repointTailscale(run, this.#find, site.host as "tailnet" | "funnel", site.id, site.remote, `http://127.0.0.1:${port}/${site.id}`))) all = false;
    }
    if (all) await this.#save(({ localPort: _old, ...rest }) => ({ ...rest, served: "service" }));
  }

  #serviceUp: Promise<number> | undefined;

  #service(): Pick<SiteService, "ensure" | "remove"> | undefined {
    if (this.#options.service !== undefined) return this.#options.service;
    if (this.#options.serverScript === undefined) return undefined;
    return new SiteService({
      root: this.#options.root,
      script: this.#options.serverScript,
      runtime: this.#options.serviceRuntime ?? process.env["APPIMAGE"] ?? process.execPath,
      platform: this.#platform,
      run: this.#options.run ?? runCommand,
    });
  }

  /** Klein's site service, installed and answering: its port. Once per run of Klein, unless it fails. */
  #ensureService(): Promise<number> {
    this.#serviceUp ??= (async () => {
      const service = this.#service();
      if (service === undefined) throw new SiteSetupError("Klein's site service isn't available in this build.");
      const port = await this.#servicePort();
      try {
        await service.ensure(port);
      } catch (error) {
        throw new SiteSetupError(error instanceof Error ? error.message : String(error));
      }
      return port;
    })();
    this.#serviceUp.catch(() => (this.#serviceUp = undefined));
    return this.#serviceUp;
  }

  /** The site service's port: kept in sites.json, picked once from the free ones. */
  async #servicePort(): Promise<number> {
    const saved = (await this.#load()).servicePort;
    if (saved !== undefined) return saved;
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    await this.#save((file) => ({ ...file, servicePort: port }));
    return port;
  }

  // ---- sites.json -----------------------------------------------------------------------------

  async #load(): Promise<SitesFile> {
    if (this.#file !== undefined) return this.#file;
    try {
      const parsed = JSON.parse(await readFile(join(this.#options.root, "sites.json"), "utf8")) as Partial<SitesFile>;
      this.#file = {
        version: 1,
        sites: Array.isArray(parsed.sites) ? parsed.sites.filter((site) => typeof site?.id === "string" && isSiteId(site.id)) : [],
        ...(typeof parsed.localPort === "number" ? { localPort: parsed.localPort } : {}),
        ...(typeof parsed.servicePort === "number" ? { servicePort: parsed.servicePort } : {}),
        ...(parsed.served === "service" ? { served: "service" as const } : {}),
      };
    } catch {
      this.#file = { version: 1, sites: [] };
    }
    return this.#file;
  }

  async #save(change: (file: SitesFile) => SitesFile): Promise<void> {
    const next = change(await this.#load());
    this.#file = next;
    await mkdir(this.#options.root, { recursive: true });
    const path = join(this.#options.root, "sites.json");
    await writeFile(`${path}.tmp`, JSON.stringify(next, null, 2));
    await rename(`${path}.tmp`, path);
    this.#options.onChange?.(next.sites.map(summary));
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

function summary(site: StoredSite): SiteSummary {
  return {
    id: site.id,
    title: site.title,
    host: site.host,
    access: site.access,
    url: site.url,
    publishedAt: site.publishedAt,
    createdAt: site.createdAt,
    ...(site.chatId !== undefined ? { chatId: site.chatId } : {}),
    ...(site.passwordKept === true ? { passwordKept: true } : {}),
    ...(site.keyKept === true ? { keyKept: true } : {}),
    ...(site.files !== undefined ? { files: site.files } : {}),
  };
}

// ---- what the user is shown -------------------------------------------------------------------

/** What publish_site was given, checked, with its summary for the user's card. */
type Source = ({ kind: "html"; html: string } | { kind: "file" | "folder"; path: string }) & { summary: string };

/** Files listed by name on the card; the rest are counted. */
const LISTED_FILES = 8;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A path as the user knows it: inside the chat's folder, relative to it; otherwise from ~. */
export function sourceLabel(path: string, cwd: string | undefined): string {
  if (cwd !== undefined) {
    const inside = relative(cwd, path);
    if (inside === "") return "the chat's folder";
    if (!inside.startsWith("..") && !isAbsolute(inside)) return inside;
  }
  const home = homedir();
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

export function folderSummary(label: string, files: ReadonlyArray<{ rel: string; size: number }>): string {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const listed = files.slice(0, LISTED_FILES).map((file) => file.rel.split(sep).join("/"));
  const more = files.length - listed.length;
  return [
    `${label} · ${files.length} ${files.length === 1 ? "file" : "files"} · ${formatBytes(bytes)}`,
    ...listed.map((name) => `  ${name}`),
    ...(more > 0 ? [`  +${more} more`] : []),
  ].join("\n");
}

// ---- files ------------------------------------------------------------------------------------

/** Every file of a site's folder (symlinks inside it followed, others and dotfiles skipped), within the limits. */
async function walk(root: string, visit: (file: string, rel: string) => Promise<void>): Promise<void> {
  const base = await realpath(root);
  let count = 0;
  let bytes = 0;
  const into = async (dir: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(entry.name) || (entry.name.startsWith(".") && entry.name !== ".well-known")) continue;
      const full = join(dir, entry.name);
      let real = full;
      if (entry.isSymbolicLink()) {
        real = await realpath(full).catch(() => "");
        if (!real || (real !== base && !real.startsWith(base + sep))) continue;
      }
      const info = await stat(real).catch(() => undefined);
      if (info === undefined) continue;
      if (info.isDirectory()) {
        if (!entry.isSymbolicLink()) await into(full);
        continue;
      }
      if (!info.isFile()) continue;
      count += 1;
      bytes += info.size;
      if (count > SITE_MAX_FILES) throw new SiteError(`INVALID_ARGUMENT: the folder has over ${SITE_MAX_FILES} files; publish only the built site.`);
      if (bytes > SITE_MAX_BYTES) throw new SiteError(`INVALID_ARGUMENT: the folder is over ${SITE_MAX_BYTES / 1024 / 1024} MB; publish only the built site.`);
      await visit(real, relative(root, full));
    }
  };
  await into(root);
}

async function copyInto(from: string, to: string): Promise<void> {
  await mkdir(join(to, ".."), { recursive: true });
  await copyFile(from, to);
}

async function copyTree(from: string, to: string): Promise<void> {
  if (!(await lstat(from).then((info) => info.isDirectory(), () => false))) throw new Error("Klein no longer has this site's files, so it can't publish it again. Ask the agent to publish it again.");
  await walk(from, (file, rel) => copyInto(file, join(to, rel)));
}

/** The published files: the source as it is, every HTML page sealed when there's a key. Answers the file count. */
async function build(source: string, out: string, id: string, key: SiteKey | undefined): Promise<number> {
  let files = 0;
  await mkdir(out, { recursive: true });
  await walk(source, async (file, rel) => {
    files += 1;
    const target = join(out, rel);
    if (key !== undefined && [".html", ".htm"].includes(extname(file).toLowerCase())) {
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, unlockPage(sealPage(id, key, await readFile(file, "utf8"))));
    } else {
      await copyInto(file, target);
    }
  });
  return files;
}

async function swap(next: string, current: string): Promise<void> {
  const old = `${current}.old`;
  await rm(old, { recursive: true, force: true });
  await rename(current, old).catch(() => undefined);
  await rename(next, current);
  await rm(old, { recursive: true, force: true });
}

