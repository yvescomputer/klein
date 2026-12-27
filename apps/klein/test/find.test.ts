import { describe, expect, it, vi } from "vitest";
import {
  findMatches,
  findSegments,
  foundMessage,
  freshQuery,
  locateInChunks,
  markdownSearchText,
  matchFrom,
  matchLabel,
  patchSearchText,
  pickOnScreen,
  placeIndex,
  revealId,
  stepMatch,
  type FindSegment,
  type TextChunk,
} from "../src/renderer/find.js";
import { searchSnippet } from "../src/shared/search-snippet.js";
import { RevealBus } from "../src/renderer/find-reveal.js";
import { parsePatch } from "../src/renderer/diff.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { groupTimeline, splitTurns } from "../src/renderer/workgroups.js";

function segmentsOf(items: TimelineItem[], running = false): FindSegment[] {
  return findSegments(splitTurns(groupTimeline(items), running), { cwd: "/repo", home: "/home/me" });
}

function tool(id: string, extra: Partial<Extract<TimelineItem, { kind: "tool" }>> = {}): TimelineItem {
  return {
    kind: "tool",
    id,
    toolId: `call-${id}`,
    name: "Bash",
    toolKind: "shell",
    input: { command: `echo ${id}` },
    output: "",
    status: "success",
    ...extra,
  };
}

const user = (id: string, text: string): TimelineItem => ({ kind: "user", id, text });
const reply = (id: string, text: string): TimelineItem => ({ kind: "assistant", id, text, streaming: false });

describe("markdownSearchText", () => {
  it("reads markdown the way it is drawn", () => {
    expect(markdownSearchText("See [the docs](https://example.com/x) and **bold** `code`.")).toBe(
      "See the docs and bold code.",
    );
    expect(markdownSearchText("# Title\n> quoted\n```ts\nconst a = 1;\n```")).toBe("Title\nquoted\n\nconst a = 1;\n");
    expect(markdownSearchText("[1]: https://example.com\nfoo\\_bar &amp; <b>x</b>")).toBe("\nfoo_bar & x");
  });

  it("keeps snake_case and single emphasis marks as typed", () => {
    expect(markdownSearchText("snake_case_name")).toBe("snake_case_name");
  });
});

describe("patchSearchText", () => {
  it("keeps the lines and drops headers and the sign column", () => {
    expect(patchSearchText("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old line\n+new line\n context")).toBe(
      "old line\nnew line\ncontext",
    );
  });

  it("leaves out git's header lines, which the diff doesn't draw", () => {
    const patch = [
      "diff --git a/old.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "similarity index 90%",
      "rename from old.sh",
      "rename to run.sh",
      "index 1111111..2222222",
      "--- a/old.sh",
      "+++ b/run.sh",
      "@@ -1,2 +1,2 @@",
      " #!/bin/sh",
      "-echo old",
      "+echo new",
      "\\ No newline at end of file",
    ].join("\n");
    expect(patchSearchText(patch)).toBe("#!/bin/sh\necho old\necho new\nNo newline at end of file");
    expect(patchSearchText("diff --git a/x b/x\nnew file mode 100644\nindex 0000000..e69de29\n")).toBe("");
  });

  it("reads a patch over several files as their lines in order, headers and all left out", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "index 1..2 100644",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1 +1 @@",
      "-a = 1",
      "+a = 2",
      "diff --git a/b.ts b/b.ts",
      "deleted file mode 100644",
      "index 3..0",
      "--- a/b.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-b = 1",
      "",
    ].join("\n");
    expect(patchSearchText(patch)).toBe("a = 1\na = 2\nb = 1");
  });

  it("has one line for each row the diff draws", () => {
    const patch = "@@ -1,3 +1,3 @@\n a\n-b\n+c\n \n@@ -9 +9 @@\n-x\n+y";
    const rows = parsePatch(patch).filter((line) => line.kind !== "hunk");
    expect(patchSearchText(patch).split("\n")).toHaveLength(rows.length);
  });
});

