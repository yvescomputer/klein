// Klein Visualizations in the main process: the host around the
// klein-visualize MCP server (visualize-mcp/), the snapshots it keeps, and
// the klein-viz: scheme the chat's frames load from. Every chat the user
// starts locally with Claude Code or Codex gets the server; a call to
// show_visualization copies the fragment it names into Klein's own folder
// (so a later edit to the agent's file doesn't change what the chat showed)
// and answers with the snapshot's id, which the chat finds in the call's
// result and draws under the reply (renderer/visualizations.tsx).
//
// The transport is the thread tools': on Linux the agent runs
// visualize-mcp.mjs with Klein's binary as Node, calling back over a private
// unix socket with the chat's token; on macOS and Windows Klein serves the
// tool itself over HTTP on 127.0.0.1.

import { MAX_HTML_BYTES } from "./documents.js";
import { showMedia } from "./media.js";
import { remotePagePath } from "./remote-media.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { BridgeServer, bridgeSocketPath, McpHttpServer, textResult } from "@klein-kit/computer";
import { mcpHttpPeer } from "./mcp-peer.js";
import type { ToolResult } from "@klein-kit/computer";
import type { McpServerConfig } from "@klein-kit/core";
import { protocol } from "electron";
import {
  fromBase64Url,
  hasVizResult,
  isHtmlPath,
  isVizId,
  VIZ_MAX_BYTES,
  VIZ_SCHEME,
  VIZ_TOOL_NAME,
  vizArguments,
  vizResultLine,
  vizToolOf,
} from "../shared/visualizations.js";
import { VIZ_ACCESS_ENDED, vizInstructions, VIZ_SERVER_NAME, VIZ_SOCKET_ENV, VIZ_TOKEN_ENV, VIZ_TOOLS } from "../visualize-mcp/tools.js";
import { VIZ_FRAME_CSP, VIZ_MISSING_PAGE, vizDocument } from "./viz-frame.js";

const TOOL_TIMEOUT_SEC = 60;
/** Calls kept per chat for takeShown: a turn's worth, not a history. */
const MAX_SHOWN = 20;
/** What a visualization may keep with setState: about what Codex's allow. */
const MAX_STATE_BYTES = 16 * 1024;

interface Binding {
  chatId: string;
  cwd?: string;
  /** The agent CLI's process, once spawned: on macOS the only one, with what it runs, that may use the token. */
  agentPid?: number;
}

/** What Klein keeps beside a snapshot. */
export interface VizRecord {
  id: string;
  chatId: string;
  title: string;
  wide: boolean;
  createdAt: number;
  /** The agent's file it came from, when it named one. */
  source?: string;
}

export interface VizHostOptions {
  /** Where snapshots and their saved state live (userData/visualizations). */
  root: string;
  /** dist/visualize-mcp.mjs (outside the asar when packaged). */
  mcpScript: string;
  /** What runs the MCP script, as Node (ELECTRON_RUN_AS_NODE): Klein's own binary (default: process.execPath). */
  runtime?: string;
  /** Where the bridge socket goes (default: $XDG_RUNTIME_DIR); tests use their own. */
  runtimeDir?: string;
  version?: string;
  /** Which transport (default: this OS's). */
  platform?: NodeJS.Platform;
  /** MCP transport: loopback HTTP (default on all OSes) or legacy Unix socket bridge. */
  transport?: "http" | "bridge";
}

class VizError extends Error {}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: `INVALID_ARGUMENT: ${message}` }], isError: true };
}

export class VizHost {
  readonly #options: VizHostOptions;
  readonly #platform: NodeJS.Platform;
  #bridge: Promise<BridgeServer<Binding>> | undefined;
  #http: Promise<McpHttpServer<Binding>> | undefined;
  /** Tokens by session id: revoked when that session ends. */
  readonly #tokens = new Map<string, string>();
  readonly #bindings = new Map<string, Binding>();
  /** Each chat's latest shown calls and their results, for takeShown. */
  readonly #shown = new Map<string, { tool: string; args: Record<string, unknown>; text: string }[]>();

