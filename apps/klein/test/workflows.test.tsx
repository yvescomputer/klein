// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, SubagentInfo } from "@klein-kit/core";
import { remoteTimeline } from "../src/main/remote-history.js";
import { backgroundAgents, listAgents, turnAgentSummary, withoutWorkflowAgents } from "../src/renderer/agents.js";
import { findSegments } from "../src/renderer/find.js";
import { workflowFixture } from "../src/renderer/fixture-workflows.js";
import { applyEvent, getTimelineMeta, restoreTimeline, type TimelineItem } from "../src/renderer/timeline.js";
import { OpenWorkflowContext, WorkflowRun } from "../src/renderer/ui/thread/workflow.js";
import { shownRun, WorkflowPanel, type WorkflowPick } from "../src/renderer/workflow-panel.js";
import { listWorkflows, standing, workflowAgents, workflowGroups, workflowMarks, workflowProgress, type WorkflowItem } from "../src/renderer/workflows.js";
import { groupTimeline, splitTurns } from "../src/renderer/workgroups.js";

const run: SubagentInfo = { id: "run", native: true, background: true, kind: "workflow", name: "Audit", workflow: { type: "swarm" } };
const agent = (id: string, more: Partial<SubagentInfo> = {}): SubagentInfo => ({ id, name: id, native: true, ...more });
const fold = (events: [at: number, event: object][], from: TimelineItem[] = []) => events.reduce(
  (items, [at, event]) => applyEvent(items, { provider: "claude", sessionId: "s", raw: null, timestamp: at, ...event } as AgentEvent),
  from,
);
const started = (subagent: SubagentInfo, more: object = {}) => ({ type: "subagent.started", subagent, ...(subagent.id === "run" ? {} : { subagentId: "run" }), ...more });
const updated = (subagent: SubagentInfo, more: object) => ({ type: "subagent.updated", subagent, ...(subagent.id === "run" ? {} : { subagentId: "run" }), ...more });
const completed = (subagent: SubagentInfo, more: object = {}) => ({ type: "subagent.completed", subagent, outcome: "success", ...(subagent.id === "run" ? {} : { subagentId: "run" }), ...more });
const only = (items: TimelineItem[]) => listWorkflows(items)[0]!;

describe("a run of agents in the timeline", () => {
  it("counts an agent's time from when it begins, not from when it was queued", () => {
    const queued = fold([[0, started(run)], [10, started(agent("a"), { state: "queued" })]]);
    expect(standing(workflowAgents(only(queued))[0]!)).toBe("queued");
    const begun = workflowAgents(only(fold([[50, updated(agent("a"), { state: "running", usage: { toolCalls: 3 } })]], queued)))[0]!;
    expect(begun).toMatchObject({ startedAt: 50, usage: { toolCalls: 3 }, status: "running" });
    expect(standing(begun)).toBe("running");
  });

  it("lets a swarm that rested go on, leaving out the time it slept", () => {
    const rested = fold([
      [0, started(run)], [0, started(agent("a"))], [10, updated(agent("a"), { state: "waiting" })],
      [20, completed(agent("a"), { summary: "Done." })], [20, completed(run)],
    ]);
    expect(only(rested)).toMatchObject({ status: "success", endedAt: 20 });
    expect(workflowAgents(only(rested))[0]).not.toHaveProperty("state");
    const woken = only(fold([[100, updated(run, { state: "running" })], [100, updated(agent("a"), { state: "running" })]], rested));
    expect(woken).toMatchObject({ status: "running", startedAt: 80 });
    expect(woken).not.toHaveProperty("endedAt");
    expect(workflowAgents(woken)[0]).toMatchObject({ status: "running", startedAt: 80 });
    // A resumed session announces it anew instead.
    expect(only(fold([[100, started(run)]], rested))).toMatchObject({ status: "running" });
    // The same news told again is not.
    expect(only(fold([[5, started(run)]], rested))).toMatchObject({ status: "success" });
  });

  it("keeps the board, and ignores news of runs it doesn't have", () => {
    const post = { type: "workflow.message", subagentId: "run", author: "@a", text: "Ready", at: 5 };
    expect(only(fold([[0, started(run)], [5, post]])).posts).toEqual([{ author: "@a", text: "Ready", at: 5 }]);
    expect(fold([[5, post], [6, updated(run, { state: "running" })]])).toEqual([]);
  });

  it("outlives its turn, and is stopped with its agents by a restart", () => {
    const items = fold([[0, started(run)], [0, started(agent("a"))], [1, started(agent("b"), { state: "queued" })]], [{ kind: "user", id: "u", text: "Go", at: 0 }]);
    const ended = fold([[5, { type: "turn.completed", turnId: "t", result: { turnId: "t", text: "", stopReason: "completed" } }]], items);
    expect(only(ended).status).toBe("running");
    expect(workflowAgents(only(ended)).map(standing)).toEqual(["running", "queued"]);
    const restored = only(restoreTimeline(JSON.parse(JSON.stringify(ended)) as unknown[]));
    expect(restored.workflow).toEqual({ type: "swarm" });
    expect([restored, ...workflowAgents(restored)].map(standing)).toEqual(["stopped", "stopped", "stopped"]);
  });

  it("is one thing in the lists around the chat, and its agents in the counts", () => {
    const items = fold([[0, started(run)], [0, started(agent("a"))], [0, started(agent("b"))]], [{ kind: "user", id: "u", text: "Go", at: 0 }]);
    const turns = splitTurns(groupTimeline(items), false);
    expect(withoutWorkflowAgents(listAgents(turns)).map((entry) => entry.item.subId)).toEqual(["run"]);
    expect(backgroundAgents(turns, false).map((entry) => entry.item.subId)).toEqual(["run"]);
    expect(turnAgentSummary(turns[0]!.work)).toBe("2 agents · 2 running");
    expect(getTimelineMeta(items).runningSubagents).toBe(2);
    expect(findSegments(turns, {}).map((entry) => entry.text)).toEqual(["Go", "Audit", "a", "b"]);
  });

  it("goes with a chat to another computer", () => {
    const items = fold([[0, started({ ...run, workflow: { type: "workflow", phases: [{ title: "Scan" }] } })], [0, started(agent("a", { phase: 0, model: "m" }))]]);
    const sent = remoteTimeline({ items, userOffset: 0 });
    expect(only(sent.items)).toMatchObject({ workflow: { phases: [{ title: "Scan" }] }, items: [{ phase: 0, model: "m" }] });
  });
});

