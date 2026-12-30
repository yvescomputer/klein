import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { pickedMachine, type ExecutionHint } from "../shared/machines.js";
import { THREAD_AGENTS } from "../threads-mcp/tools.js";
import type { Machines } from "./machines.js";
import { machineChoices } from "./machine-routing.js";

type Args = Record<string, unknown>;
function optional(args: Args, key: string) {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "string" || v.length > 64000 || !v.trim()) throw new Error("Invalid " + key);
  return v;
}
function number(args: Args, key: string, min: number, max: number) {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error("Invalid " + key);
  return v;
}
function list(args: Args, key: string) {
  const v = args[key];
  if (v == null) return undefined;
  if (!Array.isArray(v) || v.length > 16 || v.some((item) => typeof item !== "string" || !item || item.length > 512)) throw new Error("Invalid " + key);
  return v as string[];
}
export function executionHint(args: Args): ExecutionHint {
  const machine = pickedMachine(optional(args, "machine"));
  const platform = optional(args, "platform");
  const tools = list(args, "tools");
  const gpuMB = number(args, "gpu_mb", 1, 1024 * 1024);
  return { ...(machine && { machine }), ...(platform && { platform }), ...(tools && { tools }), ...(gpuMB && { gpuMB }) };
}

export async function machineTool(
  fleet: Machines,
  models: (connectionId: string, provider: ProviderId, projectId: string) => Promise<string[]>,
  caller: { chatId: string; mode: PermissionMode }, tool: string, args: Args, signal: AbortSignal,
) {
  const chat = fleet.options.store.chat(caller.chatId);
  if (!chat) throw new Error("Chat no longer available.");
  const { projectId } = chat;
  if (tool === "list_machines") {
    const view = await fleet.refresh();
    const target = pickedMachine(optional(args, "machine"));
    const id = target && fleet.resolveName(target);
    const provider = optional(args, "provider") as ProviderId | undefined;
    if (provider && !THREAD_AGENTS.includes(provider)) throw new Error("Unknown agent.");
    const details = id ? await fleet.inspect(id, args.limits === true) : undefined;
    const catalog = id && details && provider ? await models(id, provider, projectId) : undefined;
    const common = { origin: chat.connectionId, compute: true, background: true, anywhere: true, reserved: fleet.reserved };
    const choices = machineChoices(view.machines, { ...common, provider: provider ?? chat.provider, mode: caller.mode });
    const commands = caller.mode === "read-only" ? [] : machineChoices(view.machines, { ...common, remoteOnly: true });
    return {
      current: chat.connectionId,
      machines: view.machines.map(({ connection, health, providers, latencyMs, error }) => ({
        id: connection.id, name: connection.label, status: connection.status, ...health, providers,
        ...(health?.slots === Number.MAX_SAFE_INTEGER && { slots: "unlimited" }),
        latencyMs, error, unavailable_reason: choices.find((c) => c.id === connection.id)?.blocked,
      })),
      eligible: choices.filter((c) => !c.blocked).map((c) => c.id),
      remote_commands: commands.filter((c) => !c.blocked).map((c) => c.id),
      ...(details && { projects: details.projects, limits: details.limits }), ...(catalog && { models: catalog }),
    };
  }
  if (tool === "run_remote") {
    const command = optional(args, "command");
    if (!command) throw new Error("A command is required.");
    const artifacts = list(args, "artifacts");
    const requestId = optional(args, "request_id");
    const timeout = number(args, "timeout_seconds", 1, 86400);
    const { job, result, report } = await fleet.run({
      projectId, chatId: chat.id, ...executionHint(args), command, remoteOnly: true,
      ...(timeout && { timeoutMs: timeout * 1000 }), ...(artifacts && { artifacts }), ...(requestId && { requestId }),
    }, caller, signal);
    const notes = [
      report?.withheld && `These files look like secrets and stayed on this computer until the user allows it in this command's details: ${report.withheld.files.join(", ")}`,
      report?.untrusted && `The repository's setup command didn't run, because the user hasn't allowed it in Project settings: ${report.untrusted}`,
      ...(report?.failed ?? []).map((line) => `Left out: ${line}`),
    ].filter(Boolean);
    return { job_id: job.id, machine: job.connectionId, workspace_id: job.workspaceId, status: result.status, ...(notes.length && { notes }) };
  }
  const id = optional(args, "job_id");
  const job = id && fleet.state.data.jobs.find((j) => j.id === id && j.chatId === chat.id);
  if (tool === "remote_changes") {
    const thread = optional(args, "thread_id");
    const child = thread && fleet.options.store.chat(thread);
    const link = child && (child.startedBy === chat.id || child.spawnedFrom === chat.id) ? child.execution?.id : job && job.workspaceId;
    if (!link) throw new Error("Choose a remote job or thread started by this chat.");
    const result = await fleet.review(link);
    return { ...result, patch: result.patch.slice(0, 60000), truncated: result.truncated || result.patch.length > 60000 };
  }
  if (!job) throw new Error("Choose a job started by this chat.");
  const waitMs = (number(args, "wait_seconds", 0, 15) ?? 0) * 1000;
  const result = await fleet.job({ id: job.id, connectionId: job.connectionId, waitMs, cancel: tool === "stop_remote" });
  return { ...result, output: result.output.slice(-60000), truncated: result.truncated || result.output.length > 60000 };
}
