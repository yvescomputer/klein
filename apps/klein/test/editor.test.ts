import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: { openPath: vi.fn(async () => "") } }));

const { defaultEditorCommand, installedEditors, needsTerminal, openInEditor } = await import("../src/main/tools.js");
const { editorName } = await import("../src/shared/editors.js");

const linux = process.platform === "linux";

describe("editorName", () => {
  it("names an editor from its command, path, quotes and flags aside", () => {
    expect(editorName("cursor")).toBe("Cursor");
    expect(editorName("/usr/bin/code --reuse-window")).toBe("VS Code");
    expect(editorName('"C:\\Program Files\\Zed\\zed.exe" -n')).toBe("Zed");
    expect(editorName("my-editor --wait")).toBe("my-editor");
    expect(editorName("  ")).toBeUndefined();
  });
});

describe("needsTerminal", () => {
  it("knows terminal editors, and emacs only when told to stay in the terminal", () => {
    expect(needsTerminal(["nvim", "file"])).toBe(true);
    expect(needsTerminal(["/usr/bin/hx"])).toBe(true);
    expect(needsTerminal(["code", "."])).toBe(false);
    expect(needsTerminal(["emacs"])).toBe(false);
    expect(needsTerminal(["emacs", "-nw"])).toBe(true);
  });
});

describe.runIf(linux)("openInEditor on Linux", () => {
  let bin: string;
  let log: string;
  let project: string;
  const savedPath = process.env["PATH"];

  /** A stand-in program that records how it was called. */
  const program = (name: string, exit = 0) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${exit}\n`);
    chmodSync(path, 0o755);
  };
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n");
    } catch {
      return [];
    }
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), "klein-editor-"));
    bin = join(root, "bin");
    project = join(root, "project");
    mkdirSync(bin);
    mkdirSync(project);
    log = join(root, "calls.log");
    // Only the stand-ins: whatever this machine has installed stays out of it.
    process.env["PATH"] = bin;
  });

  afterEach(() => {
    process.env["PATH"] = savedPath;
  });

  it("prefers Omarchy's launcher, then $VISUAL, then a GUI editor, then $EDITOR", () => {
    program("nvim");
    expect(defaultEditorCommand({ EDITOR: "nvim" })).toEqual(["nvim"]);
    program("code");
    expect(defaultEditorCommand({})).toEqual(["code"]);
    expect(defaultEditorCommand({ EDITOR: "nvim" })).toEqual(["code"]);
    expect(defaultEditorCommand({ VISUAL: "nvim", EDITOR: "nano" })).toEqual(["nvim"]);
    expect(defaultEditorCommand({ EDITOR: "nvim", VISUAL: "code --wait" })).toEqual(["code", "--wait"]);
    expect(defaultEditorCommand({ VISUAL: "not-installed" })).toEqual(["code"]);
    program("omarchy-launch-editor");
    expect(defaultEditorCommand({ EDITOR: "nvim" })).toEqual(["omarchy-launch-editor"]);
  });

  it("finds what is installed, and falls back to a terminal editor when nothing else is set", () => {
    expect(installedEditors()).toEqual([]);
    expect(defaultEditorCommand({})).toEqual([]);
    program("nvim");
    expect(defaultEditorCommand({})).toEqual(["nvim"]);
    program("subl");
    program("cursor");
    expect(installedEditors()).toEqual(["cursor", "subl", "nvim"]);
    expect(defaultEditorCommand({})).toEqual(["cursor"]);
  });

  it("opens a terminal editor in a terminal", async () => {
    program("nvim");
    program("xdg-terminal-exec");
    await openInEditor(project, "src/app.ts", "nvim", "");
    await settle();
    expect(calls()).toEqual([`xdg-terminal-exec nvim ${join(project, "src/app.ts")}`]);
  });

  it("uses the terminal from the settings when there is one", async () => {
    program("nvim");
    program("xdg-terminal-exec");
    program("alacritty");
    await openInEditor(project, undefined, "nvim", "alacritty");
    await settle();
    expect(calls()).toEqual([`alacritty -e nvim ${project}`]);
  });

  it("reports an editor that exits straight away", async () => {
    program("broken-editor", 2);
    await expect(openInEditor(project, undefined, "broken-editor", "")).rejects.toThrow(
      "broken-editor exited straight away (code 2).",
    );
  });

  it("won't open a folder in the file manager when there's no editor", async () => {
    const editor = process.env["EDITOR"];
    const visual = process.env["VISUAL"];
    delete process.env["EDITOR"];
    delete process.env["VISUAL"];
    try {
      await expect(openInEditor(project, undefined, "", "")).rejects.toThrow("No editor found. Set one in Settings.");
    } finally {
      if (editor !== undefined) process.env["EDITOR"] = editor;
      if (visual !== undefined) process.env["VISUAL"] = visual;
    }
  });
});