describe("findSegments", () => {
  it("puts a finished turn's work behind its head, tool rows behind their group, output behind its row", () => {
    const segments = segmentsOf([
      user("u1", "fix the parser"),
      reply("n1", "Looking at **the parser** first."),
      tool("t1", { output: "parser ok" }),
      tool("t2", { toolKind: "file_read", name: "Read", input: { path: "/repo/src/parser.ts" } }),
      reply("a1", "Done."),
    ]);
    const byId = new Map(segments.map((segment) => [segment.id, segment]));
    expect(segments.map((segment) => segment.id)).toEqual([
      "u1",
      "n1",
      "t1:detail",
      "t1:command",
      "t1:output",
      "t2:detail",
      "a1",
    ]);
    const turn = revealId.turn("u1");
    const group = revealId.group("group-t1");
    expect(byId.get("u1")?.reveal).toEqual([]);
    expect(byId.get("n1")).toMatchObject({ reveal: [turn], exact: false, text: "Looking at the parser first." });
    expect(byId.get("t1:detail")?.reveal).toEqual([turn, group]);
    expect(byId.get("t1:output")).toMatchObject({ reveal: [turn, group, revealId.tool("t1")], exact: true });
    expect(byId.get("t2:detail")?.text).toBe("src/parser.ts");
    expect(byId.get("a1")?.reveal).toEqual([]);
  });

  it("searches an edit's diff rather than its input", () => {
    const segments = segmentsOf([
      user("u1", "edit"),
      tool("e1", {
        name: "Edit",
        toolKind: "file_edit",
        input: { file_path: "/repo/a.ts", old_string: "const a = 1;", new_string: "const a = 2;" },
      }),
      reply("a1", "ok"),
    ]);
    expect(segments.find((segment) => segment.id === "e1:diff:0")).toMatchObject({
      text: "const a = 1;\nconst a = 2;",
      exact: false,
    });
    expect(segments.find((segment) => segment.id === "e1:diff:0")?.reveal.at(-1)).toBe(revealId.diff("e1:diff:0"));
    expect(segments.some((segment) => segment.id === "e1:output")).toBe(false);
  });

  it("gives each file of a multi-file edit its path and its diff, as drawn", () => {
    const segments = segmentsOf([
      user("u1", "edit"),
      tool("e1", {
        name: "apply_patch",
        toolKind: "file_edit",
        input: {
          changes: [
            { path: "/repo/src/a.ts", diff: "@@ -1 +1 @@\n-a\n+b", kind: { type: "update" } },
            { path: "/repo/src/c.ts", diff: "@@ -1 +1 @@\n-c\n+d", kind: { type: "update" } },
          ],
        },
      }),
      reply("a1", "ok"),
    ]);
    const ids = segments.map((segment) => segment.id).filter((id) => id.startsWith("e1:diff"));
    expect(ids).toEqual(["e1:diff:0:path", "e1:diff:0", "e1:diff:1:path", "e1:diff:1"]);
    expect(segments.find((segment) => segment.id === "e1:diff:1:path")).toMatchObject({ text: "src/c.ts", exact: true });
    expect(segments.find((segment) => segment.id === "e1:diff:1")?.text).toBe("c\nd");
  });

  it("searches a turn's changes card: each file's path, and its diff behind the file", () => {
    const changes: TimelineItem = {
      kind: "changes",
      id: "c1",
      turnId: "turn-1",
      source: "git",
      restorable: true,
      files: [
        { path: "src/shim.test.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+quote(script)" },
        { path: "logo.png", status: "modified", additions: 0, deletions: 0, patch: "", binary: true },
      ],
    };
    const segments = segmentsOf([user("u1", "fix"), tool("t1"), reply("a1", "done"), changes]);
    const byId = new Map(segments.map((segment) => [segment.id, segment]));
    const card = [...(byId.get("c1:src/shim.test.ts")?.reveal ?? [])];
    expect(card.at(-1)).toBe(revealId.changes("c1"));
    expect(byId.get("c1:src/shim.test.ts")).toMatchObject({ text: "src/shim.test.ts", exact: true });
    expect(byId.get("c1:src/shim.test.ts:diff")).toMatchObject({
      text: "quote(script)",
      exact: false,
      reveal: [...card, revealId.changeFile("c1", "src/shim.test.ts"), revealId.diff("c1:src/shim.test.ts:diff")],
    });
    expect(byId.has("c1:logo.png")).toBe(true);
    expect(byId.has("c1:logo.png:diff")).toBe(false);
    expect(findMatches(segments, "shim.test")).toHaveLength(1);
  });

  it("leaves out reasoning that fades away, and keeps it inside the work", () => {
    const thought: TimelineItem = { kind: "reasoning", id: "r1", text: "**Plan** think", streaming: false };
    expect(segmentsOf([thought, reply("a0", "hi")]).map((segment) => segment.id)).toEqual(["a0"]);
    const kept = segmentsOf([user("u1", "go"), thought, reply("a1", "done")]);
    expect(kept.find((segment) => segment.id === "r1")).toMatchObject({
      reveal: [revealId.turn("u1"), revealId.thought("r1")],
      text: "Plan think",
    });
  });

  it("opens a subagent for its report and steps, but not for its task", () => {
    const agent: TimelineItem = {
      kind: "subagent",
      id: "s1",
      subId: "sub",
      name: "Explore",
      task: "Survey the repo",
      native: true,
      status: "success",
      startedAt: 0,
      endedAt: 1,
      summary: "Found it",
      items: [tool("st1", { output: "deep" })],
    };
    const segments = segmentsOf([user("u1", "go"), agent, reply("a1", "done")]);
    const inside = [revealId.turn("u1"), revealId.agent("s1")];
    expect(segments.find((segment) => segment.id === "s1:task")?.reveal).toEqual([revealId.turn("u1")]);
    expect(segments.find((segment) => segment.id === "s1:summary")?.reveal).toEqual(inside);
    expect(segments.find((segment) => segment.id === "st1:output")?.reveal).toEqual([
      ...inside,
      revealId.group("group-st1"),
      revealId.tool("st1"),
    ]);
  });

  it("covers plans, notices and approvals, but not a question's card", () => {
    const segments = segmentsOf([
      user("u1", "go"),
      { kind: "plan", id: "p1", steps: [{ text: "Read it", status: "completed" }, { text: "Fix it", status: "pending" }] },
      {
        kind: "permission",
        id: "q1",
        request: { id: "r", kind: "question", title: "Pick one", questions: [{ id: "a", question: "Which?", options: [] }] },
      } as unknown as TimelineItem,
      {
        kind: "permission",
        id: "pm1",
        request: { id: "r2", kind: "exec", title: "Run command", command: "rm -rf build" },
      } as unknown as TimelineItem,
      reply("a1", "done"),
      { kind: "notice", id: "n1", level: "error", message: "rate limited" },
    ]);
    expect(segments.map((segment) => segment.id)).toEqual(["u1", "p1:0", "p1:1", "pm1:title", "pm1:command", "a1", "n1"]);
    // An error's own words can be behind its details.
    expect(segments.at(-1)!.reveal).toContain("details:n1");
  });

  it("builds a row's segments once while it doesn't change", () => {
    const items = [user("u1", "go"), tool("t1", { output: "x" }), reply("a1", "done")];
    const first = segmentsOf(items);
    const again = segmentsOf([...items]);
    expect(again[2]).toBe(first[2]);
  });

  it("counts every match across a chat with thousands of rows", () => {
    const items: TimelineItem[] = [];
    for (let turn = 0; turn < 500; turn += 1) {
      items.push(user(`u${turn}`, `turn ${turn} needle`));
      for (let call = 0; call < 7; call += 1) items.push(tool(`t${turn}-${call}`, { output: "line\n".repeat(40) }));
      items.push(reply(`a${turn}`, `Done with **turn ${turn}**.`));
    }
    const segments = segmentsOf(items);
    const matches = findMatches(segments, "needle");
    expect(matches).toHaveLength(500);
  });
});

