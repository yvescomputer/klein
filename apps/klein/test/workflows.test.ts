import { describe, expect, it, vi } from "vitest";
import type { WorkflowUpdate } from "../src/shared/ipc.js";
import { workflowRun } from "./workflow-fixture.js";

vi.mock("electron", () => ({ shell: {} }));

const { build } = await import("../src/main/workflows.js");

describe("workflow plans", () => {
  it("chains steps and aims reviews at the latest build", () => {
    const definition = build({
      goal: "Add dark mode\nwith a toggle",
      retries: 2,
      steps: [
        { id: "a", role: "plan", agent: "claude" },
        { id: "b", role: "implement", agent: "codex" },
        { id: "c", role: "review", agent: "auto" },
        { id: "d", role: "verify", agent: "auto", command: "pnpm test" },
      ],
    });
    expect(definition.name).toBe("Add dark mode");
    expect(definition.steps.map((step) => [step.id, step.dependsOn])).toEqual([
      ["plan-1", []],
      ["implement-2", ["plan-1"]],
      ["review-3", ["implement-2"]],
      ["verify-4", ["review-3"]],
    ]);
    expect(definition.steps[1]?.agent).toEqual({ provider: "codex" });
    expect(definition.steps[2]).toMatchObject({ target: "implement-2", agent: "auto", retries: 2 });
    expect(definition.steps[3]).toMatchObject({ command: "pnpm test" });
  });

  it("rejects plans that can't run", () => {
    expect(() => build({ goal: " ", retries: 1, steps: [{ id: "x", role: "plan", agent: "auto" }] })).toThrow(/Describe/);
    expect(() => build({ goal: "g", retries: 1, steps: [{ id: "x", role: "review", agent: "auto" }] })).toThrow(/build step/);
    expect(() => build({ goal: "g", retries: 1, steps: [{ id: "x", role: "verify", agent: "auto" }] })).toThrow(/command/);
  });

  it("never lets an unknown agent name through", () => {
    const definition = build({
      goal: "g",
      retries: 1,
      steps: [{ id: "x", role: "implement", agent: "/bin/evil" as never }],
    });
    expect(definition.steps[0]?.agent).toBe("auto");
  });
});

const {
  applyWorkflowUpdate,
  pendingApprovals,
  plainSummary,
  restoredWorkflow,
  workflowTitle,
} = await import("../src/renderer/workflow-state.js");
const { Workflows } = await import("../src/main/workflows.js");
const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

function running() {
  return workflowRun({
    runId: "11111111-2222-3333-4444-555555555555",
    cwd: "/tmp/x",
    go: 1,
    steps: [
      { id: "implement-1", role: "implement" },
      { id: "review-2", role: "review", target: "implement-1" },
      { id: "verify-3", role: "verify", command: "pnpm test" },
    ],
  });
}

function fold(state: ReturnType<typeof running>, events: unknown[]) {
  return events.reduce<ReturnType<typeof running>>(
    (current, event) => applyWorkflowUpdate(current, { runId: current.runId!, event }),
    state,
  );
}

const permission = (id: string) => ({
  type: "agent",
  stepId: "implement-1",
  event: { type: "permission.requested", request: { id, kind: "command", title: "Run ls", command: "ls" } },
});

