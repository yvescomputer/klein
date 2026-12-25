import { describe, expect, it } from "vitest";
import { handoffText, providerHandoffText } from "../src/main/handoff.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

describe("providerHandoffText", () => {
  it("sends only attributed, visible messages, including typed commands and explicit quotes", () => {
    const history: TranscriptMessage[] = [
      {
        role: "user", text: "/fix sidebar", sent: "PRIVATE expanded prompt with checklist and thread details",
        references: [{ text: "Line 1\nLine 2", note: "Only this part" }, { thread: "t2", title: "PRIVATE" }],
        attachments: [{ id: "id", name: "PRIVATE", size: 1, kind: "file", mimeType: "text/plain", path: "PRIVATE", previewUrl: "PRIVATE" }],
      },
      { role: "assistant", text: "Updated it.\nCurrent request follows." },
      { role: "user", text: "Check tests", from: { title: "Review" } },
    ];
    const context = providerHandoffText(history);
    expect(context).toContain("background only");
    expect(context).toContain("User: > Line 1\n  > Line 2\n  Comment: Only this part");
    expect(context).toContain("/fix sidebar");
    expect(context).toContain("Assistant: Updated it.\n  Current request follows.");
    expect(context).toContain("Another thread: Check tests");
    expect(context).not.toContain("PRIVATE");
    expect(context).toMatch(/Current request follows\.\n\n$/);
    expect(handoffText(history)).toContain("PRIVATE expanded prompt"); // Existing fork behavior.
    expect(providerHandoffText([])).toBe("");
  });

  it("recovers interrupted text in order, without duplicating a saved reply or including unrelated timeline text", () => {
    const context = providerHandoffText([
      { role: "user", text: "Investigate", turnId: "1" },
      { role: "assistant", text: "", turnId: "1" },
      { role: "user", text: "Continue", turnId: "2" },
      { role: "assistant", text: "Patched", turnId: "2" },
    ], [
      { kind: "user", turnId: "1", turnOutcome: "failed" },
      { kind: "assistant", text: "Found the cause" },
      { kind: "reasoning", text: "PRIVATE" },
      { kind: "assistant", text: "Working on a fix" },
      { kind: "user", turnId: "2", turnOutcome: "interrupted" },
      { kind: "assistant", text: "Patched" },
      { kind: "user", turnId: "3", turnOutcome: "failed" },
      { kind: "assistant", text: "PRIVATE" },
    ]);
    expect(context).toMatch(/Investigate.*Assistant \(partial\): Found the cause.*Working on a fix.*Continue.*Patched/s);
    expect(context.match(/Patched/g)).toHaveLength(1);
    expect(context).not.toContain("PRIVATE");
  });

  it("includes only recent shell outcomes and changed paths from the saved timeline", () => {
    const context = providerHandoffText([{ role: "user", text: "Check build" }], [
      null, 42, { kind: "tool" }, { kind: "changes", files: [null, true, { path: 2 }] },
      { kind: "tool", toolKind: "shell", status: "success", input: { command: "pnpm test --token PRIVATE" }, output: "PRIVATE" },
      { kind: "tool", toolKind: "shell", status: "error", input: { cmd: "npm run build" }, title: "PRIVATE" },
      { kind: "changes", files: Array.from({ length: 10 }, (_, i) => ({ path: `f${i}.js`, patch: "PRIVATE" })) },
      { kind: "changes", reverted: true, files: [{ path: "src/main.ts" }] },
      { kind: "tool", toolKind: "mcp", status: "success", input: "PRIVATE", output: "PRIVATE" },
      { kind: "subagent", items: [{ kind: "changes", files: [{ path: "PRIVATE" }] }] },
    ]);
    expect(context).toContain("pnpm test (success)");
    expect(context).toContain("npm run build (error)");
    expect(context).toContain("Changed f9.js");
    expect(context).toContain("Reverted src/main.ts");
    expect(context).not.toContain("f0.js");
    expect(context).not.toContain("PRIVATE");
  });

  it("retains the original request and the newest messages even when individual replies exceed the budget", () => {
    const context = providerHandoffText([
      { role: "user", text: "Initial " + "x".repeat(80_000) + " constraint" },
      { role: "assistant", text: "old answer" },
      ...Array.from({ length: 10 }, () => ({ role: "user" as const, text: "x".repeat(10_000) })),
      { role: "user", text: "Last question" },
      { role: "assistant", text: "Latest " + "y".repeat(80_000) + " conclusion" },
    ]);
    expect(context.length).toBeLessThanOrEqual(60_000);
    expect(context).toContain("messages omitted");
    expect(context).not.toContain("old answer");
    expect(context).toMatch(/User: Initial .*truncated.* constraint.*Last question.*Assistant: Latest .*truncated.* conclusion/s);
  });

  it("keeps a long individual message intact if the whole conversation fits", () => {
    const text = "a".repeat(20_000) + " middle " + "b".repeat(20_000);
    expect(providerHandoffText([{ role: "user", text: "Review" }, { role: "assistant", text }])).toContain(text);
  });
});
