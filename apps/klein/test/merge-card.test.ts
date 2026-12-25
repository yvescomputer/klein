import { describe, expect, it } from "vitest";
import type { MergePreview } from "../src/shared/ipc.js";
import { mergeCopy, mergePaths, mergeRows, resolvePrompt } from "../src/renderer/merge-graph.js";

const preview: MergePreview = {
  branch: "feat",
  base: "main",
  commits: [
    { hash: "aaa", subject: "Refresh sessions", author: "You", at: 200, lane: "branch" },
    { hash: "bbb", subject: "Rotate keys", author: "Sam", at: 100, lane: "base" },
  ],
  ahead: 1,
  behind: 1,
  omitted: 0,
  state: "conflict",
  conflictCount: 2,
  conflicts: [{ path: "auth.ts", author: "Sam", patch: "@@ -1 +1 @@\n-old\n+new" }],
  dirty: false,
};

describe("merge graph", () => {
  it("puts this branch on the trunk and the base beside it", () => {
    const rows = mergeRows(preview, 200_000);
    expect(rows.map((row) => row.key)).toEqual(["tip", "aaa", "bbb", "fork"]);
    expect(rows[1]).toMatchObject({ rail: 0, pill: "feat", tone: "branch" });
    expect(rows[2]).toMatchObject({ rail: 1, pill: "main", tone: "base" });
    const apart = mergePaths(rows, false);
    const joined = mergePaths(rows, true);
    expect(apart.dots.find((dot) => dot.key === "aaa")?.x).toBe(10);
    expect(apart.dots.find((dot) => dot.key === "bbb")?.x).toBe(24);
    expect(joined.branches.length).toBeGreaterThan(apart.branches.length);
  });

  it("names the lanes only when there are two, and keeps hash and age apart", () => {
    const solo: MergePreview = { ...preview, commits: [preview.commits[0]!], behind: 0 };
    const rows = mergeRows(solo, 200_000 + 9 * 60_000);
    expect(rows[1]).toMatchObject({ hash: "aaa", age: "9m" });
    expect(rows[1]?.pill).toBeUndefined();
  });

  it("puts elided commits above the fork, without a dot", () => {
    const rows = mergeRows({ ...preview, omitted: 7 }, 200_000);
    expect(rows.map((row) => row.key)).toEqual(["tip", "aaa", "bbb", "more", "fork"]);
    expect(rows[3]?.title).toBe("7 earlier commits");
    expect(mergePaths(rows, false).dots.map((dot) => dot.key)).not.toContain("more");
  });

  it("says to commit before it says the merge is clean, and stays quiet once contained", () => {
    expect(mergeCopy(preview).status).toBe("2 conflicts with main");
    expect(mergeCopy({ ...preview, dirty: true })).toMatchObject({
      status: "Commit the last changes",
      aside: "2 conflicts with main",
      tone: "conflict",
    });
    expect(mergeCopy({ ...preview, state: "clean", conflictCount: 0, conflicts: [] }).status).toBe(
      "Merges cleanly into main",
    );
    const contained: MergePreview = {
      ...preview,
      ahead: 0,
      behind: 0,
      commits: [],
      state: "contained",
      conflictCount: 0,
      conflicts: [],
    };
    expect(mergeRows(contained, 0)).toEqual([]);
    expect(mergeCopy(contained).status).toBe("main already has everything on this branch");
  });

  it("asks the agent to merge the base in and keep both sides", () => {
    expect(resolvePrompt(preview)).toBe(
      "Merge `main` into `feat` and resolve the conflicts in auth.ts. Sam changed the same lines on main while this branch was out. Keep both sides' intent.",
    );
  });
});
