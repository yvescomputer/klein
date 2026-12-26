// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../src/shared/ipc.js";
import { CommandPalette } from "../src/renderer/palette.js";
import { ConfirmDialog, ContextMenu, InputDialog } from "../src/renderer/menu.js";
import { Select } from "../src/renderer/select.js";
import { useModal } from "../src/renderer/hooks.js";

let root: Root;
let mount: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  // jsdom has no layout. Model painted controls, with CSS visibility checked separately.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  mount = document.createElement("div");
  document.body.appendChild(mount);
  root = createRoot(mount);
});

afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function key(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return event;
}

function activeOption() {
  const combo = document.activeElement!;
  expect(combo.getAttribute("role")).toBe("combobox");
  const list = document.getElementById(combo.getAttribute("aria-controls")!)!;
  expect(list.getAttribute("role")).toBe("listbox");
  const option = document.getElementById(combo.getAttribute("aria-activedescendant")!)!;
  expect(list.contains(option)).toBe(true);
  expect(option.getAttribute("role")).toBe("option");
  return option;
}

describe("desktop keyboard and assistive controls", () => {
  it("keeps search input focus and identifies the option Enter runs", () => {
    const run = vi.fn();
    const close = vi.fn();
    const actions = ["First", "Second"].map((label) => ({ id: label, group: "Tools", label, run: () => run(label) }));
    act(() => root.render(<CommandPalette actions={actions} onClose={close} />));
    expect(activeOption().textContent).toBe("First");
    key("ArrowDown");
    expect(activeOption().textContent).toBe("Second");
    expect(activeOption().getAttribute("aria-selected")).toBe("true");
    key("Enter", { isComposing: true });
    expect(run).not.toHaveBeenCalled();
    key("Enter");
    expect(run).toHaveBeenCalledWith("Second");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("checks Nightly in place, follows the download and only restarts on request", async () => {
    let push!: (status: UpdateStatus) => void;
    const off = vi.fn();
    const installUpdate = vi.fn().mockResolvedValue(undefined);
    const checkForUpdates = vi.fn().mockResolvedValue({ state: "downloading", version: "1.2.0-next.8" });
    vi.stubGlobal("klein", {
      about: async () => ({ version: "1.2.0-next.7", update: { state: "idle" } }),
      onUpdateStatus: (listen: typeof push) => { push = listen; return off; },
      checkForUpdates, installUpdate,
    });
    const close = vi.fn();
    const actions = Array.from({ length: 8 }, (_, i) => ({ id: String(i), label: "Chat " + i, group: "Recent chats", run: vi.fn() }));
    await act(async () => root.render(<CommandPalette actions={actions} onClose={close} />));
    const button = () => mount.querySelector<HTMLButtonElement>(".palette-update button")!;
    expect(mount.textContent).toContain("Nightly 1.2.0-next.7");
    expect(button().textContent).toContain("Check for updates");
    expect(checkForUpdates).not.toHaveBeenCalled();
    await act(async () => button().click());
    expect(button().textContent).toContain("Downloading");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    act(() => button().click());
    expect(checkForUpdates).toHaveBeenCalledOnce();
    act(() => push({ state: "ready", version: "1.2.0-next.8" }));
    expect(button().textContent).toContain("Restart to update");
    expect(mount.textContent).toContain("1.2.0-next.8");
    expect(installUpdate).not.toHaveBeenCalled();
    await act(async () => button().click());
    expect(installUpdate).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    act(() => root.render(null));
    expect(off).toHaveBeenCalledOnce();
  });

  it("finds the stable check by keyboard and keeps retry and current feedback in the palette", async () => {
    const checkForUpdates = vi.fn().mockResolvedValueOnce({ state: "error", error: "Offline" }).mockResolvedValue({ state: "current" });
    vi.stubGlobal("klein", {
      about: async () => ({ version: "1.1.0", update: { state: "idle" } }),
      onUpdateStatus: () => vi.fn(), checkForUpdates,
    });
    const close = vi.fn();
    await act(async () => root.render(<CommandPalette actions={[]} onClose={close} />));
    const input = mount.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "update");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(activeOption().textContent).toContain("Check for updates");
    expect(activeOption().textContent).toContain("Stable 1.1.0");
    await act(async () => { key("Enter"); });
    expect(activeOption().textContent).toContain("Retry update");
    expect(activeOption().textContent).toContain("Offline");
    await act(async () => { key("Enter"); });
    expect(activeOption().textContent).toContain("Up to date");
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
  });

  it("sends a package-managed Linux install to the exact release without starting an installer", async () => {
    const url = "https://github.com/yvescomputer/klein/releases/tag/v1.2.1";
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const installUpdate = vi.fn();
    vi.stubGlobal("klein", {
      about: async () => ({ version: "1.2.0", update: { state: "available", version: "1.2.1", url } }),
      onUpdateStatus: () => vi.fn(), installUpdate,
    });
    await act(async () => root.render(<CommandPalette actions={[]} onClose={vi.fn()} />));
    const button = mount.querySelector<HTMLButtonElement>(".palette-update button")!;
    expect(button.textContent).toContain("View update");
    await act(async () => button.click());
    expect(open).toHaveBeenCalledWith(url);
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("clears the active descendant and announces an empty result", () => {
    act(() => root.render(<CommandPalette actions={[]} onClose={vi.fn()} />));
    expect(document.activeElement?.hasAttribute("aria-activedescendant")).toBe(false);
    expect(mount.querySelector('[role="status"]')?.textContent).toBe("Nothing matches.");
  });

  it("dismisses only the open list, leaving its surrounding dialog and value intact", () => {
    const close = vi.fn();
    const change = vi.fn();
    function Wrapper() {
      const ref = useModal(close);
      return <div role="dialog" tabIndex={-1} ref={ref}>
        <Select aria-label="Color" value="a" onChange={change}
          options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
      </div>;
    }
    act(() => root.render(<Wrapper />));
    mount.querySelector("button")!.focus();
    key("Enter");
    key("End");
    expect(activeOption().textContent).toBe("B");
    key("Escape");
    expect(change).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    key("Escape");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ignores queued focus scrolling until the trigger actually moves", () => {
    act(() => root.render(
      <Select aria-label="Model" value="a" onChange={vi.fn()} options={[{ value: "a", label: "A" }]} />,
    ));
    const trigger = mount.querySelector("button")!;
    const position = vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(8, 80, 120, 32));
    trigger.focus();
    key("Enter");
    act(() => { mount.dispatchEvent(new Event("scroll")); });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    position.mockReturnValue(new DOMRect(8, 60, 120, 32));
    act(() => { mount.dispatchEvent(new Event("scroll")); });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the active option valid when the model catalog changes", () => {
    const render = (options: string[]) => act(() => root.render(
      <Select aria-label="Model" value="a" onChange={vi.fn()}
        options={options.map((value) => ({ value, label: value }))} />,
    ));
    render(["a", "b"]);
    mount.querySelector("button")!.focus();
    key("Enter");
    key("End");
    expect(activeOption().textContent).toBe("b");
    render(["a"]);
    expect(activeOption().textContent).toBe("a");
    render([]);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(mount.querySelector("button")?.disabled).toBe(true);
  });

  it("navigates colors and commands, skips disabled entries and restores the opener", () => {
    const pick = vi.fn();
    const close = vi.fn();
    const opener = document.createElement("button");
    mount.before(opener);
    opener.focus();
    act(() => root.render(<ContextMenu x={-30} y={-40} keyboard onClose={close}
      swatches={[{ color: "blue", selected: true, onSelect: pick }]}
      items={[{ label: "Unavailable", disabled: true, onSelect: vi.fn() }, { label: "Edit", onSelect: vi.fn() }]} />));
    expect(document.activeElement?.textContent).toBe("Edit");
    key("ArrowUp");
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("blue");
    expect(mount.querySelector<HTMLElement>('[role="menu"]')!.style.left).toBe("8px");
    act(() => (document.activeElement as HTMLElement).click());
    expect(pick).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("wraps Tab past hidden controls and restores focus through stacked confirmations", () => {
    const close = vi.fn();
    function Wrapper() {
      const [confirm, setConfirm] = useState(false);
      const ref = useModal(close);
      return <div role="dialog" ref={ref} tabIndex={-1}>
        <button style={{ visibility: "hidden" }}>Hidden</button>
        <button autoFocus onClick={() => setConfirm(true)}>Delete</button>
        <button>Last</button>
        <div {...{ inert: "" }}><button>Inactive</button></div>
        {confirm && <ConfirmDialog title="Delete?" body="This removes the file." danger
          confirmLabel="Delete" onConfirm={vi.fn()} onClose={() => setConfirm(false)} />}
      </div>;
    }
    act(() => root.render(<Wrapper />));
    key("Tab", { shiftKey: true });
    expect(document.activeElement?.textContent).toBe("Last");
    key("Tab");
    expect(document.activeElement?.textContent).toBe("Delete");
    act(() => (document.activeElement as HTMLElement).click());
    expect(document.activeElement?.textContent).toBe("Cancel");
    key("Escape");
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(24);
    expect(document.activeElement?.textContent).toBe("Delete");
    key("Escape");
    expect(close).toHaveBeenCalledOnce();
  });

  it("leaves Escape to an active IME and dismisses a rename just once", () => {
    const close = vi.fn();
    act(() => root.render(<InputDialog title="Name" initial="Demo" confirmLabel="Save" onSubmit={vi.fn()} onClose={close} />));
    key("Escape", { isComposing: true });
    expect(close).not.toHaveBeenCalled();
    key("Escape");
    expect(close).toHaveBeenCalledOnce();
  });
});
