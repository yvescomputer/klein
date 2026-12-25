import { describe, expect, it } from "vitest";
import type { AgentEvent, PermissionRequest } from "@klein-kit/core";
import { applyToTab, awaitingApproval, draftTab, type Tab } from "../src/renderer/state.js";
import {
  applyEvent,
  pendingPermission,
  resolvePermission,
  restoreTimeline,
  type TimelineItem,
} from "../src/renderer/timeline.js";
import { workflowRun } from "./workflow-fixture.js";
import { applyWorkflowUpdate } from "../src/renderer/workflow-state.js";

const base = { provider: "codex" as const, sessionId: "s", timestamp: 0 };
const asked = (request: PermissionRequest): AgentEvent => ({ ...base, type: "permission.requested", request });
const shell = (id: string): PermissionRequest => ({ id, kind: "shell", title: "run make" });

function liveTab(items: TimelineItem[] = []): Tab {
  return { ...draftTab("p", "local"), status: "live", running: true, items };
}

describe("approval cards", () => {
  it("settles only the open card when a restarted agent reuses a request id", () => {
    let items = applyEvent([], asked(shell("0")));
    items = applyEvent(items, { ...base, type: "permission.resolved", requestId: "0", behavior: "deny" });
    items = applyEvent(items, asked(shell("0")));
    items = applyEvent(items, {
      ...base,
      type: "permission.resolved",
      requestId: "0",
      behavior: "allow",
      scope: "session",
    });
    expect(items.map((item) => item.kind === "permission" && [item.resolved, item.scope])).toEqual([
      ["deny", undefined],
      ["allow", "session"],
    ]);
  });

  it("keeps a card open while its answer is in flight", () => {
    const items = resolvePermission(applyEvent([], asked(shell("1"))), "1", { responding: true });
    expect(pendingPermission(items)).toMatchObject({ responding: true });
    const settled = resolvePermission(items, "1", { resolved: "allow", scope: "once" });
    expect(pendingPermission(settled)).toBeUndefined();
    expect(settled[0]).not.toHaveProperty("responding");
  });

  it("tells a chat blocked on the user apart from one that is working", () => {
    const tab = liveTab(applyEvent([], asked(shell("2"))));
    expect(awaitingApproval(tab)).toBe(true);
    // A turn that ended with the card open is not waiting on anyone.
    expect(awaitingApproval({ ...tab, running: false })).toBe(false);
    expect(awaitingApproval(liveTab())).toBe(false);
  });

  it("stops waiting on a card whose turn ended without an answer", () => {
    let tab = applyToTab(liveTab(), { ...base, type: "turn.started" }, true);
    tab = applyToTab(tab, asked(shell("3")), true);
    expect(awaitingApproval(tab)).toBe(true);
    tab = applyToTab(tab, { ...base, type: "turn.failed", error: { message: "stopped" } }, true);
    tab = applyToTab(tab, { ...base, type: "turn.started" }, true);
    expect(tab.running).toBe(true);
    expect(awaitingApproval(tab)).toBe(false);
    expect(pendingPermission(tab.items)).toBeUndefined();
    expect(tab.items[0]).toMatchObject({ kind: "permission", resolved: "deny", expired: true });
  });

  it("closes a card the agent withdrew as not answered", () => {
    let items = applyEvent([], asked(shell("6")));
    items = applyEvent(items, { ...base, type: "permission.resolved", requestId: "6", behavior: "canceled" });
    expect(pendingPermission(items)).toBeUndefined();
    expect(items[0]).toMatchObject({ kind: "permission", resolved: "deny", expired: true });
  });

  it("settles only the card an answer was sent for once the reply arrives", () => {
    let items = applyEvent([], asked(shell("4")));
    items = resolvePermission(items, "4", { responding: true });
    // The agent's own event settles it first; then a newer card reuses the id.
    items = applyEvent(items, { ...base, type: "permission.resolved", requestId: "4", behavior: "allow" });
    items = applyEvent(items, asked(shell("4")));
    items = resolvePermission(items, "4", { resolved: "allow", scope: "once" }, true);
    expect(pendingPermission(items)).toMatchObject({ request: { id: "4" } });
  });

  it("never keeps a secret answer in the timeline", () => {
    const request: PermissionRequest = {
      id: "5",
      kind: "question",
      title: "Token?",
      questions: [
        { id: "token", question: "API token", options: [], allowOther: true, secret: true },
        { id: "env", question: "Where?", options: [{ label: "prod" }] },
      ],
    };
    const answers = { token: ["hunter2"], env: ["prod"] };
    const viaEvent = applyEvent(applyEvent([], asked(request)), {
      ...base,
      type: "permission.resolved",
      requestId: "5",
      behavior: "allow",
      answers,
    });
    const viaReply = resolvePermission(applyEvent([], asked(request)), "5", { resolved: "allow", answers });
    for (const items of [viaEvent, viaReply]) {
      expect(JSON.stringify(restoreTimeline(items as unknown[]))).not.toContain("hunter2");
      expect(items[0]).toMatchObject({ answers: { env: ["prod"] } });
    }
  });

  it("follows the agent's own mode changes in the picker", () => {
    const tab = { ...liveTab(), mode: "read-only" as const };
    expect(applyToTab(tab, { ...base, type: "mode.changed", mode: "accept-edits" }, true).mode).toBe("accept-edits");
    expect(applyToTab(tab, { ...base, type: "session.started", mode: "ask" }, true).mode).toBe("ask");
    expect(applyToTab(tab, { ...base, type: "session.started", model: "m" }, true).mode).toBe("read-only");
    // An older server's native names have no place in the picker.
    const native = { ...base, type: "mode.changed", mode: "acceptEdits" } as unknown as AgentEvent;
    expect(applyToTab(tab, native, true).mode).toBe("read-only");
  });

  it("closes a workflow step's open cards when the step restarts", () => {
    let state = workflowRun({
      runId: "r",
      cwd: "/tmp",
      go: 1,
      steps: [{ id: "implement-1", role: "implement" }],
    });
    state = applyWorkflowUpdate(state, {
      runId: "r",
      event: { type: "agent", stepId: "implement-1", event: asked(shell("0")) },
    });
    expect(state.steps[0]?.items[0]).toMatchObject({ kind: "permission" });
    state = applyWorkflowUpdate(state, {
      runId: "r",
      event: { type: "step.started", stepId: "implement-1", provider: "codex", attempt: 2 },
    });
    expect(state.steps[0]?.items[0]).toMatchObject({ kind: "permission", resolved: "deny" });
  });

  it("closes a workflow step's open cards when the step ends", () => {
    let state = workflowRun({
      runId: "r",
      cwd: "/tmp",
      go: 1,
      steps: [{ id: "implement-1", role: "implement" }],
    });
    state = applyWorkflowUpdate(state, {
      runId: "r",
      event: { type: "agent", stepId: "implement-1", event: asked(shell("0")) },
    });
    state = applyWorkflowUpdate(state, {
      runId: "r",
      event: { type: "step.failed", stepId: "implement-1", error: "boom", willRetry: false },
    });
    expect(state.steps[0]?.items[0]).toMatchObject({ kind: "permission", resolved: "deny", expired: true });
  });
});
