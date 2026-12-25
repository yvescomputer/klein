// The klein-sites tools: how an agent puts a page or folder online. Shared by
// the stdio server agents run (server.ts) and Klein's main process, which
// serves the same tools over HTTP on macOS and Windows and runs every call
// (main/sites.ts). No Node imports.

import type { ToolDefinition } from "@klein-kit/computer/mcp-server";
import { SITES_LIST_TOOL, SITES_PUBLISH_TOOL } from "../shared/sites.js";

export { SITES_SERVER_NAME, SITES_SOCKET_ENV, SITES_TOKEN_ENV } from "../shared/sites.js";

export const SITES_NOT_RUNNING =
  "Klein is not running, so sites can't be published. Tell the user; publishing works again once Klein runs and the chat is started again.";

export const SITES_ACCESS_ENDED =
  "this chat's access to Klein's sites has ended (the chat was closed or Klein restarted). Ask the user to start the chat again.";

export type SitesToolName = typeof SITES_PUBLISH_TOOL | typeof SITES_LIST_TOOL;

export const SITES_TOOLS: readonly ToolDefinition<SitesToolName>[] = [
  {
    name: SITES_PUBLISH_TOOL,
    title: "Publish site",
    description: "Publish static .html file/folder (`path`) or full HTML (`html`); Klein prompts host/password. Pass `site` id to update.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 120 },
        path: { type: "string" },
        html: { type: "string" },
        site: { type: "string" },
      },
      required: ["title"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: SITES_LIST_TOOL,
    title: "List sites",
    description: "List published sites.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

export const SITES_INSTRUCTIONS =
  "Publish via publish_site ONLY when asked (pass `site` to update). Share URL; never repeat/invent passwords.";
