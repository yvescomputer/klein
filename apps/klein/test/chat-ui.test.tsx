import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { ChatController } from "../src/chat/controller.js";
import type { ChatSettings } from "../src/chat/controller.js";
import { PromptHistory } from "../src/chat/history.js";
import { createStyle, stripAnsi } from "../src/chat/style.js";
import { ChatUi } from "../src/chat/ui.js";
import type { Key } from "../src/chat/ui.js";
import { FakeBackend, flush } from "./chat-fakes.js";

const settings: ChatSettings = { cwd: "/repo", provider: "claude", mode: "ask" };

async function controllerWithSession(interactive = true) {
  const backend = new FakeBackend();
  const controller = new ChatController(backend, settings, interactive);
  await controller.open();
  return { backend, controller, session: backend.session };
}

describe("ChatController", () => {
  it("starts nothing where the machine would only allow more than was picked", async () => {
    const backend = new FakeBackend();
    backend.permissionModes = ["accept-edits", "full-auto"];
    await expect(new ChatController(backend, settings, true).open()).rejects.toThrow("doesn't allow Ask first");
    expect(backend.sessions).toEqual([]);
    backend.permissionModes = ["read-only"];
    const stricter = new ChatController(backend, settings, true);
    await stricter.open();
    expect(backend.session.mode).toBe("read-only");
    expect(stricter.snapshot().live.settings.mode).toBe("read-only");
  });

  it("refuses changes without asking while only looking, but still puts questions to the user", async () => {
    const backend = new FakeBackend();
    const controller = new ChatController(backend, { ...settings, mode: "read-only" }, true);
    await controller.open();
    const ask = backend.session.onPermissionRequest!;
    expect(await ask({ id: "1", kind: "shell", title: "Bash", command: "touch a", raw: {} })).toMatchObject({ behavior: "deny" });
    expect(controller.snapshot().live.approvals).toHaveLength(0);
    void ask({ id: "2", kind: "question", title: "Which one?", raw: {} });
    void ask({ id: "3", kind: "other", title: "Ready to leave plan mode?", requiresUserInteraction: true, raw: {} });
    expect(controller.snapshot().live.approvals).toHaveLength(2);
  });

  it("won't switch an agent to a permission it can't be held to", async () => {
    const backend = new FakeBackend();
    const controller = new ChatController(backend, { ...settings, provider: "cursor", mode: "accept-edits" }, true);
    await controller.open();
    await expect(controller.setMode("ask")).rejects.toThrow("Cursor can't be held to Ask first");
    expect(controller.snapshot().live.settings.mode).toBe("accept-edits");
  });

  it("prints the reply block by block as it settles, the last one live", async () => {
    const { controller, session } = await controllerWithSession();
    controller.send("hi");
    const turnId = session.prompts[0]!.turnId;
    session.start(turnId);
    session.emit({ type: "message.delta", turnId, text: "First para.\n\nSecond" });
    await flush();
    const { entries, live } = controller.snapshot();
    expect(entries.map((entry) => entry.kind)).toEqual(["user", "markdown"]);
    expect(live.streaming).toBe("Second");
    session.emit({ type: "message.completed", turnId, text: "First para.\n\nSecond" });
    session.complete(turnId, { usage: { costUSD: 0.01 } });
    await flush();
    const after = controller.snapshot();
    expect(after.entries.map((entry) => entry.kind)).toEqual(["user", "markdown", "markdown", "summary"]);
    expect(after.live.busy).toBe(false);
  });

  it("prints a message that didn't stream once, and tools when they finish", async () => {
    const { controller, session } = await controllerWithSession();
    controller.send("go");
    const turnId = session.prompts[0]!.turnId;
    session.start(turnId);
    session.emit({ type: "tool.started", turnId, tool: { id: "x", name: "Bash", kind: "shell", input: { command: "ls" } } });
    await flush();
    expect(controller.snapshot().live.tools).toHaveLength(1);
    session.emit({ type: "tool.output", turnId, toolId: "x", chunk: "a\nb\n" });
    session.emit({ type: "tool.completed", turnId, toolId: "x", outcome: "success" });
    session.emit({ type: "message.completed", turnId, text: "Done." });
    await flush();
    const entries = controller.snapshot().entries;
    expect(entries.map((entry) => entry.kind)).toEqual(["user", "tool", "markdown"]);
    expect(entries[1]).toMatchObject({ output: "a\nb\n", status: "success" });
    expect(controller.snapshot().live.tools).toHaveLength(0);
  });

  it("shows a queued message when its turn starts, and stop drops it", async () => {
    const { controller, session } = await controllerWithSession();
    controller.send("one");
    const first = session.prompts[0]!.turnId;
    session.start(first);
    await flush();
    controller.send("two");
    controller.send("three");
    expect(controller.snapshot().live.queued.map((entry) => entry.text)).toEqual(["two", "three"]);
    session.complete(first);
    session.start(session.prompts[1]!.turnId);
    await flush();
    expect(controller.snapshot().entries.filter((entry) => entry.kind === "user").map((entry) => (entry as { text: string }).text)).toEqual(["one", "two"]);
    controller.stop();
    expect(session.interrupted).toBe(1);
    expect(controller.snapshot().live.queued).toEqual([]);
    expect(controller.snapshot().entries.at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("three") });
  });

  it("holds approvals for the user, and records the answer", async () => {
    const { controller, session } = await controllerWithSession();
    const answer = session.onPermissionRequest!({ id: "p1", kind: "shell", title: "Bash", command: "rm -rf build" });
    await flush();
    expect(controller.snapshot().live.approvals.map((entry) => entry.request.id)).toEqual(["p1"]);
    controller.resolveApproval("p1", { behavior: "deny", message: "no" }, { answer: "Denied: no", tone: "deny", title: "Run this command?" });
    await expect(answer).resolves.toEqual({ behavior: "deny", message: "no" });
    expect(controller.snapshot().entries.at(-1)).toMatchObject({ kind: "answer", answer: "Denied: no", title: "Run this command?" });
  });

  it("denies what it can't ask about when nobody is there (piped)", async () => {
    const { controller, session } = await controllerWithSession(false);
    await expect(session.onPermissionRequest!({ id: "p", kind: "shell", title: "Bash" })).resolves.toMatchObject({ behavior: "deny" });
    expect(controller.snapshot().entries.at(-1)).toMatchObject({ kind: "notice", level: "warning" });
  });

  it("switches model in the session, and effort for the next turns", async () => {
    const { controller, session } = await controllerWithSession();
    await controller.setModel("smart");
    expect(session.model).toBe("smart");
    expect(controller.snapshot().live.settings.model).toBe("smart");
    controller.setEffort("high");
    expect(controller.currentEffort).toBe("high");
    controller.setEffort("default");
    expect(controller.currentEffort).toBeUndefined();
  });
});

