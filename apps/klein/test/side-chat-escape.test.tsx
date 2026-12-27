// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SideChat } from "../src/renderer/side-chat.js";

let host: HTMLDivElement;
let root: Root;
let emit: (event: object) => void;
const onClose = vi.fn();
const klein = {
  openSide: vi.fn(async (_sideId: string, _chatId: string) => ({ provider: "claude", native: true })),
  askSide: vi.fn(async () => undefined),
  stopSide: vi.fn(async () => undefined),
  closeSide: vi.fn(async () => undefined),
  onSideEvent: (listener: (message: { sideId: string; event: object }) => void) => {
    emit = (event) => act(() => listener({ sideId: klein.openSide.mock.calls.at(-1)![0], event }));
    return () => undefined;
  },
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.assign(window, { klein });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(
    <SideChat active chatId="chat" provider="claude" request={{ question: "Why?", nonce: 1 }} onClose={onClose} onQuote={vi.fn()} />,
  ));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const escape = () => act(() => {
  host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

it("leaves a side answer running on Escape, and closes once it is done", async () => {
  expect(klein.askSide).toHaveBeenCalledTimes(1);
  escape();
  expect(klein.stopSide).not.toHaveBeenCalled();
  // Closing would end the copy, and its answer with it.
  expect(onClose).not.toHaveBeenCalled();
  expect(button("Close side chat")!.title).toBe("Close");
  expect(button("Stop")!.title).toBe("Stop");

  emit({ type: "turn.completed", provider: "claude", sessionId: "s", turnId: "t", timestamp: 1, result: { stopReason: "end_turn", text: "Because." } });
  expect(button("Stop")).toBeNull();
  expect(button("Close side chat")!.title).toBe("Close (Esc)");
  escape();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(klein.stopSide).not.toHaveBeenCalled();
});

it("stops a side answer from its button", () => {
  act(() => button("Stop")!.click());
  expect(klein.stopSide).toHaveBeenCalledTimes(1);
});
