import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import hljs from "highlight.js/lib/common";
import { describe, expect, it } from "vitest";
import type { CustomCommand } from "../src/shared/ipc.js";
import { parseChatArgs } from "../src/chat/args.js";
import { commandSuggestions, fileSuggestions, matchScore, tokenAt, valueSuggestions } from "../src/chat/completions.js";
import { kleinDataDir, readDesktopDefaults } from "../src/chat/defaults.js";
import * as edit from "../src/chat/editor.js";
import { checklistLines, diffLines, entryLines, toolHeadline, toolResult, unwrapShell } from "../src/chat/entries.js";
import { highlight, useHighlighter } from "../src/chat/highlight.js";
import { PromptHistory, recall } from "../src/chat/history.js";
import { renderMarkdown, splitSettled } from "../src/chat/markdown.js";
import { approvalChoices, approvalTitle, nextMode, questionChoices, typedProblem } from "../src/chat/panels.js";
import { createStyle, stripAnsi, truncate, visibleWidth, wrap } from "../src/chat/style.js";
import { parseCommandLine } from "../src/main/launch.js";

const root = mkdtempSync(join(tmpdir(), "klein-chat-"));
const repo = join(root, "repo");
mkdirSync(join(repo, "packages", "core"), { recursive: true });
writeFileSync(join(root, "notes.txt"), "");

const plain = createStyle(false);
const color = createStyle(true);
/** Styled output with the styling taken off, to read what it says. */
const text = (lines: string[]): string => stripAnsi(lines.join("\n"));

describe("klein chat on the command line", () => {
  it("is its own command, so a folder named chat is ./chat", () => {
    expect(parseCommandLine(["chat", "-a", "codex", "."], root)).toEqual({ kind: "chat", args: ["-a", "codex", "."] });
  });
});

describe("parseChatArgs", () => {
  it("defaults to the current folder", () => {
    expect(parseChatArgs([], repo)).toEqual({ kind: "chat", options: { cwd: repo } });
  });

  it("reads the agent, model, effort, mode and first prompt", () => {
    const command = parseChatArgs(["-a", "Claude", "-m", "opus", "-e", "high", "--mode", "full-auto", "-p", "fix it", "repo"], root);
    expect(command).toEqual({
      kind: "chat",
      options: { cwd: repo, provider: "claude", model: "opus", effort: "high", mode: "full-auto", prompt: "fix it" },
    });
  });

  it("reports what it can't use before any agent starts", () => {
    expect(parseChatArgs(["-a", "gpt"], root)).toMatchObject({ kind: "error", message: expect.stringContaining('no agent "gpt"') });
    for (const mode of ["yolo", "plan"]) {
      expect(parseChatArgs(["--mode", mode], root)).toMatchObject({ kind: "error" });
    }
    expect(parseChatArgs(["--mode", "just-looking"], root)).toMatchObject({ options: { mode: "read-only" } });
    expect(parseChatArgs(["--mode", "ask"], root)).toMatchObject({ options: { mode: "ask" } });
    expect(parseChatArgs(["--mode", "auto"], root)).toMatchObject({ options: { mode: "accept-edits" } });
    expect(parseChatArgs(["--mode", "full-access"], root)).toMatchObject({ options: { mode: "full-auto" } });
    expect(parseChatArgs(["-e", "huge"], root)).toMatchObject({ kind: "error" });
    expect(parseChatArgs(["missing"], root)).toMatchObject({ kind: "error", message: "no such folder: missing" });
    expect(parseChatArgs(["notes.txt"], root)).toMatchObject({ kind: "error", message: "notes.txt is not a folder" });
    expect(parseChatArgs(["fix", "the", "bug"], root)).toMatchObject({ kind: "error", message: expect.stringContaining("-p") });
    expect(parseChatArgs(["--bogus"], root)).toMatchObject({ kind: "error" });
    expect(parseChatArgs(["-r", "abc"], root)).toMatchObject({ kind: "error", message: expect.stringContaining("--agent") });
    expect(parseChatArgs(["--token", "t"], root)).toMatchObject({ kind: "error" });
  });

  it("expands ~", () => {
    expect(parseChatArgs(["~"], root)).toMatchObject({ options: { cwd: homedir() } });
  });

  it("takes a server's klein://connect link whole, and the folder as the server names it", () => {
    const link = "klein://connect?url=wss%3A%2F%2F10.0.0.2%3A12199%2Fws&token=secret&name=box&fp=abcd";
    expect(parseChatArgs(["--server", link, "~/code/app"], root, {})).toEqual({
      kind: "chat",
      options: { cwd: "~/code/app", server: { url: "wss://10.0.0.2:12199/ws", token: "secret", fingerprint: "abcd", name: "box" } },
    });
    expect(parseChatArgs(["--server", "box:12199", "/srv/app"], root, { KLEIN_TOKEN: "env" })).toMatchObject({
      options: { server: { url: "box:12199", token: "env" } },
    });
    expect(parseChatArgs(["--server", "box"], root)).toMatchObject({ kind: "error", message: expect.stringContaining("folder on the server") });
  });
});

