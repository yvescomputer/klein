import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, PermissionRequest, PermissionResponse } from "@klein-kit/core";
import type { WorkflowDefinition, WorkflowEvent } from "@klein-kit/orchestrate";
import type { WorkflowUpdate } from "../src/shared/ipc.js";

vi.mock("electron", () => ({ shell: {} }));
vi.mock("../src/main/git.js", () => ({
  addWorktree: vi.fn(),
  Checkpoints: { open: () => Promise.reject(new Error("no git here")) },
}));

/** Stands in for a run: the test drives its approvals and events by hand. */
const runs: Array<{
  ask: (request: PermissionRequest) => Promise<PermissionResponse> | undefined;
  emit: (event: WorkflowEvent) => void;
  finish: () => void;
}> = [];
vi.mock("@klein-kit/orchestrate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@klein-kit/orchestrate")>()),
  runWorkflow: (definition: WorkflowDefinition, options: { onEvent: (event: WorkflowEvent) => void }) =>
    new Promise((resolve) => {
      runs.push({
        ask: (request) => definition.session?.onPermissionRequest?.(request) as Promise<PermissionResponse> | undefined,
        emit: options.onEvent,
        finish: () => resolve({ status: "completed", results: {} }),
      });
    }),
}));

const { Workflows } = await import("../src/main/workflows.js");

/** Where the runs these tests start keep their records. */
const records = mkdtempSync(join(tmpdir(), "klein-wf-approvals-"));

/** The run `start` kicked off, once it reaches orchestrate (after the checkpoint attempt). */
async function started() {
  const before = runs.length;
  await vi.waitFor(() => expect(runs.length).toBeGreaterThan(before));
  return runs.at(-1)!;
}

