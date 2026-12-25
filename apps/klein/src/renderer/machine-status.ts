import { useSyncExternalStore } from "react";
import type { MachineSnapshot, MachineView } from "../shared/machines.js";

/** Views within Settings → Machines. The same names feed Settings search. */
export const MACHINE_PAGES = [
  { value: "Overview", label: "Overview", keywords: "health CPU memory battery GPU load activity capabilities" },
  { value: "Terminal", label: "Terminal", keywords: "interactive terminal shell console command line" },
  { value: "Screen", label: "Screen", keywords: "remote control screen share see type click password unlock let me control this computer from my devices Screen Recording Accessibility" },
  { value: "Files", label: "Files", keywords: "browse machine files download" },
  { value: "Connections", label: "Connections", keywords: "pair code add server Tailscale manual setup" },
  { value: "Jobs", label: "Background jobs", keywords: "run command recent commands history jobs artifacts timeout" },
  { value: "Changes", label: "Changes", keywords: "review isolated changes patch undo" },
  { value: "Compute", label: "Compute", keywords: "background compute resource limits routing schedule wake" },
  { value: "Sharing", label: "Sharing", keywords: "project sharing trusted computers" },
  { value: "Transfer", label: "Transfer", keywords: "move fork offload chat" },
  { value: "Sites", label: "Sites", keywords: "published pages unpublish password Cloudflare GitHub Pages Tailscale" },
] as const;
export type MachineSection = typeof MACHINE_PAGES[number]["value"];
export interface MachineLocation {
  section?: MachineSection;
  id?: string;
  chatId?: string;
  projectId?: string;
  workspace?: string;
  job?: string;
  /** Opens the computer's screen for a step an agent handed over (its card's prompt id). */
  handoff?: { id: string; reason: string };
}
export function showMachines(detail: MachineLocation = {}) {
  window.dispatchEvent(new CustomEvent("klein:machines-open", { detail }));
}

export function focusMachines(key: string) {
  if (key.startsWith("machines:pressure:")) {
    showMachines({ id: key.slice("machines:pressure:".length), section: "Overview" });
  } else if (key.startsWith("machines:job:")) {
    const id = key.slice("machines:job:".length);
    void window.klein.machines.call("snapshot", {}).then(({ jobs }) => {
      const job = jobs.find((j) => j.id === id);
      showMachines({ section: "Jobs", ...(job && {
        id: job.connectionId, projectId: job.projectId, job: id, ...(job.chatId && { chatId: job.chatId }),
      }) });
    }).catch(() => showMachines({ section: "Jobs" }));
  } else if (key === "machines:screen") {
    showMachines({ section: "Screen", id: "local" });
  } else showMachines();
}

const listeners = new Set<() => void>();
let current: MachineSnapshot | undefined;
let detach: (() => void) | undefined;
function subscribe(listener: () => void) {
  const api = window.klein?.machines;
  if (!api) return () => {};
  listeners.add(listener);
  if (!detach) {
    const update = (next: MachineSnapshot) => {
      current = next;
      for (const notify of listeners) notify();
    };
    const stop = api.subscribe(update);
    detach = stop;
    void api.call("snapshot", {}).then((data) => {
      if (!current && stop === detach) update(data);
    }).catch(() => {});
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detach?.();
      current = undefined;
      detach = undefined;
    }
  };
}
const snapshot = () => current;
const quiet = () => () => {};
/** `active` false: whatever is known, without following every sample. */
export function useMachines(active = true) {
  return useSyncExternalStore(active ? subscribe : quiet, snapshot, snapshot);
}

export function machineLabel(machine: MachineView) {
  return machine.connection.kind === "local" ? "This computer" : machine.connection.label;
}

export const machineState = ({ connection, health, error }: MachineView) =>
  connection.status !== "connected" ? connection.status === "connecting" ? "Connecting" : "Offline"
    : error ? "Unavailable" : !health ? "Checking…" : health.blocked ? "Paused" : health.pressure === "overloaded" ? "Under load"
      : health.pressure === "busy" ? "Busy" : "Available";

export function machineBrief(machine: MachineView) {
  const health = machine.health;
  return health ? [
    health.cpuPercent !== undefined ? Math.round(health.cpuPercent) + "% CPU" : undefined,
    Math.round(health.memoryAvailable / 1024 ** 3 * 10) / 10 + " GB free",
    machine.latencyMs !== undefined ? machine.latencyMs + " ms" : undefined,
  ].filter(Boolean).join(" · ") : machineState(machine);
}

export function targetOptions(data: MachineSnapshot, projectId?: string, source?: string) {
  const ids = projectId ? data.settings.projects[projectId]?.shareWith ?? [] : undefined;
  return [
    ...data.machines.filter(({ connection: c }) => !ids || c.kind === "local" || ids.includes(c.id) || c.id === source)
      .map((m) => ({ id: m.connection.id, label: machineLabel(m), sub: machineBrief(m) })),
  ];
}

export function cleanMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");
}
export const splitList = (value: string) => value.split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
export const elapsed = (ms: number) => ms < 60000 ? Math.max(0, Math.round(ms / 1000)) + "s" : Math.floor(ms / 60000) + "m " + Math.round(ms % 60000 / 1000) + "s";
export const bytes = (n: number) => n < 1024 ? n + " B" : n < 1024 ** 2 ? Math.ceil(n / 1024) + " KB" : (n / 1024 ** 2).toFixed(1) + " MB";