describe("what is said about a run", () => {
  it("groups by phase, and says how far each is", () => {
    const claude = only(workflowFixture("claude")!.items);
    expect(workflowGroups(claude).map(({ title, progress, agents }) => [title, progress, agents.length])).toEqual([
      ["Scan", "Done", 4], ["Verify", "1 of 3 finished", 3], ["Report", "Not started", 1],
    ]);
    expect(workflowProgress(claude)).toBe("5 of 8 finished");
    expect(workflowGroups(only(workflowFixture("codex")!.items)).map((group) => group.title)).toEqual([undefined]);
  });

  it("draws a large run by share, not one mark each", () => {
    const many = only(fold([[0, started(run)], ...Array.from({ length: 60 }, (_, i): [number, object] => [0, started(agent(`a${i}`), i < 40 ? {} : { state: "queued" })])]));
    expect(workflowMarks(many).map(({ standing: at, weight }) => [at, weight])).toEqual([["running", 40], ["queued", 20]]);
  });
});

describe("on screen", () => {
  let host: HTMLElement, root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => undefined;
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const names = (within = ".workflow-row") => [...host.querySelectorAll(`${within} .workflow-name`)].map((node) => node.textContent);

  it("shows who is at work in the chat, everyone once opened, and each in the side panel", () => {
    const show = vi.fn();
    act(() => root.render(<OpenWorkflowContext.Provider value={show}><WorkflowRun run={only(workflowFixture("antigravity")!.items)} /></OpenWorkflowContext.Provider>));
    expect(names()).toEqual(["@renderer", "@api-tests", "@verifier"]);
    expect(host.querySelector(".workflow-bar")!.getAttribute("aria-label")).toBe("1 done, 3 running, 1 waiting");
    act(() => host.querySelector<HTMLElement>(".workflow-row")!.click());
    expect(show).toHaveBeenLastCalledWith("fixture-run", "fixture-run:1");
    const head = host.querySelector<HTMLElement>(".subagent-head")!;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    act(() => head.click());
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(names()).toEqual(["@parser", "@renderer", "@api-tests", "@docs", "@verifier"]);
  });

  it("lists the run beside the chat with the picked agent's task and steps, and the board without the briefs", () => {
    const runs = listWorkflows(workflowFixture("antigravity")!.items);
    const onPick = vi.fn<(pick: WorkflowPick) => void>();
    const draw = (pick?: WorkflowPick) => act(() => root.render(<WorkflowPanel onPick={onPick} pick={pick} runs={runs} />));
    draw();
    const pressed = () => host.querySelector("[aria-pressed=true] .workflow-name")?.textContent;
    expect(pressed()).toBe("@renderer");
    expect(host.querySelector(".workflow-brief")!.textContent).toContain("Own src/export/render.ts.");
    expect(host.querySelectorAll(".work-entry")).toHaveLength(3);
    expect([...host.querySelectorAll(".workflow-post-author")].map((node) => node.textContent)).toEqual(["@parser", "@renderer", "@verifier"]);
    act(() => host.querySelector<HTMLElement>(".workflow-row")!.click());
    expect(onPick).toHaveBeenLastCalledWith({ run: "fixture-run", agent: "fixture-run:0" });
    draw({ run: "fixture-run", agent: "fixture-run:0" });
    expect(pressed()).toBe("@parser");
    // An agent that is gone is no reason to show nothing.
    draw({ run: "fixture-run", agent: "gone" });
    expect(pressed()).not.toBeUndefined();
  });

  it("stays on the agent being read when that one ends", () => {
    const at = (items: TimelineItem[]) => act(() => root.render(<WorkflowPanel onPick={() => undefined} pick={undefined} runs={listWorkflows(items)} />));
    const items = fold([[0, started(run)], [0, started(agent("a"))], [0, started(agent("b"))]]);
    at(items);
    at(fold([[9, completed(agent("a"), { outcome: "error", summary: "No network." })]], items));
    expect(host.querySelector(".workflow-detail h3")!.textContent).toBe("a");
    expect(host.querySelector(".workflow-result")!.textContent).toContain("No network.");
  });

  it("shows the chat's latest run until another is picked", () => {
    const second = { ...only(workflowFixture("codex")!.items), subId: "second" } as WorkflowItem;
    const runs = [only(workflowFixture("claude")!.items), second];
    expect(shownRun(runs, undefined)).toBe(second);
    expect(shownRun(runs, { run: "fixture-run" })).toBe(runs[0]);
    expect(shownRun(runs, { run: "another chat's" })).toBe(second);
  });
});
