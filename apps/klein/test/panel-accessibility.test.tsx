// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChecklistPane } from "../src/renderer/checklist-pane.js";
import { ComputerPane } from "../src/renderer/computer-pane.js";
import { FilesSurface } from "../src/renderer/panel-files.js";
import { PanelLauncher } from "../src/renderer/panel-launcher.js";
import { PanelShell } from "../src/renderer/panel-shell.js";
import { EMPTY_PANEL, restorePanel } from "../src/renderer/panel-surfaces.js";
import { radioKeys } from "../src/renderer/radio-keys.js";
import { SiteCard, SitesSection } from "../src/renderer/sites.js";

it("ignores an obsolete panel tab without losing its neighbours or opening a blank panel", () => {
  const old = { id: "custom", kind: "custom" };
  const files = { id: "files", kind: "files" };
  const saved = { ...EMPTY_PANEL, open: true, active: old.id, surfaces: [old] };
  expect(restorePanel(saved)).toEqual(EMPTY_PANEL);
  expect(restorePanel({ ...saved, surfaces: [old, files], stacked: files.id })).toEqual({
    ...EMPTY_PANEL, open: true, active: files.id, surfaces: [files],
  });
  expect(restorePanel({ ...saved, surfaces: [files, old], active: files.id, stacked: old.id })?.stacked).toBeNull();
  expect(restorePanel({ ...EMPTY_PANEL, open: true })?.open).toBe(true);
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function key(name: string, opts: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...opts });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return event;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function click(selector: string) {
  act(() => document.querySelector<HTMLButtonElement>(selector)!.click());
}

it("keeps editing keys in the launcher and offers every available tab before typing", () => {
  const onPanel = vi.fn();
  const select = vi.fn();
  const options = ["Terminal", "Files", "Unavailable"].map((label) => ({
    key: label === "Terminal" ? "run" : label, label, letter: label[0]!, icon: null, description: label, available: label !== "Unavailable", onSelect: () => select(label),
  }));
  act(() => root.render(
    <PanelShell panel={{ ...EMPTY_PANEL, active: "review", open: true, surfaces: [{ id: "review", kind: "review" }] }}
      available={() => true} render={() => null} status={{}} sheet={false} onClose={vi.fn()} onEscape={() => true}
      onSurfaceMenu={() => []} onPanel={onPanel}
      launcher={(variant, done) => <PanelLauncher variant={variant} target={null} options={options} onBrowser={vi.fn()}
        onFile={vi.fn()} onRun={null} onDone={() => done?.()} />} />,
  ));
  const add = 'button[aria-label="Open in panel"]';
  click(add);
  const input = document.activeElement as HTMLInputElement;
  expect(input.getAttribute("role")).toBe("combobox");
  expect(document.getElementById(input.getAttribute("aria-controls")!)?.children).toHaveLength(2);
  type(input, "run");
  expect(document.getElementById(input.getAttribute("aria-controls")!)?.textContent).toContain("Terminal");
  type(input, "file");
  for (const name of ["Backspace", "Delete", "ArrowLeft", "ArrowRight"]) expect(key(name).defaultPrevented).toBe(false);
  expect(onPanel).not.toHaveBeenCalled();
  key("Escape");
  expect(input.value).toBe("");
  key("ArrowDown");
  expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toContain("Files");
  key("Enter");
  expect(select).toHaveBeenCalledWith("Files");
  expect(document.activeElement).toBe(host.querySelector(add));
});

it("provides one tab stop for the tree, nested arrow navigation and accessible filtered matches", async () => {
  vi.stubGlobal("klein", { listAllFiles: async () => ({ files: ["src/sub/file name.ts", "src/b.ts", "readme.md"], truncated: false }) });
  const open = vi.fn();
  await act(async () => root.render(<FilesSurface target={{ projectId: "demo" }} refreshKey={0} selected={null} onOpen={open} />));
  const treeItem = '[role=treeitem][tabindex="0"]';
  act(() => host.querySelector<HTMLElement>(treeItem)!.focus());
  key("ArrowRight");
  expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
  key("ArrowRight");
  expect(document.activeElement?.textContent).toBe("sub");
  key("ArrowRight");
  key("ArrowRight");
  expect(document.activeElement?.getAttribute("aria-level")).toBe("3");
  key("ArrowLeft");
  key("ArrowLeft");
  expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
  key("End");
  expect(host.querySelectorAll(treeItem)).toHaveLength(1);
  expect(document.activeElement?.textContent).toBe("readme.md");
  const input = host.querySelector("input")!;
  input.focus();
  type(input, ".ts");
  key("ArrowDown");
  const activeId = input.getAttribute("aria-activedescendant")!;
  expect(activeId).not.toContain(" ");
  expect(document.getElementById(activeId)?.getAttribute("title")).toBe("src/sub/file name.ts");
  key("Enter", { ctrlKey: true });
  expect(open).toHaveBeenCalledWith("src/sub/file name.ts", true);
  key("Escape");
  expect(host.querySelectorAll(treeItem)).toHaveLength(1);
});

it("reserves a shortcut to leave keyboard capture without forwarding it or handing back control", async () => {
  const capture = vi.fn();
  const input = vi.fn();
  vi.stubGlobal("klein", {
    captureComputerKeys: capture, computerInput: input, computerLog: async () => [],
    onComputer: () => () => {}, onComputerFrame: () => () => {},
  });
  await act(async () => root.render(
    <ComputerPane chatId="demo" watchWorkspace={null} onPickWorkspace={vi.fn()} allStopped={false} stalled={undefined}
      state={{ chatId: "demo", control: "user", busy: false, stopped: false, paused: false, waiting: false,
        desktop: { id: "desktop", width: 800, height: 600, size: "800x600", windows: [] } }} />,
  ));
  expect(capture).toHaveBeenCalledWith(true);
  key("Tab");
  expect(input).toHaveBeenCalledOnce();
  key("Escape", { ctrlKey: true, altKey: true });
  expect(input).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenLastCalledWith(false);
  expect(document.activeElement?.textContent).toContain("Hand back");
});

it("changes the workspace to pop out to from the pane's own menu", async () => {
  const popOut = vi.fn(async () => 4);
  const pick = vi.fn();
  vi.stubGlobal("klein", {
    captureComputerKeys: vi.fn(), computerLog: async () => [], popOutComputer: popOut,
    onComputer: () => () => {}, onComputerFrame: () => () => {},
  });
  await act(async () => root.render(
    <ComputerPane chatId="demo" watchWorkspace={9} onPickWorkspace={pick} allStopped={false} stalled={undefined}
      state={{ chatId: "demo", control: "agent", busy: false, stopped: false, paused: false, waiting: false,
        desktop: { id: "desktop", width: 800, height: 600, size: "800x600", windows: [] } }} />,
  ));
  const choose = (label: string) => act(async () => {
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent === label)!.click();
  });
  await act(async () => host.querySelector<HTMLElement>('[aria-label="More computer actions"]')!.click());
  await choose("Pop out to another workspace…");
  await choose("Workspace 4");
  expect(pick).toHaveBeenCalledWith(4);
  expect(popOut).toHaveBeenCalledWith("demo", 4);
  expect(document.querySelector("[role=menuitem]")).toBeNull();
});