/** The UI, with a hook to press keys into it. */
async function mountUi() {
  const { backend, controller, session } = await controllerWithSession();
  let press: (text: string | undefined, key: Key) => void = () => undefined;
  const quits: number[] = [];
  const ui = render(
    <ChatUi
      controller={controller}
      style={createStyle(true)}
      base={{ cwd: "/repo" }}
      history={new PromptHistory()}
      where="~/repo"
      branch={async () => "main"}
      findFiles={async (query) => [{ path: `src/${query}file.ts`, directory: false }]}
      findCommands={async () => [{ name: "review", description: "Review the diff", source: "project", kind: "command", readByClaude: false, body: "Review this: $ARGUMENTS" }]}
      onKeys={(listener) => {
        press = listener;
        return () => undefined;
      }}
      clearScreen={() => undefined}
      quit={(code) => quits.push(code ?? 0)}
    />,
  );
  const type = async (text: string) => {
    for (const char of text) press(char, { name: char === " " ? "space" : char, sequence: char });
    await flush();
  };
  const key = async (name: string, extra: Partial<Key> = {}, text?: string) => {
    press(text, { name, ...extra });
    await flush();
  };
  const screen = () => stripAnsi(ui.lastFrame() ?? "");
  await flush();
  return { backend, controller, session, ui, type, key, screen, quits };
}

