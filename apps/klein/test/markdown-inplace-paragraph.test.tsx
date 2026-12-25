// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import DOMPurify from "dompurify";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/renderer/items.js";

describe("Markdown in-place streaming paragraph updates", () => {
  it("keeps <p> and settled inline <code>/<strong> nodes mounted and skips DOMPurify on plain-text tails", () => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const sanitizeSpy = vi.spyOn(DOMPurify, "sanitize");

    // 1. Plain paragraph starts without DOMPurify
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits" />);
    });
    const p = host.querySelector("p")!;
    expect(p).toBeTruthy();
    expect(p.textContent).toBe("The retry helper waits");
    expect(sanitizeSpy).toHaveBeenCalledTimes(0);

    // 2. Inline code appears: reuses the exact same <p> element in place
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits and `sleep()`" />);
    });
    expect(host.querySelector("p")).toBe(p);
    const code = p.querySelector("code")!;
    expect(code?.textContent).toBe("sleep()");
    const callsAfterCode = sanitizeSpy.mock.calls.length;

    // 3. Plain-text tokens after inline code append in place with ZERO DOMPurify calls
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits and `sleep()` keeps" />);
    });
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits and `sleep()` keeps waiting" />);
    });
    expect(host.querySelector("p")).toBe(p);
    expect(p.querySelector("code")).toBe(code);
    expect(p.textContent).toBe("The retry helper waits and sleep() keeps waiting");
    expect(sanitizeSpy).toHaveBeenCalledTimes(callsAfterCode);

    // 4. Adding **bold** keeps both <p> and earlier <code> node intact
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits and `sleep()` keeps **aborts**" />);
    });
    expect(host.querySelector("p")).toBe(p);
    expect(p.querySelector("code")).toBe(code);
    const strong = p.querySelector("strong")!;
    expect(strong?.textContent).toBe("aborts");
    const callsAfterBold = sanitizeSpy.mock.calls.length;

    // 5. Trailing plain text after **bold** again skips DOMPurify and preserves all inline nodes
    act(() => {
      root.render(<Markdown streaming text="The retry helper waits and `sleep()` keeps **aborts** out of it." />);
    });
    expect(host.querySelector("p")).toBe(p);
    expect(p.querySelector("code")).toBe(code);
    expect(p.querySelector("strong")).toBe(strong);
    expect(p.textContent).toBe("The retry helper waits and sleep() keeps aborts out of it.");
    expect(sanitizeSpy).toHaveBeenCalledTimes(callsAfterBold);

    // 6. Settling keeps exact content and DOM intact
    act(() => {
      root.render(<Markdown streaming={false} text="The retry helper waits and `sleep()` keeps **aborts** out of it." />);
    });
    expect(host.querySelector("p")).toBe(p);
    expect(p.textContent).toBe("The retry helper waits and sleep() keeps aborts out of it.");

    sanitizeSpy.mockRestore();
    act(() => root.unmount());
    host.remove();
  });

  it("does not misplace trailing text after an unclosed raw HTML inline tag", () => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    act(() => {
      root.render(<Markdown streaming text="Hello <b>bold" />);
    });
    act(() => {
      root.render(<Markdown streaming text="Hello <b>bold still" />);
    });
    expect(host.querySelector("b")?.textContent).toBe("bold still");

    act(() => root.unmount());
    host.remove();
  });

  it("handles a paragraph transitioning into a heading or code block cleanly", () => {
    (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    act(() => {
      root.render(<Markdown streaming text="Title" />);
    });
    expect(host.querySelector("p")?.textContent).toBe("Title");

    act(() => {
      root.render(<Markdown streaming text={"Title\n==="} />);
    });
    expect(host.querySelector("h1")?.textContent).toBe("Title");
    expect(host.querySelector("p")).toBeNull();

    act(() => root.unmount());
    host.remove();
  });
});
