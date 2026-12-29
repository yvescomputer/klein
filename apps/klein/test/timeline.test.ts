import { describe, expect, it } from "vitest";
import type { AgentEvent, StopReason } from "@klein-kit/core";
import { clipMiddle, splitMiddle } from "../src/shared/clip.js";
import { patchHasPositions, patchNote } from "../src/renderer/diff.js";
import { formatAttachmentBytes, formatDuration } from "../src/renderer/items.js";
import { addChanges, applyEvent, restoreTimeline, type TimelineItem } from "../src/renderer/timeline.js";
import {
  drawsWork,
  entryAction,
  groupTimeline,
  keepGroups,
  retryableNotice,
  shortPath,
  splitTurns,
  summarizeGroup,
  thoughtHeadline,
  toolCommand,
  toolDetail,
  trailsReply,
  type ToolItem,
} from "../src/renderer/workgroups.js";

import { MCP_SERVER_NAME } from "@klein-kit/computer";
import { CHECKLIST_SERVER_NAME } from "../src/shared/checklists.js";
import { KLEIN_SERVERS } from "../src/shared/klein-tools.js";
import { SITES_SERVER_NAME } from "../src/shared/sites.js";
import { VIZ_SERVER_NAME } from "../src/shared/visualizations.js";
import { THREADS_SERVER_NAME } from "../src/threads-mcp/tools.js";

type Unstamped = AgentEvent extends infer E ? (E extends AgentEvent ? Omit<E, "provider" | "sessionId" | "timestamp"> : never) : never;

function fold(events: Unstamped[], items: TimelineItem[] = []): TimelineItem[] {
  return events.reduce(
    (acc, event, index) =>
      applyEvent(acc, { provider: "claude", sessionId: "s", timestamp: 1_000 + index, ...event } as AgentEvent),
    items,
  );
}

const user = (turnId: string): TimelineItem => ({ kind: "user", id: `u-${turnId}`, text: "go", at: 0, turnId });
const tool = (toolId: string, name: string, input: unknown = {}): Unstamped => ({
  type: "tool.started",
  tool: { id: toolId, name, kind: name === "Bash" ? "shell" : name === "Agent" ? "task" : "other", input },
});
const completed = (stopReason: StopReason, raw?: unknown): Unstamped => ({
  type: "turn.completed",
  result: { turnId: "t", text: "", stopReason, filesChanged: [], ...(raw !== undefined ? { raw } : {}) },
});

