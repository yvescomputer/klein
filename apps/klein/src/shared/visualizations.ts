// Klein Visualizations: charts, diagrams, simulations and mockups an agent
// shows in the chat. The agent writes an HTML fragment and hands it to the
// klein-visualize MCP server's show_visualization tool; Klein keeps a
// snapshot and draws it under the turn's reply, in a sandboxed frame served
// from its own scheme (main/visualizations.ts). Codex's own `visualize{…}`
// references, in chats from before Klein had these, are drawn the same way.
// No Node or DOM imports: main, the renderer and the MCP server share this.

import type { ShownSite } from "./sites.js";

/** The frames' scheme: `klein-viz://v/<id>`, `klein-viz://codex/<path>`, `klein-viz://assets/fonts/<file>`. */
export const VIZ_SCHEME = "klein-viz";

/** The agent sees the tool as mcp__klein-visualize__show_visualization (Codex: klein-visualize/show_visualization). */
export const VIZ_SERVER_NAME = "klein-visualize";
export const VIZ_TOOL_NAME = "show_visualization";

/** Where the stdio server finds Klein's bridge socket, and the chat's token. */
export const VIZ_SOCKET_ENV = "KLEIN_VIZ_SOCKET";
export const VIZ_TOKEN_ENV = "KLEIN_VIZ_TOKEN";

/** Codex's own visualization plugin, off in Klein's sessions so Klein's is the one used. */
export const CODEX_VISUALIZE_PLUGIN = "plugins.visualize@openai-bundled.enabled";

/** A fragment Klein will keep: past this, it should aggregate or downsample its data. */
export const VIZ_MAX_BYTES = 2 * 1024 * 1024;

/** Where a visualization may load scripts, styles, fonts and data from; nowhere else. */
export const VIZ_CDNS = [
  "https://cdn.jsdelivr.net",
  "https://cdnjs.cloudflare.com",
  "https://unpkg.com",
  "https://esm.sh",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://fonts.bunny.net",
] as const;

/** The line in show_visualization's result that names the snapshot, for the chat to find it by. */
const RESULT_MARK = "klein-visualization:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function vizResultLine(id: string): string {
  return `${RESULT_MARK} ${id}`;
}

export function isVizId(id: string): boolean {
  return UUID.test(id);
}

/** The frame URL of a visualization Klein keeps. */
export function vizSnapshotUrl(id: string): string {
  return `${VIZ_SCHEME}://v/${id}`;
}

/** Local HTML documents use the sandbox without the inline visualization's height or snapshot limits. */
export function htmlDocumentUrl(path: string): string {
  return `${VIZ_SCHEME}://document/${base64Url(path)}`;
}

export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

/** The frame URL of a fragment Codex wrote, wherever it wrote it. */
export function vizCodexUrl(path: string): string {
  return `${VIZ_SCHEME}://codex/${base64Url(path)}`;
}

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): string | null {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

/**
 * Which klein-visualize tool a call is, as Claude Code (mcp__server__tool),
 * Codex (server/tool) or Antigravity (mcp_server_tool, the server's `-` kept
 * or made `_`) names it; undefined for any other tool.
 */
export function vizToolOf(name: string): typeof VIZ_TOOL_NAME | "show_media" | undefined {
  const servers = [VIZ_SERVER_NAME, VIZ_SERVER_NAME.replace(/-/g, "_")];
  return ([VIZ_TOOL_NAME, "show_media"] as const).find((tool) =>
    name === `mcp__${VIZ_SERVER_NAME}__${tool}`
    || name === `${VIZ_SERVER_NAME}/${tool}`
    || servers.some((server) => name === `mcp_${server}_${tool}`));
}

/** Whether a tool call is show_visualization or show_media. */
export function isVizTool(name: string): boolean {
  return vizToolOf(name) !== undefined;
}

/** Whether a tool's output already names what it showed. */
export function hasVizResult(output: string): boolean {
  return output.includes(RESULT_MARK) || /^klein-media: /m.test(output);
}

export interface ShownViz {
  /** A site publish_site put online: drawn as its card. */
  site?: ShownSite;
  media?: { kind: "image" | "video"; source: string; caption: string };
  id: string;
  title: string;
  wide: boolean;
}

/**
 * The visualization a show_visualization call showed, from its input (Claude
 * Code: the arguments; Codex: the call, its arguments inside) and the result
 * Klein gave it; undefined until it has one.
 */
export function shownViz(input: unknown, output: string): ShownViz | undefined {
  const line = /^klein-media: (.+)$/m.exec(output)?.[1];
  if (line) {
    try {
      const media = JSON.parse(line) as Record<string, unknown>;
      if (typeof media["id"] !== "string" || !isVizId(media["id"]) || (media["kind"] !== "image" && media["kind"] !== "video") || typeof media["source"] !== "string") return undefined;
      const url = new URL(media["source"]);
      if (!["https:", "http:"].includes(url.protocol) && media["source"] !== `klein-media://files/${media["id"]}`) return undefined;
      if (url.username || url.password) return undefined;
      return { id: media["id"], title: typeof media["title"] === "string" ? media["title"] : "Media", wide: false, media: { kind: media["kind"], source: media["source"], caption: typeof media["caption"] === "string" ? media["caption"] : "" } };
    } catch { return undefined; }
  }
  const id = new RegExp(`${RESULT_MARK}\\s*([0-9a-f-]{36})`).exec(output)?.[1];
  if (id === undefined || !isVizId(id)) return undefined;
  const args = vizArguments(input);
  const title = typeof args["title"] === "string" && args["title"].trim() ? args["title"].trim() : "Visualization";
  return { id, title, wide: args["wide"] === true };
}

/** A show_visualization call's arguments: Claude Code's input is them, Codex's call holds them. */
export function vizArguments(input: unknown): Record<string, unknown> {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const args = record["arguments"];
  return typeof args === "object" && args !== null ? (args as Record<string, unknown>) : record;
}

/** Codex's reference to a fragment it wrote: `visualize{"path":…}`. */
export const CODEX_VIZ_REFERENCE = /visualize(\{[^\n]*?\})/;

export interface CodexViz {
  path: string;
  title?: string;
  wide: boolean;
}

export function codexViz(json: string): CodexViz | undefined {
  try {
    const value = JSON.parse(json) as Record<string, unknown>;
    if (typeof value["path"] !== "string" || !value["path"]) return undefined;
    return {
      path: value["path"],
      ...(typeof value["title"] === "string" && value["title"].trim() ? { title: value["title"].trim() } : {}),
      wide: value["mode"] === "wide",
    };
  } catch {
    return undefined;
  }
}

/** What a frame says to the chat, and the chat to it; both carry `kleinViz: 1`. */
export type VizFrameMessage =
  | { kleinViz: 1; type: "ready" }
  | { kleinViz: 1; type: "size"; height: number }
  | { kleinViz: 1; type: "state"; state: unknown }
  | { kleinViz: 1; type: "followup"; prompt: string }
  | { kleinViz: 1; type: "open"; href: string }
  | { kleinViz: 1; type: "error"; message: string }
  | { kleinViz: 1; type: "missing" };

export type VizHostMessage =
  | { kleinViz: 1; type: "init"; theme: VizTheme; state: unknown }
  | { kleinViz: 1; type: "theme"; theme: VizTheme };

/** The chat's colours and fonts, resolved, as the frame's CSS custom properties (names without `--`). */
export interface VizTheme {
  dark: boolean;
  vars: Record<string, string>;
}