describe("findMatches", () => {
  const segments: FindSegment[] = [
    { id: "a", text: "Fetch and fetch", reveal: [], exact: true },
    { id: "b", text: "nothing", reveal: [], exact: true },
    { id: "c", text: "FETCH", reveal: [], exact: true },
  ];

  it("finds every match in reading order, ignoring case", () => {
    expect(findMatches(segments, "fetch")).toEqual([
      { segment: 0, start: 0, occurrence: 0 },
      { segment: 0, start: 10, occurrence: 1 },
      { segment: 2, start: 0, occurrence: 0 },
    ]);
    expect(findMatches(segments, "")).toEqual([]);
  });

  it("doesn't count overlapping matches twice", () => {
    expect(findMatches([{ id: "x", text: "aaaa", reveal: [], exact: true }], "aa")).toHaveLength(2);
  });

  it("isn't capped, so from the end of a long chat a common letter lands in the last turn", () => {
    const items: TimelineItem[] = [];
    for (let turn = 0; turn < 500; turn += 1) {
      items.push(user(`u${turn}`, `turn ${turn} needs another run`));
      for (let call = 0; call < 4; call += 1) items.push(tool(`t${turn}-${call}`, { output: "nine new lines\n".repeat(4) }));
      items.push(reply(`a${turn}`, `Done with turn ${turn}, nothing pending.`));
    }
    const long = segmentsOf(items);
    const matches = findMatches(long, "n");
    expect(matches.length).toBeGreaterThan(20_000);
    expect(long[matches[matchFrom(matches, long, "end")]!.segment]!.id).toBe("a499");
    expect(long[matches[matchFrom(matches, long, { segment: "u499", start: 0 })]!.segment]!.id).toBe("u499");
  });
});