describe("timeline reducer", () => {
  it("takes a patch's files from its settled item when it started without them", () => {
    const changes = [{ path: "src/main.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new" }];
    const items = fold([
      { type: "tool.started", tool: { id: "p", name: "fileChange", kind: "file_edit", input: { type: "fileChange", changes: [] } } },
      { type: "tool.completed", toolId: "p", outcome: "success", result: { type: "fileChange", status: "completed", changes } },
    ]);
    expect(items[0]).toMatchObject({ kind: "tool", status: "success", input: { type: "fileChange", changes } });
  });

  it("shows only what a tool printed, never its native result as JSON", () => {
    // Real result shapes: Codex passes its whole item, OpenCode its tool state.
    const items = fold([
      tool("cmd", "Bash", { command: "mkdir x" }),
      {
        type: "tool.completed",
        toolId: "cmd",
        outcome: "success",
        result: { type: "commandExecution", id: "cmd", command: "mkdir x", status: "completed", aggregatedOutput: "", durationMs: 4 },
      },
      tool("mcp", "docs/lookup"),
      {
        type: "tool.completed",
        toolId: "mcp",
        outcome: "success",
        result: { type: "mcpToolCall", id: "mcp", server: "docs", tool: "lookup", result: { content: [] } },
      },
      tool("read", "read"),
      { type: "tool.output", toolId: "read", chunk: "no such file" },
      {
        type: "tool.completed",
        toolId: "read",
        outcome: "error",
        result: { status: "error", input: {}, error: "no such file", time: { start: 1, end: 2 } },
      },
    ]);
    expect(items.map((item) => item.kind === "tool" && [item.output, item.status])).toEqual([
      ["", "success"],
      ["", "success"],
      ["no such file", "error"],
    ]);
  });

  it("keeps an earlier turn's plan and gives the new turn its own", () => {
    const items = fold(
      [
        { type: "checklist.updated", source: "todo", items: [{ text: "one", status: "completed" }] },
        completed("completed"),
      ],
      [user("t1")],
    );
    const next = fold([{ type: "checklist.updated", source: "todo", items: [{ text: "two", status: "pending" }] }], [
      ...items,
      user("t2"),
    ]);
    const updated = fold(
      [{ type: "checklist.updated", source: "todo", items: [{ text: "two", status: "completed" }] }],
      next,
    );
    const plans = updated.filter((item) => item.kind === "plan");
    expect(plans.map((plan) => plan.kind === "plan" && plan.steps.map((step) => step.text + step.status))).toEqual([
      ["onecompleted"],
      ["twocompleted"],
    ]);
  });

  it("lets a subagent card stand in for the tool call that started it", () => {
    const items = fold([
      tool("agent-1", "Agent", { description: "map it" }),
      { type: "subagent.started", subagent: { id: "agent-1", name: "Explore", native: true } },
      { type: "tool.output", toolId: "agent-1", chunk: "report" },
      { type: "tool.completed", toolId: "agent-1", outcome: "success" },
    ]);
    expect(items.map((item) => item.kind)).toEqual(["subagent"]);
  });

  it("hides top-level checklist tools, which the plan already shows, but not a subagent's", () => {
    const items = fold([
      tool("todo-1", "TodoWrite", { todos: [] }),
      { type: "checklist.updated", source: "todo", items: [] },
      { type: "subagent.started", subagent: { id: "sub", native: true } },
      { ...tool("todo-2", "TodoWrite", { todos: [] }), subagentId: "sub" },
    ]);
    expect(items.map((item) => item.kind)).toEqual(["plan", "subagent"]);
    // A proposed plan keeps its row: the plan row holds only its steps.
    expect(fold([tool("plan-1", "ExitPlanMode", { plan: "# Plan\n\nWhy, then:\n- step" })]).map((item) => item.kind)).toEqual([
      "tool",
    ]);
    const sub = items[1];
    expect(sub?.kind === "subagent" && sub.items.map((item) => item.kind === "tool" && entryAction(item))).toEqual([
      "Updating todos",
    ]);
  });

  it("expires approvals nobody answered when the turn ends, and keeps them that way on restore", () => {
    const items = fold(
      [
        { type: "permission.requested", request: { id: "p", kind: "shell", title: "run" } },
        completed("interrupted"),
      ],
      [user("t1")],
    );
    expect(items[1]).toMatchObject({ kind: "permission", resolved: "deny", expired: true });
    const saved = JSON.parse(
      JSON.stringify([{ kind: "permission", id: "x", request: { id: "q", kind: "shell", title: "run" } }]),
    ) as unknown[];
    expect(restoreTimeline(saved)[0]).toMatchObject({ kind: "permission", resolved: "deny", expired: true });
  });

  it("gives a retried turn the outcome of the retry, not of the attempt before", () => {
    const retried: TimelineItem = { kind: "user", id: "u", text: "go", at: 0, turnId: "t2", turnOutcome: "failed" };
    expect(fold([completed("completed")], [retried])[0]).not.toHaveProperty("turnOutcome");
    expect(fold([completed("interrupted")], [retried])[0]).toMatchObject({ turnOutcome: "interrupted" });
  });

  it("leaves a prompt seeded from the transcript alone when the session errors while idle", () => {
    const seeded: TimelineItem = { kind: "user", id: "u", text: "go" };
    const items = fold([{ type: "session.error", error: { message: "stream dropped" } }], [seeded]);
    expect(items[0]).toBe(seeded);
    expect(items[1]).toMatchObject({ kind: "notice", level: "error" });
  });

  it("keeps an approval answerable through a session error that doesn't end the turn", () => {
    const items = fold(
      [
        { type: "permission.requested", request: { id: "p", kind: "shell", title: "run" } },
        { type: "session.error", error: { message: "rpc rejected" } },
      ],
      [user("t1")],
    );
    expect(items[1]).toMatchObject({ kind: "permission" });
    expect(items[1]).not.toHaveProperty("resolved");
  });

  it("records how a turn ended on its prompt and explains a limit", () => {
    expect(fold([completed("interrupted")], [user("t1")])).toEqual([
      expect.objectContaining({ kind: "user", turnEndedAt: 1_000, turnOutcome: "interrupted" }),
    ]);
    expect(fold([completed("completed")], [user("t1")])[0]).not.toHaveProperty("turnOutcome");
    expect(fold([completed("limit", { terminal_reason: "prompt_too_long" })], [user("t1")])).toEqual([
      expect.objectContaining({ turnOutcome: "limit" }),
      expect.objectContaining({ kind: "notice", level: "warning", message: "Stopped: the context is full." }),
    ]);
    expect(fold([{ type: "turn.failed", error: { message: "boom" } }], [user("t1")])[0]).toMatchObject({
      turnOutcome: "failed",
    });
  });
});

