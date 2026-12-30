// @vitest-environment jsdom
import { act, createRef } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { getCM } from "@replit/codemirror-vim";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerInput } from "../src/renderer/composer-input.js";
import type { ComposerInputHandle } from "../src/renderer/composer-input.js";
import { Composer } from "../src/renderer/composer.js";
import { DICTATE_EVENT, spaced } from "../src/renderer/dictation.js";
import { MessageStashProvider } from "../src/renderer/message-stash.js";
import { focusComposer } from "../src/renderer/hooks.js";
import { Notice } from "../src/renderer/items.js";
import { draftTab } from "../src/renderer/state.js";
import { AsideHost } from "../src/renderer/ui/aside-host.js";
import { ContextButton } from "../src/renderer/ui/context.js";
import { BackgroundDock } from "../src/renderer/ui/thread/dock.js";
import { ContextHandoff } from "../src/renderer/ui/thread/work.js";
import type { EarlierPrompt } from "../src/shared/ipc.js";
import { findMentions } from "../src/shared/mentions.js";
import { passageReference } from "../src/shared/passages.js";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has no layout engine; provide the geometry CodeMirror measures.
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  HTMLElement.prototype.getClientRects = () => [] as unknown as DOMRectList;
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.scrollTo = () => {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function key(value: string, shiftKey = false) {
  const target = container.querySelector<HTMLElement>(".cm-content, textarea")!;
  const event = new KeyboardEvent("keydown", { key: value, shiftKey, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function view() {
  return EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
}

function input(initial: Partial<ComponentProps<typeof ComposerInput>> = {}) {
  const ref = createRef<ComposerInputHandle>();
  let props: ComponentProps<typeof ComposerInput> = {
    value: "one two",
    vimMode: true,
    onValueChange: vi.fn((value) => render({ value })),
    onCaretChange: vi.fn(),
    onInsertModeChange: vi.fn(),
    onKeyDown: vi.fn(),
    onPaste: vi.fn(),
    ...initial,
  };
  const render = (patch: Partial<typeof props> = {}) => {
    props = { ...props, ...patch };
    act(() => root.render(<ComposerInput {...props} ref={ref} />));
  };
  render();
  return { ref, render, props };
}

describe("Vim composer input", () => {
  it.each(["ctrlKey", "metaKey"])("leaves %s + Shift + S to Settle in normal and insert mode", (modifier) => {
    const onStash = vi.fn();
    input({ onStash });
    for (const insert of [false, true]) {
      if (insert) key("i");
      const event = new KeyboardEvent("keydown", {
        key: "S", code: "KeyS", shiftKey: true, [modifier]: true, bubbles: true, cancelable: true,
      });
      act(() => { view().contentDOM.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
      expect(onStash).not.toHaveBeenCalled();
      expect(view().state.doc.toString()).toBe("one two");
      expect(!!getCM(view())!.state.vim?.insertMode).toBe(insert);
    }
  });

  it("supports motions, operators, undo and visual selection through real key events", () => {
    const { ref } = input();
    act(() => ref.current!.setSelectionRange(0, 0));
    key("d");
    key("w");
    expect(view().state.doc.toString()).toBe("two");
    key("u");
    expect(view().state.doc.toString()).toBe("one two");
    key("v");
    key("l");
    expect(getCM(view())!.state.vim?.visualMode).toBe(true);
    expect(view().state.selection.main.to - view().state.selection.main.from).toBe(2);
    key("Escape");
    expect(getCM(view())!.state.vim?.visualMode).toBe(false);
  });

  it("reserves Escape for Vim, forwards completion keys only while inserting, and inserts newlines", () => {
    const { props } = input();
    key("ArrowUp");
    expect(props.onKeyDown).not.toHaveBeenCalled();
    key("i");
    expect(props.onInsertModeChange).toHaveBeenLastCalledWith(true);
    key("Tab");
    expect(props.onKeyDown).toHaveBeenCalledTimes(1);
    key("Enter", true);
    expect(view().state.doc.toString()).toContain("\n");
    key("Escape");
    expect(props.onInsertModeChange).toHaveBeenLastCalledWith(false);
    expect(props.onKeyDown).toHaveBeenCalledTimes(1);
    key("Enter");
    expect(props.onKeyDown).toHaveBeenCalledTimes(2);
  });

  describe("with mentions", () => {
    const value = "Ask @Astra and @Neon";
    const references = [
      { mention: "model", label: "Astra", agent: "codex", name: "GPT-6 Astra" },
      { mention: "model", label: "Neon", agent: "antigravity", name: "Gemini Neon" },
    ] as const;
    const mentions = findMentions(value, references);
    const chips = () => [...container.querySelectorAll(".cm-content .mention")].map((chip) => chip.textContent);

    it("clears a sent prompt that has chips", () => {
      const { render } = input({ value, mentions });
      expect(chips()).toEqual(["@Astra", "@Neon"]);
      render({ value: "", mentions: [] });
      expect(view().state.doc.toString()).toBe("");
      expect(chips()).toEqual([]);
    });

    it("swaps a prompt with chips for a shorter one", () => {
      const { render } = input({ value, mentions });
      render({ value: "Hi", mentions: [] });
      expect(view().state.doc.toString()).toBe("Hi");
      expect(chips()).toEqual([]);
    });

    it("deletes the line, or part of it, and keeps the other chips in place", () => {
      const { ref, render } = input({
        value,
        mentions,
        onValueChange: (next) => render({ value: next, mentions: findMentions(next, references) }),
      });
      act(() => ref.current!.setSelectionRange(0, 0));
      key("d");
      key("w");
      expect(view().state.doc.toString()).toBe("@Astra and @Neon");
      expect(chips()).toEqual(["@Astra", "@Neon"]);
      key("d");
      key("d");
      expect(view().state.doc.toString()).toBe("");
      expect(chips()).toEqual([]);
    });
  });

  describe("with a quoted passage", () => {
    const passage = passageReference("held until 18:00", "make it noon");
    const { label } = passage;
    const value = `Move ${label} please`;
    const start = 5;
    const end = start + label.length;
    const setup = (onOpenPassage = vi.fn()) => {
      const made = input({
        value,
        mentions: findMentions(value, [passage]),
        onOpenPassage,
        onValueChange: (next) => made.render({ value: next, mentions: findMentions(next, [passage]) }),
      });
      return made;
    };
    const doc = () => view().state.doc.toString();
    const head = () => view().state.selection.main.head;

    it("passes over it", () => {
      const { ref } = setup();
      act(() => ref.current!.setSelectionRange(start, start));
      key("l");
      expect(head()).toBe(end);
      key("h");
      expect(head()).toBe(start);
    });

    it("deletes it whole, and undoes that in one go", () => {
      const { ref } = setup();
      act(() => ref.current!.setSelectionRange(start, start));
      key("x");
      expect(doc()).toBe("Move  please");
      expect(container.querySelector(".mention-passage")).toBeNull();
      key("u");
      expect(doc()).toBe(value);
      expect(container.querySelector(".mention-passage")?.textContent).toBe(label);
      act(() => ref.current!.setSelectionRange(0, 0));
      key("d");
      key("2");
      key("w");
      expect(doc()).not.toContain("held");
      expect(doc()).toContain("please");
    });

    it("keeps what is put into it out of it", () => {
      const { ref } = setup();
      act(() => ref.current!.setSelectionRange(0, 0));
      key("x");
      expect(doc()).toBe(value.slice(1));
      act(() => ref.current!.setSelectionRange(start - 1, start - 1));
      key("p");
      expect(doc()).toBe(`ove ${label}M please`);
    });

    it("opens from its pill", () => {
      const open = vi.fn();
      setup(open);
      const pill = container.querySelector<HTMLElement>(".mention-passage")!;
      act(() => { pill.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
      expect(open).toHaveBeenCalledWith(start, expect.anything());
    });
  });

  it("measures nothing while its chat is hidden, and catches up when it is shown", async () => {
    container.dataset["active"] = "true";
    input();
    const reads = vi.spyOn(window, "getComputedStyle");
    const measure = () => (view() as unknown as { measure(): void }).measure();
    measure();
    expect(reads).toHaveBeenCalled();
    container.dataset["active"] = "false";
    await Promise.resolve();
    reads.mockClear();
    measure();
    expect(reads).not.toHaveBeenCalled();
    container.dataset["active"] = "true";
    await Promise.resolve();
    expect(reads).toHaveBeenCalled();
  });

  it("preserves drafts and selections when switching the setting in either direction", () => {
    const { ref, render } = input({ vimMode: false });
    act(() => ref.current!.setSelectionRange(1, 4));
    render({ vimMode: true });
    expect(view().state.doc.toString()).toBe("one two");
    expect(ref.current!.selectionStart).toBe(1);
    expect(ref.current!.selectionEnd).toBe(4);
    act(() => ref.current!.setSelectionRange(2, 5));
    render({ vimMode: false });
    expect(container.querySelector("textarea")!.value).toBe("one two");
    expect(ref.current!.selectionStart).toBe(2);
    expect(ref.current!.selectionEnd).toBe(5);
  });

  it("locks edits while sending, accepts controlled replacements, and forgets undo after a send", () => {
    const { ref, render, props } = input();
    act(() => ref.current!.setSelectionRange(0, 0));
    key("x");
    expect(view().state.doc.toString()).toBe("ne two");
    render({ readOnly: true });
    key("x");
    expect(view().state.doc.toString()).toBe("ne two");
    render({ value: "" });
    expect(view().state.doc.toString()).toBe("");
    expect(props.onValueChange).toHaveBeenCalledTimes(1);
    render({ readOnly: false });
    key("u");
    expect(view().state.doc.toString()).toBe("");
  });

  it("lets Vim's : command field handle Enter without sending a message", () => {
    const { props } = input();
    key(":");
    const command = container.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
    expect(command).not.toBeNull();
    act(() => { command.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(props.onKeyDown).not.toHaveBeenCalled();
  });
});

function composer(patch: Partial<ComponentProps<typeof Composer>> = {}) {
  const props: ComponentProps<typeof Composer> = {
    vimMode: true, sessionId: "session", chatId: "chat", running: false,
    mode: "ask", provider: "claude", model: null, models: null,
    modelDiscoveryError: undefined, modelChangeSupported: false,
    attachmentsSupported: false, disabled: false, focused: true,
    initialDraft: "one two", contextItems: [],
    effort: null, effortSupported: false, fastMode: undefined,
    queue: [], prefill: undefined, fileTarget: null, builtins: [],
    onSend: vi.fn(async () => {}), onAddContext: vi.fn(), onRemoveContext: vi.fn(),
    onHeightChange: vi.fn(), onInterrupt: vi.fn(), onModeChange: vi.fn(),
    onModelChange: vi.fn(), onEffortChange: vi.fn(), onFastModeChange: vi.fn(), onCancelQueued: vi.fn(),
    onBuiltin: vi.fn(() => true as const), ...patch,
  };
  container.className = "panes";
  act(() => root.render(
    <MessageStashProvider initial={[]} tabId="tab">
      <div className="chat" data-active="true"><Composer key={props.chatId} {...props} /></div>
    </MessageStashProvider>,
  ));
  return props;
}

it.each([true, false])("says the same short thing in an empty prompt, whatever @ offers (Vim %s)", (vimMode) => {
  for (const delegates of [true, false]) {
    composer({ vimMode, delegates, initialDraft: "", chatId: `chat-${delegates}` });
    const said = container.querySelector(".cm-placeholder")?.textContent ?? container.querySelector("textarea")?.placeholder;
    expect(said).toBe("Ask anything. @ to mention, / for commands");
  }
});

it("lets Shift+Tab leave an open command list without accepting a suggestion", () => {
  const props = composer({ vimMode: false, initialDraft: "/se", builtins: [{ name: "settings", description: "Open settings" }] });
  const field = container.querySelector("textarea")!;
  const option = document.getElementById(field.getAttribute("aria-activedescendant")!);
  expect(option?.textContent).toContain("/settings");
  expect(key("Tab", true).defaultPrevented).toBe(false);
  expect(field.value).toBe("/se");
  expect(props.onBuiltin).not.toHaveBeenCalled();
});

it("opens the exact token counts under the context row, and links the limits to all agents' usage", () => {
  const usage = { inputTokens: 10392, outputTokens: 2049, cachedInputTokens: 1820, reasoningTokens: 525 };
  const limits = [{ name: "session", usedPercent: 40 }];
  vi.stubGlobal("klein", {});
  const host = document.body.appendChild(document.createElement("aside"));
  const card = { host, docked: false, shown: true, canDock: false, press: vi.fn(), done: vi.fn() };
  act(() => root.render(
    <AsideHost.Provider value={card}>
      <ContextButton git={null} refreshKey={0} tab={{ ...draftTab("project", "local"), sessionId: "s", status: "live", usage, limits }} target={null} onOpenFile={vi.fn()} onReview={vi.fn()} />
    </AsideHost.Provider>,
  ));
  const open = vi.fn();
  window.addEventListener("klein:usage", open, { once: true });
  expect(host.querySelector(".context-part")).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>(".context-usage")!.click());
  const values = Array.from(host.querySelectorAll(".context-part .context-value"), (row) => row.textContent);
  expect(values).toEqual([10392, 1820, 2049, 525].map((count) => count.toLocaleString()));
  act(() => host.querySelector<HTMLButtonElement>(".context-limits .context-row:last-child")!.click());
  expect(open).toHaveBeenCalledOnce();
  host.remove();
});

it("folds running tasks and queued messages independently, including when a task finishes", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const show = (status: "running" | "success") => composer({
    running: true,
    queue: [{ turnId: "a", text: "Next", attachments: [] }],
    banner: <BackgroundDock turnRunning={false} onShowAgent={vi.fn()} turns={[{
      user: null, origin: null, running: false, tail: [],
      work: [{ kind: "subagent", agentKind: "shell", id: "job", subId: "job", task: "Build", native: true, startedAt: 1, status, items: [] }],
    }]} />,
  });
  show("running");
  const tasks = container.querySelector<HTMLButtonElement>(".bg-dock .tab-head")!;
  const queue = container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!;
  expect(tasks.textContent).toBe("Running");
  expect(tasks.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".bg-dock-row")).toBeNull();
  expect(queue.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".queue-row")).toBeNull();

  act(() => tasks.click());
  expect(container.querySelector(".bg-dock-row")?.textContent).toContain("Build");
  expect(queue.getAttribute("aria-expanded")).toBe("false");
  act(() => queue.click());
  expect(container.querySelector(".queue-text")?.textContent).toBe("Next");
  act(() => tasks.click());
  show("success");
  expect(tasks.textContent).toBe("Finished");
  expect(tasks.getAttribute("aria-expanded")).toBe("false");
  expect(queue.getAttribute("aria-expanded")).toBe("true");
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss finished background tasks"]')!.click());
  expect(container.querySelector(".bg-dock")).toBeNull();
  act(() => queue.click());
  expect(queue.getAttribute("aria-expanded")).toBe("false");
});

describe("Queued messages", () => {
  const image = { id: "i", name: "shot.png", path: "/shot.png", kind: "image" as const, previewUrl: "klein://shot", size: 1, mimeType: "image/png" };
  const file = { id: "f", name: "notes.txt", path: "/notes.txt", kind: "file" as const, previewUrl: "", size: 1, mimeType: "text/plain" };

  it("come under one word, without a count, each with its files at the end of its line", () => {
    composer({ running: true, queue: [
      { turnId: "a", text: "First", attachments: [] },
      { turnId: "b", text: "Second", attachments: [image, file] },
    ] });
    expect(container.querySelector(".queue-tray .tab-head")!.textContent).toBe("Queued");
    act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
    const rows = [...container.querySelectorAll(".queue-row")];
    expect(rows.map((row) => row.textContent)).toEqual(["First", "Second"]);
    expect(rows[0]!.querySelector(".queue-files")).toBeNull();
    const files = rows[1]!.querySelector(".queue-files")!;
    expect(files.previousElementSibling!.className).toBe("queue-text");
    expect(files.getAttribute("aria-label")).toBe("Attached: shot.png, notes.txt");
    expect(files.querySelectorAll("img")).toHaveLength(1);
  });

  it("stay open as messages arrive and start closed again after the queue drains", () => {
    const show = (...ids: string[]) => composer({
      running: true, queue: ids.map((turnId) => ({ turnId, text: turnId, attachments: [] })),
    });
    show("a");
    act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
    show("a", "b");
    expect(container.querySelectorAll(".queue-row")).toHaveLength(2);
    show();
    expect(container.querySelector(".queue-tray")).toBeNull();
    show("c");
    expect(container.querySelector(".queue-tray .tab-head")?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".queue-row")).toBeNull();
  });

  it.each([[true, false, 1], [false, true, 0]])("go back into the running turn after an edit, unless Stop left them waiting (running %s)", async (running, stopped, rejoined) => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
    const actions = { onSteerQueued: vi.fn(), onHoldQueued: vi.fn(async () => true), onEditQueued: vi.fn(async () => true) };
    const entry = { turnId: "a", text: "First", attachments: [] };
    composer({ ...actions, running: true, queue: [{ ...entry, joining: true }] });
    act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')!.click());
    composer({ ...actions, running, queue: [{ ...entry, ...(stopped ? { held: true as const } : {}) }] });
    const field = container.querySelector<HTMLTextAreaElement>(".message-editor textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Changed");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(actions.onEditQueued).toHaveBeenCalledOnce();
    expect(actions.onSteerQueued).toHaveBeenCalledTimes(rejoined);
    expect(container.querySelector(".message-editor")).toBeNull();
  });

  describe("edited in their row", () => {
    const quote = "The header is blue.";
    const model = { mention: "model", label: "Astra", agent: "codex", name: "GPT-6 Astra" } as const;
    const first = { turnId: "a", text: "Ask @Astra to check", attachments: [image, file], references: [quote, model] };
    const second = { turnId: "b", text: "Then ship", attachments: [] };
    const editor = () => container.querySelector<HTMLTextAreaElement>(".message-editor textarea");
    const draft = () => container.querySelector(".pearl .cm-content, .pearl textarea")!;
    const words = () => { const field = draft(); return field instanceof HTMLTextAreaElement ? field.value : field.textContent; };
    const type = (text: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor(), text);
      editor()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const press = async (value: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options });
      await act(async () => { editor()!.dispatchEvent(event); });
      return event;
    };
    const open = async (patch: Partial<ComponentProps<typeof Composer>> = {}) => {
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
      const props = composer({
        running: true, queue: [first, second],
        onHoldQueued: vi.fn(async () => true), onEditQueued: vi.fn(async () => true), onQueuedEditMissed: vi.fn(),
        ...patch,
      });
      act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')!.click());
      return props;
    };

    it.each([true, false])("saves with Enter, with its files, mentions and quotes, and leaves the draft alone (Vim %s)", async (vimMode) => {
      const props = await open({ vimMode });
      expect(props.onHoldQueued).toHaveBeenCalledWith("a", true);
      expect(document.activeElement).toBe(editor());
      expect(editor()!.value).toBe(first.text);
      expect(editor()!.selectionStart).toBe(first.text.length);
      expect(container.querySelector(".message-editor .queue-files")!.getAttribute("aria-label")).toBe("Attached: shot.png, notes.txt");
      expect(container.querySelector(".queue-row")!.textContent).toBe("Then ship");

      type("Ask @Astra to check twice");
      expect((await press("Enter", { shiftKey: true })).defaultPrevented).toBe(false);
      expect(props.onEditQueued).not.toHaveBeenCalled();
      await press("Enter");
      expect(props.onEditQueued).toHaveBeenCalledExactlyOnceWith("a", {
        text: "> The header is blue.\n\nAsk @Astra to check twice",
        shown: "Ask @Astra to check twice", attachments: [image, file], references: [quote, model],
      });
      expect(editor()).toBeNull();
      expect(words()).toBe("one two");
      expect(document.activeElement).toBe(draft());
      expect(props.onSend).not.toHaveBeenCalled();
      expect(props.onAddContext).not.toHaveBeenCalled();
    });

    it("drops a mention whose words are gone", async () => {
      const props = await open();
      type("Check it yourself");
      await press("Enter");
      expect(vi.mocked(props.onEditQueued!).mock.calls[0]![1].references).toEqual([quote]);
    });

    it("lets go of it as it was with Esc, without stopping the agent", async () => {
      const props = await open();
      type("Something else");
      await press("Escape");
      expect(props.onHoldQueued).toHaveBeenLastCalledWith("a", false);
      expect(props.onEditQueued).not.toHaveBeenCalled();
      expect(props.onInterrupt).not.toHaveBeenCalled();
      expect(container.querySelector(".queue-text")!.textContent).toBe(first.text);
      expect(document.activeElement).toBe(draft());
      expect(words()).toBe("one two");
    });

    it("keeps the words when saving fails", async () => {
      await open({ onEditQueued: vi.fn(async () => { throw new Error("The server is out of reach."); }) });
      type("Changed");
      await press("Enter");
      expect(editor()!.value).toBe("Changed");
      expect(container.querySelector(".message-editor [role=alert]")!.textContent).toBe("Couldn't save: The server is out of reach.");
    });

    it("hands over changed words when the message left the queue first, and nothing when they weren't changed", async () => {
      const props = await open();
      composer({ ...props, queue: [second] });
      expect(editor()).toBeNull();
      expect(props.onQueuedEditMissed).not.toHaveBeenCalled();

      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')!.click());
      type("Then ship it");
      composer({ ...props, queue: [] });
      expect(props.onQueuedEditMissed).toHaveBeenCalledExactlyOnceWith("Then ship it", []);
    });

    it("hands over the words when the server says it had started", async () => {
      const props = await open({ onEditQueued: vi.fn(async () => false) });
      type("Ask @Astra later");
      await press("Enter");
      expect(props.onQueuedEditMissed).toHaveBeenCalledExactlyOnceWith("Ask @Astra later", [quote, model]);
    });

    it("lets go of it when the chat closes", async () => {
      const props = await open();
      act(() => root.render(null));
      expect(props.onHoldQueued).toHaveBeenLastCalledWith("a", false);
    });

    it("sends one the agent already had into the turn again, and only that one", async () => {
      const onSteerQueued = vi.fn();
      const props = await open({ queue: [{ ...first, joining: true }, second], onSteerQueued });
      composer({ ...props, queue: [first, second] });
      type("Ask @Astra to check twice");
      await press("Enter");
      expect(onSteerQueued).toHaveBeenCalledExactlyOnceWith("a");
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')!.click());
      await press("Escape");
      expect(onSteerQueued).toHaveBeenCalledOnce();
    });

    it("stays a row where it can't be held", async () => {
      await open({ onHoldQueued: vi.fn(async () => false) });
      expect(editor()).toBeNull();
      expect(container.querySelectorAll(".queue-row")).toHaveLength(2);
    });
  });

  it("say when the agent already has one, which can still be taken back", () => {
    composer({ running: true, onSteerQueued: vi.fn(), onEditQueued: vi.fn(), queue: [
      { turnId: "a", text: "First", attachments: [], joining: true },
      { turnId: "b", text: "Second", attachments: [] },
    ] });
    act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
    const rows = [...container.querySelectorAll(".queue-row")];
    expect(rows.map((row) => row.textContent)).toEqual(["FirstAt the next step", "Second"]);
    expect([...rows[0]!.querySelectorAll("button")].map((button) => button.ariaLabel)).toEqual(["Edit queued message", "Remove from queue"]);
    expect(rows[1]!.querySelector('[aria-label="Steer with this message now"]')).not.toBeNull();
  });

  it("say after Stop that they wait for the next message, without closing the list", () => {
    const onSteerQueued = vi.fn();
    const show = (running: boolean, held: boolean) => composer({
      running, onSteerQueued, steering: "native",
      queue: ["a", "b"].map((turnId) => ({ turnId, text: turnId, attachments: [], ...(held ? { held } : {}) })),
    });
    const names = () => [...container.querySelectorAll(".queue-row")].map((row) => row.querySelector("button")!.getAttribute("aria-label"));
    show(true, false);
    const heading = container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!;
    act(() => heading.click());
    expect(names()).toEqual(["Steer with this message now", "Steer with this message now"]);
    show(false, true);
    expect(container.querySelectorAll(".queue-tray")).toHaveLength(1);
    expect(heading.textContent).toBe("Queued for after your next message");
    expect(names()).toEqual(["Send this message now", "Send this message now"]);
    act(() => container.querySelectorAll<HTMLButtonElement>('[aria-label="Send this message now"]')[1]!.click());
    expect(onSteerQueued).toHaveBeenCalledExactlyOnceWith("b");
    show(true, false);
    expect(heading.textContent).toBe("Queued");
    expect(names()).toHaveLength(2);
    composer({ running: true, queue: [{ turnId: "a", text: "a", attachments: [] }, { turnId: "b", text: "b", attachments: [], held: true }] });
    expect([...container.querySelectorAll(".queue-tray .tab-head")].map((head) => head.textContent))
      .toEqual(["Queued", "Queued for after your next message"]);
  });

  it("name their files where nothing was typed", () => {
    composer({ running: true, queue: [{ turnId: "a", text: "", attachments: [file] }] });
    act(() => container.querySelector<HTMLButtonElement>(".queue-tray .tab-head")!.click());
    expect(container.querySelector(".queue-text")!.textContent).toBe("notes.txt");
  });
});

describe("Mention chips", () => {
  const draft = "Ask @Astra again";
  const press = (target: Element, at: { clientX: number; clientY: number }) => {
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...at });
    act(() => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const mentions = findMentions(draft, [{ mention: "model", label: "Astra", agent: "codex", name: "GPT-6 Astra" }]);

  it("take a press like a button in the plain field, leaving the caret alone", () => {
    input({ value: draft, vimMode: false, mentions });
    const field = container.querySelector("textarea")!;
    const chip = container.querySelector<HTMLElement>(".composer-mirror .mention")!;
    chip.getClientRects = () => [new DOMRect(40, 10, 50, 20)] as unknown as DOMRectList;
    expect(press(field, { clientX: 60, clientY: 20 })).toBe(true);
    expect(chip.dataset["pointer"]).toBe("down");
    expect(press(field, { clientX: 200, clientY: 20 })).toBe(false);
  });

  it("do the same in Vim's", () => {
    input({ value: draft, mentions });
    const before = view().state.selection.main.head;
    expect(press(container.querySelector(".cm-content .mention")!, { clientX: 0, clientY: 0 })).toBe(true);
    expect(view().state.selection.main.head).toBe(before);
  });
});

describe("Ctrl/Cmd+Enter", () => {
  const send = async (init: KeyboardEventInit = { ctrlKey: true }) => {
    await act(async () => {
      container.querySelector(".cm-content, textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
    });
  };

  it.each([["ctrlKey", false], ["metaKey", false], ["ctrlKey", true]] as const)("sends with %s, then leaves (Vim: %s)", async (modifier, vimMode) => {
    const steps: string[] = [];
    composer({ vimMode, initialDraft: "Looks good", onSend: async (_input, options) => { steps.push(`send ${options?.steer}`); }, onSentAway: () => steps.push("leave") });
    await send({ [modifier]: true });
    expect(steps).toEqual(["send true", "leave"]);
  });

  it("stays when nothing went out, and on a plain Enter", async () => {
    const onSentAway = vi.fn();
    composer({ vimMode: false, initialDraft: "", onSend: async () => undefined, onSentAway });
    await send();
    act(() => root.unmount());
    root = createRoot(container);
    composer({ vimMode: false, initialDraft: "Go", onSend: async () => { throw new Error("No connection"); }, onSentAway });
    await send();
    expect(container.textContent).toContain("No connection");
    expect(container.querySelector("textarea")!.value).toBe("Go");
    act(() => root.unmount());
    root = createRoot(container);
    composer({ vimMode: false, initialDraft: "Go", onSend: async () => undefined, onSentAway });
    await send({});
    expect(container.querySelector("textarea")!.value).toBe("");
    expect(onSentAway).not.toHaveBeenCalled();
  });
});

describe("Enter while a turn runs", () => {
  const press = async (init: KeyboardEventInit = {}) => {
    await act(async () => {
      container.querySelector(".cm-content, textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
    });
  };
  const running = (patch: Partial<ComponentProps<typeof Composer>> = {}) => {
    const onSend = vi.fn<ComponentProps<typeof Composer>["onSend"]>(async () => {});
    composer({ vimMode: false, running: true, joinsTurns: true, steering: "native", ...patch, onSend });
    return onSend;
  };
  const button = () => container.querySelector<HTMLButtonElement>(".queue-button")!;
  const placeholder = () => container.querySelector(".cm-placeholder")?.textContent ?? container.querySelector("textarea")?.placeholder;

  it.each([["off", undefined], ["Normal", "Normal"], ["Insert", "Insert"]] as const)("joins the turn and stays, and Alt+Enter queues (Vim: %s)", async (_name, mode) => {
    const onSentAway = vi.fn();
    const onSend = running({ vimMode: mode !== undefined, initialDraft: "Check the tests too", onSentAway });
    if (mode === "Normal") key("Escape");
    expect(button().title).toBe("Queue for after this turn  Alt+Enter\nAdd to this turn  Enter");
    expect(button().textContent).toBe("QueueAlt");
    await press();
    expect(onSend).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Check the tests too" }), { join: true });
    expect(onSentAway).not.toHaveBeenCalled();
    expect(placeholder()).toBe("Add to this turn…");
    act(() => root.unmount());
    root = createRoot(container);
    const again = running({ vimMode: mode !== undefined, initialDraft: "And later this" });
    if (mode === "Normal") key("Escape");
    await press({ altKey: true });
    expect(again.mock.lastCall).toEqual([expect.objectContaining({ text: "And later this" })]);
  });

  it("queues from the button, files included", async () => {
    const attachment = { id: "f", name: "notes.txt", path: "/notes.txt", kind: "file" as const, previewUrl: "", size: 1, mimeType: "text/plain" };
    const onSend = running({ contextItems: [{ kind: "attachment", id: "a", attachment }] });
    await act(async () => button().click());
    expect(onSend.mock.lastCall).toEqual([expect.objectContaining({ attachments: [attachment] })]);
  });

  it("queues where the agent would have to stop, and says so", async () => {
    const onSend = running({ joinsTurns: false, steering: "emulated", initialDraft: "Next, the docs" });
    expect(button().title).toBe("Queue for after this turn  Enter");
    expect(button().textContent).toBe("Queue");
    await press();
    expect(onSend.mock.lastCall).toEqual([expect.objectContaining({ text: "Next, the docs" })]);
    expect(placeholder()).toBe("Queue a follow-up…");
  });

  it("holds the agent's own slash commands for a turn of their own, but not a path", async () => {
    const onSend = running({ initialDraft: "/compact now" });
    expect(button().title).toBe("Queue for after this turn  Enter");
    await press();
    expect(onSend.mock.lastCall).toEqual([expect.objectContaining({ text: "/compact now" })]);
    act(() => root.unmount());
    root = createRoot(container);
    const path = running({ initialDraft: "/srv/app/log has the error" });
    await press();
    expect(path.mock.lastCall?.[1]).toEqual({ join: true });
  });

  it("just sends when nothing runs", async () => {
    const onSend = running({ running: false, initialDraft: "Go" });
    await press();
    expect(onSend.mock.lastCall).toEqual([expect.objectContaining({ text: "Go" })]);
  });
});

describe("Message stash", () => {
  const field = () => container.querySelector("textarea")!;
  const click = (selector: string) => act(() => container.querySelector<HTMLButtonElement>(selector)!.click());
  const shortcut = (init: KeyboardEventInit = { ctrlKey: true }) => {
    const event = new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true, ...init });
    act(() => { container.querySelector(".cm-content, textarea")!.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const type = (text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("sets a draft aside without sending it and restores the exact text and selection", () => {
    const text = "  one\ntwo  ";
    const onTypedChange = vi.fn();
    const props = composer({ vimMode: false, initialDraft: text, running: true, onTypedChange });
    field().setSelectionRange(2, 5);
    expect(shortcut()).toBe(true);
    expect(field().value).toBe("");
    expect(onTypedChange).toHaveBeenLastCalledWith(true);
    expect(container.querySelector(".stash-preview")).toBeNull();
    expect(container.querySelector(".stash-badge")?.getAttribute("title")).toBe("1 stashed message");
    expect(container.querySelector(".composer-dock-row")?.textContent).toBe("");
    expect(container.querySelector(".composer-content > .stash .stash-badge")?.textContent).toContain("Stash");
    expect(container.querySelector(".composer-content")?.firstElementChild?.className).toBe("stash");
    expect(shortcut({ ctrlKey: true, repeat: true })).toBe(true);
    expect(field().value).toBe("");
    expect(shortcut({ metaKey: true })).toBe(true);
    expect(field().value).toBe(text);
    expect([field().selectionStart, field().selectionEnd]).toEqual([2, 5]);
    expect(container.querySelector(".stash-badge")).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onInterrupt).not.toHaveBeenCalled();
  });

  it("keeps previews in the drawer and appends the selected draft to work in progress", () => {
    composer({ vimMode: false, initialDraft: "first" });
    shortcut();
    type("second");
    shortcut();
    type("third");
    click(".stash-badge");
    expect(container.querySelector(".stash-preview")?.textContent).toBe("second");
    click('[aria-label="Restore stashed message first"]');
    expect(field().value).toBe("third\n\nfirst");
    expect(document.activeElement).toBe(field());
    expect(container.querySelector(".stash-drawer")).toBeNull();
    click(".stash-badge");
    click('[aria-label="Delete stashed message second"]');
    expect(container.querySelector(".stash-badge")).toBeNull();
    expect(field().value).toBe("third\n\nfirst");
  });

  it("opens a picker for multiple drafts and ignores held restore and delete keys", () => {
    const props = composer({ vimMode: false, initialDraft: "first", running: true });
    shortcut();
    type("second");
    shortcut();
    type("third");
    shortcut();
    shortcut();
    expect(container.querySelector(".stash-badge")?.getAttribute("aria-label")).toBe("Stashed messages, 3");
    expect(container.querySelector("[data-highlighted] .stash-preview")?.textContent).toBe("third");
    key("ArrowUp");
    expect(container.querySelector("[data-highlighted] .stash-preview")?.textContent).toBe("first");
    shortcut({ key: "Backspace", metaKey: true });
    shortcut({ key: "Backspace", metaKey: true, repeat: true });
    expect(container.querySelectorAll(".stash-row")).toHaveLength(2);
    key("Escape");
    expect(container.querySelector(".stash-drawer")).toBeNull();
    expect(props.onInterrupt).not.toHaveBeenCalled();
    shortcut();
    key("ArrowDown");
    key("Enter");
    expect(shortcut({ key: "Enter", repeat: true })).toBe(true);
    expect(field().value).toBe("second");
    expect(props.onSend).not.toHaveBeenCalled();
    expect(container.querySelector(".stash-drawer")).toBeNull();
  });

  it("shows the shortcut in an empty drawer and dismisses it on typing or outside click", () => {
    composer({ vimMode: false, initialDraft: "" });
    shortcut();
    expect(container.querySelector(".stash-empty")?.textContent).toContain("Ctrl+S");
    act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(container.querySelector(".stash-drawer")).toBeNull();
    shortcut();
    type("new message");
    expect(container.querySelector(".stash-drawer")).toBeNull();
  });

  it("works in Vim normal and insert modes and ignores modified and composing keys", () => {
    composer();
    for (const modifier of [{ shiftKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(shortcut({ ctrlKey: true, ...modifier })).toBe(false);
    }
    expect(view().state.doc.toString()).toBe("one two");
    expect(shortcut()).toBe(true);
    expect(view().state.doc.toString()).toBe("");
    key("Escape");
    expect(shortcut({ metaKey: true })).toBe(true);
    expect(view().state.doc.toString()).toBe("one two");
    expect(view().state.selection.main.head).toBe(7);
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
  });

  it("releases stashed files when a tab closes and keeps the next tab empty", () => {
    const discardAttachment = vi.fn(async () => {});
    vi.stubGlobal("klein", { discardAttachment });
    const file = { id: "a", name: "notes.txt", path: "/chat/notes", kind: "file" as const,
      previewUrl: "", size: 10, mimeType: "text/plain" };
    composer({ vimMode: false, contextItems: [{ id: "f", kind: "attachment", attachment: file }] });
    shortcut();
    expect(discardAttachment).not.toHaveBeenCalled();
    act(() => root.render(null));
    expect(discardAttachment).toHaveBeenCalledExactlyOnceWith("chat", file);
    composer({ vimMode: false, chatId: "other", initialDraft: "" });
    shortcut();
    expect(field().value).toBe("");
    expect(container.querySelector(".stash-badge")).toBeNull();
  });

  it("keeps context-only drafts through first send and adopts their files only on restore", async () => {
    const file = { id: "a", name: "notes.txt", path: "/draft/notes", kind: "file" as const,
      previewUrl: "", size: 10, mimeType: "text/plain" };
    const adopted = { ...file, path: "/chat/notes" };
    const discardAttachment = vi.fn(async () => {});
    const adoptAttachments = vi.fn(async () => [adopted]).mockRejectedValueOnce(new Error("Staging failed"));
    vi.stubGlobal("klein", { discardAttachment, adoptAttachments });
    const quote = { id: "q", kind: "message-reference" as const, text: "Review this" };
    const draft = composer({ vimMode: false, chatId: "draft-tab", initialDraft: "",
      contextItems: [quote, { id: "f", kind: "attachment", attachment: file }] });
    shortcut();
    expect(draft.onRemoveContext).toHaveBeenCalledTimes(2);
    const chat = composer({ vimMode: false, initialDraft: "" });
    expect(adoptAttachments).not.toHaveBeenCalled();
    await act(async () => { shortcut(); });
    expect(container.textContent).toContain("Staging failed");
    click(".stash-badge");
    expect(container.querySelector(".stash-preview")?.textContent).toContain("notes.txt");
    click(".stash-badge");
    expect(container.querySelector(".stash-drawer")).toBeNull();
    expect(chat.onAddContext).not.toHaveBeenCalled();
    await act(async () => { shortcut(); });
    expect(adoptAttachments).toHaveBeenCalledWith("draft-tab", "session", [file]);
    expect(chat.onAddContext).toHaveBeenCalledWith(quote);
    expect(chat.onAddContext).toHaveBeenCalledWith(expect.objectContaining({ attachment: adopted }));
    expect(discardAttachment).not.toHaveBeenCalled();
    expect(container.querySelector(".stash-badge")).toBeNull();
  });
});

describe("Composer dictation", () => {
  const blank = { vimMode: false, initialDraft: " " };
  const action = () => container.querySelector<HTMLButtonElement>(".send-button")!;
  const field = () => container.querySelector("textarea")!;
  const click = () => act(async () => action().click());

  function microphone() {
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal("navigator", { userAgent: navigator.userAgent, mediaDevices: { getUserMedia } });
    vi.stubGlobal("MediaRecorder", class {
      state = "inactive";
      onstop?: () => void;
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; this.onstop?.(); }
    });
    const samples = new Float32Array(16_000);
    vi.stubGlobal("OfflineAudioContext", class {
      async decodeAudioData() { return { getChannelData: () => samples }; }
    });
    const api = {
      prepareDictation: vi.fn().mockResolvedValue(undefined),
      setDictationRecording: vi.fn(),
      cancelDictation: vi.fn(),
      transcribe: vi.fn().mockResolvedValue("Ask Claude and Codex."),
    };
    vi.stubGlobal("klein", api);
    return { getUserMedia, stream, stop, samples, ...api };
  }

  it("shows the microphone only for empty drafts and keeps Stop for active turns", () => {
    const props = composer(blank);
    expect(action().ariaLabel).toBe("Dictate message");
    const attachment = { id: "f", name: "test.txt", path: "/test.txt", kind: "file" as const, previewUrl: "", size: 1, mimeType: "text/plain" };
    composer({ ...props, attachmentsSupported: true, contextItems: [{ id: "a", kind: "attachment", attachment }] });
    expect(action().ariaLabel).toBe("Send");
    expect(action().disabled).toBe(false);
    composer({ ...props, running: true });
    expect(action().ariaLabel).toBe("Stop");
    composer({ ...props, disabled: true });
    expect(action().disabled).toBe(true);
  });

  it("releases audio and returns editable text without sending", async () => {
    const { getUserMedia, transcribe, samples, stop } = microphone();
    const props = composer(blank);
    expect(getUserMedia).not.toHaveBeenCalled();
    await click();
    expect(action().ariaLabel).toBe("Stop dictation");
    await click();
    expect(stop).toHaveBeenCalledOnce();
    expect(transcribe).toHaveBeenCalledWith(samples);
    expect(field().value).toBe("Ask Claude and Codex.");
    expect(action().ariaLabel).toBe("Send");
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("keeps dictation feedback inside the button and announces progress to screen readers", async () => {
    const { prepareDictation, transcribe } = microphone();
    let prepared!: () => void;
    prepareDictation.mockReturnValueOnce(new Promise<void>(resolve => { prepared = resolve; }));
    transcribe.mockReturnValueOnce(new Promise(() => {}));
    composer({ ...blank, initialDraft: "" });
    const glyph = action().querySelector(".dictation-glyph")!;
    const placeholder = field().placeholder;
    expect(placeholder).not.toBe("");
    function check(phase: string, status: string) {
      expect(action().querySelector(".dictation-glyph")).toBe(glyph);
      expect(glyph.getAttribute("data-phase")).toBe(phase);
      expect(action().title).toBe("");
      expect(field().placeholder).toBe("");
      expect(field().value).toBe("");
      expect(container.querySelector(".composer-attachment-error")).toBeNull();
      expect(container.querySelector('.visually-hidden[role="status"]')?.textContent).toContain(status);
    }
    await click();
    check("preparing", "Preparing");
    await act(async () => prepared());
    check("recording", "Listening");
    await click();
    check("transcribing", "Transcribing");
    expect(action().ariaLabel).toBe("Cancel dictation");
    await click();
    expect(field().placeholder).toBe(placeholder);
    expect(action().ariaLabel).toBe("Dictate message");
  });

  it("springs with input from the recording stream, settles in silence and releases the analyser", async () => {
    const { stream, getUserMedia } = microphone();
    let input = 0;
    const close = vi.fn();
    const source = vi.fn(() => ({ connect: vi.fn() }));
    vi.stubGlobal("AudioContext", class {
      createMediaStreamSource = source;
      createAnalyser() { return { getFloatTimeDomainData: (data: Float32Array) => data.fill(input) }; }
      close = close;
    });
    composer(blank);
    let draw!: FrameRequestCallback;
    const cancel = vi.fn();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { draw = callback; return 42; });
    vi.stubGlobal("cancelAnimationFrame", cancel);
    await click();
    expect(source).toHaveBeenCalledWith(stream);
    expect(getUserMedia).toHaveBeenCalledOnce();
    const path = action().querySelector(".dictation-wave path")!;
    const flat = path.getAttribute("d");
    let now = performance.now();
    function advance(frames: number) {
      for (let i = 0; i < frames; i++) draw(now += 16);
      return path.getAttribute("d");
    }
    expect(advance(2)).toBe(flat);
    input = 0.1;
    const peak = advance(10);
    expect(peak).not.toBe(flat);
    input = 0;
    expect(advance(1)).not.toBe(flat);
    expect(advance(30)).toBe(flat);
    await act(async () => { key("Escape"); });
    expect(cancel).toHaveBeenCalledWith(42);
    expect(close).toHaveBeenCalledOnce();
  });

  it("records without animation when reduced motion is requested", async () => {
    const { transcribe } = microphone();
    const context = vi.fn();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("AudioContext", context);
    composer(blank);
    await click();
    expect(context).not.toHaveBeenCalled();
    await click();
    expect(transcribe).toHaveBeenCalledOnce();
  });

  it("discards on Escape and releases a late microphone grant after switching tabs", async () => {
    const { getUserMedia, stream, transcribe, stop, setDictationRecording } = microphone();
    const props = composer(blank);
    await click();
    await act(async () => { key("Escape"); });
    expect(stop).toHaveBeenCalledOnce();
    expect(action().ariaLabel).toBe("Dictate message");
    let resolve!: (value: typeof stream) => void;
    getUserMedia.mockReturnValueOnce(new Promise<typeof stream>(done => { resolve = done; }));
    await click();
    composer({ ...props, focused: false });
    await act(async () => resolve(stream));
    expect(stop).toHaveBeenCalledTimes(2);
    expect(setDictationRecording.mock.calls).toEqual([[true], [false]]);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("recovers from denied access and puts the words beside what was typed meanwhile", async () => {
    const { getUserMedia, transcribe, setDictationRecording } = microphone();
    getUserMedia.mockRejectedValueOnce(new Error("denied"));
    composer(blank);
    await click();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("microphone permissions");
    expect(setDictationRecording).not.toHaveBeenCalled();
    let resolve!: (value: string) => void;
    transcribe.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    await click();
    await click();
    expect(action().ariaLabel).toBe("Cancel dictation");
    expect(setDictationRecording.mock.calls).toEqual([[true], [false]]);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "typed");
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => resolve("spoken"));
    expect(field().value).toBe("typed spoken");
    expect(action().ariaLabel).toBe("Send");
  });

  const shortcut = () => act(async () => { window.dispatchEvent(new Event(DICTATE_EVENT)); });
  const mic = () => container.querySelector<HTMLElement>(".dictation-glyph")?.closest("button");

  it("dictates into a draft by its shortcut, at the cursor or over a selection, and sends nothing", async () => {
    const { transcribe } = microphone();
    transcribe.mockResolvedValue("the login test");
    const props = composer({ vimMode: false, initialDraft: "Fix now, please" });
    expect(action().ariaLabel).toBe("Send");
    act(() => field().setSelectionRange(3, 3));
    await shortcut();
    expect(action().ariaLabel).toBe("Stop dictation");
    expect(field().value).toBe("Fix now, please");
    await shortcut();
    expect(field().value).toBe("Fix the login test now, please");
    expect(action().ariaLabel).toBe("Send");
    act(() => field().setSelectionRange(0, "Fix the login test now".length));
    await shortcut();
    await shortcut();
    expect(field().value).toBe("the login test, please");
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("shows the recording beside a running agent's Stop, which stays the agent's", async () => {
    microphone();
    const props = composer({ vimMode: false, initialDraft: "", running: true });
    expect(mic()).toBeUndefined();
    await shortcut();
    const buttons = () => [...container.querySelectorAll(".pearl-trailing button")].slice(-2).map((button) => button.ariaLabel);
    expect(buttons()).toEqual(["Stop dictation", "Stop"]);
    act(() => container.querySelector<HTMLButtonElement>("[data-stop]")!.click());
    expect(props.onInterrupt).toHaveBeenCalledOnce();
    // The turn ending meanwhile does not end the recording.
    composer({ ...props, running: false });
    expect(mic()?.ariaLabel).toBe("Stop dictation");
    composer(props);
    await act(async () => mic()!.click());
    expect(field().value).toBe("Ask Claude and Codex.");
    expect(buttons()).toEqual(["Queue message", "Stop"]);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("discards on a held Escape without reaching the running agent", async () => {
    const { transcribe } = microphone();
    const props = composer({ vimMode: false, initialDraft: "Fix", running: true });
    await shortcut();
    const press = (repeat: boolean) => act(async () => {
      field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat, bubbles: true, cancelable: true }));
    });
    await press(false);
    await press(true);
    await press(true);
    expect(mic()).toBeUndefined();
    expect(field().value).toBe("Fix");
    expect(transcribe).not.toHaveBeenCalled();
    expect(props.onInterrupt).not.toHaveBeenCalled();
  });

  it("finishes on Enter instead of sending half a message", async () => {
    microphone();
    const props = composer({ vimMode: false, initialDraft: "Fix" });
    await shortcut();
    await act(async () => { key("Enter"); });
    expect(field().value).toBe("Fix Ask Claude and Codex.");
    expect(props.onSend).not.toHaveBeenCalled();
    await act(async () => { key("Enter"); });
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({ text: "Fix Ask Claude and Codex." }));
  });

  it("neither discards nor flickers when the shortcut is pressed again too soon or held", async () => {
    const { transcribe } = microphone();
    let resolve!: (value: string) => void;
    transcribe.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    composer({ vimMode: false, initialDraft: "Fix" });
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true, ...init });
      act(() => { field().dispatchEvent(event); });
      return event.defaultPrevented;
    };
    // The menu runs its command unless the page has handled the key.
    expect(press({ key: "H", code: "KeyH" })).toBe(false);
    expect(press({ key: "H", code: "KeyH", repeat: true })).toBe(true);
    expect(press({ key: "Р", code: "KeyH", repeat: true })).toBe(true);
    expect(press({ key: "D", code: "KeyH", repeat: true })).toBe(false);
    await shortcut();
    await shortcut();
    expect(mic()?.ariaLabel).toBe("Cancel dictation");
    await shortcut();
    await act(async () => resolve("it"));
    expect(field().value).toBe("Fix it");
  });

  it("dismisses a dictation error with Escape before anything else, and on typing", async () => {
    const { getUserMedia } = microphone();
    getUserMedia.mockRejectedValue(new Error("denied"));
    const props = composer({ vimMode: false, initialDraft: "Fix", running: true });
    await shortcut();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    key("Escape");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(props.onInterrupt).not.toHaveBeenCalled();
  });

  it("dictates in Vim's Normal, Insert and Visual modes, each undone in one step", async () => {
    const { transcribe } = microphone();
    transcribe.mockResolvedValue("three");
    composer({ initialDraft: "one two" });
    const doc = () => view().state.doc.toString();
    // Normal, on the last character: the words go after it.
    key("Escape");
    act(() => view().dispatch({ selection: { anchor: 6 } }));
    await shortcut();
    expect(doc()).toBe("one two");
    await shortcut();
    expect(doc()).toBe("one two three");
    key("u");
    expect(doc()).toBe("one two");
    // Insert, right after something typed.
    act(() => view().dispatch({ selection: { anchor: 3 } }));
    key("i");
    act(() => view().dispatch({ changes: { from: 3, insert: "!" }, selection: { anchor: 4 }, userEvent: "input.type" }));
    await shortcut();
    await shortcut();
    expect(doc()).toBe("one! three two");
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
    key("Escape");
    key("u");
    expect(doc()).toBe("one! two");
    // Visual: the selection is replaced.
    key("0");
    key("v");
    key("l");
    key("l");
    await shortcut();
    await shortcut();
    expect(doc()).toBe("three! two");
    expect(getCM(view())!.state.vim?.visualMode).toBe(false);
    key("u");
    expect(doc()).toBe("one! two");
  });

  it.each([
    ["", "", "words"],
    ["Fix ", " now", "words"],
    ["Fix", "now", " words "],
    ["Fix", ", now", " words"],
    ["see (", ")", "words"],
    ['say "', '"', "words"],
    ['said "so"', "", " words"],
    ["Fix:\n", "\nthen", "words"],
  ])("spaces dictated words between %j and %j", (before, after, expected) => {
    expect(spaced("words", before, after)).toBe(expected);
  });
});

describe("Composer suggestions", () => {
  const followUp = { id: "a1", prompt: "Fix the bug", reply: "The fix is ready for testing." };
  const blank = { initialDraft: "", vimMode: false, followUp };
  const ghost = () => container.querySelector(".composer-completion");
  const field = () => container.querySelector("textarea")!;
  function type(text: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("does not offer Send or Queue until a referenced chat has a message", async () => {
    const props = composer({
      vimMode: false, initialDraft: "  ",
      contextItems: [{ kind: "thread-reference", id: "ref", thread: "other", title: "Other chat" }],
    });
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.disabled).toBe(true);
    composer({ ...props, running: true });
    expect(container.querySelector(".queue-button")).toBeNull();
    type("Continue this");
    await act(async () => container.querySelector<HTMLButtonElement>(".queue-button")!.click());
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({
      text: "Continue this", references: [{ thread: "other", title: "Other chat" }],
    }));
  });

  it("ignores clicks on previous file matches until the new query resolves", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("klein", {
        listFiles: vi.fn().mockResolvedValueOnce([{ path: "alpha.md" }]).mockResolvedValueOnce([{ path: "about.md" }]),
      });
      composer({ vimMode: false, initialDraft: "@a", fileTarget: { projectId: "project" } });
      const pick = () => act(() => {
        container.querySelector(".suggest-item")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      type("@ab");
      pick();
      key("Enter");
      expect(field().value).toBe("@ab");
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      pick();
      expect(field().value).toBe("@about.md ");
    } finally {
      vi.useRealTimers();
    }
  });

  it("matches locally, preserves typed casing and only sends on a separate Enter", async () => {
    const suggestFollowUp = vi.fn(async () => "Run the tests");
    vi.stubGlobal("klein", { suggestFollowUp });
    const props = composer(blank);
    await act(async () => {});
    expect(suggestFollowUp).toHaveBeenCalledWith(followUp.prompt, followUp.reply);
    expect(ghost()?.textContent).toBe("Run the testsTab");
    expect(field().value).toBe("");
    expect(container.querySelector('[aria-label="Send"]')).toBeNull();
    expect(container.querySelector('[aria-label="Dictate message"]')).not.toBeNull();
    type("run ");
    expect(ghost()?.textContent).toBe("run the testsTab");
    expect(key("Tab", true).defaultPrevented).toBe(false);
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(field().value).toBe("run the tests");
    expect(field().selectionStart).toBe(field().value.length);
    expect(props.onSend).not.toHaveBeenCalled();
    expect(suggestFollowUp).toHaveBeenCalledOnce();
    await act(async () => { key("Enter"); });
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({ text: "run the tests" }));
  });

  it("leaves unrelated drafts, IME composition, and ordinary Tab alone", async () => {
    vi.stubGlobal("klein", { suggestFollowUp: async () => "Run the tests" });
    composer(blank);
    await act(async () => {});
    type("Show the diff");
    expect(ghost()).toBeNull();
    expect(key("Tab").defaultPrevented).toBe(false);
    type("");
    act(() => { field().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
    expect(ghost()).toBeNull();
    act(() => { field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
    expect(ghost()).not.toBeNull();
    expect(key("Escape").defaultPrevented).toBe(true);
    expect(ghost()).toBeNull();
    expect(key("Tab").defaultPrevented).toBe(false);
  });

  it("skips busy composers and existing drafts, and ignores late results from earlier replies", async () => {
    let resolve!: (text: string) => void;
    const first = new Promise<string>((done) => { resolve = done; });
    const suggestFollowUp = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce("Second suggestion");
    vi.stubGlobal("klein", { suggestFollowUp });
    composer({ ...blank, running: true });
    composer({ ...blank, focused: false });
    composer({ ...blank, queue: [{ turnId: "next", text: "Queued", attachments: [] }] });
    expect(suggestFollowUp).not.toHaveBeenCalled();
    composer(blank);
    type("My draft");
    composer({ ...blank, followUp: { ...followUp, id: "a2" } });
    expect(suggestFollowUp).toHaveBeenCalledOnce();
    type("");
    await act(async () => { resolve("Stale answer"); });
    expect(ghost()?.textContent).toBe("Second suggestionTab");
    expect(suggestFollowUp).toHaveBeenCalledTimes(2);
  });

  it("keeps a Vim suggestion outside the document until Tab and lets Vim undo it", async () => {
    vi.stubGlobal("klein", { suggestFollowUp: async () => "Run the tests" });
    composer({ ...blank, vimMode: true });
    await act(async () => {});
    expect(ghost()?.textContent).toBe("Run the testsTab");
    expect(view().state.doc.toString()).toBe("");
    key("Tab");
    expect(view().state.doc.toString()).toBe("Run the tests");
    expect(ghost()).toBeNull();
    key("Escape");
    key("u");
    expect(view().state.doc.toString()).toBe("");
  });
});

describe("Vim mode in the composer", () => {
  it("opens at the draft end, keeps Normal through updates and starts typing again on return", () => {
    const props = composer({ initialDraft: "first\nsecond" });
    expect(document.activeElement).toBe(view().contentDOM);
    expect(view().state.selection.main.head).toBe(12);
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
    key("Escape");
    key("0");
    composer({ ...props, running: true });
    composer({ ...props, focusRequest: { insert: false } });
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
    expect(view().state.selection.main.head).toBe(6);
    key("v");
    key("l");
    composer({ ...props, focused: false });
    composer(props);
    expect(view().state.selection.main.head).toBe(12);
    expect(view().state.selection.main.empty).toBe(true);
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
  });

  it("cancels an unfinished command and keeps the cursor when adding a reference", () => {
    const props = composer();
    key("Escape");
    key("0");
    key("l");
    key("d");
    composer({ ...props, focusRequest: { insert: true } });
    expect(view().state.doc.toString()).toBe("one two");
    expect(view().state.selection.main.head).toBe(1);
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
  });

  it("waits until the chat can take input and leaves another field or a pending question alone", () => {
    const props = composer({ disabled: true });
    expect(document.activeElement).not.toBe(view().contentDOM);
    composer({ ...props, disabled: false });
    expect(document.activeElement).toBe(view().contentDOM);
    key("Escape");
    composer({ focused: false });
    const field = document.createElement("input");
    container.appendChild(field);
    field.focus();
    composer();
    expect(document.activeElement).toBe(field);
    field.remove();
    composer({ focused: false });
    composer({ awaitingAnswer: true });
    expect(document.activeElement).not.toBe(view().contentDOM);
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
  });

  it("leaves a failed draft in Normal mode and ignores a send completed in the background", async () => {
    let finish!: () => void;
    const send = new Promise<void>((resolve) => { finish = resolve; });
    const props = composer({ onSend: vi.fn().mockResolvedValueOnce(false).mockReturnValueOnce(send) });
    key("Escape");
    await act(async () => { key("Enter"); });
    expect(view().state.doc.toString()).toBe("one two");
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
    key("Enter");
    composer({ ...props, focused: false });
    act(() => view().contentDOM.blur());
    await act(async () => finish());
    expect(view().state.doc.toString()).toBe("");
    expect(document.activeElement).not.toBe(view().contentDOM);
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
  });

  it("starts typing at the cursor only when the file picker adds a file", async () => {
    const file = { id: "a", name: "notes.txt", path: "/chat/notes", kind: "file", size: 10, mimeType: "text/plain" };
    vi.stubGlobal("klein", { pickAttachments: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([file]) });
    composer({ attachmentsSupported: true });
    key("Escape");
    key("0");
    key("l");
    const attach = container.querySelector<HTMLButtonElement>(".attachment-trigger")!;
    await act(async () => attach.click());
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
    await act(async () => attach.click());
    expect(document.activeElement).toBe(view().contentDOM);
    expect(view().state.selection.main.head).toBe(1);
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
  });

  it("uses Escape for mode changes during a running turn and Enter to queue a message", async () => {
    const props = composer({ running: true });
    key("Escape");
    expect(props.onInterrupt).not.toHaveBeenCalled();
    await act(async () => { key("Enter"); });
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({ text: "one two" }));
    expect(view().state.doc.toString()).toBe("");
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
    expect(document.activeElement).toBe(view().contentDOM);
  });

  it("opens slash completion in Insert mode and closes it in Normal mode", () => {
    composer({ initialDraft: "/rev", builtins: [{ name: "review", description: "Review" }] });
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    key("Escape");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
  });

  it("keeps textarea behavior when Vim mode is disabled, and leaves stopping to the Stop button", () => {
    const props = composer({ vimMode: false, running: true });
    expect(container.querySelector("textarea")).not.toBeNull();
    key("Escape");
    key("Escape");
    expect(props.onInterrupt).not.toHaveBeenCalled();
    const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!;
    expect(stop.title).toBe("Stop");
    expect(stop.tabIndex).toBe(0);
    act(() => stop.click());
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the active Vim composer after a dialog closes", () => {
    composer();
    key("Escape");
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    act(() => focusComposer());
    expect(document.activeElement).toBe(container.querySelector(".cm-content"));
    expect(getCM(view())!.state.vim?.insertMode).toBe(false);
    button.remove();
  });

  it("recalls successive prompts in Insert mode without resetting history on controlled updates", () => {
    composer({ initialDraft: "", history: ["first prompt", "second prompt"] });
    key("ArrowUp");
    expect(view().state.doc.toString()).toBe("second prompt");
    key("ArrowUp");
    expect(view().state.doc.toString()).toBe("first prompt");
    key("ArrowDown");
    expect(view().state.doc.toString()).toBe("second prompt");
  });
});

describe.each([["with Vim", true], ["without Vim", false]])("Up into the project's other chats, %s", (_, vimMode) => {
  const text = () => vimMode ? view().state.doc.toString() : container.querySelector("textarea")!.value;
  const settle = () => act(async () => {});
  const open = (patch: Partial<ComponentProps<typeof Composer>> = {}, prompts: EarlierPrompt[] = [{ text: "newest there" }, { text: "mine" }, { text: "oldest there" }]) => {
    const earlierPrompts = vi.fn(async () => prompts);
    vi.stubGlobal("klein", { earlierPrompts });
    const props = composer({ vimMode, initialDraft: "", projectId: "project", ...patch });
    return { props, earlierPrompts };
  };
  const type = (value: string) => act(() => {
    if (vimMode) {
      view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: value } });
      return;
    }
    const field = container.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("walks this chat first, then the others, and back to the empty box", async () => {
    const { earlierPrompts } = open({ history: ["older", "mine"] });
    // Its own come at once, before the others are here.
    key("ArrowUp");
    expect(text()).toBe("mine");
    await settle();
    const walk = ["older", "newest there", "oldest there"];
    for (const prompt of walk) {
      expect(key("ArrowUp").defaultPrevented).toBe(true);
      expect(text()).toBe(prompt);
    }
    // Nowhere further: the key is the text's again.
    key("ArrowUp");
    expect(text()).toBe("oldest there");
    for (const prompt of ["newest there", "older", "mine", ""]) {
      key("ArrowDown");
      expect(text()).toBe(prompt);
    }
    expect(earlierPrompts).toHaveBeenCalledTimes(1);
    expect(earlierPrompts).toHaveBeenCalledWith("project", "chat");
  });

  it("starts there in a new chat, and asks once for a held key", async () => {
    const { earlierPrompts } = open();
    key("ArrowUp");
    key("ArrowUp");
    expect(text()).toBe("");
    await settle();
    expect(text()).toBe("newest there");
    expect(earlierPrompts).toHaveBeenCalledTimes(1);
    key("ArrowDown");
    expect(text()).toBe("");
    // A new walk looks again: more may have been said since.
    key("ArrowUp");
    await settle();
    expect(text()).toBe("newest there");
    expect(earlierPrompts).toHaveBeenCalledTimes(2);
  });

  it("keeps what was typed while the prompts were on their way", async () => {
    open();
    key("ArrowUp");
    type("hello");
    await settle();
    expect(text()).toBe("hello");
    key("ArrowUp");
    expect(text()).toBe("hello");
  });

  it("does nothing without a project, or when they can't be read", async () => {
    const { earlierPrompts } = open({ projectId: "" });
    key("ArrowUp");
    expect(earlierPrompts).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(container);
    vi.stubGlobal("klein", { earlierPrompts: async () => { throw new Error("gone"); } });
    composer({ vimMode, initialDraft: "", projectId: "project" });
    key("ArrowUp");
    await settle();
    expect(text()).toBe("");
  });

  it("brings the passages a prompt from another chat quotes", async () => {
    const passage = passageReference("held until 18:00", "make it noon");
    const onAddContext = vi.fn();
    open({ onAddContext }, [{ text: `Change ${passage.label}`, passages: [passage] }]);
    key("ArrowUp");
    await settle();
    expect(text()).toBe(`Change ${passage.label}`);
    expect(onAddContext).toHaveBeenCalledWith({ kind: "message-reference", ...passage });
  });
});

describe("Composer controls", () => {
  const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!;
  const press = (selector: string) => act(() => button(selector).click());
  const pressKey = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  const rows = () => [...container.querySelectorAll<HTMLElement>('.choices [role="option"]')];
  const pick = (text: string) => act(() => rows().find((row) => row.textContent!.startsWith(text))!.click());
  const filter = (query: string) => act(() => {
    const input = container.querySelector<HTMLInputElement>('.choices [role="combobox"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("groups the reasoning with the model and shortens Queue in a narrow box", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 340, 120));
    const props = composer({
      running: true, model: "reasoner", effortSupported: true, effort: "medium", modelChangeSupported: true,
      models: [{ id: "reasoner", displayName: "Reasoner", reasoningEfforts: ["low", "medium", "high"] }],
    });
    expect(button(".level-trigger")).toBeNull();
    expect(button(".model-trigger").textContent).toBe("ReasonerMedium");
    expect(button(".model-trigger").getAttribute("aria-label")).toBe("Model: Reasoner, Reasoning: Medium");
    expect(button(".queue-button").textContent).toBe("");
    expect(button(".queue-button").getAttribute("aria-label")).toBe("Queue message");
    expect(button(".permission-trigger")).not.toBeNull();
    press(".model-trigger");
    pick("Reasoning");
    pick("High");
    expect(props.onEffortChange).toHaveBeenCalledWith("high");
  });

  it("always shows the Vim mode, with or without the focus", () => {
    composer({ initialDraft: "one two" });
    const mode = () => container.querySelector(".pearl-editor > .composer-vim-mode")!;
    expect(mode().textContent).toBe("Insert");
    expect(mode().getAttribute("aria-label")).toBe("Vim: Insert mode");
    act(() => (document.activeElement as HTMLElement).blur());
    expect(mode().textContent).toBe("Insert");
    key("Escape");
    key("v");
    expect(mode().textContent).toBe("Visual");
  });

  it("names every permission in words and doesn't change an ask session by opening the menu", () => {
    const props = composer();
    expect(button(".permission-trigger").getAttribute("aria-label")).toBe("Permissions: Ask first");
    expect(button(".permission-trigger").textContent).toBe("Ask first");
    press(".permission-trigger");
    expect(rows().map((row) => row.textContent)).toEqual([
      "Just lookingNo edits", "Ask firstAsks before changes", "AutoEdits, asks if risky", "Full accessNever asks",
    ]);
    expect(rows().filter((row) => row.getAttribute("aria-selected") === "true").map((row) => row.textContent)).toEqual(["Ask firstAsks before changes"]);
    expect(props.onModeChange).not.toHaveBeenCalled();
    pick("Auto");
    expect(props.onModeChange).toHaveBeenCalledWith("accept-edits");
    press(".permission-trigger");
    pick("Full access");
    expect(props.onModeChange).toHaveBeenLastCalledWith("full-auto");
  });

  it("keeps Full access out of the menu when the machine disallows it", () => {
    composer({ mode: "accept-edits", modes: ["ask", "accept-edits"] });
    expect(button(".permission-trigger").getAttribute("aria-label")).toBe("Permissions: Auto");
    press(".permission-trigger");
    expect(rows().map((row) => row.textContent)).toEqual(["Ask firstAsks before changes", "AutoEdits, asks if risky"]);
    expect(container.querySelector(".choice-note")?.textContent).toBe("This computer limits the choices.");
  });

  it("shows only the icon where the word would take room from the model", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 599, 120));
    composer({ mode: "accept-edits" });
    expect(button(".permission-trigger").textContent).toBe("");
    expect(button(".permission-trigger").getAttribute("aria-label")).toBe("Permissions: Auto");
    expect(button(".permission-trigger").title).toBe("Auto\nEdits, asks if risky");
  });

  it("can be given another permission when it couldn't start, not while it starts", () => {
    composer({ mode: "ask", waiting: "starting" });
    expect(button(".permission-trigger").disabled).toBe(true);
    expect(button(".permission-trigger").textContent).toBe("Ask first");
    const props = composer({ mode: "ask", waiting: "failed", modes: ["full-auto"] });
    press(".permission-trigger");
    pick("Full access");
    expect(props.onModeChange).toHaveBeenCalledExactlyOnceWith("full-auto");
  });

  it("keeps Stop available and shows Queue only for a pending follow-up", async () => {
    const props = composer({ running: true, vimMode: false, mode: "full-auto" });
    const stop = button('[aria-label="Stop"]');
    expect(button(".permission-trigger").getAttribute("aria-label")).toBe("Permissions: Full access");
    expect(button('[aria-label="Send"]')).toBeNull();
    await act(async () => button('[aria-label="Queue message"]').click());
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({ text: "one two" }));
    expect(button(".queue-button")).toBeNull();
    expect(button('[aria-label="Stop"]')).toBe(stop);
    press('[aria-label="Stop"]');
    expect(props.onInterrupt).toHaveBeenCalledOnce();
  });

  it("shows Codex Fast mode independently of effort and lets the chat override the model default", () => {
    const props = composer({
      vimMode: false, provider: "codex", effortSupported: true, effort: "high",
      models: [{ id: "gpt", displayName: "GPT", isDefault: true, supportsFastMode: true, defaultFastMode: true }],
    });
    const fast = () => rows().find((row) => row.textContent === "Fast")!;
    expect(button(".level-trigger").getAttribute("aria-label")).toContain("Fast mode");
    expect(container.querySelector(".model-trigger-fast")).not.toBeNull();
    press(".level-trigger");
    expect(fast().getAttribute("aria-selected")).toBe("true");
    expect(fast().title).toContain("more credits");
    pick("Fast");
    expect(props.onFastModeChange).toHaveBeenCalledWith(false);
    composer({ ...props, fastMode: false });
    expect(fast().getAttribute("aria-selected")).toBe("false");
    expect(container.querySelector(".model-trigger-fast")).toBeNull();
    expect(button(".level-trigger").getAttribute("aria-label")).not.toContain("Fast mode");
    pick("Fast");
    expect(props.onFastModeChange).toHaveBeenLastCalledWith(true);
    expect(props.onEffortChange).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("offers no Fast mode for unsupported models or other agents", () => {
    const props = composer({
      vimMode: false, provider: "codex", modelChangeSupported: true, fastMode: true,
      model: "standard", models: [{ id: "standard", displayName: "Standard", supportsFastMode: false, reasoningEfforts: ["low"] }],
      effortSupported: true,
    });
    for (const patch of [{}, { provider: "claude", models: null }] as const) {
      composer({ ...props, ...patch });
      expect(container.querySelector(".model-trigger-fast")).toBeNull();
      press(".level-trigger");
      expect(rows().length).toBeGreaterThan(1);
      expect(rows().map((row) => row.textContent)).not.toContain("Fast");
      press(".level-trigger");
    }
  });

  it("runs /fast from the Codex command picker without sending a message", () => {
    const props = composer({
      vimMode: false, initialDraft: "/fast", provider: "codex",
      builtins: [{ name: "fast", description: "Fast mode" }],
    });
    key("Enter");
    expect(props.onBuiltin).toHaveBeenCalledWith("fast", "");
    expect(props.onSend).not.toHaveBeenCalled();
    expect(container.querySelector("textarea")!.value).toBe("");
  });

  it("reserves /fast for Codex only, leaving a project command of that name available", async () => {
    vi.stubGlobal("klein", {
      listCommands: async () => [{ name: "fast", kind: "command", source: "project", body: "Project prompt" }],
    });
    const props = composer({
      vimMode: false, initialDraft: "/fast", provider: "codex", fileTarget: { projectId: "project" },
      builtins: [{ name: "fast", description: "Fast mode" }],
    });
    await act(async () => {});
    expect(button('.suggest-item[data-kind="builtin"]').textContent).toContain("/fast");
    expect(button('.suggest-item[data-kind="custom"]').textContent).toContain("/project:fast");
    composer({ ...props, provider: "claude" });
    expect(button('.suggest-item[data-kind="builtin"]')).toBeNull();
    expect(button('.suggest-item[data-kind="custom"]').textContent).toContain("/fast");
    key("Enter");
    await act(async () => { key("Enter"); });
    expect(props.onBuiltin).not.toHaveBeenCalled();
    expect(props.onSend).toHaveBeenCalledWith(expect.objectContaining({ text: "Project prompt" }));
  });

  it("opens straight into searchable models, including older choices and custom IDs", () => {
    const props = composer({
      vimMode: false, modelChangeSupported: true, model: "current",
      models: [
        { id: "current", displayName: "Current" },
        { id: "hidden", displayName: "Hidden" },
        ...Array.from({ length: 10 }, (_, i) => ({ id: "model-" + i, displayName: "Model " + i })),
      ],
      hiddenModels: ["hidden"],
    });
    press(".model-trigger");
    expect(document.activeElement).toBe(container.querySelector('.choices [role="combobox"]'));
    expect(rows()[0]!.textContent).toBe("Current");
    expect(container.querySelector(".choices")!.textContent).not.toContain("Hidden");
    pressKey("ArrowDown");
    pressKey("Enter");
    expect(props.onModelChange).toHaveBeenCalledOnce();
    press(".model-trigger");
    filter("model-2");
    pressKey("Enter");
    expect(props.onModelChange).toHaveBeenLastCalledWith("model-2");
    press(".model-trigger");
    filter("custom/model");
    pressKey("Enter");
    expect(props.onModelChange).toHaveBeenLastCalledWith("custom/model");
  });

  it("walks the reasoning levels without changing the choice and distinguishes the default from None", () => {
    const props = composer({
      vimMode: false, model: "reasoner", effortSupported: true,
      models: [{
        id: "reasoner", displayName: "Reasoner", defaultReasoningEffort: "medium",
        reasoningEfforts: ["none", "low", "medium", "high", "xhigh"],
      }],
    });
    press(".level-trigger");
    expect(rows().map((row) => row.textContent)).toEqual(["DefaultMedium", "None", "Low", "Medium", "High", "Extra high"]);
    expect(rows()[0]!.getAttribute("aria-selected")).toBe("true");
    pressKey("ArrowDown");
    expect(props.onEffortChange).not.toHaveBeenCalled();
    pressKey("Enter");
    expect(props.onEffortChange).toHaveBeenLastCalledWith("none");
    composer({ ...props, effort: "xhigh" });
    expect(button(".level-trigger").getAttribute("aria-label")).toBe("Reasoning: Extra high");
    expect(button(".level-trigger").textContent).toBe("Extra high");
    press(".level-trigger");
    pick("Default");
    expect(props.onEffortChange).toHaveBeenLastCalledWith(null);
  });

  it("hands a chat to another agent without sending or losing the draft", () => {
    const onPick = vi.fn();
    const props = composer({
      vimMode: false, modelChangeSupported: true, effortSupported: true,
      models: [{ id: "opus", displayName: "Opus", reasoningEfforts: ["low", "high"] }],
      agents: {
        providers: [{ provider: "claude", installed: true }, { provider: "codex", installed: true }],
        handoff: true, onPick,
      },
    });
    press(".model-trigger");
    pick("Codex");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("codex");
    expect(props.onSend).not.toHaveBeenCalled();
    expect(container.querySelector("textarea")!.value).toBe("one two");
  });

  it("explains why another agent is unavailable until the current turn finishes", () => {
    const onPick = vi.fn();
    const blockedReason = "Wait for this turn to finish.";
    composer({
      vimMode: false, running: true, modelChangeSupported: true,
      agents: {
        providers: [{ provider: "claude", installed: true }, { provider: "codex", installed: true }],
        handoff: true, blockedReason, onPick,
      },
    });
    press(".model-trigger");
    expect(container.querySelector(".choice-note")?.textContent).toBe(blockedReason);
    const other = rows().find((row) => row.textContent === "Codex")!;
    expect(other.getAttribute("aria-disabled")).toBe("true");
    pick("Codex");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("picks a draft's first agent", () => {
    const onPick = vi.fn();
    composer({
      vimMode: false,
      agents: { providers: [{ provider: "codex", installed: true }], onPick },
    });
    press(".model-trigger");
    pick("Codex");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("codex");
  });

  it("offers cancellation only in the preview and keeps the committed handoff searchable", () => {
    const handoff = { from: "claude", to: "codex" } as const;
    const onCancel = vi.fn();
    act(() => root.render(<ContextHandoff {...handoff} pending onCancel={onCancel} />));
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Hands over on sendClaude CodeCodex");
    expect(container.querySelector('[role="status"] [aria-label="to"]')).not.toBeNull();
    press('[aria-label="Cancel context handoff"]');
    expect(onCancel).toHaveBeenCalledOnce();
    const message = "Context handoff · Claude Code → Codex";
    act(() => root.render(<Notice item={{ kind: "notice", level: "info", id: "switch", message, handoff }} />));
    expect(container.querySelector('[data-find="switch"]')?.textContent).toBe("Continued byCodexafter Claude Code");
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("Folders dropped on the composer", () => {
  const src = new File([], "src");
  const specs = new File([], "old specs");
  const target = { projectId: "project", chatId: "chat" };
  const inSrc = { path: "src/", inside: true };
  const outside = { path: "/shared/old specs/", inside: false };
  const mention = { kind: "mention", reference: { mention: "file", label: "src/", path: "src/", directory: true } };
  const field = () => container.querySelector("textarea")!;
  const notice = () => container.querySelector(".composer-attachment-error")?.textContent;

  function drop(folders: File[], files: File[] = []) {
    const item = (file: File, isDirectory: boolean) => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory, name: file.name }) });
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: {
      types: ["Files"], items: [...folders.map((folder) => item(folder, true)), ...files.map((file) => item(file, false))],
    } });
    return act(async () => { container.querySelector(".chat")!.dispatchEvent(event); });
  }

  it("mentions them at the cursor and keeps the words around it", async () => {
    const placeFolders = vi.fn(async () => [inSrc, outside]);
    vi.stubGlobal("klein", { placeFolders });
    const props = composer({ vimMode: false, initialDraft: "Compare with this", fileTarget: target, attachmentsSupported: true });
    act(() => { field().focus(); field().setSelectionRange(7, 7); });
    await drop([src, specs]);
    expect(placeFolders).toHaveBeenCalledWith(target, [src, specs]);
    expect(field().value).toBe('Compare @src/ "/shared/old specs/" with this');
    expect(props.onAddContext).toHaveBeenCalledExactlyOnceWith(mention);
    expect(notice()).toBeUndefined();
    expect(container.querySelector(".suggest-item")).toBeNull();
  });

  it.each([false, true])("does the same in Vim mode (inserting: %s)", async (inserting) => {
    vi.stubGlobal("klein", { placeFolders: async () => [inSrc] });
    composer({ initialDraft: "Look at and explain", fileTarget: target, attachmentsSupported: true });
    if (!inserting) key("Escape");
    act(() => view().dispatch({ selection: { anchor: 7 } }));
    await drop([src]);
    expect(view().state.doc.toString()).toBe("Look at @src/ and explain");
    expect(getCM(view())!.state.vim?.insertMode).toBe(true);
  });

  it("leaves the contents of files dropped on the text out of it in Vim mode", async () => {
    const read = vi.spyOn(FileReader.prototype, "readAsText");
    composer({ initialDraft: "Look at", fileTarget: target });
    const notes = new File(["Ship on Friday"], "notes.txt", { type: "text/plain" });
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { types: ["Files"], files: [notes], items: [], getData: () => "" } });
    await act(async () => { view().contentDOM.dispatchEvent(event); });
    expect(read).not.toHaveBeenCalled();
    expect(notice()).toContain("doesn't accept attachments");
  });

  it("attaches the files dropped with them", async () => {
    const notes = new File(["hi"], "notes.txt", { type: "text/plain" });
    const attachment = { id: "a", name: "notes.txt", path: "/staged/notes.txt", kind: "file" as const, previewUrl: "", size: 2, mimeType: "text/plain" };
    // jsdom's File can't be read.
    Object.assign(notes, { arrayBuffer: async () => new ArrayBuffer(2) });
    vi.stubGlobal("klein", { placeFolders: async () => [inSrc], stageAttachment: async () => attachment });
    const props = composer({ vimMode: false, initialDraft: "", fileTarget: target, attachmentsSupported: true });
    await drop([src], [notes]);
    expect(field().value).toBe("@src/ ");
    expect(props.onAddContext).toHaveBeenCalledWith(mention);
    expect(props.onAddContext).toHaveBeenCalledWith({ kind: "attachment", attachment });
    expect(notice()).toBeUndefined();
  });

  it("needs no agent that takes attachments, but still says so about files", async () => {
    vi.stubGlobal("klein", { placeFolders: async () => [inSrc] });
    composer({ vimMode: false, initialDraft: "", fileTarget: target });
    await drop([src]);
    expect(field().value).toBe("@src/ ");
    expect(notice()).toBeUndefined();
    await drop([src], [new File(["hi"], "notes.txt")]);
    expect(field().value).toBe("@src/ @src/ ");
    expect(notice()).toContain("doesn't accept attachments");
  });

  it("says why it can't in a chat on another machine, and when the folder can't be placed", async () => {
    const placeFolders = vi.fn(async () => { throw new Error("That project no longer exists."); });
    vi.stubGlobal("klein", { placeFolders });
    const props = composer({ vimMode: false, initialDraft: "Look at", fileTarget: null, attachmentsSupported: true });
    await drop([src]);
    expect(placeFolders).not.toHaveBeenCalled();
    expect(notice()).toContain("src is a folder on this computer, and this chat runs on another machine.");
    composer({ ...props, fileTarget: target });
    await drop([src]);
    expect(notice()).toContain("That project no longer exists.");
    expect(field().value).toBe("Look at");
    expect(props.onAddContext).not.toHaveBeenCalled();
  });
});