describe("workflow state", () => {
  it("leaves no step failed when a review asks for changes once and then approves", () => {
    const state = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      { type: "step.completed", stepId: "implement-1", result: { output: "", attempts: 1 } },
      { type: "step.started", stepId: "review-2", provider: "claude", attempt: 1 },
      {
        type: "review.verdict",
        stepId: "review-2",
        target: "implement-1",
        verdict: { verdict: "revise", notes: "more" },
        willRetry: true,
      },
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 2 },
      { type: "step.completed", stepId: "implement-1", result: { output: "", attempts: 2 } },
      { type: "step.started", stepId: "review-2", provider: "claude", attempt: 2 },
      { type: "review.verdict", stepId: "review-2", target: "implement-1", verdict: { verdict: "approve" }, willRetry: false },
      { type: "step.completed", stepId: "review-2", result: { output: "", attempts: 2 } },
      { type: "verify.started", stepId: "verify-3", attempt: 1 },
      { type: "verify.result", stepId: "verify-3", passed: true, output: "ok", willRetry: false },
      { type: "step.completed", stepId: "verify-3", result: { output: "ok", attempts: 1 } },
    ]);
    const done = applyWorkflowUpdate(state, { runId: state.runId!, finished: { status: "completed" } });
    expect(done.steps.map((step) => step.status)).toEqual(["completed", "completed", "completed"]);
    expect(done.log.map((entry) => entry.text)).toEqual([
      "Asked for changes; Build runs again.",
      "Approved the work.",
      "Tests passed.",
    ]);
  });

  it("keeps a file overlap on the rail until the run ends", () => {
    const found = fold(running(), [
      { type: "conflict.detected", steps: ["implement-1", "review-2"], paths: ["auth.ts"] },
      { type: "conflict.detected", steps: ["implement-1", "verify-3"], paths: ["auth.ts", "middleware.ts"] },
    ]);
    expect(found.conflict).toEqual({
      steps: ["implement-1", "review-2", "verify-3"],
      paths: ["auth.ts", "middleware.ts"],
    });
    expect(found.log.at(-1)?.text).toContain("middleware.ts");
    const done = applyWorkflowUpdate(found, { runId: found.runId!, finished: { status: "completed" } });
    expect(done.conflict).toBeUndefined();
  });

  it("shows a test step running while its command runs", () => {
    const state = fold(running(), [{ type: "verify.started", stepId: "verify-3", attempt: 1 }]);
    expect(state.steps[2]).toMatchObject({ status: "running", attempt: 1 });
  });

  it("promises a repair only when one follows", () => {
    const state = fold(running(), [
      { type: "verify.result", stepId: "verify-3", passed: false, output: "x", willRetry: true },
      { type: "verify.result", stepId: "verify-3", passed: false, output: "x", willRetry: false },
      { type: "step.failed", stepId: "verify-3", error: "verification still failing after repair attempts", willRetry: false },
    ]);
    // The card says why it failed; the log only what happened next.
    expect(state.log.map((entry) => entry.text)).toEqual(["Tests failed; an agent is fixing them."]);
    expect(state.steps[2]).toMatchObject({ status: "failed", error: "Verification still failing after repair attempts" });
  });

  it("names steps by their role in failure reasons", () => {
    const error = "implement-1 failed after the review asked for changes: claude stopped early";
    const state = fold(running(), [{ type: "step.failed", stepId: "review-2", error, willRetry: false }]);
    const copy = "Build failed after the review asked for changes: claude stopped early";
    expect(state.steps[1]).toMatchObject({ status: "failed", error: copy });
  });

  it("shows no approval cards for the requests a read-only step denies itself", () => {
    const state = fold(running(), [
      { ...permission("p1"), stepId: "review-2" },
      { type: "agent", stepId: "review-2", event: { type: "permission.resolved", requestId: "p1", behavior: "deny" } },
      permission("p2"),
    ]);
    expect(state.steps[1]?.items).toEqual([]);
    expect(pendingApprovals(state)).toBe(1);
  });

  it("settles every step and approval when the run is stopped", () => {
    const state = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      permission("p1"),
      { type: "workflow.canceled" },
    ]);
    expect(pendingApprovals(state)).toBe(1);
    const done = applyWorkflowUpdate(state, { runId: state.runId!, finished: { status: "canceled" } });
    expect(done.steps.map((step) => step.status)).toEqual(["skipped", "skipped", "skipped"]);
    expect(pendingApprovals(done)).toBe(0);
    expect(done.log.map((entry) => entry.text)).toEqual(["The workflow was stopped."]);
  });

  it("reopens a saved run settled, and marks one Klein quit during as stopped", () => {
    const mid = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      permission("p1"),
    ]);
    const saved = JSON.parse(JSON.stringify(mid)) as unknown;
    const reopened = restoredWorkflow(saved)!;
    expect(reopened.phase).toBe("done");
    expect(reopened.finished).toEqual({ status: "canceled", error: "Klein closed while the workflow was running." });
    expect(reopened.steps.map((step) => step.status)).toEqual(["skipped", "skipped", "skipped"]);
    expect(pendingApprovals(reopened)).toBe(0);
    expect(restoredWorkflow({ nope: true })).toBeUndefined();
  });

  it("dates a stopped run's end by when it was last saved", () => {
    const mid = fold(running(), [{ type: "verify.started", stepId: "verify-3", attempt: 1 }]);
    const savedAt = mid.startedAt! + 90_000;
    const reopened = restoredWorkflow(JSON.parse(JSON.stringify({ ...mid, savedAt })) as unknown)!;
    expect(reopened.endedAt).toBe(savedAt);
  });
});

describe("workflow records", () => {
  const runId = "11111111-2222-3333-4444-555555555555";

  it("keep a finished run's folder and view across a relaunch, until forgotten", () => {
    const dir = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ runId, projectId: "p", cwd: "/work" }));
      const workflows = new Workflows(join(dir, "worktrees"), dir, () => {});
      expect(workflows.dir(runId, "p")).toBe("/work");
      expect(workflows.dir(runId, "other")).toBeUndefined();

      workflows.save(runId, {
        runId,
        plan: { goal: "g", retries: 0, steps: [] },
        steps: [{ id: "s", items: [{ kind: "tool", status: "running" }] }],
      });
      const view = workflows.load([runId])[runId]?.state as { steps: { items: { status: string }[] }[] };
      expect(view.steps[0]?.items[0]?.status).toBe("canceled");

      // Kept with its tab closed, while its project is.
      workflows.prune(new Set(), new Set(["p"]));
      expect(workflows.dir(runId, "p")).toBe("/work");
      workflows.prune(new Set([runId]), new Set());
      expect(workflows.dir(runId, "p")).toBe("/work");
      workflows.prune(new Set(), new Set());
      expect(workflows.dir(runId, "p")).toBeUndefined();
      expect(workflows.respond(runId, "step", "nothing", { behavior: "allow" })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const say = (stepId: string, text: string) => ({
  type: "agent",
  stepId,
  event: { type: "message.completed", text },
});

describe("workflow passes", () => {
  it("clears a review's verdict when it starts over, and its notes once it approves", () => {
    const revised = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      say("implement-1", "built"),
      { type: "step.completed", stepId: "implement-1", result: { output: "", attempts: 1 } },
      { type: "step.started", stepId: "review-2", provider: "claude", attempt: 1 },
      say("review-2", "VERDICT: REVISE"),
      {
        type: "review.verdict",
        stepId: "review-2",
        target: "implement-1",
        verdict: { verdict: "revise", notes: "handle errors" },
        willRetry: true,
      },
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 2 },
      say("implement-1", "rebuilt"),
      { type: "step.completed", stepId: "implement-1", result: { output: "", attempts: 2 } },
      { type: "step.started", stepId: "review-2", provider: "claude", attempt: 2 },
    ]);
    const review = revised.steps[1]!;
    expect(review.verdict).toBeUndefined();
    expect(review.notes).toBeUndefined();
    // Each pass is marked off from the one before.
    const lines = (stepIndex: number) =>
      revised.steps[stepIndex]!.items.map((item) => (item.kind === "notice" ? `— ${item.message}` : item.kind));
    expect(lines(0)).toEqual(["assistant", "— Pass 2: making the review's changes", "assistant"]);
    expect(lines(1)).toEqual(["assistant", "— Pass 2: reviewing the changes"]);

    const approved = fold(revised, [
      { type: "review.verdict", stepId: "review-2", target: "implement-1", verdict: { verdict: "approve" }, willRetry: false },
    ]);
    expect(approved.steps[1]).toMatchObject({ verdict: "approve" });
    expect(approved.steps[1]?.notes).toBeUndefined();
  });

  it("says a test step's agent is there to fix what failed", () => {
    const state = fold(running(), [
      { type: "verify.started", stepId: "verify-3", attempt: 1 },
      { type: "verify.result", stepId: "verify-3", passed: false, output: "x", willRetry: true },
      { type: "step.started", stepId: "verify-3", provider: "codex", attempt: 1 },
    ]);
    expect(state.steps[2]?.items).toMatchObject([{ kind: "notice", message: "Fixing what the tests caught" }]);
  });

  it("keeps what each pass was asked", () => {
    const state = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      { type: "step.prompt", stepId: "implement-1", prompt: "Build it" },
      { type: "step.prompt", stepId: "implement-1", prompt: "Build it\n\nfix", feedback: "fix" },
    ]);
    expect(state.steps[0]?.prompts).toEqual([
      { text: "Build it", at: 0 },
      { text: "Build it\n\nfix", at: 0 },
    ]);
  });

  it("logs a failure that stops the run once, as what happened to the run", () => {
    const failure = { type: "agent", stepId: "implement-1", event: { type: "turn.failed", error: { code: "X", message: "Not signed in" } } };
    const state = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      failure,
      { type: "step.failed", stepId: "implement-1", error: "Not signed in", willRetry: true },
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 2 },
      failure,
      { type: "step.failed", stepId: "implement-1", error: "Not signed in", willRetry: false },
      { type: "step.skipped", stepId: "review-2", reason: "dependency failed" },
      { type: "step.skipped", stepId: "verify-3", reason: "dependency failed" },
      { type: "workflow.failed", error: "one or more steps failed" },
    ]);
    expect(state.log.map((entry) => entry.text)).toEqual([
      "That attempt failed; trying again.",
      "Stopped after Build failed; Review and Test didn't run.",
    ]);
    expect(state.steps.map((step) => step.status)).toEqual(["failed", "skipped", "skipped"]);
    expect(state.steps[0]?.items.map((item) => (item.kind === "notice" ? item.message : item.kind))).toEqual([
      "Not signed in",
      "Attempt 2, after the last one failed",
      "Not signed in",
    ]);
  });

  it("clears Stopping once the run ends", () => {
    const stopping = { ...running(), stopping: true };
    const done = applyWorkflowUpdate(stopping, { runId: stopping.runId!, finished: { status: "canceled" } });
    expect(done.stopping).toBeUndefined();
  });
});