describe("turn changes", () => {
  const changes = (turnId: string, files: number) => ({
    sessionId: "s",
    turnId,
    files: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, status: "modified" as const, additions: 1, deletions: 0, patch: "" })),
    source: "git" as const,
    restorable: true,
  });

  it("lands under its own turn even after the next prompt started", () => {
    const items: TimelineItem[] = [user("t1"), { kind: "assistant", id: "a", text: "done", streaming: false }, user("t2")];
    const placed = addChanges(items, changes("t1", 1));
    expect(placed.map((item) => item.kind)).toEqual(["user", "assistant", "changes", "user"]);
    // A repeat report replaces the card where it is, keeping its state.
    const reverted = placed.map((item) => (item.kind === "changes" ? { ...item, reverted: true } : item));
    const replaced = addChanges(reverted, changes("t1", 2));
    expect(replaced[2]).toMatchObject({ kind: "changes", reverted: true, id: placed[2]?.id });
    expect(replaced[2]?.kind === "changes" && replaced[2].files).toHaveLength(2);
  });

  it("appends when the turn is the last one or its prompt is unknown", () => {
    expect(addChanges([user("t1")], changes("t1", 1)).map((item) => item.kind)).toEqual(["user", "changes"]);
    expect(addChanges([user("t1"), user("t2")], changes("old", 1)).map((item) => item.kind)).toEqual([
      "user",
      "user",
      "changes",
    ]);
  });
});

describe("turn blocks", () => {
  it("keeps the final reply visible if a checklist arrives between its delta and completion", () => {
    const items = fold([
      { type: "message.delta", text: "done" },
      { type: "checklist.updated", source: "todo", items: [{ text: "review", status: "completed" }] },
      { type: "message.completed", text: "done" },
    ], [user("t1")]);
    const rows = groupTimeline(items);
    expect(trailsReply(rows.at(-1)!)).toBe(true);
    const [turn] = splitTurns(rows, false);
    expect(turn?.work.map((row) => row.kind)).toEqual(["plan"]);
    expect(turn?.tail).toMatchObject([{ kind: "assistant", text: "done", streaming: false }]);
  });

  it("keeps the reply and its changes card in the tail", () => {
    const items: TimelineItem[] = [
      user("t1"),
      { kind: "assistant", id: "a", text: "done", streaming: false },
      { kind: "changes", id: "c", turnId: "t1", files: [], source: "git", restorable: true },
    ];
    const [turn] = splitTurns(groupTimeline(items), false);
    expect(turn?.work).toEqual([]);
    expect(turn?.tail.map((row) => row.kind)).toEqual(["assistant", "changes"]);
  });

  it("lets the changes card trail the reply, so Retry stays on it", () => {
    const rows = groupTimeline([
      user("t1"),
      { kind: "assistant", id: "a", text: "done", streaming: false },
      { kind: "notice", id: "n", level: "error", message: "boom" },
      { kind: "changes", id: "c", turnId: "t1", files: [], source: "git", restorable: true },
    ]);
    expect(rows.slice(2).every(trailsReply)).toBe(true);
    expect(trailsReply(rows[1]!)).toBe(false);
  });

  it("folds a warning said again and again into one counted row", () => {
    const warn = (id: string, message = "deprecated") => ({ kind: "notice" as const, id, level: "warning" as const, message });
    const rows = groupTimeline([warn("n1"), warn("n2"), warn("n3"), warn("n4", "other"), warn("n5")]);
    expect(rows).toEqual([
      { ...warn("n1"), repeats: 3 },
      warn("n4", "other"),
      warn("n5"),
    ]);
  });

  it("keeps a notice that offers an action on its own row", () => {
    const rows = groupTimeline([
      { kind: "notice", id: "n1", level: "error", message: "boom" },
      { kind: "notice", id: "n2", level: "error", message: "boom", retryable: true },
    ]);
    expect(rows.map((row) => row.id)).toEqual(["n1", "n2"]);
  });

  it("counts only work that draws something", () => {
    expect(drawsWork({ kind: "reasoning", id: "r", text: "", streaming: false })).toBe(false);
    expect(drawsWork({ kind: "reasoning", id: "r", text: "hmm", streaming: false })).toBe(true);
    expect(drawsWork({ kind: "reasoning", id: "r", text: "", streaming: true })).toBe(true);
  });
});