describe("desktop defaults", () => {
  it("finds Klein's data where Electron keeps it", () => {
    expect(kleinDataDir("linux", {}, "/home/a")).toBe("/home/a/.config/Klein");
    expect(kleinDataDir("linux", { XDG_CONFIG_HOME: "/x" }, "/home/a")).toBe("/x/Klein");
    expect(kleinDataDir("win32", { APPDATA: "D:\\AppData" }, "C:\\Home")).toBe("D:\\AppData\\Klein");
    expect(kleinDataDir("darwin", {}, "/Users/a")).toBe("/Users/a/Library/Application Support/Klein");
  });

  const data = join(root, "data");
  mkdirSync(data);
  writeFileSync(
    join(data, "workspace.json"),
    JSON.stringify({
      projects: [
        { id: "mono", path: repo },
        { id: "core", path: join(repo, "packages", "core") },
        { id: "other", path: join(root, "other") },
      ],
      chats: [
        { projectId: "mono", connectionId: "local", provider: "codex", model: "gpt-6.1-sol", updatedAt: 10 },
        { projectId: "core", connectionId: "local", provider: "claude", model: "claude-opus-4-8", updatedAt: 5 },
        { projectId: "core", connectionId: "server-1", provider: "pi", updatedAt: 50 },
        { projectId: "other", connectionId: "local", provider: "opencode", updatedAt: 40 },
      ],
      settings: { defaultMode: "full-auto", defaultEffort: "high" },
    }),
  );

  it("prefers the configured model over project history even without a CLI sidecar", () => {
    const dir = join(root, "configured");
    mkdirSync(dir);
    const defaultModel = { provider: "claude", model: "opus" };
    writeFileSync(join(dir, "workspace.json"), JSON.stringify({
      chats: [{ connectionId: "local", provider: "codex", updatedAt: 10 }],
      settings: { defaultModel, defaultEffort: "high" },
    }));
    expect(readDesktopDefaults(repo, dir)).toEqual({ ...defaultModel, effort: "high" });
  });

  it("starts with the agent and model of the latest local chat in the folder's project", () => {
    expect(readDesktopDefaults(repo, data)).toEqual({ provider: "codex", model: "gpt-6.1-sol", mode: "full-auto", effort: "high" });
    // The deepest project wins, and chats on servers don't count.
    expect(readDesktopDefaults(join(repo, "packages", "core", "src"), data)).toMatchObject({ provider: "claude", model: "claude-opus-4-8" });
  });

  it("falls back to the latest local chat anywhere, and to nothing", () => {
    expect(readDesktopDefaults(join(root, "elsewhere"), data)).toMatchObject({ provider: "opencode" });
    expect(readDesktopDefaults(join(root, "elsewhere"), data).model).toBeUndefined();
    expect(readDesktopDefaults(repo, join(root, "nowhere"))).toEqual({});
  });
});

