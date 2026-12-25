// The klein-checklist MCP tools: lets any MCP-capable agent (Claude, Codex,
// Antigravity, OpenCode, Pi) read, create, and update the chat's live
// interactive checklist in Klein. Shared by the stdio server (server.ts) and
// Klein's main process (main/checklists.ts). No Node imports.

import type { ToolDefinition } from "@klein-kit/computer/mcp-server";
import {
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_MAX_TITLE,
  CHECKLIST_SERVER_NAME,
  CHECKLIST_SOCKET_ENV,
  CHECKLIST_TOKEN_ENV,
  type ChecklistToolName,
} from "../shared/checklists.js";

export { CHECKLIST_SERVER_NAME, CHECKLIST_SOCKET_ENV, CHECKLIST_TOKEN_ENV };

export const CHECKLIST_NOT_RUNNING =
  "Klein is not running, so the checklist cannot be updated. Tell the user; it comes back once Klein runs and the chat is started again.";

export const CHECKLIST_ACCESS_ENDED =
  "this chat's access to Klein's checklist has ended (the chat was closed or Klein restarted). Ask the user to start the chat again.";

export const CHECKLIST_TOOLS: readonly ToolDefinition<ChecklistToolName>[] = [
  {
    name: "checklist_get",
    title: "Read checklist",
    description: "Get chat checklist.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "checklist_set",
    title: "Set checklist",
    description: "Replace checklist (`items`: `{text,id?,status?:pending|in_progress|completed|blocked|skipped,group?,note?,files?}`).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: CHECKLIST_MAX_TITLE },
        items: { type: "array", maxItems: CHECKLIST_MAX_ITEMS, items: { type: "object", additionalProperties: true } },
      },
      required: ["items"],
    },
    annotations: { idempotentHint: true, openWorldHint: false },
  },
  {
    name: "checklist_update",
    title: "Update checklist",
    description: "Patch (`updates`: `{id|match,status?,text?,group?,note?,files?}`), `add` (`{...step,afterId?}`), or `remove` (ids/matches).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: CHECKLIST_MAX_TITLE },
        updates: { type: "array", items: { type: "object", additionalProperties: true } },
        add: { type: "array", items: { type: "object", additionalProperties: true } },
        remove: { type: "array", items: { type: "string" } },
      },
    },
    annotations: { openWorldHint: false },
  },
  {
    name: "checklist_clear",
    title: "Clear checklist",
    description: "Clear chat checklist.",
    inputSchema: { type: "object", properties: {} },
    annotations: { destructiveHint: true, openWorldHint: false },
  },
];

export const CHECKLIST_INSTRUCTIONS =
  "For 3+ step tasks, track progress via checklist_set/checklist_update; skip trivial asks. Follow `<klein-checklist-update>` or checklist_get when edited.";
