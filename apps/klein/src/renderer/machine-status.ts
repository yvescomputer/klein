import { useSyncExternalStore } from "react";
import type { MachineSnapshot, MachineView } from "../shared/machines.js";

/** Settings → Machines, with a computer's screen open when an agent handed a step over there. */
export interface MachineLocation {
  id?: string;
  /** Its card's prompt id, and why. */
  handoff?: { id: string; reason: string };
}
export function showMachines(detail: MachineLocation = {}) {
  window.dispatchEvent(new CustomEvent("klein:machines-open", { detail }));
}

export const REMOTE_JOB_EVENT = "klein:remote-job";
export const SECRETS_EVENT = "klein:answer-secrets";
export const MOVE_CHAT_EVENT = "klein:move-chat";
/** A command a chat ran on another computer: its output, and the changes it made there. */
export function showRemoteJob(id: string) {
  window.dispatchEvent(new CustomEvent(REMOTE_JOB_EVENT, { detail: id }));
}
/** Whether a project's files that look like secrets may go to a worktree's computer. */
export interface SecretsAnswer { workspaceId: string; computer: string; send: boolean }
export function answerSecrets(detail: SecretsAnswer) {
  window.dispatchEvent(new CustomEvent(SECRETS_EVENT, { detail }));
}
export function showMoveChat(chatId: string) {
  window.dispatchEvent(new CustomEvent(MOVE_CHAT_EVENT, { detail: chatId }));
}

/** From a notification. */
export function focusMachines(key: string) {
  if (key.startsWith("machines:job:")) showRemoteJob(key.slice("machines:job:".length));
  else showMachines();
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

/** Whether chats can get worktrees there, as last heard. */
export function allowsWork(connectionId: string): boolean {
  return current?.machines.find((machine) => machine.connection.id === connectionId)?.health?.compute === true;
}

export function machineLabel(machine: MachineView) {
  return machine.connection.kind === "local" ? "This computer" : machine.connection.label;
}

/** Whether a computer is there and has room, in a word or two. */
export function machineState({ connection, health, error }: MachineView): string {
  if (connection.status !== "connected") return connection.status === "connecting" ? "Connecting…" : "Offline";
  if (error) return "Unavailable";
  if (!health) return "Checking…";
  if (health.blocked) return health.blocked;
  return health.pressure === "overloaded" ? "Under load" : health.pressure === "busy" ? "Busy" : "Ready";
}

/** How a computer is doing, in one plain line. */
export function machineLine(machine: MachineView): string {
  const { connection, health, error } = machine;
  const state = machineState(machine);
  if (connection.status !== "connected") return connection.status === "connecting" ? state : connection.error ?? state;
  if (error) return error;
  if (!health) return state;
  const why = !health.blocked && health.pressure !== "available" ? health.reasons[0] : undefined;
  return [
    why ? `${state} (${why})` : state,
    health.agents > 0 && (health.agents === 1 ? "1 agent working" : `${health.agents} agents working`),
    connection.kind === "remote" && !health.compute && "allows chats only",
  ].filter(Boolean).join(", ");
}

export function cleanMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");
}
export const elapsed = (ms: number) => ms < 60000 ? Math.max(0, Math.round(ms / 1000)) + "s" : Math.floor(ms / 60000) + "m " + Math.round(ms % 60000 / 1000) + "s";
export const bytes = (n: number) => n < 1024 ? n + " B" : n < 1024 ** 2 ? Math.ceil(n / 1024) + " KB" : (n / 1024 ** 2).toFixed(1) + " MB";
