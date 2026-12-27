import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AgentEvent, McpServerConfig, PermissionMode, PermissionRequest, PermissionResponse, TaskState } from "@klein-kit/core";
import type { AutoPermissionDecision, AutoPermissionEvaluationInput } from "./auto-permission/index.js";
import { PROVIDER_IDS } from "@klein-kit/core";
import type { ProviderId } from "@klein-kit/core";
import {
  runWorkflow,
  workflow,
  type AgentSpec,
  type StepResult,
  type WorkflowDefinition,
  type WorkflowEvent,
} from "@klein-kit/orchestrate";
import type {
  FileDiff,
  SavedWorkflowRun,
  WorkflowPlan,
  WorkflowResumed,
  WorkflowRole,
  WorkflowRunStatus,
  WorkflowRunSummary,
  WorkflowStarted,
  WorkflowStepStatus,
  WorkflowUpdate,
  WorktreeInfo,
} from "../shared/ipc.js";
import { addWorktree, Checkpoints, git, removeWorktree, reopenWorktree, status } from "./git.js";
import { markWorktreeOwner } from "./orphans.js";
import { writeAtomicAsync } from "./store.js";
import type { Machines } from "./machines.js";
import { checkWorkflowMachine, hostedWorkflow, prepareWorkflow, workflowExecutor, type WorkflowMachine } from "./machine-workflows.js";
import { trimForDisk } from "./timelines.js";

interface Run {
  cwd: string;
  projectId: string;
  projectPath: string;
  worktree?: WorktreeInfo;
  controller: AbortController;
  /**
   * Approvals a step is blocked on, answered from the UI, keyed by step and
   * request id: request ids restart with each agent process, so they repeat
   * across steps and retries.
   */
  approvals: Map<string, (response: PermissionResponse) => void>;
  /** Kept after it ends so its folder stays reviewable. */
  finished: boolean;
  /** Settles once the run has wound down and reported how it ended. */
  done: Promise<void>;
  /** Asked but not yet tied to a step; the request's event names the step. */
  asked: Map<PermissionRequest, (response: PermissionResponse) => void>;
  /** What is kept of it on disk, updated as its steps move on. */
  record: RunRecord;
  /** Klein is quitting or reloading under it: it didn't fail and nobody stopped it. */
  interrupted: boolean;
  /** The task document its steps hand on, as the engine keeps it. */
  taskState?: TaskState;
  /** Which go of the run this is, stamped on its updates: an earlier go winding down is told apart from a resumed one. */
  go: number;
}

/** A step as a run's record keeps it: enough to list the run, and to resume after it. */
interface StepRecord {
  id: string;
  role: WorkflowRole;
  target?: string;
  command?: string;
  status: WorkflowStepStatus;
  provider?: ProviderId;
  attempts?: number;
  /** Its final text, handed to the steps after it when the run resumes. */
  output?: string;
}

/**
 * What outlives a run on disk: where it worked, for the review and run
 * panels; what it was asked and how far each step got, for the Runs list and
 * for resuming it. The renderer's view of it, for reopening it as it looked,
 * is a file of its own beside this one, as it is far bigger.
 */
interface RunRecord {
  execution?: WorkflowMachine;
  runId: string;
  projectId: string;
  cwd: string;
  /** The project folder and the worktree cut from it, for merging it back and cleaning it up. */
  projectPath?: string;
  worktree?: WorktreeInfo;
  /** Unset in records from before runs were kept, which can't be resumed. */
  plan?: WorkflowPlan;
  mode?: PermissionMode;
  status?: WorkflowRunStatus;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  steps?: StepRecord[];
  /** The files as the run first found them, pinned: a resumed run's diff still covers all of its work. */
  baseline?: string;
  /**
   * The files as each go (the first, and every resume) found and left them,
   * pinned: only what changed while it ran is the workflow's, not edits made
   * between goes. A go Klein quit during has no end; the next go's start is it.
   */
  goes?: { before: string; after?: string }[];
  /** The task document as the last step left it, for a resumed run's prompts. */
  taskState?: TaskState;
  /** The renderer's view, in records from before it had its own file. */
  state?: unknown;
}

const RUN_ID = /^[0-9a-f-]{36}$/i;
/** How much of each prompt a step was given is kept on disk: its end, where a pass's feedback is. */
const MAX_PROMPT = 12 * 1024;
/** How much of a step's final text is kept for resuming: what the steps after it are handed. */
const MAX_OUTPUT = 16 * 1024;
/** Why an interrupted run stopped, in its log. */
const INTERRUPTED = "Klein closed while the workflow was running.";
/** Runs kept per project, newest first; older ones are dropped when Klein starts. */
export const MAX_KEPT_RUNS = 50;

/**
 * Multi-agent workflows (@klein-kit/orchestrate) run in this process against
 * a project folder or a worktree cut for the run. Everything they report is
 * forwarded to the renderer; approvals route back through `respond`, and the
 * run's net effect on the files is diffed from a checkpoint taken at the start.
 * Runs are kept once they end, closed tab or not, to reopen and resume.
 */
export interface WorkflowAutoPermission {
  evaluate(request: PermissionRequest, input: AutoPermissionEvaluationInput): Promise<AutoPermissionDecision>;
  recordUserResponse(threadId: string | undefined, requestId: string, response: PermissionResponse): void;
  resetThread(threadId: string): void;
  computerAllowed(): boolean;
}

export class Workflows {
  readonly #runs = new Map<string, Run>();
  readonly #emit: (update: WorkflowUpdate) => void;
  readonly #worktreeRoot: string;
  readonly #recordDir: string;
  /**
   * Every kept record, cut to what listing it needs, by run id: read off disk
   * once, then kept current by this class's own writes, as every write goes
   * through it. Unset until something first lists the runs.
   */
  #index: Map<string, RunRecord> | undefined;
  /** Runs whose tab was just closed, until their empty worktree is dropped: a resume waits for it. */
  readonly #closing = new Map<string, Promise<void>>();
  /** Goes launched so far, across runs: each one's number is higher than any before it. */
  #goes = 0;
  /** This Klein's data folder, noted in each worktree it cuts so another Klein leaves them alone. */
  readonly #owner: string | undefined;
  /** Worktrees being cut for a run not yet recorded: not orphans either. */
  readonly #pending = new Set<string>();
  /** A project's additional folders, handed to each step's agent as each go starts. */
  readonly #folders: (projectId: string) => Promise<string[]>;
  /** Per-run serialized async disk writes so saves never block the main thread or overlap. */
  readonly #writes = new Map<string, Promise<void>>();
  /** Bumped on forget() so any write still in flight can't put deleted files back. */
  readonly #gen = new Map<string, number>();
  /** Latest record/view handed to async disk writes, so synchronous reads see them at once. */
  readonly #pendingRecords = new Map<string, RunRecord>();
  readonly #pendingViews = new Map<string, unknown>();
  readonly #autoPermission: WorkflowAutoPermission | undefined;

