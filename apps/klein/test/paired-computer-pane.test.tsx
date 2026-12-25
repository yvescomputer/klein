// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PairedComputerAccess } from "../src/renderer/computer.js";
import { ComputerPane } from "../src/renderer/computer-pane.js";
import type { ChatComputerState } from "../src/shared/ipc.js";

it("switches paired observations without exposing input controls or retaining the previous machine's image", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const preview = vi.fn(async (_chat: string, id: string) => id === "one" ? "ZW1wdHk=" : "dHdv");
  const stop = vi.fn(async () => {});
  const view = vi.fn(async (_chat: string, _machine: string, _viewer: string, action: string) =>
    action === "frame" ? { state: "active", image: "bGl2ZQ==" } : { state: "active" });
  const end = vi.fn(async () => {});
  vi.stubGlobal("klein", {
    pairedComputerView: view, endPairedComputer: end,
    pairedComputerPreview: preview, stopComputer: stop,
    onComputerFrame: () => () => {}, onComputer: () => () => {},
    computerLog: async () => [], captureComputerKeys: vi.fn(),
  });
  const state: ChatComputerState = {
    chatId: "origin", busy: true, control: "agent", paused: false, stopped: false, waiting: false,
    pairedTargets: [
      { id: "one", label: "Desktop", tool: "get_window_state", approved: true, busy: true, desktop: true, previewAt: 1000 },
      { id: "two", label: "Laptop", tool: "browser_read", approved: true, busy: false, previewAt: 2000 },
    ],
  };
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const render = (data: ChatComputerState) => root.render(
    <ComputerPane allStopped={false} chatId={data.chatId} state={data} watchWorkspace={null} stalled={undefined} onPickWorkspace={() => {}} />,
  );
  try {
    await act(async () => render(state));
    expect(node.textContent).toContain("Last observation");
    expect(node.textContent).not.toMatch(/Take over|Pop out/);
    expect(node.querySelector("img")?.src).toBe("data:image/jpeg;base64,ZW1wdHk=");
    const click = (label: string) => Array.from(node.querySelectorAll("button")).find((item) => item.textContent?.trim() === label)?.click();
    await act(async () => click("Watch live"));
    expect(view).toHaveBeenCalledWith("origin", "one", expect.any(String), "begin");
    expect(node.querySelector("img")?.src).toBe("data:image/jpeg;base64,bGl2ZQ==");
    expect(node.textContent).toContain("Stop watching");
    const select = node.querySelector("select")!;
    await act(async () => {
      select.value = "two";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(view).toHaveBeenLastCalledWith("origin", "one", view.mock.calls[0]![2], "end");
    expect(node.textContent).not.toMatch(/Watch live|Stop watching/);
    expect(preview).toHaveBeenLastCalledWith("origin", "two");
    await act(async () => click("End access"));
    expect(end).toHaveBeenCalledWith("origin", "two");
    expect(node.querySelector("img")?.src).toBe("data:image/jpeg;base64,dHdv");
    const button = Array.from(node.querySelectorAll("button")).find((item) => item.textContent?.includes("Stop"));
    await act(async () => button?.click());
    expect(stop).toHaveBeenCalledWith("origin");
    await act(async () => render({ ...state, pairedTargets: [], stopped: true }));
    expect(node.querySelector("img")).toBeNull();
    expect(node.textContent).toContain("Resume");
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});


it("keeps revocation visible on the receiving computer, including while the operator watches", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stop = vi.fn(async () => {});
  vi.stubGlobal("klein", { stopComputer: stop });
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const chat: ChatComputerState = {
    chatId: "incoming", busy: false, control: "agent", paused: false, stopped: false, waiting: false,
    pairedFrom: "127.0.0.1", pairedReadOnly: true, pairedViewing: true,
  };
  try {
    await act(async () => root.render(<PairedComputerAccess chats={[chat]} />));
    expect(node.textContent).toContain("Sharing live view · 127.0.0.1 · View only");
    await act(async () => node.querySelector("button")!.click());
    expect(stop).toHaveBeenCalledWith("incoming");
    await act(async () => root.render(<PairedComputerAccess chats={[]} />));
    expect(node.textContent).toBe("");
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
