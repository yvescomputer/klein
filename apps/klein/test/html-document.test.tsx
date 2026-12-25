// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DocumentPane } from "../src/renderer/document-pane.js";
import { htmlDocumentUrl } from "../src/shared/visualizations.js";

it("shows HTML in a sandbox that follows the theme without taking over the pane or the chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn() }));
  const file = { name: "test.html", path: "/repo/test.html", src: htmlDocumentUrl("/repo/test.html") };
  const readDocument = vi.fn().mockResolvedValue(file);
  const setVizState = vi.fn();
  vi.stubGlobal("klein", { readDocument, setVizState });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const target = { projectId: "project" };
  const onOpen = vi.fn();
  const onResolved = vi.fn();
  const onClose = vi.fn();
  const onOpenExternally = vi.fn();
  try {
    await act(async () => {
      root.render(
        <DocumentPane
          request={{ path: "./test.html", target, nonce: 1 }}
          target={target}
          onAsk={vi.fn()}
          onCloseDocument={onClose}
          onOpen={onOpen}
          onOpenExternally={onOpenExternally}
          onResolved={onResolved}
        />,
      );
    });
    expect(readDocument).toHaveBeenCalledWith(target, "./test.html");
    expect(onResolved).toHaveBeenCalledWith(file.path);
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.src).toBe(file.src);
    const source = frame.contentWindow!;
    const reply = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    const send = (type: string) => {
      const data = { kleinViz: 1, type, height: 900, state: "ignored" };
      act(() => { window.dispatchEvent(new MessageEvent("message", { source, data })); });
    };
    send("ready");
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ type: "init", theme: expect.any(Object) }), "*");
    send("size");
    send("state");
    expect(frame.style.height).toBe("");
    expect(setVizState).not.toHaveBeenCalled();
    const click = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
    click("Open with default app");
    expect(onOpenExternally).toHaveBeenCalledWith(file.path, "app");
    send("missing");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(file.name);
    click("Reload document");
    expect(onOpen).toHaveBeenCalledWith(file.path, null);
    click("Close document");
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
