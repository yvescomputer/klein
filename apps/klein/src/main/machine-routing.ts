import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, PERMISSION_MODES } from "../shared/ipc.js";
import type { ExecutionHint, MachineSettings, MachineView, WakeSettings } from "../shared/machines.js";

export interface Estimate { meanMs: number; samples: number; lastAt: number }
export type History = Record<string, Record<string, Estimate>>;

export function timingKey(projectId: string, workload: string) {
  return createHash("sha256").update(projectId + "\0" + workload.trim()).digest("hex");
}

export function observe(history: History, key: string, machine: string, durationMs: number) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return;
  const byHost = history[key] ??= {};
  const old = byHost[machine];
  const weight = old ? 1 / Math.min(6, old.samples + 1) : 1;
  const mean = old ? old.meanMs * (1 - weight) + durationMs * weight : durationMs;
  byHost[machine] = { meanMs: Math.round(mean), samples: (old?.samples ?? 0) + 1, lastAt: Date.now() };
  if (Object.keys(history).length > 300) {
    const oldest = Object.keys(history).sort((a, b) => Math.max(...Object.values(history[a]!).map((x) => x.lastAt)) -
      Math.max(...Object.values(history[b]!).map((x) => x.lastAt)))[0];
    if (oldest) delete history[oldest];
  }
}

export interface RoutingRequest extends ExecutionHint {
  remoteOnly?: boolean;
  /** Consider every computer, to list what is available. */
  anywhere?: boolean;
  origin: string;
  projectId: string;
  provider?: ProviderId;
  mode?: PermissionMode;
  background: boolean;
  /** Commands, transfers and remote worktrees need opt-in on the destination. */
  compute: boolean;
  timing?: Record<string, Estimate>;
  reserved?: Map<string, number>;
  now?: number;
}
export interface RankedMachine {
  id: string;
  score: number;
  estimateMs?: number;
  blocked?: string;
}

/**
 * Whether other computers may take this without being named. Otherwise it
 * stays on the computer it started on, however busy that is.
 */
export const mayRoam = (request: Pick<RoutingRequest, "anywhere" | "remoteOnly" | "platform" | "tools" | "specialty" | "gpuMB">) =>
  !!(request.anywhere || request.remoteOnly || request.platform || request.tools?.length || request.specialty) || request.gpuMB !== undefined;

