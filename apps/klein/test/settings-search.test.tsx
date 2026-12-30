// @vitest-environment jsdom
import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_COMPUTER_SETTINGS } from "@klein-kit/computer/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUTO_PERMISSION_SETTINGS, formatAccelerator, SHORTCUTS, SUPPORT_EMAIL, type Settings } from "../src/shared/ipc.js";
import { BUILTIN_THEMES } from "../src/shared/themes.js";
import {
  SettingsPage,
  entryMatchTier,
  searchSettingsSections,
  settingsSearchEntries,
  type SettingsSection,
} from "../src/renderer/settings.js";
import { PetSection } from "../src/renderer/pet-settings.js";
import { DEFAULT_PET_SETTINGS } from "../src/shared/pets.js";

const BASE_SETTINGS: Settings = {
  snoozeFor: "1h",
  theme: "system",
  colorTheme: "klein",
  pet: DEFAULT_PET_SETTINGS,
  notifications: true,
  notificationStyle: "island",
  notifyFinished: false,
  autoSummaries: false,
  composerVimMode: false,
  censorSwearWords: true,
  defaultMode: "accept-edits",
  defaultEffort: null,
  worktreeByDefault: false,
  checkpoints: true,
  textProvider: "codex",
  textModel: "gpt-5.1-codex-mini",
  generatedTitles: true,
  composerSuggestions: false,
  defaultModel: null,
  hiddenModels: {},
  pinnedModels: [],
  telemetryEnabled: true,
  onboarded: true,
  editorCommand: "",
  terminalCommand: "",
  mcpServers: [],
  backdrop: {
    enabled: true,
    image: "",
    rendering: "image",
    style: "color",
    density: "medium",
    blur: "content",
    strength: 0.25,
    dim: 0,
  },
  presets: [],
  computer: DEFAULT_COMPUTER_SETTINGS,
  autoPermission: DEFAULT_AUTO_PERMISSION_SETTINGS,
};

