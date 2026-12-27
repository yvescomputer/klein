import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  Check,
  ChevronRight,
  Circle,
  GitCompare,
  Loader2,
  Minus,
  Pause,
  RotateCcw,
  Square,
  Workflow as WorkflowIcon,
  X,
} from "./icons/index.js";
import { Button, ItemButton } from "./controls.js";
import type { WorkflowRunStatus, WorkflowRunSummary } from "../shared/ipc.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { FileDiffRow } from "./diff.js";
import { Markdown, StepTimeline, type PermissionResponder } from "./items.js";
import { PaneActiveContext } from "./orb.js";
import { useParkedPane } from "./parked-pane.js";
import { showMachines } from "./machine-status.js";
import { StepRail } from "./step-rail.js";
import { PROVIDER_LABELS } from "./state.js";
import {
  interruptedAt,
  pendingApprovals,
  plainSummary,
  resumeTarget,
  ROLE_LABELS,
  stepName,
  workflowElapsed,
  workflowTitle,
  type WorkflowState,
  type WorkflowStepState,
} from "./workflow-state.js";

/** Answer a step's approval or question; request ids are only unique within a step. */
type WorkflowResponder = (
  stepId: string,
  requestId: string,
  allow: boolean,
  answers?: Record<string, string[]>,
) => void;

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

const RUN_STATUS_LABELS: Record<WorkflowRunStatus, string> = {
  running: "Running",
  completed: "Done",
  failed: "Failed",
  canceled: "Stopped",
  interrupted: "Interrupted",
};

/** How a kept run ended, and where: "Failed at Build". */
export function runOutcome(run: WorkflowRunSummary): string {
  const label = RUN_STATUS_LABELS[run.status];
  if (run.status === "completed" || run.status === "running") return label;
  const at = run.steps.find((step) => step.id === run.resumeFrom) ?? run.steps.find((step) => step.status !== "completed");
  return at === undefined ? label : `${label} at ${stepName(run, at)}`;
}

function StepStatusIcon({ step }: { step: WorkflowStepState }) {
  switch (step.status) {
    case "running":
      return <Loader2 className="spin" size={14} />;
    case "completed":
      return <Check size={14} />;
    case "failed":
      return <X size={14} />;
    case "skipped":
      return <Minus size={14} />;
    default:
      return <Circle size={12} />;
  }
}

/** What a step's agent was asked, folded away until someone wants it. */
function StepPrompt({ text, label }: { text: string; label: string }) {
  return (
    <details className="workflow-prompt">
      <summary>
        <ChevronRight className="workflow-prompt-caret" size={12} />
        {label}
      </summary>
      <div className="workflow-prompt-text">
        <Markdown text={text} />
      </div>
    </details>
  );
}

/** A step's activity, each pass led by what its agent was asked. */
function StepActivity({
  step,
  onRespond,
}: {
  step: WorkflowStepState;
  onRespond: PermissionResponder;
}) {
  const prompts = step.prompts ?? [];
  const parts: ReactNode[] = [];
  let from = 0;
  prompts.forEach((prompt, index) => {
    const at = Math.max(from, Math.min(prompt.at, step.items.length));
    if (at > from) {
      parts.push(<StepTimeline items={step.items.slice(from, at)} key={`items-${from}`} running={false} onRespondPermission={onRespond} />);
    }
    const label =
      step.role === "verify"
        ? `What the fixing agent was asked${prompts.length > 1 ? ` (${index + 1})` : ""}`
        : index === 0
          ? "What it was asked"
          : `What it was asked, pass ${index + 1}`;
    parts.push(<StepPrompt key={`prompt-${index}`} label={label} text={prompt.text} />);
    from = at;
  });
  if (from === step.items.length && step.status === "running" && step.role !== "verify") {
    parts.push(
      <div className="workflow-waiting" key="waiting">
        Starting the agent…
      </div>,
    );
  } else if (from < step.items.length) {
    parts.push(
      <StepTimeline
        items={step.items.slice(from)}
        key={`items-${from}`}
        running={step.status === "running"}
        onRespondPermission={onRespond}
      />,
    );
  }
  return <>{parts}</>;
}

