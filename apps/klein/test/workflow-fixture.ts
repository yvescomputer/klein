import type { WorkflowStarted } from "../src/shared/ipc.js";
import type { WorkflowState } from "../src/renderer/workflow-state.js";

export function workflowRun(run?: WorkflowStarted): WorkflowState {
  const steps = run?.steps ?? [{ id: "s1", role: "implement" as const }];
  return {
    phase: run ? "running" : "done",
    runId: run?.runId ?? "run-1",
    cwd: run?.cwd ?? "/work/p1",
    go: run?.go ?? 1,
    startedAt: Date.now(),
    plan: { goal: "Ship it", retries: 1, steps: steps.map(step => ({ ...step, agent: "auto" })) },
    mode: "accept-edits",
    worktree: false,
    steps: steps.map(step => ({ ...step, status: "pending", attempt: 0, items: [] })),
    log: [],
  };
}