describe("searchSettingsSections", () => {
  const entries = settingsSearchEntries({
    settings: {
      ...BASE_SETTINGS,
      mcpServers: [{ name: "postgres-db", command: "npx", args: ["-y", "pg-mcp"], enabled: true }],
    },
    themes: [
      { id: "klein", name: "Klein", source: "builtin", light: {} as never, dark: {} as never },
      { id: "catppuccin", name: "Catppuccin", source: "builtin", light: {} as never, dark: {} as never },
    ],
    defaultEditor: "nvim",
    defaultTerminal: "ghostty",
  });

  it("indexes server names and environment keys without including credentials", () => {
    const result = settingsSearchEntries({ settings: {
      ...BASE_SETTINGS,
      mcpServers: [
        { name: "first", command: "npx", args: ["--key", "private-arg"], env: { ACCESS_KEY: "private-env" }, enabled: true },
        { name: "second", url: "https://host/?key=private-url", enabled: true },
      ],
    } });
    expect(JSON.stringify(result)).not.toContain("private-");
    expect(searchSettingsSections(result, "access_key").firstSection).toBe("tools");
  });

  it("prioritizes setting titles over prose hints in earlier sections", () => {
    // "background" appears in General's Notifications hint, but "Background" is a setting title in Appearance.
    const background = searchSettingsSections(entries, "background");
    expect(background.firstSection).toBe("appearance");
    expect(background.matchingSections).toContain("general");
    expect(background.matchingSections).toContain("appearance");

    // Typing "th" -> "the" -> "theme" stays on Appearance rather than matching "the" in General's hints.
    expect(searchSettingsSections(entries, "th").firstSection).toBe("appearance");
    expect(searchSettingsSections(entries, "the").firstSection).toBe("appearance");
    expect(searchSettingsSections(entries, "theme").firstSection).toBe("appearance");
  });

  it("finds settings by title, hint, or configured values across all sections", () => {
    expect(searchSettingsSections(entries, "vim").firstSection).toBe("chats");
    expect(searchSettingsSections(entries, "swear").firstSection).toBe("chats");
    expect(searchSettingsSections(entries, "default model").firstSection).toBe("models");
    expect(searchSettingsSections(entries, "worktree").firstSection).toBe("chats");
    expect(searchSettingsSections(entries, "summaries").firstSection).toBe("chats");
    expect(searchSettingsSections(entries, "catppuccin").firstSection).toBe("appearance");
    expect(searchSettingsSections(entries, "ghostty").firstSection).toBe("tools");
    expect(searchSettingsSections(entries, "postgres-db").firstSection).toBe("tools");
    expect(searchSettingsSections(entries, "usage").firstSection).toBe("usage");
    expect(searchSettingsSections(entries, "about").firstSection).toBe("help");
    // It runs on a server: nothing to find, or to set, without one.
    expect(searchSettingsSections(entries, "klein mcp").firstSection).toBeNull();
    const server = { id: "s1", label: "Server", kind: "remote" as const, status: "connected" as const, url: "wss://server.test" };
    expect(searchSettingsSections(settingsSearchEntries({ settings: BASE_SETTINGS, connections: [server] }), "klein mcp").firstSection).toBe("tools");
    expect(searchSettingsSections(entries, "check now").firstSection).toBe("help");
  });

  it("finds Help through support and shortcut terms", () => {
    for (const query of ["help", "feedback", "report issue", "report a bug", "GitHub issues", "keyboard shortcuts", "F1", "troubleshooting", "diagnostics", "what's new"]) {
      expect(searchSettingsSections(entries, query).firstSection).toBe("help");
    }
  });

  it.each(["Mobile", "phone", "iOS", "Remote Access", "pair code", "servers", "remote control", "see this screen", "unlock", "trust", "allow", "terminal", "shell", "rename"])(
    "finds %s under Machines",
    (query) => expect(searchSettingsSections(entries, query).matchingSections).toContain("machines"),
  );

  it("finds published sites under Tools, and nothing for what Klein now decides itself", () => {
    expect(searchSettingsSections(entries, "unpublish").firstSection).toBe("tools");
    for (const query of ["project sharing", "wake", "specialties", "battery"]) expect(searchSettingsSections(entries, query).firstSection).toBeNull();
  });

  it("scores exact, prefix, word-start, substring, and hint matches in descending order", () => {
    const sample = { section: "chats" as const, title: "Work in a git worktree", text: "Snapshots and undo." };
    expect(entryMatchTier({ section: "chats", title: "Worktree", text: "" }, "worktree")).toBe(4);
    expect(entryMatchTier(sample, "worktree")).toBe(3);
    expect(entryMatchTier(sample, "orktree")).toBe(2);
    expect(entryMatchTier(sample, "snapshots")).toBe(1);
    expect(entryMatchTier(sample, "nonexistent")).toBe(0);
  });
});