describe("ChatUi", () => {
  it("draws the box, the footer and the placeholder", async () => {
    const { screen } = await mountUi();
    expect(screen()).toContain("Ask Claude Code · / for commands · @ for files");
    expect(screen()).toContain("◆ Ask first · shift+tab");
    expect(screen()).toContain("⎇ main");
  });

  it("opens the command menu on /, filters it, and runs the pick with enter", async () => {
    const { type, key, screen, controller } = await mountUi();
    await type("/");
    expect(screen()).toContain("/model [id]");
    // Twelve in all, eight at a time.
    expect(screen()).toContain("1/12");
    await type("sta");
    expect(screen()).toContain("❯ /status");
    expect(screen()).not.toContain("/model [id]");
    await key("return");
    expect(controller.snapshot().entries.at(-1)).toMatchObject({ kind: "status" });
  });

  it("expands the user's own command for an agent that can't run it", async () => {
    const { type, key, session } = await mountUi();
    await type("/review the parser");
    await key("escape");
    await key("return");
    expect(session.lastInput).toBe("Review this: the parser");
  });

  it("completes @files from the folder", async () => {
    const { type, key, screen } = await mountUi();
    await type("look at @ma");
    // The folder is searched once typing pauses.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await flush();
    expect(screen()).toContain("src/mafile.ts");
    await key("tab");
    expect(screen()).toContain("look at @src/mafile.ts");
  });

  it("picks a model from a menu", async () => {
    const { type, key, screen, session } = await mountUi();
    await type("/model");
    await key("escape");
    await key("return");
    await flush(10);
    expect(screen()).toContain("Model");
    expect(screen()).toContain("Smart");
    await key("down");
    await key("return");
    await flush();
    expect(session.model).toBe("smart");
  });

  it("sends with enter, takes new lines with alt+enter, and brings messages back with ↑", async () => {
    const { type, key, session, screen } = await mountUi();
    await type("line one");
    await key("return", { meta: true });
    await type("line two");
    await key("return");
    expect(session.lastInput).toBe("line one\nline two");
    await key("up");
    expect(screen()).toContain("line two");
  });

  it("asks for approval with a menu, and denies with a reason", async () => {
    const { key, type, screen, session, controller } = await mountUi();
    const answer = session.onPermissionRequest!({ id: "p1", kind: "shell", title: "Bash", command: "rm -rf build" });
    await flush();
    expect(screen()).toContain("Run this command?");
    expect(screen()).toContain("$ rm -rf build");
    expect(screen()).toContain("❯ 1. Yes");
    await type("n");
    expect(screen()).toContain("What should Claude Code do instead?");
    await type("keep it");
    await key("return");
    await expect(answer).resolves.toEqual({ behavior: "deny", message: "keep it" });
    expect(controller.snapshot().entries.at(-1)).toMatchObject({ kind: "answer", answer: "Denied: keep it" });
  });

  it("answers an agent's questions, one at a time", async () => {
    const { key, type, screen, session } = await mountUi();
    const answer = session.onPermissionRequest!({
      id: "q1",
      kind: "question",
      title: "AskUserQuestion",
      questions: [
        { id: "color", header: "Color", question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] },
        { id: "pets", header: "Pets", question: "Which pets?", multiSelect: true, options: [{ label: "Cats" }, { label: "Dogs" }] },
      ],
    });
    await flush();
    expect(screen()).toContain("Which color?");
    await type("2");
    expect(screen()).toContain("Which pets?");
    await key("space");
    await key("down");
    await key("space");
    await key("return");
    await expect(answer).resolves.toEqual({ behavior: "allow", answers: { color: ["Blue"], pets: ["Cats", "Dogs"] } });
  });

  it("cycles the mode with shift+tab", async () => {
    const { key, session, screen } = await mountUi();
    await key("tab", { shift: true });
    await flush();
    expect(session.mode).toBe("accept-edits");
    expect(screen()).toContain("⏵ Auto");
    await key("tab", { shift: true });
    await flush();
    expect(session.mode).toBe("full-auto");
    expect(screen()).toContain("⏵⏵ Full access");
    await key("tab", { shift: true });
    await flush();
    expect(session.mode).toBe("read-only");
    expect(screen()).toContain("◇ Just looking");
  });

  it("stops a turn with esc, and quits on a second ctrl+c", async () => {
    const { key, type, session, quits, screen } = await mountUi();
    await type("go");
    await key("return");
    session.start(session.prompts[0]!.turnId);
    await flush();
    expect(screen()).toContain("esc to stop");
    await key("escape");
    expect(session.interrupted).toBe(1);
    session.complete(session.prompts[0]!.turnId, { stopReason: "interrupted" });
    await flush(20);
    await key("c", { ctrl: true });
    expect(screen()).toContain("Press ctrl+c again to quit");
    await key("c", { ctrl: true });
    expect(quits).toEqual([0]);
  });

  it("takes a bracketed paste whole, line breaks and all", async () => {
    const { key, type, session } = await mountUi();
    await key("paste-start");
    await type("a");
    await key("return");
    await type("b");
    await key("paste-end");
    expect(session.prompts).toHaveLength(0);
    await key("return");
    expect(session.lastInput).toBe("a\nb");
  });
});
