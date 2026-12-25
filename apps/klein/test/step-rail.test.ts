import { describe, expect, it } from "vitest";
import { conflictLine, railReach } from "../src/renderer/step-progress.js";

describe("step rail", () => {
  it("grows the line up to the step that is working", () => {
    expect(railReach([{ status: "pending" }, { status: "pending" }])).toBe(0);
    expect(railReach([{ status: "running" }, { status: "pending" }, { status: "pending" }])).toBe(0);
    expect(railReach([{ status: "completed" }, { status: "running" }, { status: "pending" }])).toBe(0.5);
    expect(railReach([{ status: "completed" }, { status: "completed" }, { status: "completed" }])).toBe(1);
    expect(railReach([{ status: "completed" }])).toBe(1);
  });

  it("names the steps that edited the same files", () => {
    expect(conflictLine(["Build", "Review"], ["auth.ts"])).toBe("Build and Review edited auth.ts. Reconciling.");
    expect(conflictLine(["Build", "Review", "Test"], ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"])).toBe(
      "Build, Review and Test edited a.ts, b.ts, c.ts, d.ts and 1 more. Reconciling.",
    );
  });
});