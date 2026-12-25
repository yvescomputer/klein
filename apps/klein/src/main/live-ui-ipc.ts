// Klein Live UI's Electron IPC wiring: mirrors main/sites-ipc.ts. Registers
// ui:* handlers, broadcasts live state changes over `klein:ui`, and opens the
// <userData>/ui folder on demand.

import { lstat, mkdir, realpath } from "node:fs/promises";
import { BrowserWindow, dialog, ipcMain as electronIpc, shell, type MessageBoxOptions } from "electron";
import type { DirTarget } from "../shared/ipc.js";
import {
  UI_MAX_CONFIRM_DETAIL,
  UI_MAX_CONFIRM_MESSAGE,
  type LiveUiConfirmRequest,
  type LiveUiState,
  type UiSurfaceInput,
  type UiSurfaceKind,
} from "../shared/live-ui.js";
import { LiveUiHost, type LiveUiAppearanceHost } from "./live-ui.js";

/**
 * Formats and runs the OS-native confirmation dialog for privileged Live UI actions.
 * Fails closed (returns false without prompting) if `message` or `detail` exceeds displayable
 * bounds so no truncated path, command, URL, or prompt can ever be silently approved.
 */
export async function confirmLiveUiAction(
  request: LiveUiConfirmRequest,
  showBox: (opts: MessageBoxOptions) => Promise<{ response: number }>,
  pauseEpoch?: () => number | null,
): Promise<boolean> {
  const epochBefore = pauseEpoch?.();
  if (epochBefore === null) return false;
  const title = typeof request?.title === "string" && request.title.trim() ? request.title.trim().slice(0, 120) : "Confirm action";
  let message = title;
  if (typeof request?.message === "string") {
    const trimmed = request.message.trim();
    if (trimmed.length > UI_MAX_CONFIRM_MESSAGE) return false;
    if (trimmed.length > 0) message = trimmed;
  }
  let detail: string | undefined;
  if (typeof request?.detail === "string") {
    const trimmed = request.detail.trim();
    if (trimmed.length > UI_MAX_CONFIRM_DETAIL) return false;
    if (trimmed.length > 0) detail = trimmed;
  }
  const confirmLabel =
    typeof request?.confirmLabel === "string" && request.confirmLabel.trim() ? request.confirmLabel.trim().slice(0, 48) : "Allow";
  const opts: MessageBoxOptions = {
    type: "question",
    title,
    message,
    ...(detail !== undefined ? { detail } : {}),
    buttons: ["Cancel", confirmLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const result = await showBox(opts);
  if (pauseEpoch !== undefined && pauseEpoch() !== epochBefore) return false;
  return result.response === 1;
}

export interface StartLiveUiOptions {
  ipc?: Pick<typeof electronIpc, "handle">;
  confirm?: (options: MessageBoxOptions) => Promise<{ response: number }>;
  root: string;
  mcpScript: string;
  version: string;
  appearance: LiveUiAppearanceHost;
  resolveTargetDir?: (target: DirTarget) => Promise<string>;
  send: (channel: string, payload: unknown) => void;
  onStateChange?: (state: LiveUiState) => void;
}

/** Creates the LiveUiHost, registers its IPC handlers, and loads persisted state. */
export async function startLiveUi(options: StartLiveUiOptions): Promise<LiveUiHost> {
  const ipcMain = options.ipc ?? electronIpc;
  const host = new LiveUiHost({
    root: options.root,
    mcpScript: options.mcpScript,
    version: options.version,
    appearance: options.appearance,
    onChange: (state) => {
      options.send("klein:ui", state);
      options.onStateChange?.(state);
    },
  });

  ipcMain.handle("ui:state", () => host.snapshot());
  ipcMain.handle("ui:upsert", async (_event, { surface }: { surface: UiSurfaceInput }) => (await host.upsert(surface)).state);
  ipcMain.handle("ui:bundle", async (_event, { surfaces }: { surfaces: UiSurfaceInput[] }) => (await host.applyBundle(surfaces)).state);
  ipcMain.handle("ui:remove", async (_event, { id }: { id: string }) => (await host.remove(String(id))).state);
  ipcMain.handle("ui:toggle", async (_event, { id, enabled }: { id: string; enabled?: boolean }) =>
    (await host.toggle(String(id), typeof enabled === "boolean" ? enabled : undefined)).state,
  );
  ipcMain.handle("ui:collapse", (_event, { id, collapsed }: { id: string; collapsed: boolean }) =>
    host.setCollapsed(String(id), collapsed === true),
  );
  ipcMain.handle("ui:suspend", (_event, { suspended }: { suspended: boolean }) => host.setSuspended(suspended === true));
  ipcMain.handle("ui:open-modal", (_event, { modalId }: { modalId: string }) => host.openModal(String(modalId)));
  ipcMain.handle("ui:close-modal", () => host.closeModal());
  ipcMain.handle("ui:undo", async () => (await host.undo()).state);
  ipcMain.handle("ui:reset", async (_event, { kind }: { kind?: UiSurfaceKind }) => (await host.reset(kind)).state);
  ipcMain.handle("ui:reorder", (_event, { ids }: { ids: string[] }) => host.reorder(ids));
  ipcMain.handle("ui:surface-state", (_event, { id, instance }: { id: string; instance?: number }) =>
    host.surfaceState(String(id), typeof instance === "number" ? instance : undefined),
  );
  ipcMain.handle("ui:set-surface-state", (_event, { id, state, instance }: { id: string; state: unknown; instance?: number }) =>
    host.setSurfaceState(String(id), state, typeof instance === "number" ? instance : undefined),
  );
  // OS-native confirmation dialog (outside Chromium DOM/CSS so custom styles can never obscure or spoof it).
  ipcMain.handle("ui:confirm-action", async (event, request: LiveUiConfirmRequest): Promise<boolean> => {
    const win = options.confirm ? undefined : BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
    return confirmLiveUiAction(
      request,
      options.confirm ?? ((opts) => (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))),
      () => host.pauseEpoch(),
    );
  });
  ipcMain.handle("ui:resolve-run-dir", async (_event, { target }: { target: DirTarget }) => {
    if (!options.resolveTargetDir) throw new Error("Run directory resolution is unavailable.");
    const rawDir = await options.resolveTargetDir(target);
    const dir = await realpath(rawDir);
    const info = await lstat(dir);
    if (!info.isDirectory()) throw new Error(`${dir} is not a directory.`);
    return { dir, identity: { dev: info.dev, ino: info.ino }, pauseEpoch: host.pauseEpoch() };
  });
  ipcMain.handle("ui:open-folder", async () => {
    await mkdir(host.dir, { recursive: true });
    await shell.openPath(host.dir);
  });

  await host.start().catch(() => console.warn("klein ui: start failed."));
  return host;
}
