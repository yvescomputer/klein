import { describe, expect, it } from "vitest";
import { prChecksOf, prStateOf } from "../src/main/git.js";

const run = (status: string, conclusion = "") => ({ __typename: "CheckRun", status, conclusion });
const context = (state: string) => ({ __typename: "StatusContext", state });

describe("prStateOf", () => {
  it("reports merged and closed PRs whatever their checks say", () => {
    expect(prStateOf({ state: "MERGED", statusCheckRollup: [run("COMPLETED", "FAILURE")] })).toBe("merged");
    expect(prStateOf({ state: "CLOSED" })).toBe("closed");
  });

  it("calls an open PR failing on a failed check or a conflict", () => {
    expect(prStateOf({ state: "OPEN", statusCheckRollup: [run("COMPLETED", "SUCCESS"), run("COMPLETED", "FAILURE")] })).toBe(
      "failing",
    );
    expect(prStateOf({ state: "OPEN", statusCheckRollup: [context("ERROR")] })).toBe("failing");
    expect(prStateOf({ state: "OPEN", mergeable: "CONFLICTING" })).toBe("failing");
  });

  it("calls it pending while any check is still running", () => {
    expect(prStateOf({ state: "OPEN", statusCheckRollup: [run("COMPLETED", "SUCCESS"), run("IN_PROGRESS")] })).toBe(
      "pending",
    );
    expect(prStateOf({ state: "OPEN", statusCheckRollup: [context("PENDING")] })).toBe("pending");
  });

  it("calls it open when every check passed, or there are none", () => {
    expect(prStateOf({ state: "OPEN", statusCheckRollup: [run("COMPLETED", "SUCCESS"), context("SUCCESS")] })).toBe(
      "open",
    );
    expect(prStateOf({ state: "OPEN", mergeable: "MERGEABLE" })).toBe("open");
  });
});

describe("prChecksOf", () => {
  it("names each check and drops the ones with no name", () => {
    expect(
      prChecksOf([
        { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
        { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "" },
        { __typename: "CheckRun", name: "types", status: "COMPLETED", conclusion: "FAILURE" },
        { __typename: "StatusContext", context: "preview", state: "PENDING" },
        { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
        { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      ]),
    ).toEqual([
      { name: "test", state: "passed" },
      { name: "lint", state: "pending" },
      { name: "types", state: "failed" },
      { name: "preview", state: "pending" },
    ]);
  });
});
