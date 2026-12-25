import { describe, expect, it } from "vitest";
import { showsBranch } from "../src/renderer/tab-sidebar.js";

const folder = {};
const worktree = { worktree: { path: "/work/alpha-wt", branch: "klein/abc", base: "main" } };
const prBranch = { branch: "feature", pr: "pending" as const, prNumber: 7 };

describe("showsBranch", () => {
  it("badges a project-folder PR only on chats whose last turn was on its branch", () => {
    expect(showsBranch(folder, { branch: "feature" }, prBranch)).toBe(true);
    expect(showsBranch(folder, { branch: "main" }, prBranch)).toBe(false);
    // Chats from before the branch was recorded, and drafts, don't claim it either.
    expect(showsBranch(folder, {}, prBranch)).toBe(false);
    expect(showsBranch(folder, undefined, prBranch)).toBe(false);
  });

  it("leaves a project-folder branch without a PR off the row", () => {
    expect(showsBranch(folder, { branch: "feature" }, { branch: "feature", pr: "none" })).toBe(false);
  });

  it("always badges a worktree chat's own branch", () => {
    expect(showsBranch(worktree, undefined, { branch: "klein/abc", pr: "none" })).toBe(true);
    expect(showsBranch(worktree, { branch: "main" }, prBranch)).toBe(true);
  });
});