describe("workflow titles", () => {
  it("titles a run by the goal's first line with words on it", () => {
    expect(workflowTitle("\n  \nAdd a toggle\nmore")).toBe("Add a toggle");
    expect(workflowTitle("## Dark mode\n")).toBe("Dark mode");
    expect(workflowTitle(" \n")).toBe("Workflow");
  });
});

describe("plainSummary", () => {
  it("reads a Markdown reply as one plain line", () => {
    expect(
      plainSummary("## Plan\n\n1. Add a `theme` field to **UserSettings**.\n2. See [the docs](https://x.y).\n\nMore later."),
    ).toBe("Add a theme field to UserSettings. See the docs.");
    expect(plainSummary("## Only a heading")).toBe("Only a heading");
    expect(plainSummary("1. Add a `theme` field to **UserSettings**.\n2. See [the docs](https://x.y) _now_.")).toBe(
      "Add a theme field to UserSettings. See the docs now.",
    );
    expect(plainSummary("```ts\nconst a = 1;\n```\n\n> Done: it *works*.")).toBe("Done: it works.");
    expect(plainSummary("snake_case_name stays")).toBe("snake_case_name stays");
    expect(plainSummary("VERDICT: APPROVE\n\nLooks right.")).toBe("Looks right.");
    expect(plainSummary("**VERDICT: REVISE** — the empty case throws.\nAdd a guard.")).toBe(
      "the empty case throws. Add a guard.",
    );
  });
});