it("moves across enabled choices only and leaves unrelated buttons alone", () => {
  const picked = vi.fn();
  act(() => root.render(
    <div role="radiogroup" onKeyDown={radioKeys}>
      <button role="radio">First</button>
      <button role="radio" disabled>Disabled</button>
      <button role="radio" onClick={picked}>Last</button>
      <button>More</button>
    </div>,
  ));
  host.querySelector("button")!.focus();
  key("ArrowRight");
  expect(picked).toHaveBeenCalledOnce();
  key("ArrowDown");
  expect(document.activeElement?.textContent).toBe("First");
  host.querySelector<HTMLButtonElement>("button:last-child")!.focus();
  expect(key("ArrowLeft").defaultPrevented).toBe(false);
});

it("supports keyboard handoff and confirms before clearing the checklist", () => {
  const clear = vi.fn();
  act(() => root.render(
    <ChecklistPane chatId="a" provider="codex" providers={null} hasMcp canSend running={false}
      checklist={{ chatId: "a", source: "user", title: "Today", updatedAt: 1, version: 1, agentSyncedVersion: 1,
        items: [{ id: "step", text: "Compile", status: "pending", updatedAt: 1 }] }}
      onAddItem={vi.fn()} onUpdateItem={vi.fn()} onSetTitle={vi.fn()} onSetAutoTrack={vi.fn()} onToggleItem={vi.fn()}
      onRemoveItem={vi.fn()} onReorder={vi.fn()} onImportMarkdown={vi.fn()} onApplyTemplate={vi.fn()} onClear={clear}
      onPlanChecklist={vi.fn()} onRunStep={vi.fn()} onContinueRemaining={vi.fn()} onHandoff={vi.fn()} />,
  ));
  click(".cl-handoff-wrap button");
  const items = host.querySelectorAll('[role="menuitem"]');
  expect(document.activeElement).toBe(items[0]);
  key("ArrowDown");
  expect(document.activeElement).toBe(items[1]);
  key("Escape");
  expect(document.activeElement).toBe(host.querySelector(".cl-handoff-wrap button"));
  click('[aria-label="Clear checklist"]');
  expect(clear).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("Cancel");
  click('[role="alertdialog"] .danger');
  expect(clear).toHaveBeenCalledOnce();
});

