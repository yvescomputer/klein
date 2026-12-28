import { describe, expect, it } from "vitest";
import { rememberableCheck, testCounts, testOutcome, unwrapShell } from "../src/shared/checks.js";

const ask = (command: string) => rememberableCheck({ kind: "shell", command });

describe("rememberableCheck", () => {
  it.each(["pnpm test", "npm run lint", "pnpm --filter klein test", "npx vitest run test/a.test.ts", "cargo clippy", "pytest -k 'a b'", "tsc --noEmit", "pnpm run test:unit"])(
    "offers %s", (command) => expect(ask(command)).toBe(command));

  it.each([
    "pnpm test && git push", "pnpm test; rm -rf x", "pnpm test | tail", "pnpm test > out", "pnpm test $(curl x)", "pnpm test\nrm x",
    "NODE_OPTIONS=--require=x pnpm test", "pnpm -C /elsewhere test", "npm run deploy", "npm publish", "npm test-and-deploy",
    "eslint --fix .", "npm run lint:fix", "rm -rf test", "git push", "tsc", "make", "npm install",
  ])("never offers %s", (command) => expect(ask(command)).toBeUndefined());

  it("only covers shell approvals that a plain Allow answers", () => {
    expect(rememberableCheck({ kind: "mcp", command: "pnpm test" })).toBeUndefined();
    expect(rememberableCheck({ kind: "shell", command: "pnpm test", requiresUserInteraction: true })).toBeUndefined();
  });

  it("sees through the shell Codex wraps commands in, and nothing cleverer", () => {
    expect(ask("/usr/bin/zsh -lc 'pnpm test'")).toBe("pnpm test");
    expect(unwrapShell('bash -lc "pnpm test"')).toBe("pnpm test");
    expect(ask("bash -lc 'pnpm test && rm x'")).toBeUndefined();
    expect(ask("bash -lc 'pnpm test' extra")).toBeUndefined();
    expect(ask(`bash -lc "pnpm test $(x)"`)).toBeUndefined();
  });
});

describe("testOutcome", () => {
  it("knows a tool the package manager starts by name, which an approval still doesn't remember", () => {
    for (const command of ["pnpm vitest run", "pnpm --filter shop vitest run test/a.test.ts 2>&1", "yarn jest"]) {
      expect(testOutcome(command, true)).toBe("passed");
      expect(rememberableCheck({ kind: "shell", command })).toBeUndefined();
    }
    expect(testOutcome("pnpm add vitest", true)).toBeUndefined();
  });

  it("claims only what the exit status proves", () => {
    expect(testOutcome("pnpm test", true)).toBe("passed");
    expect(testOutcome("pnpm test", false)).toBe("failed");
    expect(testOutcome("cd app && pnpm test 2>&1", false)).toBe("failed");
    expect(testOutcome("pnpm lint && pnpm test", true)).toBe("passed");
    expect(testOutcome("pnpm lint && pnpm test", false)).toBe("run");
    expect(testOutcome("pnpm test 2>&1 | tail -20", true)).toBe("run");
    expect(testOutcome("pnpm test || true", true)).toBe("run");
    expect(testOutcome("pnpm test; echo done", true)).toBe("run");
  });

  it("ignores commands that only mention tests", () => {
    expect(testOutcome("grep -r 'pnpm test' .", true)).toBeUndefined();
    expect(testOutcome("echo 'x; pnpm test'", true)).toBeUndefined();
    expect(testOutcome("pnpm lint", true)).toBeUndefined();
  });
});

describe("testCounts", () => {
  it.each([
    ["vitest", " Test Files  2 passed (2)\n\u001b[2m      Tests \u001b[22m \u001b[32m8 passed\u001b[39m (8)", 8, 0],
    ["jest", "Test Suites: 1 failed, 1 total\nTests:       1 failed, 2 skipped, 13 passed, 16 total", 13, 1],
    ["pytest", "tests/test_a.py ....\n===== 1 failed, 11 passed, 2 warnings in 0.52s =====", 11, 1],
    ["pytest -q", "14 passed in 0.31s", 14, 0],
    ["cargo", "test result: ok. 5 passed; 0 failed; 0 ignored\ntest result: ok. 2 passed; 0 failed; 0 ignored", 7, 0],
    ["node", "\u2139 tests 4\n\u2139 pass 3\n\u2139 fail 1", 3, 1],
  ])("reads %s", (_, output, passed, failed) => expect(testCounts(output)).toEqual({ passed, failed }));

  it("doesn't take other words for totals", () => {
    expect(testCounts("it says 12 passed of 14\nTests are green\nTest Files  2 passed (2)")).toBeUndefined();
  });
});
