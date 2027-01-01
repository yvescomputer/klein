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

describe("Model menu", () => {
  it("shows only pinned models above the agents, whichever runs them, and closes on a second press", async () => {
    await open({}, {}, [{ provider: "codex", model: "gpt-6.3-astra" }, { provider: "claude", model: "claude-opus-5-6" }, { provider: "claude", model: "gone" }]);
    expect(words()).toEqual(["Astra 6.3", "Opus 5.6", "Claude Code", "Codex93% used"]);
    expect([...lists()[0]!.querySelectorAll(".choice-lead svg")]).toHaveLength(4);
    expect(active().textContent).toBe("Opus 5.6");
    await act(async () => { window.dispatchEvent(new Event(CHOOSE_MODEL_EVENT)); });
    expect(isOpen()).toBe(false);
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
      expect(words().at(-1)).toBe("AccountPersonal");
      press("ArrowUp"); press("ArrowRight");
      expect(words(1)).toEqual([expect.stringMatching(/^PersonalUsed up until /), "Work", "Add account"]);
      expect(active().textContent).toMatch(/^Personal/);
      press("ArrowDown"); press("Enter");
      expect(onAccount).toHaveBeenCalledExactlyOnceWith("work");
      expect(isOpen()).toBe(false);
    });

    it("finds them by name, and starts with the one that has something left", async () => {
      await withAccounts({ onAccount: vi.fn() });
      expect(words().at(-1)).toBe("AccountWork");
      type("perso");
      expect(words()[0]).toMatch(/^PersonalUsed up until /);
    });

    it("says nothing with only one, or where there is nothing to pick", async () => {
      await withAccounts({ onAccount: vi.fn() }, standing.accounts.slice(1));
      expect(words().join()).not.toContain("Account");
      act(() => root.render(null));
      await withAccounts({});
      expect(words().join()).not.toContain("Account");
    });
  });

  it("keeps a hidden model on the chat without offering it again, even when pinned", async () => {
    await open({ hiddenIds: [claude[0]!.id] }, {}, [{ provider: "claude", model: claude[0]!.id }]);
    expect(container.querySelector(".model-trigger")!.textContent).toContain("Opus");
    expect(words()).not.toContain("Opus 5.6");
    press("Enter");
    expect(words(1)).toEqual(["Haiku 5.5", "Opus 5.5"]);
  });

  it("omits a provider when every one of its models is hidden", async () => {
    await open({ hiddenIds: claude.map((model) => model.id) });
    expect(words()).toEqual(["Astra 6.3"]);
  });

  it("starts at the chat's agent when its model isn't pinned, with its models beside", async () => {
    const { onModelChange } = await open();
    expect(words()).toEqual(["Claude Code", "Codex93% used"]);
    expect(active().textContent).toBe("Claude Code");
    press("Enter");
    expect(words(1)).toEqual(["Opus 5.6", "Haiku 5.5", "Opus 5.5"]);
    expect(active().textContent).toBe("Opus 5.6");
    press("ArrowDown");
    press("Enter");
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("claude-haiku-5-5");
  });

  it("switches agent, model and level with one pick of a pinned model", async () => {
    const { onPick } = await open({}, {}, [{ provider: "codex", model: "gpt-6.3-astra" }]);
    act(() => lists()[0]!.querySelector<HTMLElement>('[role="option"]')!.click());
    expect(onPick).toHaveBeenCalledExactlyOnceWith("codex", { model: "gpt-6.3-astra", effort: "high", models: codex });
  });

  it("pins and unpins with the row's pin or Alt+P, without picking or closing", async () => {
    const { onModelChange, onPick, pinned } = await open();
    press("Enter");
    const haiku = () => [...lists()[1]!.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Haiku 5.5")!;
    act(() => haiku().querySelector<HTMLElement>(".choice-pin")!.click());
    expect(pinned()).toEqual([{ provider: "claude", model: "claude-haiku-5-5" }]);
    expect(words()).toEqual(["Haiku 5.5", "Claude Code", "Codex93% used"]);
    expect(haiku().getAttribute("aria-description")).toBe("Pinned");
    // What was open beside the list stays open.
    act(() => { input().dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", altKey: true, bubbles: true, cancelable: true })); });
    expect(words()).toEqual(["Haiku 5.5", "Opus 5.6", "Claude Code", "Codex93% used"]);
    act(() => haiku().querySelector<HTMLElement>(".choice-pin")!.click());
    expect(pinned()).toEqual([{ provider: "claude", model: "claude-opus-5-6" }]);
    expect(isOpen()).toBe(true);
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("opens an agent's models beside it", async () => {
    const { onPick, onModelChange } = await open();
    press("ArrowUp");
    expect(active().textContent).toBe("Codex93% used");
    expect(words(1)).toEqual(["Astra 6.3"]);
    press("ArrowRight");
    expect(active().textContent).toBe("Astra 6.3");
    press("ArrowLeft");
    expect(active().textContent).toBe("Codex93% used");
    press("Enter");
    expect(onPick).not.toHaveBeenCalled();
    press("Enter");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("codex", { model: "gpt-6.3-astra", effort: "high", models: codex });
    expect(onModelChange).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it("finds across agents, and takes a level after a name", async () => {
    const { onPick, onModelChange, onEffortChange } = await open();
    type("astra");
    expect(words()[0]).toBe("Astra 6.3Codex");
    type("haiku low");
    expect(words()).toEqual(["Haiku 5.5 LowClaude Code"]);
    press("Enter");
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("claude-haiku-5-5");
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith("low");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("says why another agent can't take over a busy chat", async () => {
    const { onPick } = await open({}, { blockedReason: "Wait for this chat to finish or stop it before switching agents." });
    expect(container.querySelector(".choice-note")!.textContent).toBe("Other agents: once this chat is done");
    const row = [...lists()[0]!.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent!.startsWith("Codex"))!;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    act(() => row.click());
    expect(words(1)).toEqual([]);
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
  });

  it("leaves out agents that aren't signed in, except the chat's own", async () => {
    const statuses = (claudeIn: boolean, codexIn: boolean) => ({ providers: [
      { provider: "claude", installed: true, authenticated: claudeIn }, { provider: "codex", installed: true, authenticated: codexIn },
      { provider: "cursor", installed: true, authenticated: false },
    ] as never });
    await open({}, statuses(true, false), [{ provider: "claude", model: "claude-opus-5-6" }, { provider: "codex", model: "gpt-6.3-astra" }]);
    expect(words()).toEqual(["Opus 5.6", "Claude Code"]);
    type("astra");
    expect(words()).toEqual(["Use “astra”"]);
    act(() => root.render(null));
    await open({}, statuses(false, true));
    expect(words()).toEqual(["Claude Code", "Codex93% used"]);
  });

  it("offers an agent that can't tell whether it's signed in", async () => {
    await open({}, { providers: [{ provider: "claude", installed: true, authenticated: true }, { provider: "codex", installed: true }] as never });
    expect(words()).toEqual(["Claude Code", "Codex93% used"]);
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