describe("style", () => {
  it("measures columns, not characters", () => {
    expect(visibleWidth("\x1b[1mab\x1b[22m")).toBe(2);
    expect(visibleWidth("日本")).toBe(4);
  });

  it("wraps prose at word breaks and keeps code's spaces", () => {
    expect(wrap("one two three", 8)).toEqual(["one two", "three"]);
    expect(wrap("  indented text here", 12)).toEqual(["  indented", "  text here"]);
    expect(wrap("a   b", 3, true)).toEqual(["a  ", " b"]);
  });

  it("cuts with an ellipsis", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});

describe("renderMarkdown", () => {
  it("draws headings, lists with hanging indents, quotes and rules", () => {
    const out = text(renderMarkdown("## Title\n\n- one\n  - two\n- [x] done\n\n1. first\n2. second\n\n> said\n\n---", 40, color));
    expect(out).toBe(["Title", "", "• one", "  ◦ two", "☑ done", "", "1. first", "2. second", "", "│ said", "", "─".repeat(40)].join("\n"));
    const wrapped = text(renderMarkdown("- a list item long enough to wrap around", 20, color));
    expect(wrapped).toBe("• a list item long\n  enough to wrap\n  around");
  });

  it("styles inline code, bold and links, and keeps soft line breaks", () => {
    const out = renderMarkdown("Use `npm test`, **now**: [docs](https://x.dev)\nnext line", 80, color).join("\n");
    expect(out).toContain("\x1b[36mnpm test\x1b[39m");
    expect(out).toContain("\x1b[1mnow\x1b[22m");
    expect(stripAnsi(out)).toBe("Use npm test, now: docs (https://x.dev)\nnext line");
  });

  it("boxes tables, fitted to the width", () => {
    const out = text(renderMarkdown("| a | long header |\n|---|---:|\n| 1 | 2 |", 40, color));
    expect(out.split("\n")).toEqual(["┌───┬─────────────┐", "│ a │ long header │", "├───┼─────────────┤", "│ 1 │           2 │", "└───┴─────────────┘"]);
    for (const line of renderMarkdown("| a | b |\n|---|---|\n| " + "word ".repeat(30) + "| x |", 40, color)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(40);
    }
  });

  it("highlights code it knows, and labels it", () => {
    useHighlighter(hljs);
    const out = renderMarkdown("```ts\nconst a = 1;\n```", 80, color);
    expect(stripAnsi(out.join("\n"))).toBe("  ts\n  const a = 1;");
    expect(out[1]).toContain("\x1b[35mconst\x1b[39m");
    expect(highlight("x", "no-such-language", color)).toEqual(["x"]);
    useHighlighter(undefined);
  });

  it("passes markdown through as written when unstyled (piped)", () => {
    expect(renderMarkdown("# Title\n- **one**\n", 80, plain)).toEqual(["# Title", "- **one**"]);
  });
});

describe("splitSettled", () => {
  it("settles every block but the last, which may still grow", () => {
    expect(splitSettled("para one\n\npara tw")).toEqual({ settled: "para one\n\n", rest: "para tw" });
    expect(splitSettled("just one")).toEqual({ settled: "", rest: "just one" });
    // An open fence is one block till it closes.
    expect(splitSettled("```\ncode\n\nmore")).toEqual({ settled: "", rest: "```\ncode\n\nmore" });
    const list = splitSettled("- a\n- b\n\nafter");
    expect(list.settled + list.rest).toBe("- a\n- b\n\nafter");
    expect(list.rest).toBe("after");
  });
});

describe("transcript entries", () => {
  const base = { cwd: "/repo", home: "/home/a" };
  const shell = { id: "1", name: "Bash", kind: "shell" as const, input: { command: "npm test" } };

  it("words a tool the way the desktop does", () => {
    expect(stripAnsi(toolHeadline(shell, "success", base, color, 80))).toBe("● Ran npm test");
    const read = { id: "2", name: "Read", kind: "file_read" as const, input: { file_path: "/repo/src/a.ts" } };
    expect(stripAnsi(toolHeadline(read, "running", base, color, 80))).toBe("○ Reading src/a.ts");
    expect(visibleWidth(toolHeadline({ ...shell, input: { command: "x".repeat(300) } }, "success", base, color, 40))).toBeLessThanOrEqual(40);
  });

  it("drops Codex's shell wrapper", () => {
    expect(unwrapShell("/usr/bin/zsh -lc 'rg -n '\\''x'\\'' src'")).toBe("rg -n 'x' src");
    expect(unwrapShell("bash -c 'ls'")).toBe("ls");
    expect(unwrapShell(String.raw`/usr/bin/zsh -lc "printf '%s\\n' \"x\" >> notes.txt"`)).toBe(String.raw`printf '%s\n' "x" >> notes.txt`);
    expect(unwrapShell("ls -la")).toBe("ls -la");
  });

  it("sums a tool's result up: a shell's last line, an edit's diff, a failure's end", () => {
    expect(text(toolResult(shell, "success", "a\nb\n12 passed\n", color, 80))).toBe("12 passed  (3 lines)");
    expect(text(toolResult(shell, "error", "x\nError: boom\n", color, 80))).toBe("x\nError: boom");
    const edit = { id: "3", name: "Edit", kind: "file_edit" as const, input: { file_path: "/repo/a.ts", old_string: "a\nb", new_string: "a\nc" } };
    expect(text(toolResult(edit, "success", "", color, 80))).toBe("- a\n- b\n+ a\n+ c");
  });

  it("numbers a real patch's lines and stops at the limit", () => {
    const patch = "@@ -10,3 +10,3 @@\n ctx\n-old\n+new\n more";
    const drawn = diffLines(patch, true, 80, color, 3);
    expect(text(drawn.lines)).toBe("  10   ctx\n  11 - old\n  11 + new\n     … 1 more line");
    expect([drawn.added, drawn.removed]).toEqual([1, 1]);
  });

  it("shows a checklist whole, then what moved", () => {
    const first = [
      { text: "Read", status: "completed" as const },
      { text: "Fix", status: "in_progress" as const },
    ];
    expect(text(checklistLines(first, undefined, color))).toBe("☑ Read\n◐ Fix");
    expect(text(checklistLines([first[0]!, { text: "Fix", status: "completed" }], first, color))).toBe("☑ Fix");
  });

  it("sums a turn up", () => {
    const lines = entryLines(
      {
        id: 1,
        kind: "summary",
        elapsedMs: 75_000,
        stop: "completed",
        changes: [{ path: "/repo/a.ts", kind: "modify" }],
        usage: { contextUsed: 46_000, contextWindow: 200_000 },
        cost: 0.042,
      },
      { width: 80, style: color, base },
    );
    expect(text(lines)).toBe("✦ Worked for 1m 15s · 1 file changed · 23% context · $0.04\n  M a.ts");
  });
});

describe("the input box", () => {
  it("edits by character, word and line", () => {
    let state = edit.at("hello world");
    state = edit.wordLeft(state);
    expect(state.cursor).toBe(6);
    state = edit.deleteWordBefore(state);
    expect(state).toEqual({ text: "world", cursor: 0 });
    state = edit.insert(edit.lineEnd(state), "!");
    expect(state).toEqual({ text: "world!", cursor: 6 });
    expect(edit.backspace(edit.at("a😀"))).toEqual({ text: "a", cursor: 1 });
  });

  it("moves between lines, and says when there's no line to go to", () => {
    const state = edit.at("one\ntwo three", 6);
    expect(edit.up(state)).toEqual({ text: state.text, cursor: 2 });
    expect(edit.down(state)).toBeUndefined();
    expect(edit.up(edit.at("one", 1))).toBeUndefined();
    expect(edit.killToLineStart(state)).toEqual({ text: "one\no three", cursor: 4 });
    expect(edit.killToLineEnd(edit.at("ab\ncd", 2))).toEqual({ text: "abcd", cursor: 2 });
  });

  it("takes pastes with their line breaks", () => {
    expect(edit.normalizePaste("a\r\nb\rc\td")).toBe("a\nb\nc  d");
  });
});

describe("history", () => {
  const file = join(root, "history.json");

  it("keeps prompts across runs, newest last, without repeats", () => {
    const history = new PromptHistory(file);
    history.add("first");
    history.add("second");
    history.add("first");
    expect(new PromptHistory(file).entries).toEqual(["second", "first"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(["second", "first"]);
  });

  it("walks back and forth, and returns to the draft", () => {
    const entries = ["a", "b"];
    const one = recall(entries, { index: 0, draft: "" }, "older", "typing")!;
    expect(one.text).toBe("b");
    const two = recall(entries, one.state, "older", "b")!;
    expect(two.text).toBe("a");
    expect(recall(entries, two.state, "older", "a")).toBeUndefined();
    const back = recall(entries, recall(entries, two.state, "newer", "a")!.state, "newer", "b")!;
    expect(back.text).toBe("typing");
  });
});

describe("completions", () => {
  const custom: CustomCommand[] = [
    { name: "review", description: "Review the diff", source: "project", kind: "command", readByClaude: true, body: "Review $ARGUMENTS" },
    { name: "deploy", source: "user", kind: "command", readByClaude: true, body: "Ship it" },
    { name: "new", source: "user", kind: "skill", readByClaude: true, body: "x" },
  ];

  it("finds what's being typed", () => {
    expect(tokenAt(edit.at("/mo"))).toEqual({ kind: "command", query: "mo", start: 0, end: 3 });
    expect(tokenAt(edit.at("/model so"))).toEqual({ kind: "value", command: "model", query: "so", start: 7, end: 9 });
    expect(tokenAt(edit.at("look at @src/a"))).toEqual({ kind: "file", query: "src/a", start: 8, end: 14 });
    expect(tokenAt(edit.at("plain words"))).toBeUndefined();
  });

  it("ranks prefixes first, and finds letters in order", () => {
    expect(matchScore("mo", "model")).toBeLessThan(matchScore("mo", "demo")!);
    expect(matchScore("nse", "new-session")).toBe(4);
    expect(matchScore("zz", "model")).toBeUndefined();
  });

  it("lists Klein's commands and the user's own; a clash takes its source as a namespace", () => {
    const all = commandSuggestions({ kind: "command", query: "", start: 0, end: 1 }, custom).map((suggestion) => suggestion.label);
    expect(all.slice(0, 2)).toEqual(["/model [id]", "/effort [level]"]);
    expect(all).toContain("/user:new");
    const review = commandSuggestions({ kind: "command", query: "rev", start: 0, end: 4 }, custom)[0]!;
    // It reads its arguments, so it waits for them rather than running at once.
    expect(review).toMatchObject({ label: "/review", replacement: "/review ", submit: false });
    expect(commandSuggestions({ kind: "command", query: "dep", start: 0, end: 4 }, custom)[0]).toMatchObject({ replacement: "/deploy", submit: true });
  });

  it("offers values and files", () => {
    const options = [{ value: "smart" }, { value: "fast", current: true }];
    expect(valueSuggestions({ kind: "value", command: "model", query: "f", start: 7, end: 8 }, options).map((suggestion) => suggestion.replacement)).toEqual(["fast"]);
    const files = fileSuggestions({ kind: "file", query: "s", start: 3, end: 5 }, [
      { path: "src", directory: true },
      { path: "my file.ts", directory: false },
    ]);
    expect(files.map((suggestion) => [suggestion.replacement, suggestion.keepOpen ?? false])).toEqual([
      ["@src", true],
      ['@"my file.ts" ', false],
    ]);
  });
});

describe("panels", () => {
  const base = { cwd: "/repo" };

  it("asks in words when the agent gives only its tool's name", () => {
    expect(approvalTitle({ id: "1", kind: "shell", title: "Bash" }, base)).toBe("Run this command?");
    expect(approvalTitle({ id: "1", kind: "file_edit", title: "Edit", changes: [{ path: "/repo/a.ts", kind: "modify" }] }, base)).toBe("Edit a.ts?");
    expect(approvalTitle({ id: "1", kind: "mcp", title: "mcp__github__create_issue" }, base)).toBe("Use github · create issue?");
    expect(approvalTitle({ id: "1", kind: "shell", title: "Allow Codex to run this command?" }, base)).toBe("Allow Codex to run this command?");
  });

  it("offers always-allow only where one tap may answer", () => {
    expect(approvalChoices({ id: "1", kind: "shell", title: "x" }, "Codex").map((choice) => choice.key)).toEqual(["y", "a", "n"]);
    expect(approvalChoices({ id: "1", kind: "other", title: "x", requiresUserInteraction: true }, "Codex").map((choice) => choice.key)).toEqual(["y", "n"]);
  });

  it("adds typing and skipping to a question's options where allowed, and checks typed answers", () => {
    const question = { id: "q", question: "How many?", options: [{ label: "One" }], allowOther: true, optional: true, numeric: "integer" as const };
    expect(questionChoices(question).map((choice) => choice.kind)).toEqual(["option", "other", "skip"]);
    expect(typedProblem(question, "2.5")).toBe("That needs a whole number");
    expect(typedProblem(question, "3")).toBeUndefined();
    expect(typedProblem({ ...question, optional: false }, " ")).toBeDefined();
  });

  it("cycles modes within what the machine allows", () => {
    expect(nextMode("read-only", undefined)).toBe("ask");
    expect(nextMode("ask", undefined)).toBe("accept-edits");
    expect(nextMode("accept-edits", undefined)).toBe("full-auto");
    expect(nextMode("full-auto", undefined)).toBe("read-only");
    expect(nextMode("ask", ["ask", "read-only"])).toBe("read-only");
    expect(nextMode("full-auto", undefined, "cursor")).toBe("accept-edits");
    expect(nextMode("read-only", undefined, "cursor")).toBe("accept-edits");
    expect(nextMode("full-auto", undefined, "claude", true)).toBe("ask");
  });
});