/** The computer it started on comes first when it fits. Load only orders the others. */
export function rankMachines(
  views: MachineView[], settings: MachineSettings, request: RoutingRequest,
): RankedMachine[] {
  const project = settings.projects[request.projectId];
  const target = request.machine || (mayRoam(request) ? undefined : request.origin);
  const origin = views.find((v) => v.connection.id === request.origin)?.health;
  const ranks = views.map((view): RankedMachine => {
    const { connection, health, providers } = view;
    const { id, label } = connection;
    const same = id === request.origin;
    const local = id === LOCAL_CONNECTION_ID;
    const reject = (reason: string) => ({ id, score: -Infinity, blocked: label + " · " + reason });
    if (target && id !== target) return reject("Not selected");
    if (request.remoteOnly && local) return reject("Remote execution requested");
    if (!same && !local && !project?.shareWith.includes(id)) return reject("Enable project sharing first");
    if (connection.status !== "connected") return reject("Offline");
    if (!same && request.origin !== LOCAL_CONNECTION_ID && !origin?.compute) return reject("Source cannot export a snapshot");
    if ((!same || request.compute) && !local && !health?.compute) return reject("Background compute disabled");
    if (request.mode && connection.permissionModes && !connection.permissionModes.some((allowed) =>
      PERMISSION_MODES.indexOf(allowed) <= PERMISSION_MODES.indexOf(request.mode!))) return reject("No compatible permission mode");
    if (request.provider && providers && !providers.some((p) => p.provider === request.provider && p.authenticated !== false)) {
      return reject("Agent unavailable");
    }
    if (request.provider && !same && !providers) return reject("Agent discovery pending");
    if (request.provider && !target && view.limits?.some((plan) => plan.provider === request.provider &&
        plan.windows.some((w) => w.usedPercent >= 100 && (!w.resetsAt || w.resetsAt > (request.now ?? Date.now()))))) return reject("Plan limit reached");
    if (request.platform && health?.platform !== request.platform) return reject("Different OS");
    if (request.tools?.some((t) => !health?.tools.some((tool) => tool.toLowerCase() === t.toLowerCase()))) return reject("Required tools missing");
    if (request.gpuMB !== undefined && !health?.gpus?.some((gpu) => (gpu.freeMB ?? 0) >= request.gpuMB!)) return reject("Insufficient free GPU memory");
    const background = request.background || !same;
    if (background) {
      if (!health || !view.sampledAt || (request.now ?? Date.now()) - view.sampledAt > 45_000) return reject("No recent measurements");
      if (health.blocked || health.slots <= (request.reserved?.get(id) ?? 0)) return reject(health.blocked || "Task limit reached");
    }
    let score = same ? 1000 : 0;
    const sample = request.timing?.[id];
    if (sample && Object.keys(request.timing ?? {}).length > 1) {
      const best = Math.min(...Object.values(request.timing!).map((x) => x.meanMs));
      score -= Math.min(100, Math.log2(sample.meanMs / Math.max(1, best)) * 28);
    }
    if (health) {
      score -= health.pressure === "overloaded" ? 130 : health.pressure === "busy" ? 30 : 0;
      score -= (health.cpuPercent ?? 25) / 5 + Math.max(0, 1 - health.memoryAvailable / health.memoryTotal) * 10;
      score -= (health.agents + health.commands + (request.reserved?.get(id) ?? 0)) * 5;
      score += Math.min(10, health.cpus / 2);
      if (health.onBattery) score -= 8;
      if (health.lowPower) score -= 20;
      if (health.idleSeconds !== undefined && health.idleSeconds < 60 && background) score -= 10;
      if (request.specialty && health.specialties.some((s) => s.toLowerCase() === request.specialty!.toLowerCase())) score += 2000;
    }
    if (!local) {
      score -= Math.min(30, (view.latencyMs ?? 20) / 10);
      if ((view.throughputMBs ?? 10) < 1) score -= 20;
    }
    return { id, score, ...(sample && { estimateMs: sample.meanMs }) };
  });
  return ranks.sort((a, b) => b.score - a.score);
}

/** Confirm sustained pressure and suppress flapping/repeated alerts while busy. */
export class PressureWatch {
  #high = 0;
  #normal = 0;
  #reported = false;
  #lastAt = -Infinity;
  observe(overloaded: boolean, now: number): boolean {
    this.#high = overloaded ? this.#high + 1 : 0;
    this.#normal = overloaded ? 0 : this.#normal + 1;
    if (this.#normal >= 3) this.#reported = false;
    if (!this.#reported && this.#high >= 3 && now - this.#lastAt > 120_000) {
      this.#reported = true;
      this.#lastAt = now;
      return true;
    }
    return false;
  }
}

export function wakePacket(mac: string) {
  const digits = mac.replace(/[:-]/g, "");
  if (!/^[a-f0-9]{12}$/i.test(digits)) throw new Error("Enter the six-byte Ethernet MAC address.");
  return Buffer.concat([Buffer.alloc(6, 255), ...Array.from({ length: 16 }, () => Buffer.from(digits, "hex"))]);
}

/** Only a local LAN magic packet. Never open a remote shell to relay it. */
export async function sendWake({ mac }: WakeSettings) {
  const data = wakePacket(mac);
  const socket = createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, () => {
        try {
          socket.setBroadcast(true);
          socket.send(data, 9, "255.255.255.255", (error) => error ? reject(error) : resolve());
        } catch (error) { reject(error); }
      });
    });
  } finally { socket.close(); }
}