const StepCard = memo(function StepCard({
  step,
  stoppedHere = false,
  onRespond,
}: {
  step: WorkflowStepState;
  /** Klein quit while the run was on this step: where it stopped, and where a resume starts. */
  stoppedHere?: boolean;
  onRespond: WorkflowResponder;
}) {
  const waiting = step.items.some((item) => item.kind === "permission" && item.resolved === undefined);
  const [open, setOpen] = useState(step.status === "running" || step.status === "failed" || stoppedHere || waiting);
  const card = useRef<HTMLDivElement>(null);
  /** Once someone opens or closes the card, it stays how they left it. */
  const toggled = useRef(false);
  const previous = useRef(step.status);
  useEffect(() => {
    const was = previous.current;
    previous.current = step.status;
    if (step.status === "running" || waiting) {
      setOpen(true);
      // An approval sits at the card's foot; never leave it below the fold.
      if (waiting) requestAnimationFrame(() => card.current?.scrollIntoView({ block: "end", behavior: "smooth" }));
    } else if (step.status === "failed") {
      setOpen(true);
    } else if (step.status === "completed" && was === "running" && !toggled.current) {
      // Done: its one-line summary is enough; the next step takes the space.
      setOpen(false);
    }
  }, [step.status, waiting]);
  const respondStep = useCallback<PermissionResponder>(
    (requestId, allow, _scope, answers) => onRespond(step.id, requestId, allow, answers),
    [onRespond, step.id],
  );
  // Only build the one-line summary when the completed card is actually collapsed:
  // avoids running markdown-stripping regexes over the growing reply on every token.
  let summary = "";
  if (!open && step.status === "completed") {
    for (let i = step.items.length - 1; i >= 0; i -= 1) {
      const item = step.items[i];
      if (item?.kind === "assistant") {
        summary = plainSummary(item.text);
        break;
      }
    }
  }
  // A turn's failure is already in its timeline; the box is for failures that never got that far.
  const errorShown =
    step.error !== undefined &&
    step.items.some(
      (item) => item.kind === "notice" && item.level === "error" && item.message.trim().toLowerCase() === step.error?.trim().toLowerCase(),
    );
  return (
    <div className="workflow-step" data-status={stoppedHere ? "interrupted" : step.status} ref={card}>
      <ItemButton
        kind="disclosure"
        aria-expanded={open}
        className="workflow-step-head"
        onClick={() => {
          toggled.current = true;
          setOpen((value) => !value);
        }}
      >
        <ChevronRight className="workflow-step-caret" data-open={open ? "true" : "false"} size={12} />
        <span className="workflow-step-status" role="img" aria-label={stoppedHere ? "Interrupted" : step.status}>
          {stoppedHere ? <Pause size={12} /> : <StepStatusIcon step={step} />}
        </span>
        <span className="workflow-step-role">{ROLE_LABELS[step.role]}</span>
        {step.provider !== undefined && (
          <span className="workflow-step-agent">
            <BrandIcon brand={PROVIDER_BRANDS[step.provider]} size={12} />
            {PROVIDER_LABELS[step.provider]}
          </span>
        )}
        {step.command !== undefined && (
          <code className="workflow-step-command" title={step.command}>
            {step.command}
          </code>
        )}
        <span className="review-spacer" />
        {waiting && <span className="workflow-badge">needs approval</span>}
        {step.verdict !== undefined && (
          <span className="workflow-badge" data-tone={step.verdict === "approve" ? "good" : "warn"}>
            {step.verdict === "approve" ? "approved" : "changes requested"}
          </span>
        )}
        {step.passed !== undefined && (
          <span className="workflow-badge" data-tone={step.passed ? "good" : "warn"}>
            {step.passed ? "passed" : "failing"}
          </span>
        )}
        {stoppedHere && <span className="workflow-badge" data-tone="warn">stopped here</span>}
        {step.attempt > 1 && <span className="workflow-attempt">attempt {step.attempt}</span>}
      </ItemButton>
      {open && (
        <div className="workflow-step-body">
          {step.notes !== undefined && (
            <div className="workflow-notes">
              <Markdown text={step.notes} />
            </div>
          )}
          {step.verifyOutput !== undefined && step.verifyOutput !== "" && (
            <pre className="workflow-verify">
              {step.verifyOutput.length > 4000 ? `…${step.verifyOutput.slice(-4000)}` : step.verifyOutput}
            </pre>
          )}
          {step.items.length > 0 || (step.prompts?.length ?? 0) > 0 ? (
            <StepActivity
              step={step}
              onRespond={respondStep}
            />
          ) : step.status === "running" ? (
            <div className="workflow-waiting">{step.role === "verify" ? "Running the command…" : "Starting the agent…"}</div>
          ) : step.status === "pending" ? (
            <div className="workflow-waiting">Waits for the step before it.</div>
          ) : (
            step.status === "skipped" && (
              <div className="workflow-waiting">
                {stoppedHere
                  ? "Klein closed before this step finished; resuming starts it again."
                  : step.startedAt !== undefined
                    ? "Stopped before it finished."
                    : "Didn't run."}
              </div>
            )
          )}
          {step.error !== undefined && step.status === "failed" && !errorShown && (
            <div className="notice" data-level="error" role="alert">
              {step.error}
            </div>
          )}
        </div>
      )}
      {!open && summary !== "" && step.status === "completed" && (
        <div className="workflow-step-summary">{summary}</div>
      )}
    </div>
  );
});