describe("workflow worktrees", () => {
  const runId = "22222222-3333-4444-5555-666666666666";

  it("finds a finished run's worktree from its record, and removes it on forget only when nothing is left in it", async () => {
    const { addWorktree, git } = await import("../src/main/git.js");
    const { existsSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "klein-wf-repo-"));
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    const commit = ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q"];
    try {
      await git(root, ["init", "-q", "-b", "main"]);
      await git(root, [...commit, "--allow-empty", "-m", "init"]);
      const clean = await addWorktree(root, join(records, "clean"), "klein/workflow-clean");
      const dirty = await addWorktree(root, join(records, "dirty"), "klein/workflow-dirty");
      const committed = await addWorktree(root, join(records, "committed"), "klein/workflow-committed");
      writeFileSync(join(dirty.path, "wip.txt"), "unsaved\n");
      await git(committed.path, [...commit, "--allow-empty", "-m", "work"]);
      const record = (id: string, path: string, branch: string) =>
        writeFileSync(
          join(records, `${id}.json`),
          JSON.stringify({ runId: id, projectId: "p", cwd: path, projectPath: root, worktree: { path, branch, base: "main" } }),
        );
      const dirtyId = "33333333-4444-5555-6666-777777777777";
      const committedId = "44444444-5555-6666-7777-888888888888";
      const olderId = "55555555-6666-7777-8888-999999999999";
      record(runId, clean.path, "klein/workflow-clean");
      record(dirtyId, dirty.path, "klein/workflow-dirty");
      record(committedId, committed.path, "klein/workflow-committed");
      // Saved before records kept the worktree: only the renderer's view has it.
      writeFileSync(
        join(records, `${olderId}.json`),
        JSON.stringify({
          runId: olderId,
          projectId: "p",
          cwd: committed.path,
          state: { worktreeInfo: { path: committed.path, branch: "klein/workflow-committed", base: "main" } },
        }),
      );
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});

      expect(workflows.worktree(runId, "p")).toMatchObject({ branch: "klein/workflow-clean", base: "main" });
      expect(workflows.worktree(runId, "other")).toBeUndefined();
      expect(workflows.worktree(olderId, "p")).toMatchObject({ branch: "klein/workflow-committed", base: "main" });

      await workflows.forget(runId);
      await workflows.forget(dirtyId);
      await workflows.forget(committedId);
      expect(existsSync(clean.path)).toBe(false);
      // Work is never thrown away with a closed tab, uncommitted or not yet merged.
      expect(existsSync(join(dirty.path, "wip.txt"))).toBe(true);
      expect(existsSync(committed.path)).toBe(true);
      expect(workflows.worktree(runId, "p")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  });

  it("sets a new worktree up before the first step, and goes on when that fails", async () => {
    const { git } = await import("../src/main/git.js");
    const root = mkdtempSync(join(tmpdir(), "klein-wf-repo-"));
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      await git(root, ["init", "-q", "-b", "main"]);
      await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
      const updates: WorkflowUpdate[] = [];
      const workflows = new Workflows(join(records, "worktrees"), records, (update) => updates.push(update));
      const finished = () =>
        new Promise<void>((resolve) => {
          const check = setInterval(() => {
            if (updates.some((update) => update.finished !== undefined)) {
              clearInterval(check);
              resolve();
            }
          }, 20);
        });
      // The Test step passes only if the setup ran first, in the worktree.
      const plan = { goal: "check", retries: 0, steps: [{
        id: "t", role: "verify" as const, agent: "auto" as const,
        command: `node -e "if (!require('fs').statSync('prepared').isFile()) process.exit(1)"`,
      }] };
      const prepared: string[] = [];
      const starting = workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan,
        mode: "accept-edits",
        worktree: true,
        mcpServers: [],
        prepare: async (cwd, note) => {
          prepared.push(cwd);
          writeFileSync(join(cwd, "prepared"), "");
          note("Set up.");
          note("Something to look at.", "warning");
        },
      });
      // In use while it's still being cut, before the run is on record.
      const cutting = workflows.folders();
      expect(cutting).toHaveLength(1);
      expect(cutting[0]).toMatch(/demo-wf-[0-9a-f]{8}$/);
      const run = await starting;
      expect(run.cwd).toBe(cutting[0]);
      expect(workflows.folders()).toEqual([run.cwd]);
      await finished();
      expect(prepared).toEqual([run.cwd]);
      expect(updates.filter((update) => update.note !== undefined)).toEqual([
        { runId: run.runId, go: run.go, note: "Set up." },
        { runId: run.runId, go: run.go, note: "Something to look at.", noteLevel: "warning" },
      ]);
      expect(updates.at(-1)?.finished?.status).toBe("completed");

      updates.length = 0;
      await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan: { ...plan, steps: [{ ...plan.steps[0]!, command: 'node -e "process.exit(0)"' }] },
        mode: "accept-edits",
        worktree: true,
        mcpServers: [],
        prepare: () => Promise.reject(new Error("no space left")),
      });
      await finished();
      expect(updates.find((update) => update.note !== undefined)).toMatchObject({
        note: "Couldn't set up the worktree: no space left",
        noteLevel: "warning",
      });
      expect(updates.at(-1)?.finished?.status).toBe("completed");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 20_000);

  it("lets a run wind down before it drops it", async () => {
    const { git } = await import("../src/main/git.js");
    const { existsSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "klein-wf-repo-"));
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      await git(root, ["init", "-q", "-b", "main"]);
      await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
      const updates: WorkflowUpdate[] = [];
      let testing = () => {};
      const started = new Promise<void>((resolve) => (testing = resolve));
      const workflows = new Workflows(join(records, "worktrees"), records, (update) => {
        updates.push(update);
        if ((update.event as { type?: string } | undefined)?.type === "verify.started") testing();
      });
      const run = await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        // A Test step that only waits: nothing to stop it but the run's end.
        plan: { goal: "wait", retries: 0, steps: [{ id: "t", role: "verify", agent: "auto", command: 'node -e "setTimeout(() => {}, 30000)"' }] },
        mode: "accept-edits",
        worktree: true,
        mcpServers: [],
      });
      await started;
      await workflows.forget(run.runId);
      expect(updates.at(-1)?.finished?.status).toBe("canceled");
      expect(existsSync(join(records, `${run.runId}.json`))).toBe(false);
      expect(existsSync(run.worktree!.path)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("kept runs", () => {
  const node = (script: string) => `node -e "${script}"`;
  // Passes, leaving a file named fixed, once a file named ok is in the folder.
  const needsOk = node("const fs = require('fs'); if (!fs.existsSync('ok')) process.exit(1); fs.writeFileSync('fixed', '')");
  const plan = {
    goal: "Ship it",
    retries: 0,
    steps: [
      { id: "a", role: "verify" as const, agent: "auto" as const, command: node("require('fs').appendFileSync('ran', 'x')") },
      { id: "b", role: "verify" as const, agent: "auto" as const, command: needsOk },
    ],
  };

  async function repo() {
    const { git } = await import("../src/main/git.js");
    const root = mkdtempSync(join(tmpdir(), "klein-wf-repo-"));
    await git(root, ["init", "-q", "-b", "main"]);
    await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
    return root;
  }

  function track(records: string) {
    const updates: WorkflowUpdate[] = [];
    const waiters: (() => void)[] = [];
    const workflows = new Workflows(join(records, "worktrees"), records, (update) => {
      updates.push(update);
      if (update.finished !== undefined) for (const wake of waiters.splice(0)) wake();
    });
    const finished = () => new Promise<void>((resolve) => waiters.push(resolve));
    return { workflows, updates, finished };
  }

  it("are kept once they end, and resume from the step that failed without running the others again", async () => {
    const { readFileSync, writeFileSync: write } = await import("node:fs");
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      const { workflows, updates, finished } = track(records);
      const ended = finished();
      const run = await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan,
        mode: "accept-edits",
        worktree: false,
        mcpServers: [],
      });
      await ended;
      expect(updates.at(-1)?.finished?.status).toBe("failed");
      const [failed] = workflows.list();
      expect(failed).toMatchObject({
        runId: run.runId,
        projectId: "p",
        status: "failed",
        resumeFrom: "verify-2",
        plan: { goal: "Ship it" },
      });
      expect(failed?.steps.map((step) => step.status)).toEqual(["completed", "failed"]);
      // Closing its tab keeps it.
      await workflows.close(run.runId);
      expect(workflows.list().map((entry) => entry.runId)).toEqual([run.runId]);

      write(join(root, "ok"), "");
      updates.length = 0;
      const again = finished();
      const resumed = await workflows.resume(run.runId, { projectPath: root, projectName: "demo", mcpServers: [] });
      expect(resumed).toMatchObject({ runId: run.runId, cwd: root, from: "verify-2" });
      expect(workflows.list()[0]?.status).toBe("running");
      await again;
      expect(updates.at(-1)?.finished?.status).toBe("completed");
      const started = updates.flatMap((update) => {
        const event = update.event as { type?: string; stepId?: string } | undefined;
        return event?.type === "verify.started" ? [event.stepId] : [];
      });
      expect(started).toEqual(["verify-2"]);
      // The first step ran once, in the first go.
      expect(readFileSync(join(root, "ran"), "utf8")).toBe("x");
      // The diff covers both goes, and not what was done between them.
      const changed = updates.flatMap((update) => update.changes ?? []).map((file) => file.path);
      expect(changed.sort()).toEqual(["fixed", "ran"]);
      const [done] = workflows.list();
      expect(done?.status).toBe("completed");
      expect(done?.resumeFrom).toBeUndefined();
      await expect(workflows.resume(run.runId, { projectPath: root, projectName: "demo", mcpServers: [] })).rejects.toThrow(
        /already finished/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("check a deleted worktree's branch out again to resume in", async () => {
    const { git } = await import("../src/main/git.js");
    const { existsSync } = await import("node:fs");
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      const { workflows, finished } = track(records);
      const ended = finished();
      const run = await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan,
        mode: "accept-edits",
        worktree: true,
        mcpServers: [],
      });
      await ended;
      const worktree = run.worktree!;
      // The fix is committed on the run's branch, then its worktree is deleted.
      writeFileSync(join(worktree.path, "ok"), "");
      await git(worktree.path, ["add", "ok"]);
      await git(worktree.path, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fix"]);
      rmSync(worktree.path, { recursive: true, force: true });

      const again = finished();
      const resumed = await workflows.resume(run.runId, { projectPath: root, projectName: "demo", mcpServers: [] });
      expect(resumed.worktree?.branch).toBe(worktree.branch);
      expect(existsSync(join(resumed.cwd, "ok"))).toBe(true);
      await again;
      expect(workflows.list()[0]?.status).toBe("completed");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("run every step from the first that didn't finish again, even one an earlier pass completed", async () => {
    const { readFileSync } = await import("node:fs");
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    const runId = "88888888-9999-0000-1111-222222222222";
    try {
      const step = (n: number) => ({ id: String(n), role: "verify" as const, agent: "auto" as const, command: node(`require('fs').appendFileSync('ran', '${n}')`) });
      const chain = { goal: "Ship it", retries: 0, steps: [step(1), step(2), step(3)] };
      // The first step failed after a pass in which the second had passed; the third never ran.
      writeFileSync(
        join(records, `${runId}.json`),
        JSON.stringify({
          runId,
          projectId: "p",
          cwd: root,
          projectPath: root,
          plan: chain,
          mode: "accept-edits",
          status: "failed",
          startedAt: 1,
          endedAt: 2,
          steps: [
            { id: "verify-1", role: "verify", command: chain.steps[0]!.command, status: "failed" },
            { id: "verify-2", role: "verify", command: chain.steps[1]!.command, status: "completed", output: "passed before" },
            { id: "verify-3", role: "verify", command: chain.steps[2]!.command, status: "skipped" },
          ],
        }),
      );
      const { workflows, updates, finished } = track(records);
      const ended = finished();
      const resumed = await workflows.resume(runId, { projectPath: root, projectName: "demo", mcpServers: [] });
      expect(resumed.from).toBe("verify-1");
      // What main holds agrees with what the tab shows: none of them done yet.
      expect(workflows.list()[0]?.steps.map((entry) => entry.status)).toEqual(["pending", "pending", "pending"]);
      await ended;
      expect(updates.at(-1)?.finished?.status).toBe("completed");
      expect(readFileSync(join(root, "ran"), "utf8")).toBe("123");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("resume a run whose tab is still closing only once its worktree is settled", async () => {
    const { existsSync } = await import("node:fs");
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    // Its one step waits until this exists; it lives outside the worktree, which stays clean.
    const go = join(records, "go");
    try {
      const { workflows, updates, finished } = track(records);
      let testing = () => {};
      const waiting = new Promise<void>((resolve) => (testing = resolve));
      const off = setInterval(() => {
        if (updates.some((update) => (update.event as { type?: string } | undefined)?.type === "verify.started")) testing();
      }, 20);
      const run = await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan: {
          goal: "wait",
          retries: 0,
          steps: [
            {
              id: "t",
              role: "verify",
              agent: "auto",
              // Pass the marker as data so Windows path separators aren't JS escapes.
              command: `node -e "if (require('fs').existsSync(process.argv[1])) process.exit(0); setTimeout(() => {}, 30000)" "${go}"`,
            },
          ],
        },
        mode: "accept-edits",
        worktree: true,
        mcpServers: [],
      });
      await waiting;
      clearInterval(off);
      const stopped = finished();
      // Its tab closes mid-run, and it is reopened and resumed while it winds down.
      const closing = workflows.close(run.runId);
      writeFileSync(go, "");
      const again = new Promise<void>((resolve) => {
        void stopped.then(() => finished().then(resolve));
      });
      const resumed = await workflows.resume(run.runId, { projectPath: root, projectName: "demo", mcpServers: [] });
      await closing;
      await again;
      expect(updates.at(-1)?.finished?.status).toBe("completed");
      expect(updates.at(-1)?.go).toBe(resumed.go);
      expect(existsSync(resumed.cwd)).toBe(true);
      expect(workflows.list()[0]).toMatchObject({ runId: run.runId, status: "completed" });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("mark a run Klein quit during as interrupted, to resume", async () => {
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      const { workflows, updates } = track(records);
      let testing = () => {};
      const waiting = new Promise<void>((resolve) => (testing = resolve));
      const off = setInterval(() => {
        if (updates.some((update) => (update.event as { stepId?: string } | undefined)?.stepId === "verify-2")) testing();
      }, 20);
      await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan: { ...plan, steps: [plan.steps[0]!, { ...plan.steps[1]!, command: node("setTimeout(() => {}, 30000)") }] },
        mode: "accept-edits",
        worktree: false,
        mcpServers: [],
      });
      await waiting;
      clearInterval(off);
      await workflows.cancelAll();
      expect(updates.at(-1)?.finished).toMatchObject({ status: "canceled", interrupted: true });
      expect(workflows.list()[0]).toMatchObject({ status: "interrupted", resumeFrom: "verify-2" });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("keep a run that had already ended when Klein quit the way it ended", async () => {
    const root = await repo();
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      const updates: WorkflowUpdate[] = [];
      let ended = () => {};
      const finished = new Promise<void>((resolve) => (ended = resolve));
      let quit: Promise<void> | undefined;
      const workflows = new Workflows(join(records, "worktrees"), records, (update) => {
        updates.push(update);
        // Quitting just as its last step is done, before its files are diffed.
        if ((update.event as { type?: string } | undefined)?.type === "workflow.completed") quit = workflows.cancelAll();
        if (update.finished !== undefined) ended();
      });
      const run = await workflows.start({
        projectId: "p",
        projectPath: root,
        projectName: "demo",
        plan: { ...plan, steps: [plan.steps[0]!] },
        mode: "accept-edits",
        worktree: false,
        mcpServers: [],
      });
      await finished;
      await quit;
      expect(updates.at(-1)?.finished).toEqual({ status: "completed" });
      expect(workflows.list()[0]).toMatchObject({ runId: run.runId, status: "completed" });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  }, 30_000);

  it("call a run left going by a Klein that died interrupted, and an older one not resumable", () => {
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    const crashed = "66666666-7777-8888-9999-000000000000";
    const older = "77777777-8888-9999-0000-111111111111";
    try {
      writeFileSync(
        join(records, `${crashed}.json`),
        JSON.stringify({
          runId: crashed,
          projectId: "p",
          cwd: "/work",
          plan: { goal: "g", retries: 0, steps: [{ id: "x", role: "implement", agent: "auto" }] },
          mode: "ask",
          status: "running",
          startedAt: 2,
          steps: [{ id: "implement-1", role: "implement", status: "running" }],
        }),
      );
      writeFileSync(
        join(records, `${older}.json`),
        JSON.stringify({
          runId: older,
          projectId: "p",
          cwd: "/work",
          state: { phase: "done", plan: { goal: "old", retries: 0, steps: [] }, finished: { status: "failed" }, startedAt: 1, steps: [] },
        }),
      );
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});
      const [first, second] = workflows.list();
      expect(first).toMatchObject({ runId: crashed, status: "interrupted", resumeFrom: "implement-1" });
      expect(second).toMatchObject({ runId: older, status: "failed", plan: { goal: "old" } });
      expect(second?.resumeFrom).toBeUndefined();
    } finally {
      rmSync(records, { recursive: true, force: true });
    }
  });
});

describe("keeping runs", () => {
  const plan = { goal: "g", retries: 0, steps: [{ id: "x", role: "implement" as const, agent: "auto" as const }] };
  const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const record = (dir: string, runId: string, fields: Record<string, unknown>) =>
    writeFileSync(
      join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        projectId: "p",
        cwd: "/work",
        plan,
        mode: "ask",
        status: "failed",
        steps: [{ id: "implement-1", role: "implement", status: "failed" }],
        ...fields,
      }),
    );

  it("prune each project down to its most recently active runs, sparing open tabs", async () => {
    const { existsSync } = await import("node:fs");
    const { MAX_KEPT_RUNS } = await import("../src/main/workflows.js");
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      // 52 runs of one project, run n started at n; the oldest start was resumed today.
      for (let n = 1; n <= MAX_KEPT_RUNS + 2; n += 1) record(records, id(n), { startedAt: n, endedAt: n + 0.5 });
      record(records, id(1), { startedAt: 1, endedAt: 1_000 });
      // Another project's one run, and an old run a tab still shows.
      record(records, id(100), { projectId: "q", startedAt: 0 });
      record(records, id(101), { startedAt: 0 });
      // A view whose record is gone.
      writeFileSync(join(records, `${id(102)}.view.json`), "{}");
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});
      workflows.prune(new Set([id(101)]), new Set(["p", "q"]));
      const kept = (n: number) => existsSync(join(records, `${id(n)}.json`));
      // Run 1 is the most recently active; runs 2 and 3 are the oldest beyond the cap.
      expect(kept(1)).toBe(true);
      expect(kept(2)).toBe(false);
      expect(kept(3)).toBe(false);
      for (let n = 4; n <= MAX_KEPT_RUNS + 2; n += 1) expect(kept(n)).toBe(true);
      expect(kept(100)).toBe(true);
      expect(kept(101)).toBe(true);
      expect(existsSync(join(records, `${id(102)}.view.json`))).toBe(false);
      const listed = workflows.list().map((run) => run.runId);
      expect(listed).toHaveLength(MAX_KEPT_RUNS + 2);
      expect(listed[0]).toBe(id(1));
      // A project that's gone takes its runs with it.
      workflows.prune(new Set(), new Set(["p"]));
      expect(kept(100)).toBe(false);
    } finally {
      rmSync(records, { recursive: true, force: true });
    }
  });

  it("list runs from memory once read, kept current by their own writes", () => {
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      record(records, id(1), { startedAt: 1 });
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});
      expect(workflows.list().map((run) => run.runId)).toEqual([id(1)]);
      // Written behind its back: not read again.
      record(records, id(2), { startedAt: 2 });
      expect(workflows.list().map((run) => run.runId)).toEqual([id(1)]);
      void workflows.forget(id(1));
      expect(workflows.list()).toEqual([]);
    } finally {
      rmSync(records, { recursive: true, force: true });
    }
  });

  it("offer no resume for a run whose steps no longer line up with its plan", () => {
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      record(records, id(1), { startedAt: 1, steps: [{ id: "review-1", role: "review", status: "failed" }] });
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});
      const [run] = workflows.list();
      expect(run?.status).toBe("failed");
      expect(run?.resumeFrom).toBeUndefined();
    } finally {
      rmSync(records, { recursive: true, force: true });
    }
  });

  it("close a run's tab: an empty worktree goes, one with work in it stays", async () => {
    const { addWorktree, git } = await import("../src/main/git.js");
    const { existsSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "klein-wf-repo-"));
    const records = mkdtempSync(join(tmpdir(), "klein-wf-"));
    try {
      await git(root, ["init", "-q", "-b", "main"]);
      await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
      const empty = await addWorktree(root, join(records, "empty"), "klein/workflow-empty");
      const dirty = await addWorktree(root, join(records, "dirty"), "klein/workflow-dirty");
      writeFileSync(join(dirty.path, "wip.txt"), "unsaved\n");
      const worktree = (path: string, branch: string) => ({ cwd: path, projectPath: root, worktree: { path, branch, base: "main" } });
      record(records, id(1), worktree(empty.path, "klein/workflow-empty"));
      record(records, id(2), worktree(dirty.path, "klein/workflow-dirty"));
      const workflows = new Workflows(join(records, "worktrees"), records, () => {});

      await workflows.close(id(1));
      await workflows.close(id(2));
      expect(existsSync(empty.path)).toBe(false);
      expect(await git(root, ["branch", "--list", "klein/workflow-empty"])).toBe("");
      expect(existsSync(join(dirty.path, "wip.txt"))).toBe(true);
      // Both runs are kept, to reopen and resume.
      expect(workflows.list().map((run) => run.runId).sort()).toEqual([id(1), id(2)]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(records, { recursive: true, force: true });
    }
  });
});