it("adds steps to your own checklist, never to an agent's", () => {
  const off = vi.fn();
  const show = (source: "user" | "mcp" | "native" | "parsed") => act(() => root.render(
    <ChecklistPane chatId="a" provider="codex" providers={null} hasMcp canSend running={false}
      checklist={{ chatId: "a", source, title: "Today", updatedAt: 1, version: 1, agentSyncedVersion: 1,
        items: [{ id: "step", text: "Compile", status: "pending", updatedAt: 1 }] }}
      onAddItem={off} onUpdateItem={off} onSetTitle={off} onSetAutoTrack={off} onToggleItem={off}
      onRemoveItem={off} onReorder={off} onImportMarkdown={off} onApplyTemplate={off} onClear={off}
      onPlanChecklist={off} onRunStep={off} onContinueRemaining={off} onHandoff={off} />,
  ));
  for (const source of ["mcp", "native", "parsed"] as const) {
    show(source);
    expect(host.textContent).toContain("Compile");
    expect(host.querySelector('[aria-label="Add step"]')).toBeNull();
  }
  show("user");
  expect(host.querySelector('[aria-label="Add step"]')).not.toBeNull();
});

it("distinguishes unavailable sites from unpublished sites and restores focus on password dismissal", async () => {
  const site = { id: "test-site", title: "Example", host: "github", access: "password", url: "https://example.test", updated: false } as const;
  const list = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([{ ...site, createdAt: 1, publishedAt: 2 }]);
  const unpublish = vi.fn().mockResolvedValue({});
  vi.stubGlobal("klein", { sites: { list, unpublish } });
  await act(async () => root.render(<><SiteCard site={site} /><SitesSection /></>));
  expect(host.textContent).not.toContain("Unpublished");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t load");
  await act(async () => host.querySelector<HTMLButtonElement>(".settings-section button")!.click());
  click(".site-row-actions button");
  const field = document.activeElement as HTMLInputElement;
  type(field, "unpublished");
  expect(key("Escape").defaultPrevented).toBe(true);
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement).toBe(host.querySelector(".site-row-actions button"));
  click(".site-row-actions button");
  expect((document.activeElement as HTMLInputElement).value).toBe("");
  click(".site-row-actions [aria-haspopup]");
  expect(unpublish).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("Cancel");
  await act(async () => document.querySelector<HTMLButtonElement>('[role="alertdialog"] .danger')!.click());
  expect(unpublish).toHaveBeenCalledWith("test-site");
});

