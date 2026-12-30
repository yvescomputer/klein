// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { retryConfirmation } from "../src/renderer/chat.js";
import { ConfirmDialog } from "../src/renderer/menu.js";
import { draftTab } from "../src/renderer/state.js";
import { Message } from "../src/renderer/items.js";

it("edits inline, cancels without sending, and submits only the revision", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const send = vi.fn(async (_text: string) => {});
  try {
    act(() => root.render(<Message role="user" text="Original" onReference={vi.fn()} onEdit={send} onRewind={vi.fn()} />));
    const open = () => {
      act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!.click());
      return host.querySelector("textarea")!;
    };
    const key = (input: HTMLTextAreaElement, name: string, shiftKey = false) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true }));
    const first = open();
    expect(host.querySelector("input[type=checkbox]")).toBeNull();
    expect(first.value).toBe("Original");
    expect(document.activeElement).toBe(first);
    expect(first.selectionStart).toBe(first.value.length);
    act(() => { key(first, "Escape"); });
    expect(host.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('button[aria-label="Edit message"]'));
    const second = open();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(second, "Revised");
      second.dispatchEvent(new Event("input", { bubbles: true }));
      key(second, "Enter", true);
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => { key(second, "Enter"); });
    expect(send).toHaveBeenCalledExactlyOnceWith("Revised");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("waits for modal confirmation before retrying the selected prompt", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const resend = vi.fn();
  const retryLast = vi.fn();
  const tab = draftTab("project", "local");
  tab.items = [
    { kind: "user", id: "first", text: "Original", at: 1 },
    { kind: "user", id: "second", text: "Later", at: 2 },
  ];
  const open = () => {
    const dialog = retryConfirmation(tab, "first", resend, retryLast)!;
    root.render(<ConfirmDialog {...dialog} onConfirm={dialog.run} onClose={close} />);
  };
  const close = () => root.render(<Message role="user" text="Original" onReference={vi.fn()} onRetry={open} />);
  const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    act(close);
    click('[aria-label="Retry message"]');
    expect(document.activeElement?.textContent).toBe("Cancel");
    click(".dialog-actions button");
    expect(resend).not.toHaveBeenCalled();
    click('[aria-label="Retry message"]');
    expect(resend).not.toHaveBeenCalled();
    click(".dialog-actions .primary");
    expect(resend).toHaveBeenCalledExactlyOnceWith(tab.id, "first", "Original");
    expect(retryLast).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