describe("tool rows", () => {
  const item = (name: string, toolKind: ToolItem["toolKind"], input: unknown): ToolItem => ({
    kind: "tool",
    id: "x",
    toolId: "x",
    name,
    toolKind,
    input,
    output: "",
    status: "success",
  });

  it("shows paths relative to the project, else under home", () => {
    const base = { cwd: "/home/me/proj", home: "/home/me" };
    expect(toolDetail(item("Read", "file_read", { file_path: "/home/me/proj/src/a.ts" }), base)).toBe("src/a.ts");
    expect(toolDetail(item("Read", "file_read", { file_path: "/home/me/other/b.ts" }), base)).toBe("~/other/b.ts");
    expect(toolDetail(item("Read", "file_read", { file_path: "/etc/hosts" }), base)).toBe("/etc/hosts");
    // Commands are shown as typed.
    expect(toolDetail(item("Bash", "shell", { command: "/home/me/proj/run.sh" }), base)).toBe("/home/me/proj/run.sh");
    expect(shortPath("/home/me/project-two/x", base)).toBe("~/project-two/x");
  });

  it("reads a shell call's command from its input, not a title that describes it", () => {
    // OpenCode titles bash calls with their description.
    const bash = { ...item("bash", "shell", { command: "pnpm vitest run", description: "Runs the tests" }), title: "Runs the tests" };
    expect(toolCommand(bash)).toBe("pnpm vitest run");
    expect(toolCommand({ ...item("commandExecution", "shell", {}), title: "ls -la" })).toBe("ls -la");
  });

  it("sums up a thought by its heading, else its first line", () => {
    expect(thoughtHeadline("**Inspecting the parser**\n\nI'm reading the tokenizer.")).toBe("Inspecting the parser");
    expect(thoughtHeadline("\nThe user wants a test.\nFirst I'll look.")).toBe("The user wants a test.");
    expect(thoughtHeadline("")).toBe("");
  });

  it("names MCP calls and agent bookkeeping readably", () => {
    expect(toolDetail(item("mcp__github__search_issues", "mcp", { query: "bug" }))).toBe("github · search issues");
    expect(entryAction(item("ExitPlanMode", "other", {}))).toBe("Proposed a plan");
    expect(entryAction(item("SomethingElse", "other", {}))).toBe("SomethingElse");
    expect(entryAction({ ...item("Edit", "file_edit", { file_path: "a.ts" }), status: "error" })).toBe("Couldn't edit");
    expect(toolDetail(item("Agent", "task", { description: "map the repo", prompt: "…" }))).toBe("map the repo");
  });

  it("says Klein's own tools in plain words, however the agent spells them", () => {
    const open = { url: "https://www.example.com/shop/?q=1" };
    const spellings: ToolItem[] = [
      item("mcp__klein-computer__browser_open", "mcp", open),
      item("mcp__klein_computer__browser_open", "mcp", open),
      { ...item("klein-computer/browser_open", "mcp", { type: "mcpToolCall", arguments: open }), title: "klein-computer: browser_open" },
      { ...item("mcp_klein-computer_browser_open", "mcp", open), title: "klein-computer · browser_open" },
      { ...item("call_mcp_tool", "mcp", open), title: "klein-computer · browser_open" },
      item("klein-computer_browser_open", "other", open),
    ];
    for (const tool of spellings) {
      expect([entryAction(tool), toolDetail(tool)]).toEqual(["Used the Browser", "open example.com/shop"]);
      expect(entryAction({ ...tool, status: "running" })).toBe("Using the Browser");
    }
    expect(entryAction(item("mcp__klein-computer__launch_app", "mcp", {}))).toBe("Used the Computer");
    expect(entryAction(item("mcp__klein-threads__run_remote", "mcp", {}))).toBe("Used Machines");
    expect(entryAction(item("mcp__klein-threads__read_thread", "mcp", {}))).toBe("Used Threads");
    // What it typed may be private; another server's tools aren't Klein's.
    expect(toolDetail(item("mcp__klein-computer__browser_type", "mcp", { text: "hunter2" }))).toBe("type");
    expect(entryAction(item("mcp__github__browser_open", "mcp", {}))).toBe("Used");

    const seven = Array.from({ length: 7 }, (_, index) => ({ ...spellings[0]!, id: `t${index}` }));
    expect(summarizeGroup(seven, false)).toEqual({ verb: "Used", rest: "the Browser 7 times", mono: false });
    expect(summarizeGroup(seven, true)).toEqual({ verb: "Using", rest: "the Browser", mono: false });
    expect(summarizeGroup([item("Bash", "shell", { command: "ls" }), ...seven], false).rest).toBe("1 command, used the Browser 7 times");
  });

  it("shows a retired server as ordinary MCP history and continues after a missing tool", () => {
    const name = "mcp__klein-ui__inspect_ui";
    const [call, reply] = fold([
      { type: "tool.started", tool: { id: "old", name, kind: "mcp", input: {} } },
      { type: "tool.output", toolId: "old", chunk: "Tool not found" },
      { type: "tool.completed", toolId: "old", outcome: "error" },
      { type: "message.delta", text: "I can still help." },
    ]);
    expect(call).toMatchObject({ kind: "tool", status: "error", output: "Tool not found" });
    expect(toolDetail(call as ToolItem)).toBe("klein-ui · inspect ui");
    expect(reply).toMatchObject({ kind: "assistant", text: "I can still help." });
  });

  it("knows every server Klein builds in", () => {
    expect([...KLEIN_SERVERS].sort()).toEqual(
      [MCP_SERVER_NAME, THREADS_SERVER_NAME, SITES_SERVER_NAME, VIZ_SERVER_NAME, CHECKLIST_SERVER_NAME].sort(),
    );
  });

  it("names a multi-file patch by its files and counts each of them", () => {
    const base = { cwd: "/w" };
    const patch = (id: string, ...paths: string[]): ToolItem => ({
      ...item("fileChange", "file_edit", { type: "fileChange", changes: paths.map((path) => ({ path, diff: "" })) }),
      id,
      // What saved Codex timelines carry: a title that names nothing.
      title: "Apply file changes",
    });
    expect(toolDetail(patch("a", "/w/src/a.ts", "/w/src/b.ts"), base)).toBe("src/a.ts, src/b.ts");
    expect(summarizeGroup([patch("a", "/w/src/a.ts")], false, base)).toEqual({ verb: "Edited", rest: "src/a.ts", mono: true });
    expect(summarizeGroup([patch("a", "/w/src/a.ts", "/w/src/b.ts")], false, base).rest).toBe("2 files");
    expect(summarizeGroup([patch("a", "/w/src/a.ts"), patch("b", "/w/src/b.ts")], false, base).rest).toBe("2 files");
  });
});