describe("stepping", () => {
  it("wraps around both ends", () => {
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(-1, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(-1);
  });

  it("starts a new query at the origin, or at the newest match from the end", () => {
    const segments: FindSegment[] = ["a", "b", "c"].map((id) => ({ id, text: "x x", reveal: [], exact: true }));
    const matches = findMatches(segments, "x");
    expect(matchFrom(matches, segments, "end")).toBe(5);
    expect(matchFrom(matches, segments, { segment: "b", start: 1 })).toBe(3);
    expect(matchFrom(matches, segments, { segment: "c", start: 3 })).toBe(0);
    expect(matchFrom(matches, segments, { segment: "gone", start: 0 })).toBe(0);
  });

  it("keeps the match on show where it is while output arrives around it", () => {
    const before: FindSegment[] = ["a", "b"].map((id) => ({ id, text: "x x", reveal: [], exact: true }));
    const place = { segment: "b", start: 2 };
    const at = (segments: FindSegment[]) =>
      placeIndex(place, findMatches(segments, "x"), new Map(segments.map((segment, index) => [segment.id, index])));
    expect(at(before)).toBe(3);
    // New output below doesn't move it; a new row above moves its index along with it.
    expect(at([...before, { id: "c", text: "x", reveal: [], exact: true }])).toBe(3);
    expect(at([{ id: "z", text: "x x x", reveal: [], exact: true }, ...before])).toBe(6);
    // Its text gone (a streamed row rewritten), the next match after the place stands in.
    expect(at([before[0]!, { id: "b", text: "x", reveal: [], exact: true }, { id: "c", text: "x", reveal: [], exact: true }])).toBe(3);
    expect(placeIndex(null, findMatches(before, "x"), new Map())).toBe(-1);
  });

  it("shows a new query's first match once, and only once the deferred search has caught up", () => {
    // Reopened over a selection: "foo" is still being searched while "bar" is typed in.
    expect(freshQuery(true, "bar", "foo", "")).toBe(false);
    expect(freshQuery(true, "bar", "bar", "")).toBe(true);
    // Output arriving under the same query doesn't show it again.
    expect(freshQuery(true, "bar", "bar", "bar")).toBe(false);
    expect(freshQuery(false, "bar", "bar", "")).toBe(false);
  });

  it("labels the count", () => {
    expect(matchLabel(0, 0)).toBe("No matches");
    expect(matchLabel(2, 12)).toBe("3 of 12");
    expect(matchLabel(0, 22_400)).toBe("1 of 22400");
    expect(matchLabel(-1, 1)).toBe("1 match");
    expect(matchLabel(-1, 5)).toBe("5 matches");
  });
});

describe("locateInChunks", () => {
  const chunk = (text: string, at: number, breakBefore = false): TextChunk => ({ text, at, breakBefore });

  it("finds a match split across highlighted spans", () => {
    const found = locateInChunks([chunk("const fe", 0), chunk("tch", 8), chunk("Json = 1", 11)], "FETCHjson");
    expect(found).toEqual([{ startChunk: 0, startOffset: 6, endChunk: 2, endOffset: 4, at: 6 }]);
  });

  it("doesn't run a match across a line break", () => {
    expect(locateInChunks([chunk("ab", 0), chunk("cd", 2, true)], "bc")).toEqual([]);
    expect(locateInChunks([chunk("ab", 0), chunk("cd", 2)], "bc")).toHaveLength(1);
  });

  it("reports where a match sits in the segment's text after a skipped stretch", () => {
    // A clipped output: its head, then its tail resuming at offset 100, the cut a break between them.
    const found = locateInChunks([chunk("head x", 0), chunk("tail x", 100, true)], "x");
    expect(found.map((match) => match.at)).toEqual([5, 105]);
    expect(found[1]).toMatchObject({ startChunk: 1, startOffset: 5, endChunk: 1, endOffset: 6 });
    // The end of the head and the start of the tail never make a match the output doesn't have.
    expect(locateInChunks([chunk("ab", 0), chunk("cd", 100, true)], "bc")).toEqual([]);
  });

  it("picks the on-screen match by offset when it can, else by order", () => {
    const onScreen = locateInChunks([chunk("x . x . x", 0)], "x");
    expect(pickOnScreen(onScreen, { segment: 0, start: 4, occurrence: 9 }, true)).toBe(1);
    // Exact text whose match isn't drawn yet (a clipped output's middle) has none to show, not another.
    expect(pickOnScreen(onScreen, { segment: 0, start: 2, occurrence: 1 }, true)).toBe(-1);
    expect(pickOnScreen(onScreen, { segment: 0, start: 7, occurrence: 2 }, false)).toBe(2);
    expect(pickOnScreen(onScreen, { segment: 0, start: 0, occurrence: 7 }, false)).toBe(2);
    expect(pickOnScreen([], { segment: 0, start: 0, occurrence: 0 }, true)).toBe(-1);
  });
});

describe("RevealBus", () => {
  it("tells only the disclosures in the way", () => {
    const bus = new RevealBus();
    const turn = vi.fn();
    const other = vi.fn();
    bus.listen("turn:u1", turn);
    bus.listen("turn:u2", other);
    const request = { chain: ["turn:u1", "group:g1"], segment: "t1:output", start: 3, length: 1 };
    bus.reveal(request);
    expect(turn).toHaveBeenCalledWith(request);
    expect(other).not.toHaveBeenCalled();
  });

  it("reaches a disclosure that mounts while the request is out, until the match is shown", () => {
    const bus = new RevealBus();
    bus.reveal({ chain: ["turn:u1", "group:g1"], segment: "t1:output", start: 0, length: 1 });
    const group = vi.fn();
    bus.listen("group:g1", group);
    expect(group).toHaveBeenCalledTimes(1);
    bus.settle();
    const late = vi.fn();
    bus.listen("group:g1", late);
    expect(late).not.toHaveBeenCalled();
  });

  it("stops telling a disclosure once it unmounts", () => {
    const bus = new RevealBus();
    const listener = vi.fn();
    const stop = bus.listen("tool:t1", listener);
    stop();
    bus.reveal({ chain: ["tool:t1"], segment: "t1:output", start: 0, length: 1 });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("foundMessage", () => {
  const found = (role: "user" | "assistant", query: string, text: string) => ({
    role, query, snippet: searchSnippet(text, text.toLowerCase().indexOf(query.toLowerCase()), query.length),
  });
  const second = "Then the heron queue drained.";
  const items = [user("u1", "Where is the heron?"), reply("a1", "The heron is in the pond."), user("u2", "Go on"), reply("a2", second)];

  it("tells the message by its snippet, not by the first text that matches", () => {
    expect(foundMessage(items, found("assistant", "Heron", second))).toBe("a2");
    expect(foundMessage(items, found("user", "heron", "Where is the heron?"))).toBe("u1");
  });

  it("takes the first message of that side when the reply is kept in parts", () => {
    expect(foundMessage(items, found("assistant", "heron", `Intro.\n\n${"x".repeat(90)} heron`))).toBe("a1");
  });

  it("finds nothing when the match isn't drawn or isn't there", () => {
    const link = "See [the notes](https://example.com/heron) first.";
    expect(foundMessage([reply("a0", link), ...items], found("assistant", "heron", link))).toBeUndefined();
    expect(foundMessage(items, found("assistant", "egret", "An egret."))).toBeUndefined();
    expect(foundMessage([], found("user", "heron", "heron"))).toBeUndefined();
  });
});
