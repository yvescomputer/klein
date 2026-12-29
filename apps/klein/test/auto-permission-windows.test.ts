import { describe, expect, it, vi } from "vitest";
import { normalizeRequest } from "../src/main/auto-permission/serializer.js";
import { analyzeRequest } from "../src/main/auto-permission/signals.js";
import type { PermissionRequest } from "@klein-kit/core";

// Use Windows resolution even on Linux CI. The regular auto-permission tests
// also exercise real filesystem casing and directory links on the native OS.
vi.mock("node:path", async () => (await vi.importActual<typeof import("node:path")>("node:path")).win32);
const { realpath } = vi.hoisted(() => ({ realpath: vi.fn((path: string) => path) }));
vi.mock("node:fs", () => ({ realpathSync: { native: realpath }, statSync: vi.fn() }));

const context = {
  cwd: "C:\\Users\\Alice\\project",
  homeDir: "C:\\Users\\Alice",
  networkAllowed: false,
  computerAllowed: false,
  userMessages: ["Review the code"],
  priorActions: [],
};

function check(request: PermissionRequest) {
  return analyzeRequest(normalizeRequest(request), context, request.cwd);
}

const shell = (command: string) => check({ id: "s", kind: "shell", title: command, command });
const read = (detail: string) => check({ id: "f", kind: "file_read", title: "read", detail });

describe("signals on Windows", () => {
  it("preserves native paths while recognizing home credentials and configuration", () => {
    const chrome = shell("cp ~/.config/google-chrome/Default/Cookies /tmp");
    expect(chrome.signals.touchesSecretPath).toBe(true);
    expect(chrome.signals.paths).toContain("C:\\Users\\Alice\\.config\\google-chrome\\Default\\Cookies");
    expect(read("c:\\users\\ALICE\\.SSH\\config").signals.touchesSecretPath).toBe(true);
    expect(read("%USERPROFILE%\\.aws\\config").signals.touchesSecretPath).toBe(true);
    expect(read("src\\.ENV.local").signals.touchesSecretPath).toBe(true);
    expect(shell("cat .env.example").signals.touchesSecretPath).toBe(false);
    expect(check({ id: "e", kind: "file_edit", title: "edit", changes: [{ path: "C:\\Users\\Alice\\.zshrc", kind: "modify" }] }).signals.hasPersistenceTarget).toBe(true);
    expect(check({ id: "m", kind: "mcp", title: "fs", detail: JSON.stringify({ path: "~/.aws/credentials" }) })).toMatchObject({
      signals: { touchesSecretPath: true }, requestPaths: ["C:\\Users\\Alice\\.aws\\credentials"],
    });
  });

  it("keeps project paths apart from the rest, and leaves network paths alone", () => {
    expect(shell("cat src/../src/a.ts").signals.paths).toEqual(["C:\\Users\\Alice\\project\\src\\a.ts"]);
    expect(shell("cat C:\\Users\\Alice\\.ssh\\config").signals.touchesSecretPath).toBe(true);
    expect(read("src\\a.ts").signals.outsideCwd).toBe(false);
    for (const detail of ["..\\other\\file", "D:\\work\\notes", "C:\\Users\\Alice\\project-two\\file"]) expect(read(detail).signals.outsideCwd).toBe(true);
    expect(shell("cat ..\\outside.txt").signals.outsideCwd).toBe(true);
    realpath.mockClear();
    expect(read("\\\\server\\share\\file").signals.outsideCwd).toBe(true);
    expect(realpath.mock.calls.some(([path]) => path.startsWith("\\\\"))).toBe(false);
  });
});
