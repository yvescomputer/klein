// @vitest-environment jsdom
import { act, useState, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo, ProviderId } from "@klein-kit/core";
import type { PinnedModel } from "../src/shared/ipc.js";
import { CHOOSE_MODEL_EVENT } from "../src/renderer/composer-extras.js";
import { PinnedModelsContext, togglePinned } from "../src/renderer/pinned-models.js";
import { setThreadSource } from "../src/renderer/thread-mentions.js";
import { ModeMenu } from "../src/renderer/ui/mode-menu.js";
import { ModelMenu } from "../src/renderer/ui/model-menu.js";

const levels = ["low", "medium", "high"];
const claude: ModelInfo[] = [
  { id: "claude-opus-5-6", displayName: "Opus 5.6", isDefault: true, reasoningEfforts: levels },
  { id: "claude-haiku-5-5", displayName: "Haiku 5.5", reasoningEfforts: levels },
  { id: "claude-opus-5-5", displayName: "Opus 5.5", reasoningEfforts: levels },
];
const codex: ModelInfo[] = [{ id: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", reasoningEfforts: levels }];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.scrollTo = () => {};
  localStorage.setItem("klein:mention-models", JSON.stringify({ claude, codex }));
  Object.assign(window, {
    klein: {
      detectProviders: async () => (["claude", "codex"] as const).map((provider) => ({ provider, installed: true, authenticated: true })),
      probeModels: async (_connection: string, provider: ProviderId) => ({ models: provider === "claude" ? claude : codex }),
      fetchPlans: async () => [{
        provider: "codex", installed: true, fetchedAt: 0,
        plan: { state: "ok", spend: [], windows: [{ id: "w", label: "Weekly limit", usedPercent: 93 }] },
      }],
    },
  });
  setThreadSource({
    list: () => [], open: () => {},
    chats: () => [{ id: "1", projectId: "p", connectionId: "local", provider: "codex", title: "", model: "gpt-6.3-astra", effort: "high", createdAt: 0, updatedAt: 1, messageCount: 1 }],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setThreadSource(undefined);
  vi.unstubAllGlobals();
});

type Props = ComponentProps<typeof ModelMenu>;

/** The app's part: it keeps what is pinned. */
function Pins({ start, seen, children }: { start: PinnedModel[]; seen: { current: PinnedModel[] }; children: ReactNode }) {
  const [pinned, setPinned] = useState(start);
  seen.current = pinned;
  const toggle = (provider: ProviderId, model: string) => setPinned((now) => togglePinned(now, provider, model));
  return <PinnedModelsContext.Provider value={{ pinned, toggle }}>{children}</PinnedModelsContext.Provider>;
}

async function open(patch: Partial<Props> = {}, agents: Partial<NonNullable<Props["agents"]>> = {}, start: PinnedModel[] = []) {
  const seen = { current: start };
  const onPick = vi.fn();
  const props: Props = {
    provider: "claude", disabled: false, model: "claude-opus-5-6", models: claude, discoveryError: undefined, modelChangeSupported: true,
    effort: "medium", effortSupported: true, fastMode: undefined, onModelChange: vi.fn(), onEffortChange: vi.fn(),
    onFastModeChange: vi.fn(), onRetryModels: undefined,
    agents: {
      providers: [
        { provider: "claude", installed: true, authenticated: true }, { provider: "codex", installed: true, authenticated: true },
        { provider: "pi", installed: false },
      ] as never,
      handoff: true, connectionId: "local", projectId: "p", onPick, ...agents,
    },
    ...patch,
  };
  act(() => root.render(<Pins start={start} seen={seen}><ModelMenu {...props} /></Pins>));
  await act(async () => { window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT)); });
  return { ...props, onPick, pinned: () => seen.current, onEffortChange: props.onEffortChange as ReturnType<typeof vi.fn> };
}