  constructor(options: VizHostOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
  }

  async warm(): Promise<void> {
    if (this.#options.transport !== "bridge") {
      await this.#listenHttp().catch(() => undefined);
    }
  }

  /** The klein-visualize MCP server for a new local session of `chatId`; its token is bound once the session exists. */
  async attach(chatId: string, cwd?: string): Promise<{ config: McpServerConfig; token: string }> {
    const binding: Binding = { chatId, ...(cwd !== undefined ? { cwd } : {}) };
    if (this.#options.transport !== "bridge" || this.#platform === "darwin" || this.#platform === "win32") {
      const http = await this.#listenHttp();
      const token = http.issue(binding);
      this.#bindings.set(token, binding);
      return {
        token,
        config: { name: VIZ_SERVER_NAME, url: http.url(token), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      };
    }
    const bridge = await this.#listen();
    const token = bridge.issue(binding);
    this.#bindings.set(token, binding);
    return {
      token,
      config: {
        name: VIZ_SERVER_NAME,
        // Klein's own binary as plain Node: nothing else needs to be installed.
        command: this.#options.runtime ?? process.execPath,
        args: [this.#options.mcpScript],
        env: { ELECTRON_RUN_AS_NODE: "1", [VIZ_SOCKET_ENV]: bridge.path, [VIZ_TOKEN_ENV]: token },
        // Showing something in the chat changes nothing: the agent needn't ask.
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

  /** A token that never got a session (it failed to start). */
  revoke(token: string): void {
    this.#bindings.delete(token);
    void this.#bridge?.then((bridge) => bridge.revoke(token)).catch(() => undefined);
    void this.#http?.then((http) => http.revoke(token)).catch(() => undefined);
  }

  /** The session ended or was closed: its token goes. */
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
    await Promise.all([bridge?.then((server) => server.close()).catch(() => undefined), http?.then((server) => server.close()).catch(() => undefined)]);
  }

  /** One tool call from `chatId`'s agent, remembered for takeShown. */
  async call(chatId: string, tool: string, args: Record<string, unknown>, cwd?: string): Promise<ToolResult> {
    const result = await this.#call(chatId, tool, args, cwd);
    const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
    if (!result.isError && hasVizResult(text)) {
      const shown = this.#shown.get(chatId) ?? [];
      shown.push({ tool, args, text });
      this.#shown.set(chatId, shown.slice(-MAX_SHOWN));
    }
    return result;
  }

  /**
   * What a call of `chatId`'s agent was answered, for an agent that doesn't
   * pass its tools' results on (Antigravity sends none for MCP calls): the
   * earliest call of `tool` not yet taken whose arguments `input` holds.
   */
  takeShown(chatId: string, tool: string, input: unknown): string | undefined {
    const shown = this.#shown.get(chatId);
    const index = shown?.findIndex((entry) => entry.tool === tool && holdsArguments(input, entry.args)) ?? -1;
    if (shown === undefined || index < 0) return undefined;
    const [entry] = shown.splice(index, 1);
    if (shown.length === 0) this.#shown.delete(chatId);
    return entry?.text;
  }

  /**
   * A saved timeline's visualization calls that never got their result (an
   * Antigravity chat from before takeShown), each given the snapshot `chatId`
   * kept for it: same tool, title and fragment, oldest first, each once.
   * Whether any item changed.
   */
  async recover(chatId: string, items: unknown[]): Promise<boolean> {
    const missing = vizCallsWithoutResult(items);
    if (missing.length === 0) return false;
    const saved = await this.#saved(chatId);
    let changed = false;
    for (const item of missing) {
      const tool = vizToolOf(String(item["name"]))!;
      const args = vizArguments(item["input"]);
      const index = saved.findIndex((entry) => entry.tool === tool && entry.matches(args));
      if (index < 0) continue;
      const [entry] = saved.splice(index, 1);
      item["output"] = `${typeof item["output"] === "string" ? item["output"] : ""}${entry!.text}`;
      changed = true;
    }
    return changed;
  }

  /** The snapshots `chatId`'s agent made, oldest first, as the results their calls got. */
  async #saved(chatId: string): Promise<{ tool: string; text: string; matches: (args: Record<string, unknown>) => boolean }[]> {
    const root = this.#options.root;
    const names = await readdir(root).catch(() => [] as string[]);
    const found: { tool: string; text: string; createdAt: number; matches: (args: Record<string, unknown>) => boolean }[] = [];
    for (const name of names) {
      const media = name.endsWith(".media.json");
      if (!media && !name.endsWith(".json")) continue;
      const record = await readFile(join(root, name), "utf8").then((text) => JSON.parse(text) as Record<string, unknown>).catch(() => undefined);
      if (record?.["chatId"] !== chatId || typeof record["id"] !== "string" || !isVizId(record["id"])) continue;
      const id = record["id"];
      const title = typeof record["title"] === "string" ? record["title"] : "";
      const createdAt = typeof record["createdAt"] === "number" ? record["createdAt"] : 0;
      // As show_visualization and show_media took the title: trimmed and capped, show_media's "Media" when none.
      const sameTitle = (args: Record<string, unknown>) =>
        (typeof args["title"] === "string" ? args["title"].trim().slice(0, 120) : media ? "Media" : undefined) === title;
      if (media) {
        const caption = typeof record["caption"] === "string" ? record["caption"] : "";
        const source = typeof record["remote"] === "string" ? record["remote"] : `klein-media://files/${id}`;
        found.push({
          tool: "show_media",
          createdAt,
          text: `Shown to the user under your reply.\nklein-media: ${JSON.stringify({ id, title, caption, kind: record["kind"], source })}`,
          matches: (args) => sameTitle(args) && (typeof args["caption"] === "string" ? args["caption"].slice(0, 2000) : "") === caption,
        });
      } else {
        const html = await readFile(join(root, `${id}.html`), "utf8").catch(() => undefined);
        if (html === undefined) continue;
        found.push({
          tool: VIZ_TOOL_NAME,
          createdAt,
          text: `Shown to the user under your reply: “${title}”.\n${vizResultLine(id)}`,
          matches: (args) =>
            sameTitle(args)
            && (args["wide"] === true) === (record["wide"] === true)
            && (typeof args["html"] === "string" ? args["html"] === html : args["path"] === record["source"]),
        });
      }
    }
    return found.sort((a, b) => a.createdAt - b.createdAt);
  }

  async #call(chatId: string, tool: string, args: Record<string, unknown>, cwd?: string): Promise<ToolResult> {
    if (tool === "show_media") {
      try {
        return textResult(await showMedia(this.#options.root, chatId, cwd, args));
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Could not show media.");
      }
    }
    if (tool !== VIZ_TOOL_NAME) return errorResult(`no tool ${tool}.`);
    try {
      const record = await this.#show(chatId, args);
      return textResult(`Shown to the user under your reply: “${record.title}”.\n${vizResultLine(record.id)}`);
    } catch (error) {
      if (error instanceof VizError) return errorResult(error.message);
      throw error;
    }
  }

  async #show(chatId: string, args: Record<string, unknown>): Promise<VizRecord> {
    const title = typeof args["title"] === "string" ? args["title"].trim().slice(0, 120) : "";
    if (!title) throw new VizError("title is required.");
    const html = typeof args["html"] === "string" ? args["html"] : undefined;
    const path = typeof args["path"] === "string" && args["path"].trim() ? args["path"].trim() : undefined;
    if ((html === undefined) === (path === undefined)) throw new VizError("give either html or path, not both.");
    if (args["wide"] !== undefined && typeof args["wide"] !== "boolean") throw new VizError("wide must be true or false.");
    let content: string;
    if (path !== undefined) {
      if (!isAbsolute(path)) throw new VizError("path must be absolute.");
      if (![".html", ".htm"].includes(extname(path).toLowerCase())) throw new VizError("path must be an .html file.");
      const info = await stat(path).catch(() => undefined);
      if (!info?.isFile()) throw new VizError(`${path} doesn't exist.`);
      if (info.size > VIZ_MAX_BYTES) throw new VizError(tooLarge(info.size));
      content = await readFile(path, "utf8");
    } else {
      content = html!;
      if (Buffer.byteLength(content) > VIZ_MAX_BYTES) throw new VizError(tooLarge(Buffer.byteLength(content)));
    }
    if (!content.trim()) throw new VizError("the visualization is empty.");
    const record: VizRecord = {
      id: randomUUID(),
      chatId,
      title,
      wide: args["wide"] === true,
      createdAt: Date.now(),
      ...(path !== undefined ? { source: path } : {}),
    };
    await mkdir(this.#options.root, { recursive: true });
    await writeFile(join(this.#options.root, `${record.id}.html`), content);
    await writeFile(join(this.#options.root, `${record.id}.json`), JSON.stringify(record));
    return record;
  }

  #listen(): Promise<BridgeServer<Binding>> {
    this.#bridge ??= (async () => {
      const path = await bridgeSocketPath(this.#options.runtimeDir, process.pid, "visualize");
      return BridgeServer.listen<Binding>({
        path,
        ended: VIZ_ACCESS_ENDED,
        handle: (binding, tool, args) => this.call(binding.chatId, tool, args, binding.cwd),
      });
    })();
    this.#bridge.catch(() => (this.#bridge = undefined));
    return this.#bridge;
  }

  #listenHttp(): Promise<McpHttpServer<Binding>> {
    const peer = mcpHttpPeer<Binding>(this.#platform, (binding) => binding.agentPid);
    this.#http ??= McpHttpServer.listen<Binding>({
      name: VIZ_SERVER_NAME,
      version: this.#options.version ?? "0.0.0",
      instructions: vizInstructions(join(dirname(this.#options.mcpScript), "skills", "klein-report", "SKILL.md")),
      tools: VIZ_TOOLS,
      ended: VIZ_ACCESS_ENDED,
      ...(peer !== undefined ? { peer } : {}),
      handle: (binding, tool, args) => this.call(binding.chatId, tool, args, binding.cwd),
    });
    this.#http.catch(() => (this.#http = undefined));
    return this.#http;
  }
}

/** Whether a call's input holds every argument the tool got (Antigravity's adds its own, such as toolSummary). */
function holdsArguments(input: unknown, args: Record<string, unknown>): boolean {
  const given = vizArguments(input);
  return Object.entries(args).every(([key, value]) => JSON.stringify(given[key]) === JSON.stringify(value));
}

/** A timeline's successful show_visualization and show_media calls with no result in their output, subagents' included. */
function vizCallsWithoutResult(items: unknown[]): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (Array.isArray(record["items"])) found.push(...vizCallsWithoutResult(record["items"]));
    if (record["kind"] !== "tool" || record["status"] !== "success" || typeof record["name"] !== "string") continue;
    if (vizToolOf(record["name"]) === undefined) continue;
    if (typeof record["output"] === "string" && hasVizResult(record["output"])) continue;
    found.push(record);
  }
  return found;
}

function tooLarge(bytes: number): string {
  return `it is ${(bytes / 1024 / 1024).toFixed(1)} MB; keep it under ${VIZ_MAX_BYTES / 1024 / 1024} MB by aggregating, binning or downsampling its data.`;
}

// ---- saved state ------------------------------------------------------------------------------

/** A frame's saved state, by its URL. */
function statePath(root: string, key: string): string {
  return join(root, "state", `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
}

export async function vizState(root: string, key: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(statePath(root, key), "utf8")) as unknown;
  } catch {
    return null;
  }
}

export async function setVizState(root: string, key: string, state: unknown): Promise<void> {
  const text = JSON.stringify(state ?? null);
  if (Buffer.byteLength(text) > MAX_STATE_BYTES) return;
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(statePath(root, key), text);
}

// ---- the klein-viz: scheme --------------------------------------------------------------------

/** For registerSchemesAsPrivileged, before app `ready`: secure loads, with CORS for the sandbox’s font requests. */
export const VIZ_SCHEME_PRIVILEGES = { scheme: VIZ_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } } as const;

export interface VizProtocolOptions {
  /** Klein's snapshots. */
  root: string;
  /** Klein's own fonts (dist/fonts), for the frames to set text as the chat does. */
  fonts: string;
}

/** What a klein-viz: URL serves, or null when it names nothing that may be. */
export async function resolveVizUrl(options: VizProtocolOptions, url: string): Promise<{ kind: "page" | "remote-page" | "font" | "document"; path: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${VIZ_SCHEME}:` || parsed.search || parsed.username || parsed.password) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (parsed.hostname === "v" && segments.length === 1 && isVizId(segments[0]!)) {
    const path = join(options.root, `${segments[0]}.html`);
    const remote = remotePagePath(options.root, segments[0]!);
    const exists = (file: string) => stat(file).then(() => true, () => false);
    return !(await exists(path)) && (await exists(remote)) ? { kind: "remote-page", path: remote } : { kind: "page", path };
  }
  if ((parsed.hostname === "codex" || parsed.hostname === "document") && segments.length === 1) {
    // Both local documents and Codex references must resolve to HTML, even through symlinks.
    const path = fromBase64Url(segments[0]!);
    if (path === null || /^[\\/]{2}/.test(path) || !isAbsolute(path) || !isHtmlPath(path)) return null;
    const real = await realpath(path).catch(() => null);
    if (real === null || !isHtmlPath(real)) return null;
    return { kind: parsed.hostname === "document" ? "document" : "page", path: real };
  }
  if (parsed.hostname === "assets" && segments.length === 2 && segments[0] === "fonts" && /^[a-z0-9-]+\.woff2$/.test(segments[1]!)) {
    return { kind: "font", path: resolve(options.fonts, segments[1]!) };
  }
  return null;
}

/** Serve the frames. Call once, after app `ready`. */
export function handleVizProtocol(options: VizProtocolOptions): void {
  protocol.handle(VIZ_SCHEME, async (request) => {
    const target = await resolveVizUrl(options, request.url);
    // A page rather than an error, so the chat hears of it rather than showing a blank frame.
    if (target === null) return missing();
    try {
      if (target.kind === "font") {
        return new Response(await readFile(target.path), {
          headers: {
            "content-type": "font/woff2",
            // The frames have no origin of their own: a font is a CORS load.
            "access-control-allow-origin": "*",
            "cache-control": "max-age=86400",
          },
        });
      }
      const info = await stat(target.path);
      const limit = target.kind === "document" || target.kind === "remote-page" ? MAX_HTML_BYTES : VIZ_MAX_BYTES * 2;
      if (!info.isFile() || info.size === 0 || info.size > limit) return missing();
      const html = await readFile(target.path, "utf8");
      // Another computer's page comes as the whole document, made for its own frame.
      return new Response(target.kind === "remote-page" ? html : vizDocument(html), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": VIZ_FRAME_CSP,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        },
      });
    } catch {
      return target.kind === "font" ? new Response(null, { status: 404 }) : missing();
    }
  });
}

/** A frame whose visualization is gone: it says so, and the chat puts a note in its place. */
function missing(): Response {
  return new Response(VIZ_MISSING_PAGE, {
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": VIZ_FRAME_CSP, "cache-control": "no-store" },
  });
}
