import type { AgentEvent, PermissionMode, ProviderId } from "@klein-kit/core";
import type {
  FileDiff,
  WorkflowPlan,
  WorkflowRole,
  WorkflowRunSummary,
  WorkflowStarted,
  WorkflowStepStatus,
  WorkflowUpdate,
  WorktreeInfo,
} from "../shared/ipc.js";
import { applyEvent, expirePermissions, nextId, restoreTimeline, type TimelineItem } from "./timeline.js";

export type StepStatus = WorkflowStepStatus;

/** Why a run Klein quit (or reloaded) under stopped, in its log. */
export const INTERRUPTED = "Klein closed while the workflow was running.";

export interface WorkflowStepState {
  id: string;
  role: WorkflowRole;
  target?: string;
  command?: string;
  provider?: ProviderId;
  status: StepStatus;
  attempt: number;
  /** The step's agent activity, folded like a chat's timeline. */
  items: TimelineItem[];
  /** What its agent was asked each time it started work, and where in `items` that pass begins. */
  prompts?: { text: string; at: number }[];
  verdict?: "approve" | "revise";
  notes?: string;
  passed?: boolean;
  verifyOutput?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  /** A resumed run picks up here: its next start says so, whatever it did before. */
  resumed?: boolean;
}

/** Steps that edited the same files, and which files. Cleared when the run ends. */
export interface WorkflowConflict {
  steps: string[];
  paths: string[];
}

export interface WorkflowLogEntry {
  id: number;
  level: "info" | "warning" | "error";
  text: string;
  stepId?: string;
}

export interface WorkflowState {
  execution?: WorkflowStarted["execution"];
  phase: "running" | "done";
  plan: WorkflowPlan;
  mode: PermissionMode;
  worktree: boolean;
  runId?: string;
  cwd?: string;
  worktreeInfo?: WorktreeInfo;
  steps: WorkflowStepState[];
  /** Set while a reconciliation is in flight; the rail lights those steps. */
  conflict?: WorkflowConflict;
  log: WorkflowLogEntry[];
  changes?: FileDiff[];
  finished?: NonNullable<WorkflowUpdate["finished"]>;
  startedAt?: number;
  endedAt?: number;
  /** When this view was last saved; a run Klein quit during ended about then. */
  savedAt?: number;
  /** Stop was asked for; the run is winding its agents and commands down. */
  stopping?: boolean;
  /** Klein quit or reloaded while it ran; it stopped there, and can resume. */
  interrupted?: boolean;
  /** Time spent running before its latest resume; `startedAt` is when that resume began. */
  priorElapsed?: number;
  /**
   * False for a kept run that can't be resumed: one from a Klein that didn't
   * keep what resuming needs, say. Its record decides each time it is
   * reopened; a saved view never keeps it.
   */
  resumable?: boolean;
  /**
   * The go of the run this view follows (its start, or its latest resume), as
   * main numbers them: updates from an earlier one are that go winding down.
   * Only good while Klein runs, so never saved.
   */
  go?: number;
}

export const ROLE_LABELS: Record<WorkflowRole, string> = {
  plan: "Plan",
  implement: "Build",
  review: "Review",
  verify: "Test",
};