describe("diffs", () => {
  it("tells real hunk positions from ones made up from before/after text", () => {
    expect(patchHasPositions("--- a\n+++ a\n@@ -1,2 +1,3 @@\n-x\n+y")).toBe(false);
    expect(patchHasPositions("@@ -0,0 +1,2 @@\n+x\n+y")).toBe(true);
    expect(patchHasPositions("--- a\n+++ a\n@@ -1,2 +0,0 @@\n-x\n-y")).toBe(false);
    expect(patchHasPositions("--- a\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y")).toBe(true);
    expect(patchHasPositions("@@ -1,2 +1,2 @@\n-x\n+y\n@@ -40,1 +40,1 @@\n-a\n+b")).toBe(true);
  });

  it("says what a patch with no hunks changed", () => {
    const head = "diff --git a/run.sh b/run.sh\n";
    expect(patchNote(`${head}old mode 100644\nnew mode 100755\n`)).toBe("Mode changed 100644 → 100755 (now executable).");
    expect(patchNote(`${head}old mode 100755\nnew mode 100644\n@@ -1 +1 @@\n-a\n+b\n`)).toBe(
      "Mode changed 100755 → 100644 (no longer executable).",
    );
    expect(patchNote(`${head}similarity index 100%\nrename from old.sh\nrename to run.sh\n`)).toBe(
      "Renamed from old.sh; contents unchanged.",
    );
    expect(patchNote(`${head}new file mode 100644\nindex 0000000..e69de29\n`)).toBe("Empty file added.");
    expect(patchNote("--- /dev/null\n+++ __init__.py")).toBe("Empty file added.");
    expect(patchNote(`${head}index 1..2 100644\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-a\n+b\n`)).toBeUndefined();
  });
});