describe("SettingsPage search UI", () => {
  let container: HTMLDivElement;
  let root: Root;
  let highlights: Map<string, unknown>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    highlights = new Map();
    vi.stubGlobal("Highlight", class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    });
    vi.stubGlobal("CSS", {
      escape: (value: string) => value,
      highlights: {
        set: (name: string, value: unknown) => highlights.set(name, value),
        delete: (name: string) => highlights.delete(name),
      },
    });
    (window as unknown as { klein: unknown }).klein = {
      detectProviders: vi.fn().mockResolvedValue([]),
      probeModels: vi.fn().mockResolvedValue({ models: [] }),
      about: vi.fn().mockResolvedValue({ version: "0.1.0", update: { state: "current" } }),
      openIssueDraft: vi.fn().mockResolvedValue(undefined),
      openFeedbackDraft: vi.fn().mockResolvedValue(undefined),
      onUpdateStatus: vi.fn().mockReturnValue(() => {}),
      computerOverview: vi.fn().mockResolvedValue(null),
      onComputer: vi.fn().mockReturnValue(() => {}),
      fetchUsage: vi.fn().mockResolvedValue([]),
      remote: { overview: vi.fn().mockResolvedValue({
        access: { work: false, screen: false, agents: false }, remoteAccess: false, log: [], screen: { id: "self", name: "PC", available: true },
      }), onEvent: () => () => {} },
      machines: { call: vi.fn().mockResolvedValue({ machines: [], settings: { hostCompute: false, projects: {} }, jobs: [], workspaces: [], pending: [] }), subscribe: () => () => {} },
      sites: { list: vi.fn().mockResolvedValue([]) },
      onUsageUpdate: vi.fn().mockReturnValue(() => {}),
      listBackdrops: vi.fn().mockResolvedValue([]),
      mcpStanding: vi.fn().mockResolvedValue([]),
      readPetSheet: vi.fn().mockResolvedValue(null),
    };
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    HTMLElement.prototype.getClientRects = () => [new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollTo = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setup(initialSection: SettingsSection = "general") {
    let currentSection: SettingsSection = initialSection;
    const onClose = vi.fn();
    const onSection = vi.fn((next: SettingsSection) => {
      currentSection = next;
      render({ section: currentSection });
    });
    let props: ComponentProps<typeof SettingsPage> = {
      settings: BASE_SETTINGS,
      themes: [BUILTIN_THEMES[0]!],
      section: currentSection,
      saveError: null,
      efforts: ["low", "medium", "high"],
      defaultTerminal: "ghostty",
      defaultEditor: "nvim",
      onChange: vi.fn(),
      onSection,
      onClose,
      onBrowseBackgrounds: vi.fn(),
      onSavePreset: vi.fn(),
      onRenamePreset: vi.fn(),
      projects: [],
      archived: { chats: [], projects: [], onOpen: vi.fn(), onRestore: vi.fn(), onDelete: vi.fn() },
      machines: { initial: {}, request: 0 },
      servers: {
        mobile: { running: false },
        onOpenMobile: vi.fn(),
        connections: [{ id: "local", label: "Local", kind: "local", status: "connected" }],
        reconnecting: new Set(),
        chatsOn: () => 0,
        onAdd: vi.fn(),
        onUpdate: vi.fn(),
        onRemove: vi.fn(),
        onReconnect: vi.fn(),
      },
    };
    const render = (patch: Partial<typeof props> = {}) => {
      props = { ...props, ...patch };
      act(() => root.render(<SettingsPage {...props} />));
    };
    render();
    return { render, onSection, onClose, getSection: () => currentSection };
  }

  async function typeInSearch(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("imports only the new id on top of the pet settings as they are when the picker closes", async () => {
    let pick: (id: string | null) => void = () => undefined;
    vi.stubGlobal("klein", { importPet: () => new Promise((resolve) => (pick = resolve)) });
    const onChange = vi.fn();
    const render = (value: typeof DEFAULT_PET_SETTINGS) =>
      act(() => root.render(<PetSection pets={[]} value={value} onChange={onChange} onHatch={vi.fn()} />));
    render(DEFAULT_PET_SETTINGS);
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add from file"))!.click());
    // Changed elsewhere while the file picker is open.
    const changed = { ...DEFAULT_PET_SETTINGS, size: DEFAULT_PET_SETTINGS.size === "large" ? ("small" as const) : ("large" as const), chatList: !DEFAULT_PET_SETTINGS.chatList };
    render(changed);
    await act(async () => {
      pick("new-pet");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onChange).toHaveBeenCalledWith({ ...changed, id: "new-pet" });
  });

  it("uses one notification choice and keeps the saved style when notifications are off", () => {
    const { render } = setup();
    const onChange = vi.fn();
    render({ onChange });
    const group = container.querySelector('[role="radiogroup"]')!;
    const choices = [...group.querySelectorAll("button")];
    expect(choices.map((b) => b.textContent)).toEqual(["Off", "Island", "System"]);
    expect(group.closest(".settings-row")!.querySelector('[role="switch"]')).toBeNull();
    expect(choices[1]!.getAttribute("aria-checked")).toBe("true");
    act(() => choices[0]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ notifications: false });
    render({ settings: { ...BASE_SETTINGS, notifications: false } });
    expect(choices[0]!.getAttribute("aria-checked")).toBe("true");
    act(() => choices[2]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ notifications: true, notificationStyle: "system" });
  });

  it("opens just the matching nested disclosures while keeping focus in the search box", async () => {
    const { getSection, render } = setup();
    const pet = { id: "cat", name: "Cat", description: "", folder: "/pets/cat", source: "klein", version: 1 } as never;
    render({ pets: [pet], settings: { ...BASE_SETTINGS, pet: { ...DEFAULT_PET_SETTINGS, id: "cat" } } });
    const input = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    input.focus();
    await typeInSearch(input, "per agent");
    expect(getSection()).toBe("appearance");
    expect([...container.querySelectorAll("details[open] > summary > .disclosure-title")].map((el) => el.textContent))
      .toEqual(["Pet", "Per agent"]);
    expect(document.activeElement).toBe(input);
    await typeInSearch(input, "F1");
    expect(getSection()).toBe("help");
    expect(container.querySelector<HTMLDetailsElement>(".help-shortcuts")?.open).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it("finds the connection fields by label without indexing their values", async () => {
    const { getSection } = setup();
    const search = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    search.focus();
    await typeInSearch(search, "manual setup");
    expect(getSection()).toBe("machines");
    expect(container.querySelector<HTMLDetailsElement>(".settings-servers details")?.open).toBe(true);
    const address = container.querySelectorAll<HTMLInputElement>(".server-form input")[1]!;
    const token = container.querySelector<HTMLInputElement>(".server-form input[type=password]")!;
    await typeInSearch(address, "wss://sensitive.test:12199");
    await typeInSearch(token, "sensitive-token");
    await typeInSearch(search, "sensitive");
    expect(container.querySelector(".settings-search-count")?.textContent).toBe("No matches");
    expect(token.isConnected).toBe(true);
    expect(container.querySelector("[data-search-match]")).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("keeps the same Settings dialog for a deep link, and clears the search", async () => {
    const { render, getSection } = setup();
    const input = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    const dialog = container.querySelector('[role="dialog"]');
    await typeInSearch(input, "pair code");
    expect(getSection()).toBe("machines");
    expect(container.querySelector(".server-code-input")).not.toBeNull();
    render({ machines: { initial: {}, request: 1 } });
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('[role="dialog"]')).toBe(dialog);
    expect(input.value).toBe("");
    expect(container.querySelector('.section-link[aria-current="page"]')?.textContent).toBe("Machines");
  });

  it("notes under an MCP server what keeps it from connecting, until it is edited", async () => {
    vi.mocked(window.klein.mcpStanding).mockResolvedValue([
      { server: "acme-docs", provider: "claude", message: "needs you to sign in" },
      { server: "acme-docs", provider: "codex", account: "Work", message: "failed to start: connection refused" },
    ]);
    const { render } = setup();
    render({ section: "tools", settings: { ...BASE_SETTINGS, mcpServers: [
      { name: "acme-docs", url: "https://mcp.example.test", enabled: true },
      { name: "acme-tasks", url: "https://tasks.example.test", enabled: true },
    ] } });
    await act(async () => undefined);
    const notes = () => [...container.querySelectorAll(".mcp-server")].map((row) =>
      [...row.querySelectorAll(".mcp-standing")].map((note) => note.textContent));
    expect(notes()).toEqual([["Claude Code: needs you to sign in", "Codex (Work): failed to start: connection refused"], []]);
    await typeInSearch(container.querySelector<HTMLInputElement>('[aria-label="Server URL"]')!, "https://new.example.test");
    expect(notes()).toEqual([[], []]);
  });

  it("links analytics only by explicit request and hides the controls after opting out", async () => {
    const analyticsLink = vi.fn().mockResolvedValueOnce({ available: true, linked: false })
      .mockResolvedValueOnce({ available: true, linked: true })
      .mockResolvedValueOnce({ available: true, linked: false });
    Object.assign(window.klein, { analyticsLink });
    const { render } = setup();
    expect(analyticsLink).not.toHaveBeenCalled();
    const details = [...container.querySelectorAll("details")].find(el => el.textContent.includes("Link analytics across computers"))!;
    await act(async () => {
      details.open = true;
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(analyticsLink).toHaveBeenCalledWith("status", undefined);
    const input = details.querySelector<HTMLInputElement>('input[aria-label="Analytics code"]')!;
    await typeInSearch(input, " example ");
    const click = (label: string) => act(async () => {
      [...details.querySelectorAll("button")].find(button => button.textContent === label)!.click();
    });
    await click("Link");
    expect(analyticsLink).toHaveBeenLastCalledWith("join", "example");
    expect(details.contains(input)).toBe(false);
    await click("Unlink this computer");
    expect(analyticsLink).toHaveBeenLastCalledWith("unlink", undefined);
    render({ settings: { ...BASE_SETTINGS, telemetryEnabled: false } });
    expect(container.contains(details)).toBe(false);
  });

  it("exports only on request and announces completed, cancelled and failed history actions", async () => {
    const exportChatHistory = vi.fn().mockResolvedValue({ count: 3, name: "Klein-chats.json" });
    const restoreChatHistory = vi.fn().mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("Invalid export")).mockResolvedValue(2);
    Object.assign(window.klein, { exportChatHistory, restoreChatHistory });
    setup();
    await typeInSearch(container.querySelector<HTMLInputElement>(".settings-search-input")!, "chat history");
    const click = (text: string) => act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent === text)!.click();
    });
    expect(exportChatHistory).not.toHaveBeenCalled();
    await click("Export…");
    expect(exportChatHistory.mock.calls).toEqual([[]]);
    expect(container.textContent).toContain("Saved 3 chats to Klein-chats.json");
    await click("Restore…");
    expect(container.textContent).not.toContain("Saved 3 chats");
    await click("Restore…");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Invalid export");
    await click("Restore…");
    expect(container.textContent).toContain("Added 2 chats to Archived");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(restoreChatHistory.mock.calls).toEqual([[], [], []]);
  });

  it("offers the composer's permissions for new chats, with what the picked one does", async () => {
    const { render } = setup("chats");
    const onChange = vi.fn();
    await act(async () => render({ onChange }));
    const trigger = container.querySelector<HTMLButtonElement>('.settings-section [role="combobox"]')!;
    expect(trigger.textContent).toBe("Auto");
    act(() => trigger.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>('.select-menu [role="option"]')];
    expect(options.map((button) => button.textContent)).toEqual(["Just looking", "Ask first", "Auto", "Full access"]);
    act(() => options[3]!.click());
    expect(onChange).toHaveBeenCalledWith({ defaultMode: "full-auto" });
    expect(container.textContent).toContain("Edits files on its own. Asks before risky commands.");
    act(() => trigger.click());
    act(() => document.querySelector<HTMLButtonElement>('.select-menu [role="option"]')!.click());
    expect(onChange).toHaveBeenLastCalledWith({ defaultMode: "read-only" });
  });

  it("chooses one default across providers and offers only its reasoning levels", async () => {
    vi.mocked(window.klein.detectProviders).mockResolvedValue([
      { provider: "claude", installed: true }, { provider: "codex", installed: true },
    ]);
    vi.mocked(window.klein.probeModels).mockImplementation(async (_connection, provider) => ({
      models: provider === "codex"
        ? [{ id: "gpt-6", displayName: "GPT-6", reasoningEfforts: ["high", "xhigh"] }]
        : [{ id: "sonnet", displayName: "Sonnet", reasoningEfforts: ["low", "high"] }],
      modelChangeSupported: true, effortSupported: true,
    }));
    const { render } = setup("models");
    const settings: Settings = { ...BASE_SETTINGS, defaultModel: { provider: "codex", model: "gpt-6" }, defaultEffort: "xhigh" };
    const onChange = vi.fn();
    await act(async () => render({ settings, onChange }));
    const trigger = container.querySelector<HTMLButtonElement>(".default-model-picker button")!;
    expect(trigger.textContent).toBe("GPT-6");
    act(() => trigger.click());
    await typeInSearch(container.querySelector<HTMLInputElement>(".choice-search")!, "claude");
    const results = container.querySelectorAll<HTMLButtonElement>('.choices [role="option"]');
    expect(results).toHaveLength(1);
    expect(results[0]!.textContent).toContain("Sonnet");
    const search = container.querySelector<HTMLInputElement>(".choice-search")!;
    expect(document.activeElement).toBe(search);
    act(() => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    const defaultModel = { provider: "claude", model: "sonnet" } as const;
    expect(onChange).toHaveBeenLastCalledWith({ defaultModel, defaultEffort: null });
    render({ settings: { ...BASE_SETTINGS, defaultModel } });
    expect(trigger.textContent).toBe("Sonnet");
    act(() => container.querySelector<HTMLButtonElement>('.model-settings button[role="combobox"]')!.click());
    const levels = [...document.querySelectorAll<HTMLButtonElement>('.select-menu [role="option"]')];
    expect(levels.map((option) => option.textContent)).toEqual(["Auto", "Low", "High"]);
    act(() => levels[2]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ defaultEffort: "high" });
    act(() => trigger.click());
    act(() => container.querySelector<HTMLButtonElement>('.choices [role="option"]')!.click());
    expect(onChange).toHaveBeenLastCalledWith({ defaultModel: null, defaultEffort: null });
  });

  it("shows only model toggles under a provider and removes hidden models from the picker", async () => {
    vi.mocked(window.klein.detectProviders).mockResolvedValue([{ provider: "claude", installed: true }]);
    vi.mocked(window.klein.probeModels).mockResolvedValue({
      models: [{ id: "opus", displayName: "Opus" }, { id: "sonnet", displayName: "Sonnet" }],
      modelChangeSupported: true, effortSupported: false,
    });
    const { render } = setup("models");
    const settings: Settings = { ...BASE_SETTINGS, defaultModel: { provider: "claude", model: "opus" }, hiddenModels: { claude: ["sonnet"] } };
    const onChange = vi.fn();
    await act(async () => render({ settings, onChange }));
    const group = container.querySelector<HTMLDetailsElement>(".model-provider")!;
    expect(group.open).toBe(false);
    act(() => group.querySelector("summary")!.click());
    const switches = [...group.querySelectorAll<HTMLButtonElement>("button")];
    expect(switches.map((button) => button.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    act(() => switches[1]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ hiddenModels: {} });
    act(() => switches[0]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ hiddenModels: { claude: ["sonnet", "opus"] }, defaultModel: null });
    act(() => container.querySelector<HTMLButtonElement>(".default-model-picker button")!.click());
    const menu = container.querySelector(".choices")!;
    expect(menu.textContent).toContain("Opus");
    expect(menu.textContent).not.toContain("Sonnet");
  });

  it("lists unavailable providers without setup steps and retries failed model discovery", async () => {
    vi.mocked(window.klein.detectProviders).mockResolvedValue([
      { provider: "claude", installed: true }, { provider: "codex", installed: true, authenticated: false },
    ]);
    vi.mocked(window.klein.probeModels).mockRejectedValueOnce(new Error("offline"));
    const { render } = setup("models");
    await act(async () => render({}));
    const panel = container.querySelector(".model-settings")!;
    expect(panel.textContent).toContain("Signed out");
    expect(panel.textContent).toContain("Not installed");
    expect(panel.querySelector("code")).toBeNull();
    expect(window.klein.probeModels).toHaveBeenCalledTimes(1);
    await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="Retry Claude Code"]')!.click());
    expect(window.klein.probeModels).toHaveBeenCalledTimes(2);
    expect(panel.textContent).toContain("No models");
  });

  it("shows only what there is to do for computer use, and nothing about how desktops run", async () => {
    const overview = {
      support: { available: true, dependencies: [{ id: "grim", label: "grim", found: true, needed: "screenshots" }] },
      state: { paused: false, chats: [] }, profiles: ["chromium"], auditDir: "audit",
      apps: [{ id: "foot", name: "Foot", kind: "terminal" }, { id: "chromium", name: "Chromium" }],
    } as never;
    vi.mocked(window.klein.computerOverview).mockResolvedValue(overview);
    Object.assign(window.klein, { computerOmarchy: vi.fn().mockResolvedValue({ bind: { state: "installed", file: "b" }, plugin: { state: "installed", enabled: true, outdated: false } }) });
    const { render } = setup("computer");
    await act(async () => render({ settings: { ...BASE_SETTINGS, computer: { ...DEFAULT_COMPUTER_SETTINGS, enabled: true } } }));
    const section = container.querySelector(".computer-settings")!;
    expect([...section.querySelectorAll(".settings-row .settings-label > span, .disclosure-title")].map((el) => el.textContent))
      .toEqual(["Let agents use this computer", "Ask before risky actions", "Apps"]);
    // A terminal is asked about in every chat, so there is no Allow to save.
    const choices = (name: string) => [...section.querySelectorAll(`[aria-label="Access to ${name}"] button`)].map((el) => el.textContent);
    expect(choices("Foot")).toEqual(["Ask", "Never"]);
    expect(choices("Chromium")).toEqual(["Ask", "Allow", "Never"]);
  });

  it("offers browser setup and an enabled switch when native desktop control is unavailable", async () => {
    vi.mocked(window.klein.computerOverview).mockResolvedValue({
      support: { available: false, dependencies: [], reason: "Private agent desktops require Linux with Hyprland." },
      state: { paused: false, chats: [] }, apps: [], profiles: [], auditDir: "audit",
      browser: {
        serving: true, connections: [],
        setup: { browsers: [{ id: "chrome", name: "Google Chrome", command: "chrome", installed: false }], extensionDir: "extension", setUp: false },
      },
    });
    const onChange = vi.fn();
    const { render } = setup("computer");
    await act(async () => render({ onChange }));
    const section = container.querySelector(".computer-settings")!;
    expect(section.textContent).toContain("Let agents use your browser");
    expect(section.textContent).toContain("Native app control is unavailable");
    expect(section.textContent).toContain("Agents in your browser");
    expect([...section.querySelectorAll("button")].some((button) => button.textContent === "Set up" && !button.disabled)).toBe(true);
    const toggle = section.querySelector<HTMLButtonElement>('[role="switch"]')!;
    act(() => toggle.click());
    expect(onChange).toHaveBeenCalledWith({ computer: expect.objectContaining({ enabled: true }) });
  });

  it.each(["linux", "darwin", "win32"])("shows every %s menu shortcut and keeps help groups independently expandable", async (platform) => {
    document.body.dataset.platform = platform;
    try {
      const { render } = setup("general");
      const onShowWelcome = vi.fn();
      await act(async () => render({ section: "help", onShowWelcome }));
      const keys = Array.from(container.querySelectorAll("kbd"), (el) => el.textContent);
      for (const shortcut of Object.values(SHORTCUTS)) expect(keys).toContain(formatAccelerator(shortcut, platform));
      const click = (label: string) => act(() => {
        [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!.click();
      });
      const group = container.querySelector<HTMLDetailsElement>(".help-shortcuts")!;
      expect(group.open).toBe(false);
      act(() => group.querySelector("summary")!.click());
      expect(group.open).toBe(true);
      expect(container.querySelector<HTMLDetailsElement>(".help-diagnostics")!.open).toBe(false);
      click("Show welcome");
      expect(onShowWelcome).toHaveBeenCalledOnce();
    } finally {
      delete document.body.dataset.platform;
    }
  });

  it("opens the GitHub draft only on request and offers email if the browser fails", async () => {
    setup();
    await typeInSearch(container.querySelector<HTMLInputElement>(".settings-search-input")!, "report issue");
    const draft = vi.mocked(window.klein.openIssueDraft);
    expect(draft).not.toHaveBeenCalled();
    draft.mockRejectedValueOnce(new Error("sensitive browser error"));
    const button = [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Report issue")!;
    await act(async () => button.click());
    expect(draft.mock.calls).toEqual([[]]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(SUPPORT_EMAIL);
    expect(container.textContent).not.toContain("sensitive browser error");
    await act(async () => button.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(window.klein.openFeedbackDraft).not.toHaveBeenCalled();
  });

  it("keeps private feedback in the mail app and provides a safe fallback", async () => {
    setup();
    await typeInSearch(container.querySelector<HTMLInputElement>(".settings-search-input")!, "feedback");
    const draft = vi.mocked(window.klein.openFeedbackDraft);
    expect(draft).not.toHaveBeenCalled();
    draft.mockRejectedValueOnce(new Error("sensitive mail handler error"));
    const button = [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === SUPPORT_EMAIL)!;
    await act(async () => button.click());
    expect(draft.mock.calls).toEqual([[]]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(SUPPORT_EMAIL);
    expect(container.textContent).not.toContain("sensitive mail handler error");
    expect(window.klein.openIssueDraft).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("finds the snooze time and the archived chats, and sets how long a snooze lasts", async () => {
    const { render, getSection } = setup("general");
    const onChange = vi.fn();
    const input = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    await typeInSearch(input, "delete a chat");
    expect(getSection()).toBe("archived");
    expect(container.textContent).toContain("Nothing archived");
    await typeInSearch(input, "snooze");
    expect(getSection()).toBe("chats");
    render({ section: "chats", onChange });
    const row = [...container.querySelectorAll(".settings-row")].find((entry) => entry.textContent?.startsWith("Snooze for"))!;
    act(() => row.querySelector("button")!.click());
    const choices = [...document.querySelectorAll<HTMLElement>("[role=option], [role=menuitemradio]")];
    expect(choices.map((choice) => choice.textContent)).toEqual(["30 minutes", "1 hour", "3 hours", "8 hours", "1 day", "1 week"]);
    act(() => choices[4]!.click());
    expect(onChange).toHaveBeenCalledWith({ snoozeFor: "1d" });
  });

  it("keeps settings open for inside clicks and dismisses on the backdrop", () => {
    const { onClose } = setup("general");
    const modal = container.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
    act(() => modal.click());
    expect(onClose).not.toHaveBeenCalled();
    act(() => container.querySelector<HTMLElement>(".overlay")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("filters navigation while searching and restores the groups on clear", async () => {
    setup("general");
    const input = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    const labels = () => Array.from(container.querySelectorAll(".section-nav-label"), el => el.textContent);
    const groups = labels();
    expect(groups.length).toBeGreaterThan(1);
    await typeInSearch(input, "worktree");
    expect(labels()).toEqual(["Matching sections"]);
    expect(container.querySelectorAll(".section-nav button")).toHaveLength(1);
    expect(container.querySelector(".section-nav button")?.textContent).toBe("Chats");
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click());
    expect(labels()).toEqual(groups);
  });

  it("navigates to the first matching section in the background without interrupting typing and highlights matches", async () => {
    const { onSection, getSection } = setup("general");
    const searchInput = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    expect(searchInput).not.toBeNull();
    act(() => searchInput.focus());
    expect(document.activeElement).toBe(searchInput);

    // Type character by character for "worktree" (lives in "chats").
    for (const prefix of ["w", "wo", "wor", "work", "workt", "worktree"]) {
      await typeInSearch(searchInput, prefix);
      expect(document.activeElement).toBe(searchInput);
    }

    expect(getSection()).toBe("chats");
    expect(onSection).toHaveBeenCalledWith("chats");
    expect(searchInput.value).toBe("worktree");

    // The highlighted row in the UI: "Work in a git worktree".
    const matchedRows = container.querySelectorAll<HTMLElement>('.settings-row[data-search-match="true"]');
    expect(matchedRows.length).toBe(1);
    const currentRow = container.querySelector<HTMLElement>('.settings-row[data-search-current="true"]');
    expect(currentRow?.textContent).toContain("Work in a git worktree");

    // CSS Custom Highlights are populated.
    expect(highlights.has("klein-settings-find")).toBe(true);
    expect(highlights.has("klein-settings-find-current")).toBe(true);

    // Sidebar marks matching section.
    const activeNav = container.querySelector<HTMLElement>('.workspace-nav .section-link[data-search-match="true"]');
    expect(activeNav?.textContent).toContain("Chats");
  });

  it("steps through matches on Enter, crosses sections, and clears the search on Escape before closing", async () => {
    const { onClose, getSection } = setup("general");
    const searchInput = container.querySelector<HTMLInputElement>(".settings-search-input")!;
    act(() => searchInput.focus());

    await typeInSearch(searchInput, "summar");
    const countEl = container.querySelector(".settings-search-count");
    expect(countEl?.textContent).toBe("1 of 2");

    // Press Enter to step from the heading to the row under it.
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector(".settings-search-count")?.textContent).toBe("2 of 2");
    expect(container.querySelector('.settings-row[data-search-current="true"]')?.textContent).toContain(
      "Summarize long replies",
    );
    expect(document.activeElement).toBe(searchInput);

    // Background is a title in Appearance, and a hint in General, Computer use and About.
    await typeInSearch(searchInput, "background");
    expect(getSection()).toBe("appearance");
    expect(container.querySelector(".settings-search-count")?.textContent).toBe("1 of 1");

    await act(async () => {
      searchInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(getSection()).toBe("general");
    expect(container.querySelector('.settings-row[data-search-current="true"]')?.textContent).toContain(
      "Notifications",
    );
    expect(document.activeElement).toBe(searchInput);

    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(getSection()).toBe("appearance");
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(getSection()).toBe("computer");
    expect(container.querySelector('.settings-row[data-search-current="true"]')?.textContent).toContain(
      "Let agents use this computer",
    );
    expect(document.activeElement).toBe(searchInput);

    // First Escape clears the search query without closing Settings.
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(searchInput.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    expect(highlights.has("klein-settings-find")).toBe(false);
  });
});
