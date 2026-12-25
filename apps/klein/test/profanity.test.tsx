// @vitest-environment jsdom
import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../src/renderer/composer.js";
import type { ComposerContextItem } from "../src/renderer/composer-context.js";
import { passageReference } from "../src/shared/passages.js";
import { censorSwearWords } from "../src/shared/profanity.js";

describe("censorSwearWords", () => {
  it("replaces profane spans with stars, including case-insensitive and obfuscated forms", () => {
    expect(censorSwearWords("what the fuck is this shit?")).toBe("what the **** is this ****?");
    expect(censorSwearWords("FUCK! That's some Bullshit.")).toBe("****! That's some Bull****.");
    expect(censorSwearWords("This fucking motherfucker broke everything!")).toBe(
      "This ****ing mother****er broke everything!",
    );
    expect(censorSwearWords("stop this fuuuuck and sh1t")).toBe("stop this **** and ****");
  });

  it("leaves clean text and innocent substrings untouched (no Scunthorpe false positives)", () => {
    const clean =
      "Use class, classic, pass, assert, assign, shell, hello, cocktail, scunthorpe, dictionary, document, button, scrape, piston, analysis, title, my_ass_var, and @src/assert.ts.";
    expect(censorSwearWords(clean)).toBe(clean);
    expect(censorSwearWords("")).toBe("");
  });
});

describe("Composer swear-word filter", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    container = document.createElement("div");
    container.className = "panes";
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderComposer(patch: Partial<ComponentProps<typeof Composer>> = {}) {
    const props: ComponentProps<typeof Composer> = {
      vimMode: false,
      censorSwearWords: true,
      sessionId: "session",
      chatId: "chat",
      running: false,
      mode: "ask",
      provider: "claude",
      model: null,
      models: null,
      modelDiscoveryError: undefined,
      modelChangeSupported: false,
      attachmentsSupported: false,
      disabled: false,
      focused: true,
      focusRequest: 0,
      initialDraft: "",
      contextItems: [],
      effort: null,
      effortSupported: false,
      fastMode: undefined,
      queue: [],
      prefill: undefined,
      fileTarget: null,
      builtins: [],
      onSend: vi.fn(async () => {}),
      onAddContext: vi.fn(),
      onRemoveContext: vi.fn(),
      onHeightChange: vi.fn(),
      onInterrupt: vi.fn(),
      onModeChange: vi.fn(),
      onModelChange: vi.fn(),
      onEffortChange: vi.fn(),
      onFastModeChange: vi.fn(),
      onCancelQueued: vi.fn(),
      onBuiltin: vi.fn(() => true as const),
      ...patch,
    };
    act(() => root.render(<div className="chat" data-active="true"><Composer {...props} /></div>));
    return props;
  }

  async function pressEnter() {
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
  }

  it("censors swear words in the prompt and annotation notes before submitting when enabled", async () => {
    const annotation: ComposerContextItem = {
      id: "r1",
      kind: "message-reference",
      text: "quoted hellish passage from agent",
      note: "this is bullshit",
    };
    const props = renderComposer({
      censorSwearWords: true,
      initialDraft: "fix this fucking bug in assert.ts",
      contextItems: [annotation],
    });
    await pressEnter();
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend).toHaveBeenCalledWith({
      text: "> quoted hellish passage from agent\nComment: this is bull****\n\nfix this ****ing bug in assert.ts",
      attachments: [],
      shown: "fix this ****ing bug in assert.ts",
      references: [{ text: "quoted hellish passage from agent", note: "this is bull****" }],
    });
  });

  it("censors a passage's comment in the text it sits in, and keeps the passage whole", async () => {
    const passage = passageReference("quoted hellish passage from agent", "this is bullshit");
    const props = renderComposer({
      censorSwearWords: true,
      initialDraft: `fucking ${passage.label} again`,
      contextItems: [{ id: "r1", kind: "message-reference", ...passage }],
    });
    await pressEnter();
    const sent = passageReference(passage.text, "this is bull****");
    expect(props.onSend).toHaveBeenCalledWith({
      text: "****ing <quote>quoted hellish passage from agent</quote> this is bull**** again",
      attachments: [],
      shown: `****ing ${sent.label} again`,
      references: [sent],
    });
  });

  it("submits the prompt unchanged when the filter is disabled", async () => {
    const props = renderComposer({
      censorSwearWords: false,
      initialDraft: "fix this fucking bug",
    });
    await pressEnter();
    expect(props.onSend).toHaveBeenCalledWith({
      text: "fix this fucking bug",
      attachments: [],
    });
  });
});