  constructor(
    worktreeRoot: string,
    recordDir: string,
    emit: (update: WorkflowUpdate) => void,
    owner?: string,
    folders?: (projectId: string) => Promise<string[]>,
    autoPermission?: WorkflowAutoPermission,
    private readonly fleet?: () => Machines,
    /** Whether an agent's event is worth showing (see mcp-problems.ts). */
    private readonly tells: (event: AgentEvent, mcpServers: readonly McpServerConfig[]) => boolean = () => true,
  ) {
    this.#worktreeRoot = worktreeRoot;
    this.#recordDir = recordDir;
    this.#emit = emit;
    this.#owner = owner;
    this.#folders = folders ?? (() => Promise.resolve([]));
    this.#autoPermission = autoPermission;
  }

  /** The folder a run works in, for the review and run panels; finished runs too. */
  dir(runId: string, projectId: string): string | undefined {
    const run = this.#runs.get(runId) ?? this.#read(runId);
    const execution = run && ("record" in run ? run.record : run).execution;
    if (execution && execution.connectionId !== "local") return undefined;
    return run?.projectId === projectId ? run.cwd : undefined;
  }

  /** The worktree a run was cut, for merging it back; finished runs too. */
  worktree(runId: string, projectId: string): WorktreeInfo | undefined {
    const run = this.#runs.get(runId) ?? this.#read(runId);
    if (run?.projectId !== projectId) return undefined;
    return run.worktree ?? ("state" in run ? savedWorktree(run) : undefined);
  }

  async start(options: {
    projectId: string;
    projectPath: string;
    projectName: string;
    plan: WorkflowPlan;
    mode: PermissionMode;
    worktree: boolean;
    mcpServers: McpServerConfig[];
    /**
     * Sets up a new worktree (files copied in, its setup command run) before
     * any step starts; what it says goes to the run's log. A failure there
     * is reported and the run goes on.
     */
    prepare?: (cwd: string, note: (text: string, level?: "info" | "warning") => void, signal: AbortSignal) => Promise<void>;
  }): Promise<WorkflowStarted> {
    const definition = build(options.plan);
    const runId = randomUUID();
    let worktree: WorktreeInfo | undefined;
    let pending: string | undefined;
    const placed = this.fleet ? await prepareWorkflow(this.fleet(), options) : undefined;
    if (options.worktree && !placed) {
      const branch = `klein/workflow-${runId.slice(0, 8)}`;
      pending = this.#worktreeDir(runId, options.projectName);
      // In use from before it exists: a clean-up listing it now would take it from under the run.
      this.#pending.add(pending);
      try {
        const created = await addWorktree(options.projectPath, pending, branch);
        worktree = { path: created.path, branch, base: created.base };
        if (this.#owner !== undefined) await markWorktreeOwner(created.path, this.#owner).catch(() => undefined);
      } catch (error) {
        this.#pending.delete(pending);
        throw error;
      }
    }
    const cwd = placed?.cwd ?? worktree?.path ?? options.projectPath;
    const go = this.#launch(
      {
        runId,
        projectId: options.projectId,
        ...(placed && { execution: placed.execution }),
        cwd,
        projectPath: options.projectPath,
        ...(worktree !== undefined ? { worktree } : {}),
        plan: keptPlan(options.plan),
        mode: options.mode,
        status: "running",
        startedAt: Date.now(),
        steps: definition.steps.map((step) => ({
          id: step.id,
          role: step.role as WorkflowRole,
          ...(step.target !== undefined ? { target: step.target } : {}),
          ...(step.command !== undefined ? { command: step.command } : {}),
          status: "pending",
        })),
      },
      definition,
      options.mcpServers,
      undefined,
      options.prepare,
    );
    // Recorded now, so a clean-up finds it among the runs.
    if (pending !== undefined) this.#pending.delete(pending);
    return {
      runId,
      cwd,
      go,
      ...(placed && { execution: placed.execution }),
      steps: definition.steps.map((step) => ({
        id: step.id,
        role: step.role as WorkflowStarted["steps"][number]["role"],
        ...(step.target !== undefined ? { target: step.target } : {}),
        ...(step.command !== undefined ? { command: step.command } : {}),
      })),
      ...(worktree !== undefined ? { worktree } : {}),
    };
  }

