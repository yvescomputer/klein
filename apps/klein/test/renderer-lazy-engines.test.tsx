// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("lazy math engine", () => {
  afterEach(() => {
    vi.doUnmock("../src/renderer/math-engine.js");
    vi.resetModules();
  });

  it("shows a formula's source until KaTeX loads, then tells waiting replies to render again", async () => {
    vi.resetModules();
    const lazy = await import("../src/renderer/math-engine.lazy.js");
    vi.doMock("../src/renderer/math-engine.js", () => lazy);
    const { markdownBlocks } = await import("../src/renderer/markdown.js");

    const pending = markdownBlocks("Area is $\\pi r^2$ here.", false).join("");
    expect(pending).toContain('class="math math-pending"');
    expect(pending).toContain('data-tex="\\pi r^2"');
    expect(pending).not.toContain("katex");

    const ready = new Promise<void>((resolve) => lazy.onMathReady(resolve));
    await lazy.loadMath();
    await ready;

    const settled = markdownBlocks("Area is $\\pi r^2$ here.", false).join("");
    expect(settled).not.toContain("math-pending");
    expect(settled).toContain("katex");
    // A subscriber that arrives after loading still hears it.
    await new Promise<void>((resolve) => lazy.onMathReady(resolve));
  });
});

describe("lazy Vim engine", () => {
  afterEach(() => {
    vi.doUnmock("../src/renderer/vim-engine.js");
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("starts the Vim editor once CodeMirror has loaded", async () => {
    vi.resetModules();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    HTMLElement.prototype.getClientRects = () => [] as unknown as DOMRectList;

    const lazy = await import("../src/renderer/vim-engine.lazy.js");
    vi.doMock("../src/renderer/vim-engine.js", () => lazy);
    const { ComposerInput } = await import("../src/renderer/composer-input.js");
    expect(lazy.vimEngineNow()).toBeUndefined();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onInsertModeChange = vi.fn();
    act(() =>
      root.render(
        <ComposerInput
          value="hello vim"
          vimMode
          onValueChange={vi.fn()}
          onCaretChange={vi.fn()}
          onInsertModeChange={onInsertModeChange}
          onKeyDown={vi.fn()}
          onPaste={vi.fn()}
        />,
      ),
    );
    // Not loaded yet: the host is there, the editor isn't.
    expect(container.querySelector(".composer-vim")).not.toBeNull();
    expect(container.querySelector(".cm-editor")).toBeNull();

    await act(async () => {
      await lazy.loadVimEngine();
    });
    expect(lazy.vimEngineNow()).toBeDefined();
    expect(container.querySelector(".cm-editor")).not.toBeNull();
    expect(container.querySelector(".cm-content")?.textContent).toBe("hello vim");
    expect(onInsertModeChange).toHaveBeenCalledWith(false);

    act(() => root.unmount());
    container.remove();
  });
});
