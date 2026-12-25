import { randomUUID } from "node:crypto";
import type { PermissionMode } from "@klein-kit/core";
import type { RunOptions, StepDefinition, WorkflowDefinition, WorkflowEvent, WorkflowResult } from "@klein-kit/orchestrate";
import type { WorkflowPlan, WorkflowStarted } from "../shared/ipc.js";
import { LOCAL_CONNECTION_ID as LOCAL } from "../shared/ipc.js";
import { pickedMachine } from "../shared/machines.js";
import { mayRoam, rankMachines } from "./machine-routing.js";
import type { Machines, ExecutionSource } from "./machines.js";

export interface WorkflowMachine extends NonNullable<WorkflowStarted["execution"]> {
  /** Stable across app restarts. An interrupted observer must attach, never repeat the run. */
  hostedId?: string;
  identity?: string;
}
interface Options { projectId: string; plan: WorkflowPlan; mode: PermissionMode; worktree: boolean }

/** Keep a single working copy for all steps. Automatic merges only target a private coordinator copy. */
export async function prepareWorkflow(fleet: Machines, options: Options) {
  const { projectId, plan, mode } = options;
  const source = fleet.source(projectId);
  const distributed = plan.steps.some((step) => step.execution !== undefined);
  const target = pickedMachine(plan.machine) ?? source.connectionId;
  if (!distributed && target === LOCAL && source.connectionId === LOCAL) return undefined;
  const placement = await fleet.place({
    projectId, machine: target, origin: source.connectionId, background: true, compute: true, mode,
  });
  try {
    const id = placement.id;
    const conn = fleet.options.registry.require(id);
    const isolate = distributed || options.worktree || id !== source.connectionId;
    const copy = isolate ? await fleet.isolate(source, id, "Workflow") : undefined;
    const cwd = copy?.workspace.cwd ?? source.cwd;
    const identity = conn.info.fingerprint || conn.info.url;
    const hosted = !distributed && id !== LOCAL && (mode === "full-auto" ||
      plan.retries === 0 && plan.steps.every((step) => step.role === "verify"));
    const execution: WorkflowMachine = {
      connectionId: id, ...(identity && { identity }), ...(copy && { workspaceId: copy.id }),
      ...(hosted && { hosted: true, hostedId: randomUUID() }),
    };
    return { cwd, execution };
  } finally { placement.release(); }
}

export function checkWorkflowMachine(fleet: Machines, execution: WorkflowMachine, projectId: string) {
  const id = execution.connectionId;
  const conn = fleet.options.registry.require(id).info;
  if (execution.identity && (conn.fingerprint || conn.url) !== execution.identity) throw new Error("The workflow computer was replaced.");
  if (id !== LOCAL && id !== fleet.options.store.project(projectId)?.connectionId && !fleet.settings.projects[projectId]?.shareWith.includes(id)) {
    throw new Error("Allow the workflow computer in Project sharing.");
  }
  if (execution.workspaceId) fleet.getLink(execution.workspaceId);
}

