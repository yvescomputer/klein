// The klein-ui MCP tools: how an agent modifies Klein's own appearance and
// interface on the fly — adding live CSS/tokens, buttons, modals, banners,
// widgets, and palette commands, or switching themes. Shared by
// the stdio server (server.ts) and Klein's main process (main/live-ui.ts).
// No Node imports.

import type { ToolDefinition } from "@klein-kit/computer/mcp-server";
import {
  UI_SERVER_NAME,
  UI_SOCKET_ENV,
  UI_SURFACE_KINDS,
  UI_TOKEN_ENV,
} from "../shared/live-ui.js";

export { UI_SERVER_NAME, UI_SOCKET_ENV, UI_TOKEN_ENV };

export const UI_NOT_RUNNING =
  "Klein is not running, so its live UI can't be modified. Tell the user; live UI tools return once Klein runs and the chat is started again.";

export const UI_ACCESS_ENDED =
  "this chat's access to Klein's live UI has ended (the chat was closed or Klein restarted). Ask the user to start the chat again.";

export type UiToolName =
  | "inspect_ui"
  | "upsert_surface"
  | "apply_ui_bundle"
  | "remove_surface"
  | "toggle_surface"
  | "open_modal"
  | "close_modal"
  | "set_appearance"
  | "undo_ui"
  | "reset_ui";

// Core surface fields advertised on the wire; inspect_ui returns full per-kind schema & actions,
// and live-ui.ts validates every field strictly.
const SURFACE_CORE_PROPERTIES: Record<string, Record<string, unknown>> = {
  id: { type: "string" },
  kind: { type: "string", enum: [...UI_SURFACE_KINDS] },
  enabled: { type: "boolean" },
  name: { type: "string" },
  slot: { type: "string" },
  label: { type: "string" },
  css: { type: "string" },
  html: { type: "string" },
  action: { type: "object" },
};

export const UI_TOOLS: readonly ToolDefinition<UiToolName>[] = [
  {
    name: "inspect_ui",
    title: "Inspect live UI",
    description: "Return theme/backdrop, custom surfaces, open modal, and UI schema/tokens/slots/actions reference (call first).",
    inputSchema: {
      type: "object",
      properties: {
        includeCode: { type: "boolean" },
        includeReference: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "upsert_surface",
    title: "Upsert UI surface",
    description: "Upsert a live UI surface (extra kind-specific fields from inspect_ui reference accepted).",
    inputSchema: {
      type: "object",
      properties: SURFACE_CORE_PROPERTIES,
      required: ["id", "kind"],
      additionalProperties: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "apply_ui_bundle",
    title: "Apply UI bundle",
    description: "Atomically upsert up to 16 surfaces + optional `openModalId`.",
    inputSchema: {
      type: "object",
      properties: {
        surfaces: {
          type: "array",
          items: { type: "object", additionalProperties: true },
        },
        openModalId: { type: "string" },
      },
      required: ["surfaces"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "remove_surface",
    title: "Remove UI surface",
    description: "Remove surface by `id`.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "toggle_surface",
    title: "Toggle UI surface",
    description: "Enable/disable/flip surface by `id`.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, enabled: { type: "boolean" } },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "open_modal",
    title: "Open modal",
    description: "Open modal by `modalId` or inline `modal`.",
    inputSchema: {
      type: "object",
      properties: {
        modalId: { type: "string" },
        modal: { type: "object", additionalProperties: true },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "close_modal",
    title: "Close modal",
    description: "Close open custom modal.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_appearance",
    title: "Set appearance",
    description: "Set `theme` (system/light/dark), `colorTheme`, `backdrop` ({enabled,image,rendering,style,density,blur,strength,dim}), or `createTheme` ({id,name,light,dark}).",
    inputSchema: {
      type: "object",
      properties: {
        theme: { type: "string", enum: ["system", "light", "dark"] },
        colorTheme: { type: "string" },
        backdrop: { type: "object", additionalProperties: true },
        createTheme: { type: "object", additionalProperties: true },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "undo_ui",
    title: "Undo live UI",
    description: "Undo last Live UI change.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "reset_ui",
    title: "Reset live UI",
    description: "Remove all custom surfaces (or `kind`).",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: [...UI_SURFACE_KINDS] } },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

export const UI_INSTRUCTIONS =
  "Edit Klein's live UI/theme ONLY when asked. Call inspect_ui first for schema/slots/tokens/actions; prefer apply_ui_bundle & Klein CSS vars.";
