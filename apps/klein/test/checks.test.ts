import { describe, expect, it } from "vitest";
import { rememberableCheck, testOutcome, unwrapShell } from "../src/shared/checks.js";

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