export function workflowExecutor(
  fleet: Machines, source: ExecutionSource, plan: WorkflowPlan, definition: WorkflowDefinition, mode: PermissionMode,
  signal: AbortSignal, note: (text: string) => void,
): NonNullable<RunOptions["executor"]> {
  const steps = new Map(definition.steps.map((step, index) => [step.id, plan.steps[index]?.execution]));
  const params = (step: StepDefinition) => {
    const { machine: named, ...needs } = steps.get(step.id) ?? {};
    // "Any Mac" names no computer, only what it has to be.
    const machine = pickedMachine(named) ?? (mayRoam(needs) ? undefined : source.connectionId);
    return {
      ...needs, ...(machine ? { machine } : { anywhere: true }), origin: source.connectionId, projectId: source.projectId,
      compute: true, background: true, mode: step.role === "plan" || step.role === "review" ? "read-only" as const : mode,
    };
  };
  async function place(step: StepDefinition, provider?: Parameters<NonNullable<RunOptions["executor"]>["start"]>[1]) {
    const choice = await fleet.place({ ...params(step), ...(provider && { provider }) }, signal);
    try {
      signal.throwIfAborted();
      const host = fleet.options.registry.require(choice.id);
      if (provider) await fleet.validateAgent(choice.id, provider, params(step).mode);
      const link = choice.id === source.connectionId ? undefined : await fleet.isolate(source, choice.id, "Workflow · " + step.id, signal);
      const cwd = link ? link.workspace.cwd : source.cwd;
      note(step.id + " · " + host.info.label + (link ? " · " + link.workspace.branch : ""));
      return { ...choice, cwd, link, host };
    } catch (e) { choice.release(); throw e; }
  }
  return {
    async providers(step) {
      const snapshot = await fleet.refresh();
      const providers = new Set(snapshot.machines.flatMap((m) => m.providers?.filter((p) => p.authenticated !== false).map((p) => p.provider) ?? []));
      return [...providers].filter((provider) =>
        rankMachines(snapshot.machines, snapshot.settings, { ...params(step), provider }).some((entry) => !entry.blocked));
    },
    async start(step, provider, options) {
      const { host, cwd, link, release } = await place(step, provider);
      try {
        // Local MCP settings and paths must never be copied into a remote task.
        const { mcpServers, additionalDirectories: _extra, ...sessionOptions } = options;
        const session = await host.createAgent({
          ...sessionOptions, cwd, provider, ...(host.info.kind === "local" && mcpServers && { mcpServers }),
        });
        return {
          session, async finish(success) {
            try {
              if (!link || !success || step.role !== "implement") return;
              signal.throwIfAborted();
              const review = await fleet.review(link.id);
              signal.throwIfAborted();
              if (!review.files.length) return;
              const { conflicts } = await fleet.apply({ id: link.id, from: review.from, to: review.to });
              if (conflicts.length) throw new Error("Resolve the workflow copy in Machines. Conflicting files: " + conflicts.join(", "));
              note(step.id + " returned " + review.files.length + " file changes to the workflow copy.");
            } finally { release(); }
          },
        };
      } catch (error) { release(); throw error; }
    },
    async verify(step, command, timeoutMs) {
      const { id, cwd, release } = await place(step);
      try {
        signal.throwIfAborted();
        const job = await fleet.dispatch(id, { id: randomUUID(), cwd, command, timeoutMs });
        const result = await fleet.wait(id, job, signal);
        return { passed: result.status === "completed", output: result.output.slice(-64000) || result.status };
      } finally { release(); }
    },
  };
}

/** An unattended run lives on one host. Closing the controller is a detach, an explicit stop is a cancel. */
export async function hostedWorkflow(
  fleet: Machines, execution: WorkflowMachine, cwd: string, mode: PermissionMode, definition: WorkflowDefinition,
  onEvent: (event: WorkflowEvent) => void, signal: AbortSignal, attach: boolean, interrupted: () => boolean,
): Promise<WorkflowResult> {
  const client = await fleet.client(execution.connectionId);
  signal.throwIfAborted();
  if (!execution.hostedId) throw new Error("No hosted workflow id.");
  const mirror = attach ? client.attachWorkflow(execution.hostedId) :
    client.runWorkflow({ ...definition, session: { cwd, permissionMode: mode } }, { workflowId: execution.hostedId, background: true });
  const unsubscribe = mirror.on((event) => { if (event.type !== "workflow.settled") onEvent(event); });
  let stop: () => void;
  const canceled = new Promise<never>((_, reject) => {
    stop = () => {
      const request = interrupted() ? mirror.detach() : mirror.cancel();
      void request.catch(() => {});
      reject(new Error(interrupted() ? "Detached from workflow" : "Stopped workflow"));
    };
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([mirror, canceled]);
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", stop!);
  }
}
