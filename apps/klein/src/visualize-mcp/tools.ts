// The klein-visualize tool: how an agent shows the user a chart, diagram,
// simulation or mockup in Klein. Shared by the stdio server agents run
// (server.ts) and Klein's main process, which serves the same tool over HTTP
// on macOS and Windows and runs every call (main/visualizations.ts). No Node
// imports.

import type { ToolDefinition } from "@klein-kit/computer/mcp-server";
import { VIZ_CDNS, VIZ_SERVER_NAME, VIZ_TOOL_NAME } from "../shared/visualizations.js";

export { VIZ_SERVER_NAME, VIZ_SOCKET_ENV, VIZ_TOKEN_ENV } from "../shared/visualizations.js";

export const VIZ_NOT_RUNNING =
  "Klein is not running, so visualizations can't be shown. Tell the user; they come back once Klein runs and the chat is started again.";

export const VIZ_ACCESS_ENDED =
  "this chat's access to Klein's visualizations has ended (the chat was closed or Klein restarted). Ask the user to start the chat again.";

export type VizToolName = typeof VIZ_TOOL_NAME | "show_media";

const CDN_HOSTS = VIZ_CDNS.map((origin) => origin.replace("https://", "")).join(", ");

export const VIZ_TOOLS: readonly ToolDefinition<VizToolName>[] = [
  {
    name: "show_media",
    title: "Show media",
    description: "Display image/video under reply (`source`: path, file/http(s) URL, or data URL).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string" },
        kind: { type: "string", enum: ["image", "video"] },
        title: { type: "string", maxLength: 120 },
        caption: { type: "string", maxLength: 2000 },
      },
      required: ["source"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: VIZ_TOOL_NAME,
    title: "Show visualization",
    description: `Show HTML fragment (\`html\` or abs \`path\`, no html/body) under reply. Transparent bg; vars (--foreground,--muted-foreground,--background,--card,--border,--accent,--viz-series-1..6,--font-sans,--font-mono); classes (.card,.btn,.btn-primary,.text-small,.text-muted,.tabular-nums); CDNs: ${CDN_HOSTS}; bridge: window.klein.state/setState/askFollowUp; ResizeObserver sizing.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 120 },
        html: { type: "string" },
        path: { type: "string" },
        wide: { type: "boolean" },
      },
      required: ["title"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

/** Not about visualizations, but these are the instructions Klein's own chats always carry. */
export const PDF_PAGE_LINK_INSTRUCTIONS =
  "Cite PDF pages as `[label](path/to/file.pdf#page=N)` or `` `file.pdf#page=N` ``.";

export const VIZ_INSTRUCTIONS = [
  "Use show_media/show_visualization when visual output beats prose/Mermaid; summarize briefly.",
  PDF_PAGE_LINK_INSTRUCTIONS,
].join("\n");

/** The bundled skill lives beside the unpacked server, where local agents can read it. */
export function vizInstructions(reportSkill: string): string {
  return `${VIZ_INSTRUCTIONS}\nLocal .html links open in Document panel; standalone HTML reports: read ${JSON.stringify(reportSkill)}.`;
}