describe("workflow approvals", () => {
  const plan = {
    goal: "g",
    retries: 0,
    steps: [
      { id: "a", role: "implement" as const, agent: "codex" as const },
      { id: "b", role: "review" as const, agent: "codex" as const },
    ],
  };
  const asked = (stepId: string, request: PermissionRequest): WorkflowEvent =>
    ({ type: "agent", stepId, event: { type: "permission.requested", request } }) as WorkflowEvent;

  it("answers the step that asked, even when another step reused its request id", async () => {
    const workflows = new Workflows("/tmp/wt", records, () => {});
    const { runId } = await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "ask", worktree: false, mcpServers: [],
    });
    const run = await started();
    const build = { id: "0", kind: "shell" as const, title: "run make" };
    const review = { id: "0", kind: "shell" as const, title: "run tests" };
    const buildAnswer = run.ask(build);
    run.emit(asked("implement-1", build));
    const reviewAnswer = run.ask(review);
    run.emit(asked("review-2", review));

    workflows.respond(runId, "review-2", "0", { behavior: "allow" });
    expect(await reviewAnswer).toEqual({ behavior: "allow" });
    workflows.respond(runId, "implement-1", "0", { behavior: "deny" });
    expect(await buildAnswer).toMatchObject({ behavior: "deny" });
    // Answered once; a second answer has nothing to reach.
    expect(workflows.respond(runId, "implement-1", "0", { behavior: "allow" })).toBe(false);
    run.finish();
  });

  it("passes a question's answers through and settles a restarted step's leftovers", async () => {
    const workflows = new Workflows("/tmp/wt", records, () => {});
    const { runId } = await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "read-only", worktree: false, mcpServers: [],
    });
    const run = await started();
    // Read-only refuses tools outright but asks the user its questions.
    expect(await run.ask({ id: "1", kind: "file_edit", title: "edit" })).toMatchObject({ behavior: "deny" });
    const question = { id: "2", kind: "question" as const, title: "Which?" };
    const answered = run.ask(question);
    run.emit(asked("implement-1", question));
    workflows.respond(runId, "implement-1", "2", { behavior: "allow", answers: { which: ["A"] } });
    expect(await answered).toEqual({ behavior: "allow", answers: { which: ["A"] } });

    const again = { id: "3", kind: "question" as const, title: "Again?" };
    const stale = run.ask(again);
    run.emit(asked("implement-1", again));
    run.emit({ type: "step.started", stepId: "implement-1", provider: "codex", attempt: 2 });
    expect(await stale).toMatchObject({ behavior: "deny" });
    run.finish();
  });

  it("leaves out what an agent reports that the user has been told already", async () => {
    const servers = [{ name: "acme-docs", url: "https://mcp.example.test" }];
    const tells = vi.fn((event: AgentEvent) => event.type !== "notice");
    const updates: WorkflowUpdate[] = [];
    const workflows = new Workflows("/tmp/wt", records, (update) => updates.push(update), undefined, undefined, undefined, undefined, tells);
    await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "ask", worktree: false, mcpServers: servers,
    });
    const run = await started();
    const base = { provider: "codex" as const, sessionId: "s", timestamp: 0 };
    run.emit({ type: "agent", stepId: "implement-1", event: { ...base, type: "notice", level: "warning", message: "Sign in" } });
    run.emit({ type: "agent", stepId: "implement-1", event: { ...base, type: "message.delta", text: "Hello" } });
    expect(tells).toHaveBeenCalledWith(expect.objectContaining({ type: "notice" }), servers);
    expect(updates.flatMap((update) => ((update.event as WorkflowEvent | undefined)?.type === "agent" ? [(update.event as Extract<WorkflowEvent, { type: "agent" }>).event.type] : []))).toEqual(["message.delta"]);
    run.finish();
  });

  it("puts what surfaces to the user in modes that don't ask before edits too", async () => {
    const workflows = new Workflows("/tmp/wt", records, () => {});
    const { runId } = await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "accept-edits", worktree: false, mcpServers: [],
    });
    const run = await started();
    const question = { id: "5", kind: "question" as const, title: "Which?" };
    const answered = run.ask(question);
    expect(answered).toBeInstanceOf(Promise);
    run.emit(asked("implement-1", question));
    workflows.respond(runId, "implement-1", "5", { behavior: "allow", answers: { which: ["B"] } });
    expect(await answered).toEqual({ behavior: "allow", answers: { which: ["B"] } });
    run.finish();
  });

  it("denies what a step asked once the step ends, so a late answer can't reach it", async () => {
    const workflows = new Workflows("/tmp/wt", records, () => {});
    const { runId } = await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "ask", worktree: false, mcpServers: [],
    });
    const run = await started();
    const request = { id: "4", kind: "shell" as const, title: "run" };
    const pending = run.ask(request);
    run.emit(asked("implement-1", request));
    run.emit({ type: "step.failed", stepId: "implement-1", error: "boom", willRetry: false });
    expect(await pending).toMatchObject({ behavior: "deny" });
    expect(workflows.respond(runId, "implement-1", "4", { behavior: "allow" })).toBe(false);

    const other = { id: "6", kind: "shell" as const, title: "run" };
    const completed = run.ask(other);
    run.emit(asked("review-2", other));
    run.emit({
      type: "step.completed",
      stepId: "review-2",
      result: { stepId: "review-2", status: "completed", output: "", turns: [], attempts: 1 },
    });
    expect(await completed).toMatchObject({ behavior: "deny" });
    run.finish();
  });

  it("answers what is still waiting when the run is cancelled", async () => {
    const workflows = new Workflows("/tmp/wt", records, () => {});
    const { runId } = await workflows.start({
      projectId: "p", projectPath: "/tmp/p", projectName: "p", plan, mode: "ask", worktree: false, mcpServers: [],
    });
    const run = await started();
    const pending = run.ask({ id: "9", kind: "shell", title: "run" });
    workflows.cancel(runId);
    expect(await pending).toEqual({ behavior: "deny", message: "the workflow was cancelled" });
    run.finish();
  });
});