function RunView({
  state,
  onRespond,
  onCancel,
  onReview,
  onOpenFile,
  onResume,
  focusAction = false,
  onActionFocused,
}: {
  state: WorkflowState;
  onRespond: WorkflowResponder;
  onCancel: () => void;
  onReview: () => void;
  onOpenFile: (path: string) => void;
  onResume: () => void;
  /** Just opened from the palette: focus what it offers next. */
  focusAction?: boolean;
  onActionFocused?: (() => void) | undefined;
}) {
  const [, tick] = useState(0);
  const actions = useRef<HTMLSpanElement>(null);
  const running = state.phase === "running";
  const stopping = running && state.stopping === true;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const elapsed = workflowElapsed(state);
  const approvals = pendingApprovals(state);
  const status = state.interrupted === true ? "interrupted" : state.finished?.status;
  const resumeAt = resumeTarget(state);
  const stoppedAt = interruptedAt(state);
  useEffect(() => {
    if (!focusAction) return;
    actions.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    onActionFocused?.();
  }, [focusAction, onActionFocused]);
  return (
    <div className="workflow-run">
      <div className="workflow-run-head">
        <div className="workflow-run-title">
          <WorkflowIcon size={16} />
          <span title={state.plan.goal.trim()}>{workflowTitle(state.plan.goal)}</span>
        </div>
        <div className="workflow-run-meta">
          <span className="workflow-run-state" role="status" data-status={status ?? "running"}>
            {stopping
              ? "Stopping…"
              : running
                ? approvals > 0
                  ? "Waiting for you"
                  : "Running"
                : RUN_STATUS_LABELS[status ?? "failed"]}
          </span>
          <span>{formatElapsed(elapsed)}</span>
          {state.worktreeInfo !== undefined && (
            <span className="workflow-run-branch">
              on <code title={state.worktreeInfo.branch}>{state.worktreeInfo.branch}</code>
            </span>
          )}
          <span className="workflow-run-actions" ref={actions}>
            {running ? (
              <Button aria-disabled={stopping ? true : undefined} onClick={stopping ? undefined : onCancel}>
                {stopping ? <Loader2 className="spin" size={12} /> : <Square size={12} />}
                {stopping ? "Stopping…" : "Stop"}
              </Button>
            ) : resumeAt !== undefined ? (
              <Button
                onClick={onResume}
                title={`Picks up at ${stepName(state, resumeAt)}; the steps before it aren't run again`}
              >
                <RotateCcw size={12} />
                Resume from {stepName(state, resumeAt)}
              </Button>
            ) : null}
          </span>
        </div>
      </div>

      <StepRail steps={state.steps} {...(state.conflict !== undefined ? { conflict: state.conflict } : {})} />

      <div className="workflow-steps">
        {state.steps.map((step, index) => (
          <div key={step.id}>
            {index > 0 && (
              <div className="workflow-arrow">
                <ArrowDown size={12} />
              </div>
            )}
            <StepCard step={step} stoppedHere={step === stoppedAt} onRespond={onRespond} />
          </div>
        ))}
      </div>

      {state.log.length > 0 && (
        <div className="workflow-log">
          {state.log.map((entry) => (
            <div className="notice" data-level={entry.level} key={entry.id}>
              {entry.stepId !== undefined && (
                <strong>{ROLE_LABELS[state.steps.find((step) => step.id === entry.stepId)?.role ?? "plan"]}: </strong>
              )}
              {entry.text}
            </div>
          ))}
        </div>
      )}

      {state.changes !== undefined && state.changes.length > 0 && (
        <div className="changes workflow-changes">
          <div className="changes-head">
            <span className="changes-toggle">
              <span className="changes-title">
                {/* In a shared folder the diff also holds whatever else changed there meanwhile. */}
                {state.worktreeInfo !== undefined
                  ? `The workflow changed ${state.changes.length} ${state.changes.length === 1 ? "file" : "files"}`
                  : `${state.changes.length} ${state.changes.length === 1 ? "file" : "files"} changed in this folder during the run`}
              </span>
            </span>
            <span className="changes-actions">
              <Button size="sm" variant="ghost" onClick={onReview}>
                <GitCompare size={12} />
                Review & commit
              </Button>
            </span>
          </div>
          <div className="changes-files">
            {state.changes.map((file) => (
              <FileDiffRow file={file} key={file.path} onOpenFile={onOpenFile} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A workflow's pane; hidden with the others while its tab isn't selected. */
export const WorkflowView = memo(
  function WorkflowView(props: Parameters<typeof WorkflowPane>[0]) {
    return (
      <PaneActiveContext.Provider value={props.active}>
        <WorkflowPane {...props} />
      </PaneActiveContext.Provider>
    );
  },
  (prev, next) => {
    if (!prev.active && !next.active) return true;
    const keys = Object.keys(next) as (keyof typeof next)[];
    if (keys.length !== Object.keys(prev).length) return false;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return true;
  },
);

function WorkflowPane({
  tabId,
  state,
  active,
  projectId,
  onResume,
  focusAction,
  onActionFocused,
  onRespond,
  onCancel,
  onReview,
  onOpenFile,
}: {
  tabId: string;
  state: WorkflowState;
  active: boolean;
  projectId: string;
  /** Run a stopped run again from the step it didn't finish. */
  onResume: (tabId: string) => void;
  /** Just opened from the palette: focus the run's next action once it shows. */
  focusAction?: boolean;
  onActionFocused?: (() => void) | undefined;
  onRespond: (
    tabId: string,
    stepId: string,
    requestId: string,
    allow: boolean,
    answers?: Record<string, string[]>,
  ) => void;
  onCancel: (tabId: string) => void;
  onReview: () => void;
  onOpenFile: (tabId: string, path: string) => void;
}) {
  const handleResume = useCallback(() => onResume(tabId), [onResume, tabId]);
  const handleRespond = useCallback<WorkflowResponder>(
    (stepId, requestId, allow, answers) => onRespond(tabId, stepId, requestId, allow, answers),
    [onRespond, tabId],
  );
  const handleCancel = useCallback(() => onCancel(tabId), [onCancel, tabId]);
  const handleOpenFile = useCallback((path: string) => onOpenFile(tabId, path), [onOpenFile, tabId]);
  // A live run is followed like a chat: new steps and output stay in view
  // until the person scrolls up to read something. Hidden panes skip layout.
  const pane = useRef<HTMLDivElement>(null);
  useParkedPane(pane, active);
  const thread = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const following = state.phase === "running";
  useLayoutEffect(() => {
    const node = thread.current;
    if (node && active && following && pinned.current) node.scrollTop = node.scrollHeight;
  }, [active, following, state.steps, state.log]);
  return (
    <div className="chat workflow" data-active={active ? "true" : "false"} ref={pane}>
      <div
        className="thread"
        ref={thread}
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
        }}
      >
        <div className="workflow-inner">
          {state.execution?.workspaceId && <Button size="sm" onClick={() => showMachines({
            section: "Changes", id: state.execution!.connectionId, workspace: state.execution!.workspaceId!, projectId,
          })}>Review workflow copy…</Button>}
          <RunView
            state={state}
            onCancel={handleCancel}
            onOpenFile={handleOpenFile}
            focusAction={focusAction ?? false}
            onActionFocused={onActionFocused}
            onRespond={handleRespond}
            onResume={handleResume}
            onReview={onReview}
          />
        </div>
      </div>
    </div>
  );
}