const input = () => container.querySelector<HTMLInputElement>('[role="combobox"]')!;
const lists = () => [...container.querySelectorAll<HTMLElement>('[role="listbox"]')];
const words = (list = 0) => [...(lists()[list]?.querySelectorAll('[role="option"]') ?? [])].map((option) => option.textContent);
const active = () => document.getElementById(input().getAttribute("aria-activedescendant")!)!;
const press = (key: string) => act(() => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
const click = (selector: string) => act(() => container.querySelector<HTMLElement>(selector)!.click());
const isOpen = () => container.querySelector(".choices") !== null;

const tab = (name: string) => container.querySelector<HTMLElement>(`[role="tab"][aria-label^="${name}"]`);
const tabs = () => [...container.querySelectorAll('[role="tab"]')].map((entry) => entry.getAttribute("aria-label"));
const openTab = (name: string) => act(() => tab(name)!.click());

describe("Model menu", () => {
  it("opens with the pinned models, then one of each agent that has none, and closes on a second press", async () => {
    await open({}, {}, [{ provider: "codex", model: "gpt-6.3-astra" }, { provider: "claude", model: "gone" }]);
    expect(words()).toEqual(["Astra 6.393% used", "Opus 5.6"]);
    expect([...lists()[0]!.querySelectorAll(".choice-lead svg")]).toHaveLength(2);
    expect(active().textContent).toBe("Opus 5.6");
    expect(active().getAttribute("aria-description")).toBe("Claude Code");
    await act(async () => { window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT)); });
    expect(isOpen()).toBe(false);
  });

  it("lists one agent's models in the same place, and goes back on a second press", async () => {
    const { onModelChange } = await open();
    expect(tabs()).toEqual(["Claude Code", "Codex"]);
    openTab("Claude Code");
    expect(lists()).toHaveLength(1);
    expect(input().placeholder).toBe("Claude Code");
    expect(words()).toEqual(["Opus 5.6", "Haiku 5.5", "Opus 5.5"]);
    expect(active().textContent).toBe("Opus 5.6");
    openTab("Claude Code");
    expect(words()).toEqual(["Opus 5.6", "Astra 6.393% used"]);
    openTab("Claude Code");
    press("ArrowDown"); press("Enter");
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("claude-haiku-5-5");
    expect(isOpen()).toBe(false);
  });

  it("turns through the agents with the arrows, except where they move in the text", async () => {
    await open();
    press("ArrowRight");
    expect(tab("Claude Code")!.getAttribute("aria-selected")).toBe("true");
    press("ArrowRight");
    expect(words()).toEqual(["Astra 6.3"]);
    press("ArrowRight");
    expect(words()).toEqual(["Opus 5.6", "Astra 6.393% used"]);
    press("ArrowLeft");
    expect(words()).toEqual(["Astra 6.3"]);
    type("opus");
    expect(tab("Codex")!.getAttribute("aria-selected")).toBe("false");
    press("ArrowRight");
    expect(words()[0]).toBe("Opus 5.6");
    press("Escape");
    expect(words()).toEqual(["Astra 6.3"]);
  });

  describe("with several accounts", () => {
    const account = { provider: "claude", enabled: true };
    const standing = { switching: "automatic", accounts: [
      { ...account, id: "default", name: "Personal", label: "Personal", email: "sam@example.com", preferred: true, limitedUntil: Date.now() + 3_600_000 },
      { ...account, id: "work", name: "Work", label: "Work" }, { ...account, id: "old", name: "Old", enabled: false },
    ] };
    const withAccounts = async (agents: Partial<NonNullable<Props["agents"]>>, accounts = standing.accounts) => {
      Object.assign(window.klein, { accounts: { standing: async () => ({ ...standing, accounts }), subscribe: () => () => {} } });
      await open({}, agents);
    };

    it("says which one the chat runs on and picks another", async () => {
      const onAccount = vi.fn();
      await withAccounts({ account: "default", onAccount });
      expect(tabs()).toEqual(["Claude Code", "Codex", "Account: Personal"]);
      expect(tab("Account")!.dataset["tone"]).toBe("warning");
      press("ArrowLeft");
      expect(words()).toEqual([expect.stringMatching(/^PersonalUsed up until /), "Work", "Add account"]);
      expect(active().textContent).toMatch(/^Personal/);
      press("ArrowDown"); press("Enter");
      expect(onAccount).toHaveBeenCalledExactlyOnceWith("work");
      expect(isOpen()).toBe(false);
    });

    it("finds them by name, and starts with the one that has something left", async () => {
      await withAccounts({ onAccount: vi.fn() });
      expect(tab("Account")!.textContent).toBe("Work");
      type("perso");
      expect(words()[0]).toMatch(/^PersonalUsed up until /);
    });

    it("doesn't show the chat's account beside another agent's models", async () => {
      await withAccounts({ onAccount: vi.fn() });
      openTab("Claude Code");
      expect(tab("Account")!.dataset["away"]).toBeUndefined();
      openTab("Codex");
      expect(tab("Account")!.dataset["away"]).toBe("true");
    });

    it("shows another computer's own accounts, asks again each time it opens, and leaves signing in to it", async () => {
      const here = vi.fn(async () => ({ ...standing, accounts: standing.accounts }));
      const there = [{ ...account, id: "default", name: "Studio", preferred: true }, { ...account, id: "w2", name: "Studio work" }];
      const ask = vi.fn(async (_provider: string, connectionId?: string) => (connectionId === "amadeus" ? { ...standing, accounts: there } : here()));
      const onAccount = vi.fn();
      Object.assign(window.klein, { accounts: { standing: ask, subscribe: () => () => {} } });
      await open({}, { connectionId: "amadeus", machine: "Amadeus", onAccount });
      expect(tabs().at(-1)).toBe("Account: Studio");
      press("ArrowLeft");
      expect(words()).toEqual(["Studio", "Studio work"]);
      press("ArrowDown"); press("Enter");
      expect(onAccount).toHaveBeenCalledExactlyOnceWith("w2");
      expect(here).not.toHaveBeenCalled();
      const before = ask.mock.calls.length;
      await act(async () => container.querySelector<HTMLElement>(".model-trigger")!.click());
      expect(ask.mock.calls.length).toBeGreaterThan(before);
    });

    it("says nothing with only one, or where there is nothing to pick", async () => {
      await withAccounts({ onAccount: vi.fn() }, standing.accounts.slice(1));
      expect(tab("Account")).toBeNull();
      act(() => root.render(null));
      await withAccounts({});
      expect(tab("Account")).toBeNull();
    });
  });

  it("keeps a hidden model on the chat without offering it again, even when pinned", async () => {
    await open({ hiddenIds: [claude[0]!.id] }, {}, [{ provider: "claude", model: claude[0]!.id }]);
    expect(container.querySelector(".model-trigger")!.textContent).toContain("Opus");
    expect(words()).not.toContain("Opus 5.6");
    openTab("Claude Code");
    expect(words()).toEqual(["Haiku 5.5", "Opus 5.5"]);
  });

  it("omits a provider when every one of its models is hidden", async () => {
    await open({ hiddenIds: claude.map((model) => model.id) });
    expect(words()).toEqual(["Astra 6.3"]);
    expect(tabs()).toEqual([]);
  });

  it("switches agent, model and level with one press", async () => {
    const { onPick, onModelChange } = await open();
    press("ArrowDown"); press("Enter");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("codex", { model: "gpt-6.3-astra", effort: "high", models: codex });
    expect(onModelChange).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it("pins and unpins with the row's pin or Alt+P, without picking or closing", async () => {
    const { onModelChange, onPick, pinned } = await open();
    openTab("Claude Code");
    const haiku = () => [...lists()[0]!.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Haiku 5.5")!;
    act(() => haiku().querySelector<HTMLElement>(".choice-pin")!.click());
    expect(pinned()).toEqual([{ provider: "claude", model: "claude-haiku-5-5" }]);
    expect(haiku().getAttribute("aria-description")).toBe("Pinned");
    act(() => { input().dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", altKey: true, bubbles: true, cancelable: true })); });
    openTab("Claude Code");
    expect(words()).toEqual(["Haiku 5.5", "Opus 5.6", "Astra 6.393% used"]);
    act(() => haiku().querySelector<HTMLElement>(".choice-pin")!.click());
    expect(words()).toEqual(["Opus 5.6", "Astra 6.393% used"]);
    expect(pinned()).toEqual([{ provider: "claude", model: "claude-opus-5-6" }]);
    expect(isOpen()).toBe(true);
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("finds across agents, and takes a level after a name, also half typed", async () => {
    const { onPick, onModelChange, onEffortChange } = await open();
    openTab("Claude Code");
    type("astra");
    expect(words()[0]).toBe("Astra 6.393% used");
    expect(active().getAttribute("aria-description")).toBe("Codex");
    type("opus me");
    expect(words()[0]).toBe("Opus 5.6 Medium");
    expect(active().getAttribute("aria-selected")).toBe("true");
    type("opus hi");
    expect(words()[0]).toBe("Opus 5.6 High");
    expect(active().getAttribute("aria-selected")).toBe("false");
    type("haiku low");
    expect(words()).toEqual(["Haiku 5.5 Low"]);
    press("Enter");
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("claude-haiku-5-5");
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith("low");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("says why another agent can't take over a busy chat", async () => {
    const { onPick } = await open({}, { blockedReason: "Wait for this chat to finish or stop it before switching agents." });
    expect(container.querySelector(".choice-note")!.textContent).toBe("Other agents: once this chat is done");
    const row = [...lists()[0]!.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent!.startsWith("Astra"))!;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    act(() => row.click());
    type("astra");
    press("Enter");
    expect(onPick).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
  });

  it("takes an ID nothing matches, and clears what was typed on the first Escape", async () => {
    const { onModelChange } = await open();
    type("astra");
    press("Escape");
    expect(input().value).toBe("");
    expect(words()).toHaveLength(2);
    type("my-model-1");
    press("Enter");
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("my-model-1");
  });

  it("names the agent in full while no model is known", async () => {
    await open({ model: null, models: [], agents: undefined });
    expect(container.querySelector(".model-trigger")!.textContent).toBe("Claude Code");
    expect(container.querySelector(".model-trigger")!.getAttribute("aria-label")).toBe("Model: Claude Code");
  });

  it("offers only the chat's agent where the others can't be asked", async () => {
    await open({ agents: undefined });
    expect(words()).toEqual(["Opus 5.6", "Haiku 5.5", "Opus 5.5"]);
    expect(tabs()).toEqual([]);
  });

  it("leaves out agents that aren't signed in, except the chat's own", async () => {
    const statuses = (claudeIn: boolean, codexIn: boolean) => ({ providers: [
      { provider: "claude", installed: true, authenticated: claudeIn }, { provider: "codex", installed: true, authenticated: codexIn },
      { provider: "cursor", installed: true, authenticated: false },
    ] as never });
    await open({}, statuses(true, false), [{ provider: "codex", model: "gpt-6.3-astra" }]);
    expect(words()).toEqual(["Opus 5.6", "Haiku 5.5", "Opus 5.5"]);
    type("astra");
    expect(words()).toEqual(["Use “astra”"]);
    act(() => root.render(null));
    await open({}, statuses(false, true));
    expect(tabs()).toEqual(["Claude Code", "Codex"]);
  });

  it("offers an agent that can't tell whether it's signed in", async () => {
    await open({}, { providers: [{ provider: "claude", installed: true, authenticated: true }, { provider: "codex", installed: true }] as never });
    expect(tabs()).toEqual(["Claude Code", "Codex"]);
  });

  it("leaves the shortcut to the pane in front", async () => {
    container.className = "chat";
    container.dataset["active"] = "false";
    await open();
    expect(isOpen()).toBe(false);
  });
});

describe("Reasoning and permission menus", () => {
  it("lists the levels and jumps to one by its first letters", async () => {
    const { onEffortChange } = await open();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    click(".level-trigger");
    expect(words()).toEqual(["Default", "Low", "Medium", "High"]);
    expect(active().textContent).toBe("Medium");
    type("hi");
    press("Enter");
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith("high");
    expect(isOpen()).toBe(false);
  });

  it("keeps Fast mode under Codex's levels, and stays open when it's switched", async () => {
    const { onFastModeChange } = await open({ provider: "codex", model: "gpt-6.3-astra", models: codex });
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    click(".level-trigger");
    expect(words().at(-1)).toBe("Fast");
    type("f");
    press("Enter");
    expect(onFastModeChange).toHaveBeenCalledOnce();
    expect(isOpen()).toBe(true);
  });

  it("offers only the permissions the machine allows", () => {
    const onModeChange = vi.fn();
    const draw = (modes?: ComponentProps<typeof ModeMenu>["modes"]) =>
      act(() => root.render(<ModeMenu mode="accept-edits" disabled={false} provider="claude" modes={modes} onModeChange={onModeChange} />));
    draw(["accept-edits"]);
    click(".permission-trigger");
    expect(words()).toEqual(["AutoEdits, asks if risky"]);
    draw(undefined);
    press("ArrowDown");
    press("Enter");
    expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full-auto");
  });

  const permission = (props: Partial<ComponentProps<typeof ModeMenu>>) => {
    act(() => root.render(<ModeMenu mode="accept-edits" disabled={false} provider="claude" modes={undefined} onModeChange={vi.fn()} {...props} />));
    return container.querySelector<HTMLButtonElement>(".permission-trigger")!;
  };

  it("offers a stricter permission only where the agent is held to it", () => {
    const trigger = permission({ provider: "cursor" });
    act(() => trigger.click());
    expect(words()).toEqual(["AutoEdits, skips risky commands", "Full accessNever asks"]);
    expect(container.querySelector(".choice-note")?.textContent).toContain("Cursor can’t stop to ask");
    permission({ provider: "claude", remote: true });
    expect(words()[0]).toBe("Ask firstAsks before changes");
    expect(container.querySelector(".choice-note")?.textContent).toBe("Just looking needs Claude on this computer.");
    permission({ provider: "codex", remote: true });
    expect(words()[0]).toBe("Just lookingNo edits");
  });

  it("calls a policy its agent isn't held to Restricted, and never picks for the user", () => {
    const onModeChange = vi.fn();
    const trigger = permission({ provider: "cursor", mode: "read-only", onModeChange });
    expect(trigger.textContent).toBe("Restricted");
    act(() => trigger.click());
    expect(container.querySelector('[role="option"][aria-selected="true"]')).toBeNull();
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it("asks for a choice where the machine only allows more access", () => {
    const trigger = permission({ mode: "read-only", modes: ["accept-edits", "full-auto"], choose: true, compact: true });
    expect(trigger.textContent).toBe("Choose access");
    expect(trigger.getAttribute("aria-label")).toBe("Choose a permission: Just looking isn’t allowed on this computer");
    act(() => trigger.click());
    expect(words()).toEqual(["AutoEdits, asks if risky", "Full accessNever asks"]);
  });
});
