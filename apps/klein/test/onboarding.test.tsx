// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorOptions, Onboarding, type OnboardingProps } from "../src/renderer/onboarding.js";
import { modalOpen } from "../src/renderer/hooks.js";
import { DEFAULT_SETTINGS } from "../src/shared/ipc.js";

describe("desktop onboarding", () => {
  let root: Root;
  let container: HTMLDivElement;
  let props: OnboardingProps;

  function render(patch: Partial<OnboardingProps> = {}) {
    props = { ...props, ...patch };
    act(() => root.render(<Onboarding {...props} />));
  }

  function button(name: string): HTMLButtonElement {
    const result = [...container.querySelectorAll("button")].find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent.replace("↵", "").trim()) === name,
    );
    if (!result) throw new Error(`No button named "${name}"`);
    return result;
  }

  function press(key: string, target = document.activeElement!) {
    act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("requestAnimationFrame", () => 0);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    props = {
      settings: DEFAULT_SETTINGS,
      providers: null,
      projectNames: [],
      saveError: null,
      onRecheck: vi.fn(async () => {}),
      onFinish: vi.fn(),
      onAddProject: vi.fn(async () => undefined),
      onInstallCli: vi.fn(async () => "Installed"),
      onTheme: vi.fn(),
      onTelemetry: vi.fn(),
      onImport: vi.fn(),
      editors: ["cursor", "nvim"],
      defaultEditor: "nvim",
      onEditor: vi.fn(),
    };
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens on a screen that asks for nothing and leads only to the privacy choice", () => {
    render();
    expect(modalOpen()).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Klein");
    expect(container.querySelector(".onb-pigment")?.getAttribute("data-full")).toBe("true");
    expect([...container.querySelectorAll("button")].map((element) => element.textContent)).toEqual(["Begin", " Sound on"]);
    act(() => button("Sound on").click());
    expect(button("Sound off")).toBeDefined();
    press("Escape");
    act(() => vi.advanceTimersByTime(1000));
    expect(props.onFinish).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 3");
    expect(container.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(container.querySelector(".onb-pigment")?.getAttribute("data-full")).toBe("false");
  });

  it("shows Klein’s mark where the pigment can’t be drawn", () => {
    render();
    expect(container.querySelector(".onb-pigment canvas")).toBeNull();
    expect(container.querySelector(".onb-pigment .klein-mark")).not.toBeNull();
  });

  it("offers opt-out before Skip and respects the stored value when reopened", () => {
    render();
    act(() => button("Begin").click());
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(true);
    expect(container.textContent).toContain("token counts");
    expect(container.textContent).toContain("Prompts and replies stay out of analytics");
    act(() => checkbox.click());
    expect(props.onTelemetry).toHaveBeenCalledWith(false);
    render({ settings: { ...props.settings, telemetryEnabled: false } });
    expect(checkbox.checked).toBe(false);
    act(() => button("Skip setup").click());
    press("Escape");
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  it("keeps focus in setup and leaves keys alone in controls and sibling dialogs", () => {
    render();
    press("Enter");
    expect(modalOpen()).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 3");
    const radio = container.querySelector<HTMLInputElement>('[data-theme="dark"] + span input')!;
    act(() => radio.click());
    expect(props.onTheme).toHaveBeenCalledWith("dark");
    press("Enter", radio);
    press("Enter", document.body);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toBe("Welcome");
    press("Enter");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Agents, step 2 of 3");
    press("ArrowLeft");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 3");
    press("Escape");
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  it("prefers sign-in for installed agents, allows collapsing, and shows complete setup for missing ones", () => {
    render({
      providers: [
        { provider: "claude", installed: false },
        { provider: "codex", installed: true, authenticated: false },
      ],
    });
    press("Enter");
    press("Enter");
    expect(container.querySelector(".onb-row-name")?.textContent).toBe("Codex");
    expect(container.textContent).toContain("codex login");
    act(() => button("Hide Codex setup").click());
    expect(container.querySelector(".onb-command")).toBeNull();
    act(() => button("Set up Claude Code").click());
    expect(container.textContent).toContain("@anthropic-ai/claude-code");
    expect(container.textContent).toContain("/login");
    render({ providers: [{ provider: "claude", installed: true, authenticated: true }] });
    expect(container.querySelector(".onb-command")).toBeNull();
    expect(container.textContent).toContain("1 agent available");
    act(() => button("Continue").click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Workspace, step 3 of 3");
    expect(container.textContent).toContain("Show welcome");
    act(() => button("Back").click());
    expect(container.querySelector('[aria-current="step"]')?.textContent).toBe("Agents");
  });

  it("can recover from detection, folder and CLI errors without blocking setup", async () => {
    render({
      providers: [],
      onAddProject: vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue("My folder"),
      onInstallCli: vi.fn().mockRejectedValueOnce(new Error("Access denied")).mockResolvedValue("Installed"),
    });
    press("Enter");
    press("Enter");
    expect(container.textContent).toContain("Couldn’t check your agents");
    await act(async () => button("Check again").click());
    expect(props.onRecheck).toHaveBeenCalledOnce();
    act(() => button("Set up later").click());
    await act(async () => button("Choose folder…").click());
    expect(container.textContent).toContain("Couldn’t open that folder");
    await act(async () => button("Choose folder…").click());
    expect(container.textContent).toContain("My folder");
    await act(async () => button("Add to PATH").click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Access denied");
    await act(async () => button("Retry").click());
    expect(container.textContent).toContain("Installed");
    act(() => button("Import…").click());
    expect(props.onImport).toHaveBeenCalledOnce();
    act(() => button("Open Klein").click());
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledOnce();
  });
});

describe("editorOptions", () => {
  it("offers the default first, then every other editor found, each once", () => {
    expect(editorOptions(["cursor", "code", "nvim"], "nvim", "")).toEqual([
      { label: "Neovim", value: "" }, { label: "Cursor", value: "cursor" }, { label: "VS Code", value: "code" },
    ]);
    expect(editorOptions([], undefined, "")).toEqual([]);
  });

  it("always has the chosen command, one typed in Settings too", () => {
    expect(editorOptions(["cursor"], "cursor", "code --reuse-window")).toContainEqual({ label: "VS Code", value: "code --reuse-window" });
    expect(editorOptions(["cursor", "nvim"], "nvim", "nvim")).toEqual([{ label: "Neovim", value: "nvim" }, { label: "Cursor", value: "cursor" }]);
  });
});