const { fromEarlierGo, interruptedAt, resumedAt, resumedWorkflow, resumeTarget, savedWorkflow, workflowElapsed } = await import(
  "../src/renderer/workflow-state.js"
);

describe("resuming a run's view", () => {
  function failedRun() {
    const state = fold(running(), [
      { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 },
      say("implement-1", "built"),
      { type: "step.completed", stepId: "implement-1", result: { output: "built", attempts: 1 } },
      { type: "step.started", stepId: "review-2", provider: "claude", attempt: 1 },
      say("review-2", "looks off"),
      { type: "step.failed", stepId: "review-2", error: "claude ended its turn with an error", willRetry: false },
      { type: "step.skipped", stepId: "verify-3", reason: "dependency failed" },
      { type: "workflow.failed" },
    ]);
    return applyWorkflowUpdate(state, { runId: state.runId!, finished: { status: "failed" } });
  }

  it("picks up at the first step that didn't finish, keeping what came before", () => {
    const failed = { ...failedRun(), startedAt: 1_000, endedAt: 61_000 };
    expect(resumeTarget(failed)?.id).toBe("review-2");
    const going = resumedWorkflow(failed, "review-2", 100_000);
    expect(going.phase).toBe("running");
    expect(going.finished).toBeUndefined();
    expect(going.steps.map((step) => step.status)).toEqual(["completed", "pending", "pending"]);
    expect(going.steps[1]?.error).toBeUndefined();
    // Its earlier pass stays, and the next one is marked as the resume.
    const restarted = fold(going, [{ type: "step.started", stepId: "review-2", provider: "claude", attempt: 1 }]);
    const items = restarted.steps[1]!.items;
    expect(items.at(-1)).toMatchObject({ kind: "notice", message: "Resumed: starting this step again" });
    expect(items.some((item) => item.kind === "assistant" && item.text === "looks off")).toBe(true);
    expect(going.log.at(-1)?.text).toBe("Resumed from Review.");
    // Time counts across both goes.
    expect(workflowElapsed(going, 130_000)).toBe(90_000);
    expect(resumeTarget(going)).toBeUndefined();
  });

  it("offers no resume for a finished run, or one from an older Klein", () => {
    const done = fold(running(), [
      { type: "step.completed", stepId: "implement-1", result: { output: "", attempts: 1 } },
      { type: "step.completed", stepId: "review-2", result: { output: "", attempts: 1 } },
      { type: "step.completed", stepId: "verify-3", result: { output: "", attempts: 1 } },
    ]);
    expect(resumeTarget(applyWorkflowUpdate(done, { runId: done.runId!, finished: { status: "completed" } }))).toBeUndefined();
    expect(resumeTarget({ ...failedRun(), resumable: false })).toBeUndefined();
  });

  it("reopens a run the way its record says it ended", () => {
    const mid = fold(running(), [{ type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 }]);
    const saved = JSON.parse(JSON.stringify(mid)) as unknown;
    const summary = {
      runId: mid.runId!,
      projectId: "p",
      plan: mid.plan,
      mode: mid.mode,
      cwd: "/tmp/x",
      startedAt: 5,
      endedAt: 50,
      steps: [],
    };
    // Its tab was closed while it ran: stopped, not interrupted.
    const closed = restoredWorkflow(saved, { ...summary, status: "canceled", resumeFrom: "implement-1" })!;
    expect(closed.finished?.status).toBe("canceled");
    expect(closed.interrupted).toBeUndefined();
    expect(closed.endedAt).toBe(50);
    expect(resumeTarget(closed)?.id).toBe("implement-1");
    const quit = restoredWorkflow(saved, { ...summary, status: "interrupted", resumeFrom: "implement-1" })!;
    expect(quit.interrupted).toBe(true);
    expect(quit.log.at(-1)?.text).toBe("Klein closed while the workflow was running.");
    // With no view saved, the record alone is enough to show it.
    const bare = restoredWorkflow(undefined, {
      ...summary,
      status: "failed",
      steps: [
        { id: "implement-1", role: "implement", status: "completed", provider: "codex", attempts: 1 },
        { id: "review-2", role: "review", target: "implement-1", status: "failed" },
      ],
      resumeFrom: "review-2",
    })!;
    expect(bare.phase).toBe("done");
    expect(bare.steps.map((step) => step.status)).toEqual(["completed", "failed"]);
    expect(resumeTarget(bare)?.id).toBe("review-2");
  });

  const summaryOf = (state: ReturnType<typeof running>) => ({
    runId: state.runId!,
    projectId: "p",
    plan: state.plan,
    mode: state.mode,
    cwd: "/tmp/x",
    startedAt: 5,
    endedAt: 50,
    steps: state.steps.map((step) => ({ id: step.id, role: step.role, status: step.status })),
  });

  it("leaves whether a run can resume to its record, whatever its saved view says", () => {
    const failed = failedRun();
    // A view that once couldn't resume, saved that way by an older build.
    const saved = JSON.parse(JSON.stringify({ ...failed, resumable: false, interrupted: true })) as unknown;
    const reopened = restoredWorkflow(saved, { ...summaryOf(failed), status: "failed", resumeFrom: "review-2" })!;
    expect(reopened.interrupted).toBeUndefined();
    expect(resumeTarget(reopened)?.id).toBe("review-2");
    expect(resumeTarget(restoredWorkflow(saved, { ...summaryOf(failed), status: "failed" })!)).toBeUndefined();
    // Neither is saved with the view.
    const kept = savedWorkflow({ ...failed, resumable: false, interrupted: true }, 7);
    expect(kept).not.toHaveProperty("resumable");
    expect(kept).not.toHaveProperty("interrupted");
    expect(kept.savedAt).toBe(7);
  });

  it("takes where each step got from the record, which is never behind the view", () => {
    const mid = fold(running(), [{ type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 }]);
    const saved = JSON.parse(JSON.stringify(mid)) as unknown;
    const summary = summaryOf(mid);
    // The build finished after the view was last saved, just before Klein quit.
    summary.steps[0]!.status = "completed";
    summary.steps[1]!.status = "running";
    const reopened = restoredWorkflow(saved, { ...summary, status: "interrupted", resumeFrom: "review-2" })!;
    expect(reopened.steps.map((step) => step.status)).toEqual(["completed", "skipped", "skipped"]);
    expect(resumeTarget(reopened)?.id).toBe("review-2");
    // Where it stopped is marked, and its log warns rather than reports a failure.
    expect(interruptedAt(reopened)?.id).toBe("review-2");
    expect(reopened.log.at(-1)).toMatchObject({ level: "warning", text: "Klein closed while the workflow was running." });
  });

  it("says a run its tab was closed on was stopped", () => {
    const mid = fold(running(), [{ type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 }]);
    const saved = JSON.parse(JSON.stringify(mid)) as unknown;
    const closed = restoredWorkflow(saved, { ...summaryOf(mid), status: "canceled", resumeFrom: "implement-1" })!;
    expect(closed.log.at(-1)).toMatchObject({ level: "info", text: "Stopped when its tab was closed." });
    expect(interruptedAt(closed)).toBeUndefined();
  });

  it("leaves a run still going in main going, for its own updates to settle", () => {
    const mid = fold(running(), [{ type: "step.started", stepId: "implement-1", provider: "codex", attempt: 1 }]);
    const going = restoredWorkflow(JSON.parse(JSON.stringify(mid)) as unknown, { ...summaryOf(mid), status: "running" })!;
    expect(going.phase).toBe("running");
    expect(going.finished).toBeUndefined();
    const ended = applyWorkflowUpdate(going, { runId: going.runId!, finished: { status: "failed" } });
    expect(resumeTarget(ended)?.id).toBe("implement-1");
  });

  it("keeps a resumed run going when the go before it reports that it stopped", () => {
    const failed = { ...failedRun(), go: 1 };
    const going = { ...resumedWorkflow(failed, "review-2"), go: 2 };
    // The go before was still winding down; its end comes after the resume.
    const late = applyWorkflowUpdate(going, { runId: going.runId!, go: 1, finished: { status: "canceled" } });
    expect(late).toBe(going);
    expect(fromEarlierGo(going, { runId: going.runId!, go: 1, event: {} })).toBe(true);
    const resumed = applyWorkflowUpdate(going, {
      runId: going.runId!,
      go: 2,
      event: { type: "step.started", stepId: "review-2", provider: "claude", attempt: 1 },
    });
    expect(resumed.phase).toBe("running");
    expect(resumed.steps.map((step) => step.status)).toEqual(["completed", "running", "pending"]);
    expect(resumeTarget(resumed)).toBeUndefined();
    // Its own end does settle it.
    expect(applyWorkflowUpdate(resumed, { runId: going.runId!, go: 2, finished: { status: "canceled" } }).phase).toBe("done");
    // Which go a view follows is never saved: the next Klein numbers them afresh.
    expect(savedWorkflow(going)).not.toHaveProperty("go");
  });

  it("moves a resume to the step main picked up at", () => {
    const failed = failedRun();
    // The view thought the build hadn't finished; main's record knew it had.
    const before = { ...failed, steps: failed.steps.map((step, at) => (at === 0 ? { ...step, status: "skipped" as const } : step)) };
    const going = resumedWorkflow(before, "implement-1");
    const moved = resumedAt(going, failed, "review-2");
    expect(moved.steps.map((step) => step.status)).toEqual(["completed", "pending", "pending"]);
    expect(moved.steps[0]?.resumed).toBeUndefined();
    expect(moved.steps[1]?.resumed).toBe(true);
    expect(moved.log.at(-1)?.text).toBe("Resumed from Review.");
  });
});
