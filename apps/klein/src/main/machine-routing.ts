import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, PERMISSION_MODES } from "../shared/ipc.js";
import type { ExecutionHint, MachineView } from "../shared/machines.js";

export interface RoutingRequest extends ExecutionHint {
  remoteOnly?: boolean;
  /** Consider every computer, to list what is available. */
  anywhere?: boolean;
  origin: string;
  provider?: ProviderId;
  mode?: PermissionMode;
  background: boolean;
  /** Commands, transfers and remote worktrees need the destination to allow work. */
  compute: boolean;
  reserved?: Map<string, number>;
  now?: number;
}
export interface MachineChoice {
  id: string;
  blocked?: string;
}

/**
 * Whether other computers may take this without being named. Otherwise it
 * stays on the computer it started on, however busy that is.
 */
export const mayRoam = (request: Pick<RoutingRequest, "anywhere" | "remoteOnly" | "platform" | "tools" | "gpuMB">) =>
  !!(request.anywhere || request.remoteOnly || request.platform || request.tools?.length) || request.gpuMB !== undefined;

/** Every computer and why it can't take this. The one it started on comes first, then this one, then the others as listed. */
export function machineChoices(views: readonly MachineView[], request: RoutingRequest): MachineChoice[] {
  const target = request.machine || (mayRoam(request) ? undefined : request.origin);
  const origin = views.find((v) => v.connection.id === request.origin)?.health;
  const rank = (id: string) => id === request.origin ? 0 : id === LOCAL_CONNECTION_ID ? 1 : 2;
  return views.map((view): MachineChoice => {
    const { connection, health, providers } = view;
    const { id, label } = connection;
    const same = id === request.origin;
    const local = id === LOCAL_CONNECTION_ID;
    const reject = (reason: string) => ({ id, blocked: label + " · " + reason });
    if (target && id !== target) return reject("Not selected");
    if (request.remoteOnly && local) return reject("Remote execution requested");
    if (connection.status !== "connected") return reject("Offline");
    if (!same && request.origin !== LOCAL_CONNECTION_ID && !origin?.compute) return reject("The computer it is on now allows chats only");
    if ((!same || request.compute) && !local && !health?.compute) return reject("Allows chats only");
    if (request.mode && connection.permissionModes && !connection.permissionModes.some((allowed) =>
      PERMISSION_MODES.indexOf(allowed) <= PERMISSION_MODES.indexOf(request.mode!))) return reject("No compatible permission mode");
    if (request.provider && providers && !providers.some((p) => p.provider === request.provider && p.authenticated !== false)) {
      return reject("Agent unavailable");
    }
    if (request.provider && !same && !providers) return reject("Agent discovery pending");
    if (request.platform && health?.platform !== request.platform) return reject("Different OS");
    if (request.tools?.some((t) => !health?.tools.some((tool) => tool.toLowerCase() === t.toLowerCase()))) return reject("Required tools missing");
    if (request.gpuMB !== undefined && !health?.gpus?.some((gpu) => (gpu.freeMB ?? 0) >= request.gpuMB!)) return reject("Insufficient free GPU memory");
    if (request.background || !same) {
      if (!health || !view.sampledAt || (request.now ?? Date.now()) - view.sampledAt > 45_000) return reject("No recent measurements");
      // One more task would sooner end the others than finish.
      if (health.memoryAvailable < Math.min(0.5 * 1024 ** 3, health.memoryTotal / 20)) return reject("Almost out of memory");
      // An older Klein or a klein serve there may keep limits of its own.
      if (health.blocked || health.slots <= (request.reserved?.get(id) ?? 0)) return reject(health.blocked || "Task limit reached");
    }
    return { id };
  }).sort((a, b) => rank(a.id) - rank(b.id));
}