describe("attachment sizes", () => {
  it("doesn't round small files up or stop short of a megabyte", () => {
    expect(formatAttachmentBytes(0)).toBe("0 B");
    expect(formatAttachmentBytes(512)).toBe("512 B");
    expect(formatAttachmentBytes(184_320)).toBe("180 KB");
    expect(formatAttachmentBytes(1_048_300)).toBe("1.0 MB");
    expect(formatAttachmentBytes(25 * 1024 * 1024)).toBe("25 MB");
  });
});

describe("output clipping", () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");

  it("keeps the start and the end, cut at line breaks", () => {
    const split = splitMiddle(lines, 100, 200);
    expect(split?.head.endsWith("\n")).toBe(false);
    expect(split?.head.startsWith("line 0\nline 1")).toBe(true);
    expect(split?.tail.endsWith("line 999")).toBe(true);
    expect(split?.tail.startsWith("line ")).toBe(true);
    const kept = `${split?.head}\n${split?.tail}`.split("\n").length;
    expect(kept + (split?.hiddenLines ?? 0)).toBe(1000);
  });

  it("leaves short text alone and marks what it cut", () => {
    expect(splitMiddle("short", 100, 200)).toBeUndefined();
    expect(clipMiddle("short", 100, 200)).toBe("short");
    expect(clipMiddle(lines, 100, 200)).toMatch(/\n… \d+ lines hidden …\n/);
  });
});

describe("streaming rows", () => {
  const tool = (id: string, output = ""): TimelineItem => ({
    kind: "tool",
    id,
    toolId: id,
    name: "Bash",
    toolKind: "shell",
    input: {},
    output,
    status: "running",
  });

  it("keeps a workgroup's object while its calls are unchanged", () => {
    const first = tool("a");
    const items: TimelineItem[] = [first, { kind: "assistant", id: "m", text: "Hel", streaming: true }];
    const before = keepGroups([], groupTimeline(items));
    const streamed = keepGroups(before, groupTimeline([first, { kind: "assistant", id: "m", text: "Hello", streaming: true }]));
    expect(streamed[0]).toBe(before[0]);
    expect(streamed[1]).not.toBe(before[1]);

    const grown = keepGroups(streamed, groupTimeline([tool("a", "out"), items[1]!]));
    expect(grown[0]).not.toBe(before[0]);
    const added = keepGroups(streamed, groupTimeline([first, tool("b"), items[1]!]));
    expect(added[0]).not.toBe(before[0]);
  });

  it("offers retry only on a failure nothing but notes and changes came after", () => {
    const failed: TimelineItem = { kind: "notice", id: "f", level: "error", message: "boom", retryable: true };
    const note: TimelineItem = { kind: "notice", id: "n", level: "info", message: "fyi" };
    const changes: TimelineItem = { kind: "changes", id: "c", turnId: "t1", files: [], source: "git", restorable: true };
    expect(retryableNotice([failed, note, changes])).toBe(failed);
    expect(retryableNotice([failed, { kind: "assistant", id: "m", text: "hi", streaming: false }])).toBeUndefined();
    const later: TimelineItem = { ...failed, id: "g" };
    expect(retryableNotice([failed, later])).toBe(later);
    expect(retryableNotice([note])).toBeUndefined();
  });
});

describe("durations", () => {
  it("reads the same while running and once settled", () => {
    expect(formatDuration(400)).toBe("<1s");
    expect(formatDuration(42_900)).toBe("42s");
    expect(formatDuration(426_000)).toBe("7m 6s");
    expect(formatDuration(120_000)).toBe("2m");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
    expect(formatDuration(-5)).toBe("<1s");
  });
});