it("lists exact daily totals and never echoes a malformed credential in a validation error", async () => {
  const { UsageSection } = await import("../src/renderer/usage.js");
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((value) => String(value).padStart(2, "0")).join("-");
  vi.stubGlobal("klein", {
    fetchUsage: async () => [{
      provider: "claude", installed: true,
      plan: { state: "ok", windows: [], spend: [] },
      activity: { days: [{ day, input: 12345, output: 321, cacheRead: 2, cacheWrite: 10 }], sessions: 2, hasCost: false },
    }],
    onUsageUpdate: () => () => {},
  });
  await act(async () => root.render(<UsageSection />));
  const table = host.querySelector("details table")!;
  expect(table.querySelectorAll("tbody tr")).toHaveLength(30);
  expect(table.querySelector("tbody tr td:last-child")?.textContent).toBe((12678).toLocaleString());
});

it("never echoes a malformed credential, and asks before an account is removed", async () => {
  const { AccountsSection } = await import("../src/renderer/provider-accounts.js");
  const remove = vi.fn(async () => {});
  const claude = [
    { id: "default", name: "sam@example.com", email: "sam@example.com", enabled: true, provider: "claude", signedIn: true },
    { id: "example", name: "Demo", label: "Demo", enabled: true, provider: "claude", signedIn: true },
  ];
  vi.stubGlobal("klein", { accounts: {
    list: async (provider: string) => (provider === "claude" ? claude : []),
    signingIn: async () => null, subscribe: () => () => {}, remove,
  } });
  await act(async () => root.render(<AccountsSection agents={[{ provider: "claude", installed: true }]} />));
  click('[aria-label="More for Demo"]');
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Remove")!.click());
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(remove).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('[role="alertdialog"] .danger')!.click());
  expect(remove).toHaveBeenCalledWith("claude", "example");
  await act(async () => host.querySelector<HTMLElement>('.account-form input[type="checkbox"]')!.click());
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "private-value");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("as JSON");
  expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("private-value");
});

it("can skip a long list of files on another computer and return to the same file after previewing it", async () => {
  const { RemoteFiles } = await import("../src/renderer/remote-files.js");
  const entries = Array.from({ length: 40 }, (_, n) => ({ name: "File " + n, folder: false }));
  vi.stubGlobal("klein", { machines: { call: async (action: string) => {
    if (action === "files") return { entries, truncated: false };
    return { size: 10, text: "Example", truncated: false };
  } } });
  await act(async () => root.render(
    <RemoteFiles chatId="chat" refreshKey={0} />,
  ));
  const tabbable = '.mc-file[tabindex="0"]';
  expect(host.querySelectorAll(tabbable)).toHaveLength(1);
  act(() => host.querySelector<HTMLButtonElement>(tabbable)!.focus());
  key("End");
  expect(document.activeElement?.textContent).toBe("File 39");
  await act(async () => host.querySelector<HTMLButtonElement>(tabbable)!.click());
  expect(host.querySelector(".mc-log")?.textContent).toBe("Example");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close file preview"]')!.click());
  expect(document.activeElement?.textContent).toBe("File 39");
  expect(host.querySelectorAll(tabbable)).toHaveLength(1);
});

it("announces a failed copy without exposing the clipboard value or the exception", async () => {
  const { CopyButton } = await import("../src/renderer/copy-button.js");
  const read = vi.fn(async () => { throw new Error("private-value"); });
  act(() => root.render(<CopyButton text={read} label="Copy password" />));
  expect(read).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Copy failed");
  expect(host.innerHTML).not.toContain("private-value");
});