/** A run's title: the goal's first line with words on it, without a heading's #s. */
export function workflowTitle(goal: string): string {
  for (const line of goal.split("\n")) {
    const text = line.replace(/^\s*#+\s*/, "").trim();
    if (text) return text;
  }
  return "Workflow";
}

/**
 * An agent's Markdown reply as one line of plain text, for a collapsed
 * step: its first paragraph, markers and code fences gone.
 */
export function plainSummary(text: string): string {
  const prose = text
    .replace(/```[\s\S]*?(```|$)/g, "\n\n")
    // A review's verdict line has its badge already; any notes after it stay.
    .replace(/^[ \t>#*-]*VERDICT[ \t]*[:\-–—]?[ \t]*(APPROVE|REVISE)\b[*_]*[ \t.:\-–—]*/gim, "")
    .trim();
  const paragraphs = prose.split(/\n\s*\n/).filter((part) => /\w/.test(part));
  // A heading alone says less than the paragraph under it.
  const paragraph = paragraphs.find((part) => !/^\s*#{1,6}\s[^\n]*$/.test(part)) ?? paragraphs[0] ?? "";
  return paragraph
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/^\s*\|?\s*:?-{3,}.*$/, "")
        .replace(/\s*\|\s*/g, " "),
    )
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

let logCounter = 0;

/** Something beside the run went wrong (opening one of its files, say): shown where the run shows its errors. */
export function noteWorkflow(state: WorkflowState, text: string): WorkflowState {
  return { ...state, log: log(state, "warning", text) };
}

function log(state: WorkflowState, level: WorkflowLogEntry["level"], text: string, stepId?: string): WorkflowLogEntry[] {
  logCounter += 1;
  return [...state.log, { id: logCounter, level, text, ...(stepId !== undefined ? { stepId } : {}) }];
}

/** The state with one more line in its log, e.g. an answer that never reached a step. */
export function withLogEntry(
  state: WorkflowState,
  level: WorkflowLogEntry["level"],
  text: string,
  stepId?: string,
): WorkflowState {
  return { ...state, log: log(state, level, text, stepId) };
}

function updateStep(
  state: WorkflowState,
  stepId: string,
  update: (step: WorkflowStepState) => WorkflowStepState,
): WorkflowStepState[] {
  return state.steps.map((step) => (step.id === stepId ? update(step) : step));
}

type Event =
  | { type: "workflow.started"; name: string }
  | { type: "workflow.completed" }
  | { type: "workflow.failed"; error: string }
  | { type: "workflow.canceled" }
  | { type: "step.started"; stepId: string; provider: ProviderId; attempt: number }
  | { type: "step.prompt"; stepId: string; prompt: string; feedback?: string }
  | { type: "step.completed"; stepId: string; result: { output: string; attempts: number } }
  | { type: "step.failed"; stepId: string; error: string; willRetry: boolean }
  | { type: "step.skipped"; stepId: string; reason: string }
  | {
      type: "review.verdict";
      stepId: string;
      target: string;
      verdict: { verdict: "approve" } | { verdict: "revise"; notes: string };
      willRetry: boolean;
    }
  | { type: "verify.started"; stepId: string; attempt: number }
  | { type: "verify.result"; stepId: string; passed: boolean; output: string; willRetry: boolean }
  | { type: "handoff" }
  | { type: "conflict.detected"; steps: string[]; paths: string[] }
  | { type: "agent"; stepId: string; event: AgentEvent };

/**
 * An engine failure reason as UI copy: step ids ("implement-2") read as their
 * role ("Build"), and it starts with a capital like the rest of the copy.
 */
function failureCopy(state: WorkflowState, error: string): string {
  let text = error;
  if (state.steps.length > 0) {
    const escaped = state.steps.map((step) => step.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    // Whole ids only: "implement-1" isn't the start of "implement-12".
    const pattern = new RegExp(`(?<![\\w-])(?:${escaped.join("|")})(?![\\w-])`, "g");
    text = text.replace(pattern, (id) => {
      const step = state.steps.find((entry) => entry.id === id);
      return step !== undefined ? ROLE_LABELS[step.role] : id;
    });
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The line between one pass of a step and the next. */
function passLabel(step: WorkflowStepState, attempt: number): string {
  if (step.resumed === true) return "Resumed: starting this step again";
  if (step.error !== undefined) return `Attempt ${attempt}, after the last one failed`;
  if (step.role === "review") return `Pass ${attempt}: reviewing the changes`;
  if (step.role === "verify") return "Fixing what the tests caught";
  return `Pass ${attempt}: making the review's changes`;
}

/** "A", "A and B", "A, B and C". */
function listNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Which step stopped the run and which never got to go, in one line. */
function failedSummary(state: WorkflowState): string {
  // Two steps of one kind get numbered, so "Build 2" can't be mistaken for the first.
  const named = (status: StepStatus) =>
    state.steps.filter((step) => step.status === status).map((step) => stepName(state, step));
  const failed = named("failed");
  const skipped = named("skipped");
  if (failed.length === 0) return "The workflow failed.";
  if (skipped.length === 0) return `${listNames(failed)} failed.`;
  return `Stopped after ${listNames(failed)} failed; ${listNames(skipped)} didn't run.`;
}

/**
 * An update from a go of the run before the one its view follows: a go
 * stopped just before it was resumed, still reporting as it winds down. It
 * says nothing about the go now running, least of all that it ended.
 */
export function fromEarlierGo(state: WorkflowState, update: WorkflowUpdate): boolean {
  return state.go !== undefined && update.go !== undefined && update.go < state.go;
}

/** Fold one update from main into a workflow tab's state. */
export function applyWorkflowUpdate(state: WorkflowState, update: WorkflowUpdate): WorkflowState {
  if (fromEarlierGo(state, update)) return state;
  if (update.changes !== undefined) return { ...state, changes: update.changes };
  if (update.note !== undefined) return { ...state, log: log(state, update.noteLevel ?? "info", update.note) };
  if (update.finished !== undefined) {
    const canceled = update.finished.status === "canceled";
    const { stopping: _stopping, interrupted: _interrupted, conflict: _conflict, ...rest } = state;
    const { interrupted, ...finished } = update.finished;
    return {
      ...rest,
      phase: "done",
      finished,
      ...(interrupted === true ? { interrupted: true } : {}),
      endedAt: Date.now(),
      steps: state.steps.map((step) => ({
        ...step,
        // Anything still running when the run ends didn't finish; anything
        // pending never ran.
        status:
          step.status === "running" ? (canceled ? "skipped" : "failed") : step.status === "pending" ? "skipped" : step.status,
        // Nothing waits on an answer once the run is over: main denied it.
        items: expirePermissions(step.items),
      })),
      // Klein quitting under a run isn't the run going wrong: it can pick up again.
      // A run reopened while it wound down already says how it ended.
      ...(update.finished.error !== undefined && !(state.phase === "done" && state.log.at(-1)?.text === update.finished.error)
        ? { log: log(state, interrupted === true ? "warning" : "error", update.finished.error) }
        : {}),
    };
  }
  const event = update.event as Event | undefined;
  if (event === undefined) return state;
  const now = Date.now();
  switch (event.type) {
    case "step.started":
      return {
        ...state,
        steps: updateStep(state, event.stepId, (step) => {
          // The failure a retry answers is behind it; so is the verdict a new
          // review pass answers.
          const { error: _error, resumed: _resumed, ...retried } = step;
          const { verdict: _verdict, notes: _notes, ...fresh } = retried;
          // A new session for the step: main denied whatever the last one asked.
          const items = expirePermissions(step.items);
          return {
            ...(step.role === "review" ? fresh : retried),
            status: "running",
            provider: event.provider,
            attempt: event.attempt,
            startedAt: step.startedAt ?? now,
            // Each pass's activity follows the last one's; a line says which this
            // is. A test step's agent only ever starts to fix what failed.
            items:
              items.length > 0 || step.role === "verify"
                ? [...items, { kind: "notice", id: nextId(), level: "info", message: passLabel(step, event.attempt) }]
                : items,
          };
        }),
      };
    case "step.prompt":
      return {
        ...state,
        steps: updateStep(state, event.stepId, (step) => ({
          ...step,
          prompts: [
            ...(step.prompts ?? []),
            // The feedback it answers is already part of the prompt.
            { text: event.prompt, at: step.items.length },
          ],
        })),
      };
    case "verify.started":
      return {
        ...state,
        steps: updateStep(state, event.stepId, ({ resumed: _resumed, ...step }) => ({
          ...step,
          status: "running",
          attempt: event.attempt,
          startedAt: step.startedAt ?? now,
          // A new session for the step: main denied whatever the last one asked.
          items: expirePermissions(step.items),
        })),
      };
    case "step.completed":
      return {
        ...state,
        steps: updateStep(state, event.stepId, (step) => ({
          ...step,
          status: "completed",
          endedAt: now,
          items: expirePermissions(step.items),
        })),
      };
    case "step.failed": {
      const error = failureCopy(state, event.error);
      return {
        ...state,
        steps: updateStep(state, event.stepId, (step) => ({
          ...step,
          items: expirePermissions(step.items),
          error,
          ...(event.willRetry ? {} : { status: "failed" as const, endedAt: now }),
        })),
        // The step card shows the reason; the log only says what happens next,
        // and the run's end sums up a failure that stops it.
        ...(event.willRetry ? { log: log(state, "warning", "That attempt failed; trying again.", event.stepId) } : {}),
      };
    }
    case "step.skipped":
      return {
        ...state,
        steps: updateStep(state, event.stepId, (step) => ({ ...step, status: "skipped" })),
      };
    case "review.verdict": {
      const verdict = event.verdict;
      const target = state.steps.find((step) => step.id === event.target);
      const steps = updateStep(state, event.stepId, ({ notes: _notes, ...step }) => ({
        ...step,
        verdict: verdict.verdict,
        // An approval stands on its own; the notes it answered are history.
        ...(verdict.verdict === "revise" ? { notes: verdict.notes } : {}),
        // It waits while the work it reviewed is redone.
        ...(event.willRetry ? { status: "pending" as const } : {}),
      }));
      // Out of passes, the step fails next and says why.
      if (verdict.verdict === "revise" && !event.willRetry) return { ...state, steps };
      return {
        ...state,
        steps,
        log: log(
          state,
          verdict.verdict === "approve" ? "info" : "warning",
          // The log line is already headed by the step's role.
          verdict.verdict === "approve"
            ? "Approved the work."
            : `Asked for changes; ${target !== undefined ? ROLE_LABELS[target.role] : "the step"} runs again.`,
          event.stepId,
        ),
      };
    }
    case "verify.result": {
      const steps = updateStep(state, event.stepId, (step) => ({
        ...step,
        passed: event.passed,
        verifyOutput: event.output,
      }));
      // Out of repairs, the step fails next and says why.
      if (!event.passed && !event.willRetry) return { ...state, steps };
      return {
        ...state,
        steps,
        log: log(
          state,
          event.passed ? "info" : "warning",
          event.passed ? "Tests passed." : "Tests failed; an agent is fixing them.",
          event.stepId,
        ),
      };
    }
    case "conflict.detected": {
      const steps = [...new Set([...(state.conflict?.steps ?? []), ...event.steps])];
      const paths = [...new Set([...(state.conflict?.paths ?? []), ...event.paths])];
      return {
        ...state,
        conflict: { steps, paths },
        log: log(state, "warning", `Steps ${event.steps.join(" and ")} both edited ${event.paths.join(", ")}; reconciling.`),
      };
    }
    case "workflow.failed":
      return { ...state, log: log(state, "error", failedSummary(state)) };
    case "workflow.canceled":
      return { ...state, log: log(state, "info", "The workflow was stopped.") };
    case "agent": {
      // Plan and review steps deny anything beyond reading without asking; the
      // denied tool call shows that, so no approval card does too.
      const step = state.steps.find((entry) => entry.id === event.stepId);
      const readOnly = step?.role === "plan" || step?.role === "review";
      if (readOnly && (event.event.type === "permission.requested" || event.event.type === "permission.resolved")) {
        return state;
      }
      if (step === undefined) return state;
      const items = applyEvent(step.items, event.event);
      if (items === step.items) return state;
      return { ...state, steps: updateStep(state, event.stepId, (step) => ({ ...step, items })) };
    }
    default:
      return state;
  }
}

/** Approvals a running workflow is blocked on, across its steps. */
export function pendingApprovals(state: WorkflowState): number {
  return pendingApprovalIds(state).length;
}

/** The request ids of those approvals. */
export function pendingApprovalIds(state: WorkflowState): string[] {
  const ids: string[] = [];
  for (const step of state.steps) {
    for (const item of step.items) if (item.kind === "permission" && item.resolved === undefined) ids.push(item.request.id);
  }
  return ids;
}

/** How long a run has been going, across its resumes; up to `now` while it runs. */
export function workflowElapsed(state: WorkflowState, now = Date.now()): number {
  const since = state.startedAt ?? now;
  return (state.priorElapsed ?? 0) + Math.max(0, (state.endedAt ?? now) - since);
}

/**
 * A run's view as it is saved: what its record decides when it is reopened
 * (whether it was interrupted, whether it can resume) is left out, so a
 * moment's answer never sticks to it; so is its go, which only this Klein knows.
 */
export function savedWorkflow(state: WorkflowState, now = Date.now()): WorkflowState {
  const { resumable: _resumable, interrupted: _interrupted, go: _go, ...rest } = state;
  return { ...rest, savedAt: now };
}

/** Where an interrupted run stopped: the step it was on, which a resume starts again. */
export function interruptedAt(state: WorkflowState): WorkflowStepState | undefined {
  return state.interrupted === true ? state.steps.find((step) => step.status !== "completed") : undefined;
}

/** The step a resume would pick up at: the first one that didn't finish. Undefined when none can. */
export function resumeTarget(state: WorkflowState): WorkflowStepState | undefined {
  if (state.phase !== "done" || state.runId === undefined || state.resumable === false) return undefined;
  if (state.finished?.status === "completed") return undefined;
  return state.steps.find((step) => step.status !== "completed");
}

/** A step's name in copy: its role, numbered when the run has more than one of that kind. */
export function stepName<T extends { role: WorkflowRole }>(run: { steps: readonly T[] }, step: T): string {
  const same = run.steps.filter((entry) => entry.role === step.role);
  return same.length > 1 ? `${ROLE_LABELS[step.role]} ${same.indexOf(step) + 1}` : ROLE_LABELS[step.role];
}

/**
 * A stopped run going again from `from`: the steps before it stand as they
 * finished; it and those after it wait their turn, keeping what they did
 * before so the history reads on.
 */
export function resumedWorkflow(state: WorkflowState, from: string, now = Date.now()): WorkflowState {
  const {
    finished: _finished,
    endedAt: _endedAt,
    interrupted: _interrupted,
    stopping: _stopping,
    resumable: _resumable,
    conflict: _conflict,
    ...rest
  } = state;
  const index = state.steps.findIndex((step) => step.id === from);
  const target = state.steps[index];
  if (target === undefined) return state;
  return {
    ...rest,
    phase: "running",
    priorElapsed: workflowElapsed(state, now),
    startedAt: now,
    steps: state.steps.map((step, at) => {
      if (at < index) return step;
      const {
        error: _error,
        verdict: _verdict,
        notes: _notes,
        passed: _passed,
        verifyOutput: _verifyOutput,
        endedAt: _stepEnded,
        resumed: _resumed,
        ...kept
      } = step;
      return { ...kept, status: "pending" as const, items: expirePermissions(step.items), ...(at === index ? { resumed: true } : {}) };
    }),
    log: log(state, "info", `Resumed from ${stepName(state, target)}.`),
  };
}

/**
 * A resume that main picked up later than the view expected: a step finished
 * just before Klein quit, after its view was last saved, so the record has it
 * finished and the view doesn't. The steps before `from` stand finished, as
 * they were before the resume (`before`); `from` is where it picks up.
 */
export function resumedAt(state: WorkflowState, before: WorkflowState, from: string): WorkflowState {
  const index = state.steps.findIndex((step) => step.id === from);
  const target = state.steps[index];
  if (target === undefined) return state;
  const steps = state.steps.map((step, at) => {
    if (at > index || (at < index && step.status !== "pending")) return step;
    if (at === index) return step.status === "pending" ? { ...step, resumed: true } : step;
    const earlier = before.steps[at]?.id === step.id ? before.steps[at]! : step;
    const { resumed: _resumed, ...finished } = earlier;
    return { ...finished, status: "completed" as const };
  });
  const said = state.log.findLastIndex((entry) => entry.text.startsWith("Resumed from "));
  return {
    ...state,
    steps,
    log: state.log.map((entry, at) => (at === said ? { ...entry, text: `Resumed from ${stepName(state, target)}.` } : entry)),
  };
}

/** A kept run with no saved view (its tab never saved one): rebuilt from its record, without the steps' activity. */
function fromSummary(summary: WorkflowRunSummary): WorkflowState {
  return {
    phase: "running",
    plan: summary.plan,
    mode: summary.mode,
    worktree: summary.worktree !== undefined,
    runId: summary.runId,
    cwd: summary.cwd,
    ...(summary.worktree !== undefined ? { worktreeInfo: summary.worktree } : {}),
    startedAt: summary.startedAt,
    steps: summary.steps.map((step) => ({
      id: step.id,
      role: step.role,
      ...(step.target !== undefined ? { target: step.target } : {}),
      ...(step.command !== undefined ? { command: step.command } : {}),
      ...(step.provider !== undefined ? { provider: step.provider } : {}),
      status: step.status,
      attempt: step.attempts ?? 0,
      items: [],
    })),
    log: [],
  };
}

/**
 * A kept run reopened, after a relaunch or from the palette: read-only,
 * settled, and ended the way its record says, which knows better than a view
 * saved before the end (its tab was closed, or Klein quit, while it ran).
 * Undefined when there is nothing to show.
 */
export function restoredWorkflow(saved: unknown, summary?: WorkflowRunSummary): WorkflowState | undefined {
  const view = saved !== null && typeof saved === "object" ? (saved as WorkflowState) : undefined;
  const valid =
    view !== undefined && typeof view.runId === "string" && Array.isArray(view.steps) && typeof view.plan?.goal === "string";
  const state = valid ? view : summary !== undefined ? fromSummary(summary) : undefined;
  if (state === undefined) return undefined;
  // Whether it was interrupted, and whether it can go on, are its record's to
  // say now, not whatever a view saved along the way said then.
  const { resumable: _resumable, interrupted: _interrupted, go: _go, ...kept } = state;
  // The record is written as each step moves on, the view only now and then:
  // a step that finished just before Klein quit is finished.
  const recorded = new Map(summary?.steps.map((step) => [step.id, step.status]));
  const restored: WorkflowState = {
    ...kept,
    ...(summary?.execution && { execution: summary.execution }),
    log: Array.isArray(state.log) ? state.log : [],
    steps: state.steps.map((step) => ({
      ...step,
      status: recorded.get(step.id) ?? step.status,
      items: restoreTimeline(Array.isArray(step.items) ? step.items : []),
    })),
    // One still going hasn't ended yet, so nothing says yet whether it could go on.
    ...(summary !== undefined && summary.status !== "running"
      ? { resumable: summary.resumeFrom !== undefined || summary.status === "completed" }
      : {}),
  };
  // Ids minted from here on mustn't collide with the saved ones.
  for (const entry of restored.log) logCounter = Math.max(logCounter, entry.id);
  const status = summary?.status;
  // Still going in main, and nobody stopped it: its own updates settle it.
  if (status === "running") return restored;
  const done = state.phase === "done" && state.finished !== undefined;
  const interrupted = status === "interrupted" || (!done && status === undefined);
  if (done) return interrupted ? { ...restored, interrupted: true } : restored;
  // Its tab was closed while it ran: the view was saved just before the stop, so it never said so.
  const stopped = status === "canceled" ? withLogEntry(restored, "info", "Stopped when its tab was closed.") : restored;
  const ended = applyWorkflowUpdate(stopped, {
    runId: stopped.runId ?? "",
    finished: interrupted
      ? { status: "canceled", error: INTERRUPTED, interrupted: true }
      : {
          status: status as "completed" | "failed" | "canceled",
          ...(summary?.error !== undefined ? { error: summary.error } : {}),
        },
  });
  // When it really stopped isn't known; the last time it was saved or seen doing something will do.
  const seen = restored.steps.flatMap((step) => [step.startedAt ?? 0, step.endedAt ?? 0]);
  return {
    ...ended,
    endedAt: summary?.endedAt ?? Math.max(restored.startedAt ?? 0, restored.savedAt ?? 0, ...seen),
  };
}