  /**
   * Run a kept run again from the first step it didn't finish: the steps
   * before it aren't run again, and hand on their kept output. It works in its
   * worktree while that still exists; one deleted since is checked out again
   * from its branch.
   */
  async resume(
    runId: string,
    options: { projectPath: string; projectName: string; mcpServers: McpServerConfig[] },
  ): Promise<WorkflowResumed> {
    const live = this.#runs.get(runId);
    if (live !== undefined && !live.finished) {
      // Stopped a moment ago (its tab was closed): it goes again once it has wound down.
      if (!live.controller.signal.aborted) throw new Error("This workflow is still running.");
      await live.done;
    }
    // Its tab's close may still be deciding whether to drop the worktree: let it, and cut it again if it did.
    await this.#closing.get(runId)?.catch(() => undefined);
    const record = live?.record ?? this.#read(runId);
    if (record === undefined) throw new Error("That workflow run is gone.");
    if (record.plan === undefined || record.steps === undefined) {
      throw new Error("This run is from an older version of Klein, which didn't keep what resuming needs. Edit and run it again instead.");
    }
    if (!linesUp(record.plan, record.steps)) throw new Error("This run's steps can't be lined up again.");
    const definition = build(record.plan);
    // A step after it can stand completed from an earlier pass (a review sent
    // the build back, and the build then failed): it ran against work that is
    // being redone, so it runs again too.
    const fromIndex = record.steps.findIndex((step) => step.status !== "completed");
    const from = record.steps[fromIndex];
    if (from === undefined) throw new Error("Every step of this run already finished.");

    let worktree = record.worktree;
    // Its branch was dropped with the worktree, as nothing was in it: the new
    // one starts from today's HEAD, so nothing from before is the run's work.
    let fresh = false;
    if (worktree !== undefined && !existsSync(worktree.path)) {
      const reopened = await reopenWorktree(
        options.projectPath,
        this.#worktreeDir(runId, options.projectName),
        worktree.branch,
        worktree.base,
      );
      worktree = { ...worktree, path: reopened.path, base: reopened.base };
      fresh = reopened.fresh;
    }
    if (record.execution) {
      if (!this.fleet) throw new Error("Machines is unavailable.");
      checkWorkflowMachine(this.fleet(), record.execution, record.projectId);
    }
    // A hosted run survives a disconnected controller. First reattach to its id.
    // A settled failure resumes from its saved steps under an interactive coordinator.
    const attach = !!record.execution?.hosted && (record.status === "running" || record.status === "interrupted");
    if (record.execution?.hosted && !attach) {
      const { hostedId: _id, hosted: _hosted, ...coordinator } = record.execution;
      record.execution = coordinator;
    }
    const cwd = record.execution ? record.cwd : worktree?.path ?? options.projectPath;
    const completed: Record<string, StepResult> = {};
    for (const step of record.steps.slice(0, fromIndex)) {
      completed[step.id] = {
        stepId: step.id,
        status: "completed",
        ...(step.provider !== undefined ? { provider: step.provider } : {}),
        output: step.output ?? "",
        turns: [],
        attempts: step.attempts ?? 1,
      };
    }
    const { error: _error, endedAt: _endedAt, baseline, goes, ...rest } = record;
    const go = this.#launch(
      {
        ...rest,
        ...(!fresh && baseline !== undefined ? { baseline } : {}),
        ...(!fresh && goes !== undefined ? { goes } : {}),
        cwd,
        projectPath: options.projectPath,
        ...(worktree !== undefined ? { worktree } : {}),
        status: "running",
        steps: record.steps.map((step, at) => {
          if (at < fromIndex) return step;
          const { output: _output, ...rest } = step;
          return { ...rest, status: "pending" };
        }),
      },
      definition,
      options.mcpServers,
      completed,
      undefined,
      attach,
    );
    return { runId, cwd, ...(worktree !== undefined ? { worktree } : {}), from: from.id, go };
  }

  #worktreeDir(runId: string, projectName: string): string {
    const slug = projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
    return join(this.#worktreeRoot, `${slug}-wf-${runId.slice(0, 8)}`);
  }

  /** Start (or resume) a run from its record; it reports through `emit` until it ends. Returns its go. */
  #launch(
    record: RunRecord,
    definition: WorkflowDefinition,
    mcpServers: McpServerConfig[],
    completed?: Record<string, StepResult>,
    /** Sets a new worktree up (copies files, runs its command) before the first step. */
    prepare?: (cwd: string, note: (text: string, level?: "info" | "warning") => void, signal: AbortSignal) => Promise<void>,
    attach = false,
  ): number {
    const runId = record.runId;
    const cwd = record.cwd;
    const mode = record.mode ?? "ask";
    this.#goes += 1;
    const go = this.#goes;
    const emit = (update: Omit<WorkflowUpdate, "runId" | "go">) => this.#emit({ runId, go, ...update });
    let settle = () => {};
    const run: Run = {
      cwd,
      projectId: record.projectId,
      projectPath: record.projectPath ?? cwd,
      ...(record.worktree !== undefined ? { worktree: record.worktree } : {}),
      controller: new AbortController(),
      approvals: new Map(),
      finished: false,
      done: new Promise((resolve) => {
        settle = resolve;
      }),
      asked: new Map(),
      record,
      interrupted: false,
      go,
    };
    this.#runs.set(runId, run);
    this.#write(record);

    const signal = run.controller.signal;
    const cancelled: PermissionResponse = { behavior: "deny", message: "the workflow was cancelled" };
    const onPermissionRequest = async (request: PermissionRequest): Promise<PermissionResponse> => {
      // Read-only still puts a question to the user; everything else it refuses.
      if (mode === "read-only" && request.kind !== "question") {
        return { behavior: "deny", message: "session is read-only" };
      }
      if (signal.aborted) return cancelled;
      if (this.#autoPermission !== undefined && !record.execution) {
        const decision = await this.#autoPermission
          .evaluate(request, {
            threadId: runId,
            cwd,
            userMessages: definition.goal ? [definition.goal] : [],
            networkAllowed: true,
            computerAllowed: this.#autoPermission.computerAllowed(),
            implied: mode === "accept-edits",
          })
          .catch((): AutoPermissionDecision => ({}));
        if (signal.aborted) return cancelled;
        if (decision.response !== undefined) return decision.response;
      }
      return new Promise((resolve) => {
        if (signal.aborted) return resolve(cancelled);
        // A cancelled run answers everything still waiting, so its steps can wind down.
        const onAbort = () => answer(cancelled);
        const answer = (response: PermissionResponse) => {
          signal.removeEventListener("abort", onAbort);
          resolve(response);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        run.asked.set(request, answer);
        // Only requests that wait on the person get here, so only they notify.
        emit({ approval: { title: request.title, requestId: request.id } });
      });
    };

    void (async () => {
      if (record.worktree !== undefined && prepare !== undefined && !signal.aborted) {
        const note = (text: string, level?: "info" | "warning") =>
          emit({ note: text, ...(level === "warning" ? { noteLevel: level } : {}) });
        await prepare(cwd, note, signal).catch((error: unknown) => {
          note(`Couldn't set up the worktree: ${error instanceof Error ? error.message : String(error)}`, "warning");
        });
      }
      // Stopped while the worktree was being cut or set up: nothing has run, nothing to diff.
      const checkpoints = signal.aborted || (record.execution && record.execution.connectionId !== "local")
        ? undefined
        : await Checkpoints.open(cwd, `workflow-${runId}`).catch(() => undefined);
      const before = await checkpoints?.snapshot("workflow start").catch(() => undefined);
      // This go's place among the run's goes; a resumed run is diffed from where the first started.
      let place: number | undefined;
      if (before !== undefined) {
        const goes = (run.record.goes ?? []).map((earlier) => (earlier.after === undefined ? { ...earlier, after: before } : earlier));
        place = goes.length;
        this.#update(run, {
          ...(run.record.baseline === undefined ? { baseline: before } : {}),
          goes: [...goes, { before }],
        });
      }
      let finished: NonNullable<WorkflowUpdate["finished"]>;
      try {
        const additionalDirectories = record.execution ? [] : await this.#folders(record.projectId).catch(() => []);
        const onEvent = (event: WorkflowEvent) => {
          if (event.type === "agent" && !this.tells(event.event, mcpServers)) return;
          if (event.type === "handoff") run.taskState = event.taskState;
          // A step's session is new on start and gone once it ends (retry
          // or not), so what it asked before then has nobody to answer.
          if (event.type === "step.started" || event.type === "step.completed" || event.type === "step.failed") {
            release(run, event.stepId);
          }
          if (event.type === "agent" && event.event.type === "permission.requested") {
            claim(run, event.stepId, event.event.request);
          }
          const steps = trackStep(run.record.steps, event);
          if (steps !== undefined) {
            this.#update(run, { steps, ...(run.taskState !== undefined ? { taskState: keptTaskState(run.taskState) } : {}) });
          }
          emit({ event: serializable(event) });
        };
        const execution = record.execution;
        const machines = execution && this.fleet?.();
        if (execution && !machines) throw new Error("Machines is unavailable.");
        const hosted = execution?.hosted && machines;
        const executor = execution && machines && !hosted && record.plan ?
          workflowExecutor(machines, { cwd, projectId: record.projectId, connectionId: execution.connectionId },
            record.plan, definition, mode, signal, (note) => emit({ note })) : undefined;
        if (execution && machines) {
          checkWorkflowMachine(machines, execution, record.projectId);
          emit({ note: (attach ? "Reattaching to " : "Working on ") + machines.options.registry.require(execution.connectionId).info.label +
            (execution.workspaceId ? " · Review the isolated copy in Machines." : "") });
        }
        const result = hosted && execution ?
          await hostedWorkflow(hosted, execution, cwd, mode, definition, onEvent, signal, attach, () => run.interrupted)
          : await runWorkflow(
          {
            ...definition,
            session: {
              cwd,
              ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
              permissionMode: mode,
              // The agent's own policy decides what surfaces at all; whatever
              // does (a command outside accept-edits, or a question in any
              // mode) waits on a card, which needs this to be answerable.
              onPermissionRequest,
              // Steps whose agent can't take MCP servers run without them.
              ...(mcpServers.length > 0 ? { mcpServers } : {}),
            },
          },
          {
            signal: run.controller.signal,
            ...(completed !== undefined ? { completed } : {}),
            // What the steps before did, read and touched, as a straight run would hand it on.
            ...(completed !== undefined && record.taskState !== undefined ? { taskState: record.taskState } : {}),
            onEvent,
            ...(executor && { executor }),
          },
        );
        if (hosted && !signal.aborted) {
          for (const step of Object.values(result.results)) {
            const previous = run.record.steps?.find((entry) => entry.id === step.stepId);
            if (previous?.status === step.status) continue;
            if (step.status === "completed") onEvent({ type: "step.completed", stepId: step.stepId, result: step });
            if (step.status === "failed") onEvent({ type: "step.failed", stepId: step.stepId, error: step.error || "Step failed", willRetry: false });
          }
        }
        // The engine says "canceled" when the stop cut it short; one that came after it had ended changes nothing.
        finished = { status: result.status };
      } catch (error) {
        finished = {
          status: signal.aborted ? "canceled" : "failed",
          error: error instanceof Error ? error.message : String(error),
        };
      }
      const baseline = run.record.baseline;
      if (checkpoints && before !== undefined && !run.interrupted) {
        try {
          const after = await checkpoints.snapshot("workflow end");
          const goes = (run.record.goes ?? []).map((entry, index) => (index === place ? { ...entry, after } : entry));
          this.#update(run, { goes });
          const changes = await this.#changes(checkpoints, baseline ?? before, after, goes).catch(() =>
            // A baseline git has since lost leaves this go's own changes.
            checkpoints.diff(before, after),
          );
          if (changes.length > 0) emit({ changes });
        } catch {
          // The run's result stands without a diff.
        }
      } else if (!checkpoints && !run.interrupted && !record.execution) {
        emit({ note: "This folder isn't a git repository, so the files the workflow changed can't be listed." });
      }
      release(run);
      run.finished = true;
      // A run that had already ended when Klein began to quit ended its own way.
      const interrupted = run.interrupted && finished.status === "canceled";
      const status: WorkflowRunStatus = interrupted ? "interrupted" : finished.status;
      this.#update(run, {
        status,
        endedAt: Date.now(),
        ...(finished.error !== undefined ? { error: finished.error } : {}),
        // What was going when it ended didn't finish; what hadn't started never ran.
        ...(run.record.steps !== undefined
          ? {
              steps: run.record.steps.map((step) =>
                step.status === "running"
                  ? { ...step, status: status === "failed" ? "failed" : "skipped" }
                  : step.status === "pending"
                    ? { ...step, status: "skipped" }
                    : step,
              ),
            }
          : {}),
      });
      // Only a finished run is past resuming; until then its start stays pinned for the diff.
      if (status === "completed" && checkpoints) {
        const { baseline: _baseline, goes: _goes, taskState: _taskState, ...kept } = run.record;
        run.record = kept;
        this.#write(kept);
        await Checkpoints.drop(cwd, `workflow-${runId}`).catch(() => undefined);
      }
      if (!run.interrupted && record.execution?.workspaceId) void this.fleet?.().checkpoint(record.execution.workspaceId);
      emit({ finished: interrupted ? { status: "canceled", error: INTERRUPTED, interrupted: true } : finished });
    })().finally(settle);
    return go;
  }

  /**
   * The run's net effect, from where it first started to now, on the paths
   * its goes changed, each go measured only against itself: what changed
   * between goes (the person's own edits and commits, or upstream's in a
   * worktree cut again) isn't the workflow's, unless a go touched it too.
   */
  async #changes(
    checkpoints: Checkpoints,
    baseline: string,
    after: string,
    goes: { before: string; after?: string }[],
  ): Promise<FileDiff[]> {
    const ended = goes.flatMap((entry) => (entry.after !== undefined ? [{ before: entry.before, after: entry.after }] : []));
    const touched = new Set(await checkpoints.changedPaths(ended));
    const changes = await checkpoints.diff(baseline, after);
    return changes.filter((file) => touched.has(file.path) || (file.oldPath !== undefined && touched.has(file.oldPath)));
  }

  /** Answer an approval; false when nothing is waiting on it any more. */
  respond(runId: string, stepId: string, requestId: string, response: PermissionResponse): boolean {
    const run = this.#runs.get(runId);
    const key = approvalKey(stepId, requestId);
    const answer = run?.approvals.get(key);
    if (!run || !answer) return false;
    run.approvals.delete(key);
    this.#autoPermission?.recordUserResponse(runId, requestId, response);
    answer(
      response.behavior === "allow"
        ? { behavior: "allow", ...(response.answers !== undefined ? { answers: response.answers } : {}) }
        : { behavior: "deny", message: "denied by the user" },
    );
    return true;
  }

  cancel(runId: string): void {
    this.#runs.get(runId)?.controller.abort();
  }

  /** The folders runs work in, live and on record: a worktree there isn't an orphan. */
  folders(): string[] {
    const folders = new Set<string>(this.#pending);
    for (const run of this.#runs.values()) {
      if (!run.record.execution || run.record.execution.connectionId === "local") folders.add(run.cwd);
      if (run.worktree !== undefined) folders.add(run.worktree.path);
    }
    let names: string[];
    try {
      names = readdirSync(this.#recordDir);
    } catch {
      names = [];
    }
    for (const name of names) {
      const record = /\.json$/.test(name) ? this.#read(name.slice(0, -".json".length)) : undefined;
      if (record === undefined) continue;
      if (!record.execution || record.execution.connectionId === "local") folders.add(record.cwd);
      const worktree = record.worktree ?? savedWorktree(record);
      if (worktree !== undefined) folders.add(worktree.path);
    }
    return [...folders];
  }

  /** Runs that haven't finished yet. */
  usesWorkspace(id: string) {
    return [...this.#runs.values()].some((run) => !run.finished && run.record.execution?.workspaceId === id);
  }

  get localCount(): number {
    // Placed steps reserve their own slots through Machines.
    return [...this.#runs.values()].filter((run) => !run.finished && !run.record.execution).length;
  }

  get activeCount(): number {
    let count = 0;
    for (const run of this.#runs.values()) if (!run.finished) count += 1;
    return count;
  }

  /**
   * Cancel every run (the app is quitting, or the page reloading); settles
   * once their agents are closed. They are kept as interrupted, to resume.
   */
  async cancelAll(): Promise<void> {
    const runs = [...this.#runs.values()].filter((run) => !run.finished);
    for (const run of runs) {
      run.interrupted = true;
      run.controller.abort();
    }
    await Promise.allSettled(runs.map((run) => run.done));
  }

  // ---- records -----------------------------------------------------------------------

  /** Keep the renderer's view of a run, for reopening it as it looked. */
  save(runId: string, state: unknown): Promise<void> {
    const live = this.#runs.get(runId);
    const record = live?.record ?? this.#read(runId);
    if (!record || state === null || typeof state !== "object") return Promise.resolve();
    const view = state as { steps?: unknown };
    const steps = Array.isArray(view.steps) ? view.steps.map(trimStep) : view.steps;
    const trimmed = { ...view, steps };
    const file = this.#viewFile(runId);
    const contents = JSON.stringify(trimmed);
    this.#pendingViews.set(runId, trimmed);
    const gen = this.#gen.get(runId) ?? 0;
    return this.#queueWrite(runId, async () => {
      try {
        await writeAtomicAsync(file, `${file}.bak`, contents, () => (this.#gen.get(runId) ?? 0) === gen);
      } catch {
        // The run is still kept; it just reopens from its record.
      } finally {
        if (this.#pendingViews.get(runId) === trimmed) this.#pendingViews.delete(runId);
      }
    });
  }

  /** Wait until every queued record and view write has landed on disk (used on quit). */
  async settled(): Promise<void> {
    while (this.#writes.size > 0) await Promise.all(this.#writes.values());
  }

  #queueWrite(runId: string, work: () => Promise<void>): Promise<void> {
    const run = (this.#writes.get(runId) ?? Promise.resolve()).then(work, work);
    this.#writes.set(runId, run);
    void run.finally(() => {
      if (this.#writes.get(runId) === run) this.#writes.delete(runId);
    });
    return run;
  }

  /** These runs with their saved views, by id. */
  load(runIds: string[]): Record<string, SavedWorkflowRun> {
    const out: Record<string, SavedWorkflowRun> = {};
    for (const runId of runIds) {
      const record = this.#runs.get(runId)?.record ?? this.#read(runId);
      if (record === undefined) continue;
      // A view of its own supersedes the copy an older record carries.
      const state = this.#readView(runId) ?? record.state;
      const summary = this.#summary(record, state);
      if (summary !== undefined) out[runId] = { summary, ...(state !== undefined ? { state } : {}) };
    }
    return out;
  }

  /** Every kept run, the most recently active first; read from memory, not disk. */
  list(): WorkflowRunSummary[] {
    const summaries: WorkflowRunSummary[] = [];
    for (const [runId, kept] of this.#records()) {
      const summary = this.#summary(this.#runs.get(runId)?.record ?? kept);
      if (summary !== undefined) summaries.push(summary);
    }
    return summaries.sort((a, b) => lastActive(b) - lastActive(a));
  }

  /** The kept records as listing needs them, read off disk the first time. */
  #records(): Map<string, RunRecord> {
    if (this.#index === undefined) {
      this.#index = new Map();
      for (const runId of this.#keptIds()) {
        const record = this.#runs.get(runId)?.record ?? this.#read(runId);
        if (record !== undefined) this.#index.set(runId, this.#listed(record));
      }
    }
    return this.#index;
  }

  /**
   * A record without what only resuming or reopening it reads (each step's
   * output, the task document, an older record's whole view), so thousands
   * of runs stay cheap to hold.
   */
  #listed(record: RunRecord): RunRecord {
    const { state, taskState: _taskState, goes: _goes, ...rest } = record;
    const view = state !== null && typeof state === "object" ? (state as LegacyView) : undefined;
    return {
      ...rest,
      ...(record.steps !== undefined ? { steps: record.steps.map(({ output: _output, ...step }) => step) } : {}),
      ...(view !== undefined
        ? {
            state: {
              phase: view.phase,
              plan: view.plan,
              mode: view.mode,
              finished: view.finished,
              startedAt: view.startedAt,
              endedAt: view.endedAt,
              worktreeInfo: view.worktreeInfo,
              steps: Array.isArray(view.steps)
                ? view.steps.map((step) => ({
                    id: step.id,
                    role: step.role,
                    ...(step.status !== undefined ? { status: step.status } : {}),
                  }))
                : undefined,
            } satisfies LegacyView,
          }
        : {}),
      // Its file's age stands in for a start it never recorded; read now, not on every list.
      ...(record.startedAt === undefined && view?.startedAt === undefined ? { startedAt: this.#mtime(record.runId) } : {}),
    };
  }

  /**
   * A run's tab was closed: the run is stopped if it is still going, and
   * kept. Once it has wound down, its worktree goes if nothing is left in
   * it, uncommitted or committed but not merged back; resuming cuts it again.
   */
  async close(runId: string): Promise<void> {
    const closing = (async () => {
      const run = this.#runs.get(runId);
      if (run !== undefined) {
        run.controller.abort();
        await run.done;
      }
      const record = run?.record ?? this.#read(runId);
      if (record !== undefined) await this.#dropEmptyWorktree(record);
    })().finally(() => {
      if (this.#closing.get(runId) === closing) this.#closing.delete(runId);
    });
    this.#closing.set(runId, closing);
    await closing;
  }

  /** Drop a run for good: it is cancelled, then its record, view, pins and empty worktree go. */
  async forget(runId: string): Promise<void> {
    const run = this.#runs.get(runId);
    const record = run?.record ?? this.#read(runId);
    this.#gen.set(runId, (this.#gen.get(runId) ?? 0) + 1);
    this.#pendingRecords.delete(runId);
    this.#pendingViews.delete(runId);
    this.#index?.delete(runId);
    if (run !== undefined) {
      run.controller.abort();
      await run.done;
      this.#runs.delete(runId);
      this.#autoPermission?.resetThread(runId);
      // Cancel above may have queued a final status write; invalidate it too.
      this.#gen.set(runId, (this.#gen.get(runId) ?? 0) + 1);
      this.#pendingRecords.delete(runId);
      this.#pendingViews.delete(runId);
    }
    if (!RUN_ID.test(runId)) return;
    const files = [join(this.#recordDir, `${runId}.json`), this.#viewFile(runId)];
    for (const file of files) {
      rmSync(file, { force: true });
      rmSync(`${file}.bak`, { force: true });
    }
    // Drain any in-flight write for this id, then remove again in case it renamed before checking gen.
    const inflight = this.#writes.get(runId);
    if (inflight !== undefined) {
      await inflight.catch(() => undefined);
      for (const file of files) {
        rmSync(file, { force: true });
        rmSync(`${file}.bak`, { force: true });
      }
    }
    // A write the cancel above brought on put it back.
    this.#index?.delete(runId);
    if (record === undefined) return;
    const pinned = record.projectPath ?? record.cwd;
    if (record.baseline !== undefined && existsSync(pinned)) {
      await Checkpoints.drop(pinned, `workflow-${runId}`).catch(() => undefined);
    }
    await this.#dropEmptyWorktree(record);
  }

  async #dropEmptyWorktree(record: RunRecord): Promise<void> {
    const worktree = record.worktree;
    if (worktree === undefined || record.projectPath === undefined || !existsSync(worktree.path)) return;
    const pending = await status(worktree.path).catch(() => undefined);
    const unmerged = await git(worktree.path, ["rev-list", "--count", `${worktree.base}..${worktree.branch}`])
      .then((count) => Number(count.trim()))
      .catch(() => undefined);
    // Resumed while that was being checked: the run works in it again.
    const live = this.#runs.get(record.runId);
    if (live !== undefined && !live.finished) return;
    if (pending !== undefined && pending.files.length === 0 && unmerged === 0) {
      await removeWorktree(record.projectPath, worktree.path, worktree.branch).catch(() => undefined);
    }
  }

  /**
   * Keep the newest MAX_KEPT_RUNS runs of each project, and those a tab
   * shows or that are still going; drop the rest, and every run of a project
   * that is gone (`projects` unset: none is).
   */
  prune(keep: Set<string>, projects?: Set<string>): void {
    const counts = new Map<string, number>();
    const index = this.#records();
    const records = this.#keptIds()
      // A view whose record is gone has nothing to show: it goes with the projects that are gone.
      .map((runId) => index.get(runId) ?? { runId, projectId: "", cwd: "" })
      .map((record) => {
        const summary = this.#summary(record);
        return { record, active: summary !== undefined ? lastActive(summary) : 0 };
      })
      .sort((a, b) => b.active - a.active);
    for (const { record } of records) {
      const runId = record.runId;
      if (keep.has(runId) || this.#runs.has(runId)) continue;
      const count = (counts.get(record.projectId) ?? 0) + 1;
      counts.set(record.projectId, count);
      const gone = record.projectId === "" || (projects !== undefined && !projects.has(record.projectId));
      if (gone || count > MAX_KEPT_RUNS) void this.forget(runId);
    }
  }

  /** The ids of the runs with a record on disk. */
  #keptIds(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.#recordDir);
    } catch {
      return [];
    }
    const ids = new Set<string>();
    for (const name of names) {
      const runId = name.replace(/(\.view)?\.json(\.bak)?$/, "");
      if (RUN_ID.test(runId) && runId !== name) ids.add(runId);
    }
    for (const runId of this.#runs.keys()) ids.add(runId);
    return [...ids];
  }

  /** A record as the Runs list shows it; undefined when it holds too little to show. */
  #summary(record: RunRecord, saved: unknown = record.state): WorkflowRunSummary | undefined {
    // Only a record from before runs were kept needs its view to say what it was.
    const view = (saved !== null && typeof saved === "object" ? saved : undefined) as LegacyView | undefined;
    const plan = record.plan ?? (typeof view?.plan?.goal === "string" ? view.plan : undefined);
    if (plan === undefined) return undefined;
    const live = this.#runs.get(record.runId);
    let status: WorkflowRunStatus =
      record.status ?? (view?.phase === "done" && view.finished !== undefined ? view.finished.status : "interrupted");
    // Stopped and winding down (its tab was just closed, or Klein is reloading): it ends the way it was stopped.
    if (status === "running" && live?.finished === false && live.controller.signal.aborted) {
      status = live.interrupted ? "interrupted" : "canceled";
    }
    // Going, as far as the record knows, with nothing running it: Klein stopped under it.
    if (status === "running" && (live === undefined || live.finished)) status = "interrupted";
    const steps: WorkflowRunSummary["steps"] =
      record.steps?.map(({ output: _output, ...step }) => step) ??
      (Array.isArray(view?.steps)
        ? view.steps.map((step) => ({ id: step.id, role: step.role, status: step.status ?? "skipped" }))
        : []);
    // Only what `resume` would take up: a record that kept what it needs, whose steps still line up.
    const resumable =
      record.plan !== undefined &&
      record.steps !== undefined &&
      status !== "running" &&
      status !== "completed" &&
      linesUp(record.plan, record.steps);
    const resumeFrom = resumable ? record.steps?.find((step) => step.status !== "completed")?.id : undefined;
    const error = record.error ?? view?.finished?.error;
    const endedAt = record.endedAt ?? view?.endedAt;
    return {
      runId: record.runId,
      projectId: record.projectId,
      plan,
      mode: record.mode ?? view?.mode ?? "ask",
      status,
      ...(error !== undefined ? { error } : {}),
      startedAt: record.startedAt ?? view?.startedAt ?? this.#mtime(record.runId),
      ...(endedAt !== undefined ? { endedAt } : {}),
      cwd: record.cwd,
      ...(record.execution && { execution: record.execution }),
      ...(record.worktree !== undefined ? { worktree: record.worktree } : {}),
      steps,
      ...(resumeFrom !== undefined ? { resumeFrom } : {}),
    };
  }

  #mtime(runId: string): number {
    try {
      return statSync(join(this.#recordDir, `${runId}.json`)).mtimeMs;
    } catch {
      return 0;
    }
  }

  #update(run: Run, patch: Partial<RunRecord>): void {
    run.record = { ...run.record, ...patch };
    this.#write(run.record);
  }

  #viewFile(runId: string): string {
    return join(this.#recordDir, `${runId}.view.json`);
  }

  #readView(runId: string): unknown {
    if (!RUN_ID.test(runId)) return undefined;
    if (this.#pendingViews.has(runId)) return this.#pendingViews.get(runId);
    const file = this.#viewFile(runId);
    for (const path of [file, `${file}.bak`]) {
      try {
        const view: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (view !== null && typeof view === "object") return view;
      } catch {
        // Missing or damaged: the backup, or the record alone.
      }
    }
    return undefined;
  }

  #read(runId: string): RunRecord | undefined {
    if (!RUN_ID.test(runId)) return undefined;
    const pending = this.#pendingRecords.get(runId);
    if (pending !== undefined) return pending;
    const file = join(this.#recordDir, `${runId}.json`);
    for (const path of [file, `${file}.bak`]) {
      try {
        const record = JSON.parse(readFileSync(path, "utf8")) as RunRecord;
        if (typeof record.projectId === "string" && typeof record.cwd === "string") return { ...record, runId };
      } catch {
        // Missing or damaged: try the backup.
      }
    }
    return undefined;
  }

  #write(record: RunRecord): void {
    const file = join(this.#recordDir, `${record.runId}.json`);
    const snapshot = { ...record };
    const contents = JSON.stringify(snapshot);
    this.#pendingRecords.set(record.runId, snapshot);
    this.#index?.set(record.runId, this.#listed(snapshot));
    const gen = this.#gen.get(record.runId) ?? 0;
    void this.#queueWrite(record.runId, async () => {
      try {
        await writeAtomicAsync(file, `${file}.bak`, contents, () => (this.#gen.get(record.runId) ?? 0) === gen);
      } catch {
        // The run goes on; it just won't be kept.
      } finally {
        if (this.#pendingRecords.get(record.runId) === snapshot) this.#pendingRecords.delete(record.runId);
      }
    });
  }
}

/** The renderer's view as records from before views had their own file hold it. */
interface LegacyView {
  phase?: string | undefined;
  plan?: WorkflowPlan | undefined;
  mode?: PermissionMode | undefined;
  finished?: { status: "completed" | "failed" | "canceled"; error?: string } | undefined;
  startedAt?: number | undefined;
  endedAt?: number | undefined;
  steps?: { id: string; role: WorkflowRole; status?: WorkflowStepStatus }[] | undefined;
  worktreeInfo?: Partial<WorktreeInfo> | undefined;
}

/** Records from before runs kept their worktree still have the renderer's view of it. */
function savedWorktree(record: RunRecord): WorktreeInfo | undefined {
  const info = (record.state as LegacyView | undefined)?.worktreeInfo;
  return info?.path === record.cwd && typeof info.branch === "string" && typeof info.base === "string"
    ? { path: info.path, branch: info.branch, base: info.base }
    : undefined;
}

/** When a run was last active, for ordering runs: one still going comes first. */
function lastActive(run: WorkflowRunSummary): number {
  return run.status === "running" ? Number.MAX_SAFE_INTEGER : (run.endedAt ?? run.startedAt);
}

/** Whether a record's steps are still the ones its plan builds, so `resume` can line them up. */
function linesUp(plan: WorkflowPlan, steps: readonly { id: string }[]): boolean {
  try {
    return build(plan).steps.map((step) => step.id).join() === steps.map((step) => step.id).join();
  } catch {
    return false;
  }
}

/** The task document as a record keeps it: a copy, as the engine goes on changing its own. */
function keptTaskState(state: TaskState): TaskState {
  return JSON.parse(JSON.stringify(state)) as TaskState;
}

/** The editor's plan as a record keeps it: what `build` reads, nothing the renderer added. */
function keptPlan(plan: WorkflowPlan): WorkflowPlan {
  return {
    goal: plan.goal,
    ...(plan.machine && { machine: plan.machine }),
    retries: plan.retries,
    steps: plan.steps.map((step) => ({
      id: step.id,
      role: step.role,
      agent: step.agent,
      ...(step.execution && { execution: { ...step.execution } }),
      ...(typeof step.command === "string" ? { command: step.command } : {}),
    })),
  };
}

/**
 * A step record's next state after an event, or undefined when the event
 * changes nothing worth keeping: only where steps stand, not what they say.
 */
export function trackStep(steps: StepRecord[] | undefined, event: WorkflowEvent): StepRecord[] | undefined {
  if (steps === undefined || !("stepId" in event) || event.type === "agent" || event.type === "step.prompt") {
    return undefined;
  }
  const update = (patch: (step: StepRecord) => StepRecord) =>
    steps.map((step) => (step.id === event.stepId ? patch(step) : step));
  switch (event.type) {
    case "step.started":
      return update((step) => ({ ...step, status: "running", provider: event.provider, attempts: event.attempt }));
    case "verify.started":
      return update((step) => ({ ...step, status: "running", attempts: event.attempt }));
    case "step.completed":
      return update((step) => ({
        ...step,
        status: "completed",
        ...(event.result.provider !== undefined ? { provider: event.result.provider } : {}),
        attempts: event.result.attempts,
        output: event.result.output.slice(0, MAX_OUTPUT),
      }));
    case "step.failed":
      return event.willRetry ? undefined : update((step) => ({ ...step, status: "failed" }));
    case "step.skipped":
      return update((step) => ({ ...step, status: "skipped" }));
    default:
      return undefined;
  }
}

/** A step of the renderer's view, cut to what is worth keeping on disk. */
function trimStep(step: unknown): unknown {
  if (step === null || typeof step !== "object") return step;
  const { items, prompts } = step as { items?: unknown; prompts?: unknown };
  return {
    ...step,
    ...(Array.isArray(items) ? { items: trimForDisk(items) } : {}),
    ...(Array.isArray(prompts)
      ? {
          prompts: prompts.map((prompt: unknown) => {
            const text = (prompt as { text?: unknown } | null)?.text;
            return typeof text === "string" && text.length > MAX_PROMPT
              ? { ...(prompt as object), text: `…${text.slice(-MAX_PROMPT)}` }
              : prompt;
          }),
        }
      : {}),
  };
}

/**
 * Turn a saved plan into an orchestrate definition: a chain, each
 * step after the one before, reviews aimed at the latest build step, with
 * orchestrate's own prompts for each role.
 */
export function build(plan: WorkflowPlan): WorkflowDefinition {
  const goal = typeof plan.goal === "string" ? plan.goal.trim() : "";
  if (!goal) throw new Error("Describe what the workflow should do.");
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) throw new Error("Add at least one step.");
  const retries = Math.max(0, Math.min(5, Math.floor(Number(plan.retries) || 0)));
  const builder = workflow(goal.split("\n")[0]!.slice(0, 60), goal);
  let previous: string | undefined;
  let lastBuild: string | undefined;
  plan.steps.forEach((step, index) => {
    const id = `${step.role}-${index + 1}`;
    const agent: AgentSpec =
      typeof step.agent === "string" && (PROVIDER_IDS as readonly string[]).includes(step.agent)
        ? { provider: step.agent as ProviderId }
        : "auto";
    const input = { agent, retries, dependsOn: previous !== undefined ? [previous] : [] };
    switch (step.role) {
      case "plan":
        builder.plan(id, input);
        break;
      case "implement":
        builder.implement(id, input);
        lastBuild = id;
        break;
      case "review":
        if (lastBuild === undefined) throw new Error("A review step needs a build step before it.");
        builder.review(id, lastBuild, input);
        break;
      case "verify": {
        const command = typeof step.command === "string" ? step.command.trim() : "";
        if (!command) throw new Error("Give each test step a command to run.");
        builder.verify(id, command, { retries, dependsOn: input.dependsOn, repairAgent: agent });
        break;
      }
      default:
        throw new Error(`unknown step kind "${String(step.role)}"`);
    }
    previous = id;
  });
  return builder.build();
}

function approvalKey(stepId: string, requestId: string): string {
  return `${stepId}:${requestId}`;
}

/** Tie a request the handler is holding to the step whose event announced it. */
function claim(run: Run, stepId: string, request: PermissionRequest): void {
  const answer = run.asked.get(request);
  if (answer === undefined) return;
  run.asked.delete(request);
  const key = approvalKey(stepId, request.id);
  // Same key, so the earlier one's session is gone; nobody can answer it now.
  run.approvals.get(key)?.({ behavior: "deny", message: "superseded by a newer request" });
  run.approvals.set(key, answer);
}

/**
 * A step (re)starting with a new session, or ending: whatever its last session
 * asked is moot. With no step, the whole run is over.
 */
function release(run: Run, stepId?: string): void {
  for (const [key, answer] of run.approvals) {
    if (stepId !== undefined && !key.startsWith(`${stepId}:`)) continue;
    run.approvals.delete(key);
    answer({ behavior: "deny", message: "the step ended" });
  }
}

/** Drop native payloads and anything that won't survive IPC. */
function serializable(event: WorkflowEvent): unknown {
  // Streamed deltas only carry primitive fields once `raw` is stripped: avoid JSON round-tripping per token.
  if (
    event.type === "agent" &&
    (event.event.type === "message.delta" || event.event.type === "reasoning.delta" || event.event.type === "tool.output")
  ) {
    const { raw: _raw, ...inner } = event.event;
    return { ...event, event: inner };
  }
  return JSON.parse(
    JSON.stringify(event, (key, value: unknown) => (key === "raw" ? undefined : value)),
  );
}
