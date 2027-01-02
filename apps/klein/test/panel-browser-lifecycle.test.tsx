// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserSurface } from "../src/renderer/panel-browser.js";
import { reducePanel, usePanels, type Panels } from "../src/renderer/panel-surfaces.js";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("panel browser lifecycle", () => {
  it("closes WebContentsView ids when browser surfaces are closed or their chat tab is pruned", () => {
    const closed: string[] = [];
    let api!: Panels;
    function Harness() {
      api = usePanels((id) => closed.push(id));
      return null;
    }
    act(() => root.render(<Harness />));

    // Open two browser tabs in chat-a and one in chat-b.
    act(() => {
      api.update("chat-a", (state) => reducePanel(state, { type: "open-browser", url: "https://a.example" }));
      api.update("chat-a", (state) => reducePanel(state, { type: "open-browser", url: "https://b.example" }));
      api.update("chat-b", (state) => reducePanel(state, { type: "open-browser", url: "https://c.example" }));
    });
    const aSurfaces = api.get("chat-a").surfaces;
    const bSurfaces = api.get("chat-b").surfaces;
    expect(aSurfaces).toHaveLength(2);
    expect(bSurfaces).toHaveLength(1);
    expect(closed).toEqual([]);

    // Hiding the panel keeps browser tabs alive.
    act(() => api.update("chat-a", (state) => reducePanel(state, { type: "set-open", open: false })));
    expect(closed).toEqual([]);

    // Closing one browser surface closes only that WebContentsView.
    const firstId = aSurfaces[0]!.id;
    const secondId = aSurfaces[1]!.id;
    const thirdId = bSurfaces[0]!.id;
    act(() => api.update("chat-a", (state) => reducePanel(state, { type: "close-surface", id: firstId })));
    expect(closed).toEqual([firstId]);

    // Closing a chat tab (prune) closes its remaining browser surface.
    act(() => api.prune(["chat-b"]));
    expect(closed).toEqual([firstId, secondId]);

    // Close-others closes any browser surface not kept.
    act(() => {
      api.update("chat-b", (state) => reducePanel(state, { type: "show", kind: "review" }));
      api.update("chat-b", (state) => reducePanel(state, { type: "close-others", id: "review" }));
    });
    expect(closed).toEqual([firstId, secondId, thirdId]);
  });

  it("ignores unrelated chat DOM mutations while still hiding the browser when an overlay opens", async () => {
    const place = vi.fn();
    let stateListener: ((state: { id: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean }) => void) | undefined;
    vi.stubGlobal("klein", {
      panelBrowser: {
        open: vi.fn().mockResolvedValue({
          id: "browser:1",
          url: "https://example.com/",
          title: "Example",
          loading: false,
          canGoBack: false,
          canGoForward: false,
        }),
        place,
        act: vi.fn(),
        close: vi.fn(),
        onState: (listener: typeof stateListener) => {
          stateListener = listener;
          return () => {
            stateListener = undefined;
          };
        },
      },
    });

    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const origRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("browser-viewport")) return new DOMRect(800, 100, 500, 600);
      if (this.getAttribute("role") === "dialog") return new DOMRect(700, 50, 700, 700);
      return origRect.call(this);
    });

    await act(async () => {
      root.render(<BrowserSurface id="browser:1" url="https://example.com/" onMeta={vi.fn()} />);
    });

    expect(place).toHaveBeenCalledWith("browser:1", { x: 800, y: 100, width: 500, height: 600 });
    const qsaSpy = vi.spyOn(document, "querySelectorAll");
    qsaSpy.mockClear();
    rafQueue.length = 0;

    // Simulate chat streaming mutations outside the browser panel.
    const thread = document.createElement("div");
    thread.className = "thread";
    document.body.appendChild(thread);
    for (let i = 0; i < 20; i += 1) {
      const span = document.createElement("span");
      span.textContent = `token-${i}`;
      thread.appendChild(span);
    }
    await Promise.resolve();
    expect(rafQueue).toHaveLength(0);
    expect(qsaSpy).not.toHaveBeenCalled();

    // Now open a modal dialog overlapping the viewport: must schedule and hide the browser view.
    place.mockClear();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    await Promise.resolve();
    expect(rafQueue.length).toBeGreaterThan(0);
    while (rafQueue.length > 0) rafQueue.shift()!(0);
    expect(place).toHaveBeenCalledWith("browser:1", null);

    // Removing the dialog restores placement.
    place.mockClear();
    dialog.remove();
    await Promise.resolve();
    expect(rafQueue.length).toBeGreaterThan(0);
    while (rafQueue.length > 0) rafQueue.shift()!(0);
    expect(place).toHaveBeenCalledWith("browser:1", { x: 800, y: 100, width: 500, height: 600 });

    thread.remove();
  });
});
