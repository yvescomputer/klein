// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorOptions, Onboarding, type OnboardingProps } from "../src/renderer/onboarding.js";
import { modalOpen } from "../src/renderer/hooks.js";
import { DEFAULT_SETTINGS } from "../src/shared/ipc.js";
import type { AgentSetupState } from "../src/shared/agent-setup.js";

const CODEX_INSTALL = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";

describe("desktop onboarding", () => {
  let root: Root;
  let container: HTMLDivElement;
  let props: OnboardingProps;
  let report: (state: Partial<AgentSetupState>) => void;

  const status = () => container.querySelector("output")!.textContent;
  const row = (name: string) => [...container.querySelectorAll(".onb-agent")].find(
    (entry) => entry.querySelector(".onb-row-name")!.textContent === name)!;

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
    vi.stubGlobal("klein", { accounts: {
      list: async () => [], signingIn: async () => null, signIn: async () => undefined, stop: async () => {}, subscribe: () => () => {},
    } });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const listeners = new Set<(state: AgentSetupState) => void>();
    report = (state) => act(() => {
      for (const listener of listeners) listener({ provider: "codex", action: "signIn", command: "codex login", status: "running", output: "", ...state });
    });
    props = {
      agentSetup: {
        state: vi.fn(async () => null),
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
        signedIn: vi.fn(async () => undefined),
        forget: vi.fn(async () => {}),
      },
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
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 2");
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
    expect(container.textContent).toContain("system country or region");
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
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 2");
    const radio = container.querySelector<HTMLInputElement>('[data-theme="dark"] + span input')!;
    act(() => radio.click());
    expect(props.onTheme).toHaveBeenCalledWith("dark");
    press("Enter", radio);
    press("Enter", document.body);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toBe("Welcome");
    press("Enter");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Account, step 2 of 2");
    press("ArrowLeft");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Welcome, step 1 of 2");
    press("Escape");
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  it("takes someone already signed in from the privacy choice straight to a chat", () => {
    render({ providers: [
      { provider: "claude", installed: true },
      { provider: "codex", installed: true, authenticated: true },
    ] });
    press("Enter");
    expect(status()).toContain("Signed in to ChatGPT.");
    // The choice is on the same screen, before the button in reading and tab order.
    const checkbox = container.querySelector('input[type="checkbox"]')!;
    expect(checkbox.compareDocumentPosition(button("Chat with ChatGPT")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => button("Chat with ChatGPT").click());
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith("codex");
  });

  it("leads back to the chat it was opened over, from either step", () => {
    const out = { provider: "codex", installed: true, authenticated: false } as const;
    render({ resume: true, providers: [out] });
    press("Enter");
    act(() => button("Get started").click());
    expect(button("Back to chat")).toBeDefined();
    render({ providers: [{ ...out, authenticated: true }, { provider: "cursor", installed: true, authenticated: true }] });
    expect(container.textContent).toContain("Go back, or connect another account.");
    expect(container.querySelector('input[type="radio"]')).toBeNull();
    act(() => button("Back").click());
    act(() => button("Back to chat").click());
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it("offers no shortcut for a sign-in it can't confirm, and says so", async () => {
    render({ providers: [{ provider: "claude", installed: true }, { provider: "codex", installed: false }] });
    press("Enter");
    act(() => button("Get started").click());
    expect(row("Claude").textContent).toContain("sign-in not confirmed");
    expect(container.querySelector(".onb-title")!.textContent).not.toContain("ready");
    // It may well work, so a chat is still possible from here.
    expect(button("Chat with Claude")).toBeTruthy();
  });

  it("asks Claude Code about its sign-in and believes it", async () => {
    vi.mocked(props.agentSetup.signedIn).mockResolvedValue(false);
    await act(async () => render({ providers: [{ provider: "claude", installed: true }] }));
    press("Enter");
    act(() => button("Get started").click());
    expect(row("Claude").textContent).toContain("needs sign-in");
    expect(button("Set up later")).toBeTruthy();
    vi.mocked(props.agentSetup.signedIn).mockResolvedValue(true);
    await act(async () => render({ providers: [{ provider: "claude", installed: true }] }));
    expect(row("Claude").textContent).toContain("Signed in");
    expect(button("Chat with Claude")).toBeTruthy();
  });

  it("lists the accounts people know first and lets them choose which one starts", () => {
    render({ initialStep: "Account", providers: [
      { provider: "pi", installed: false },
      { provider: "cursor", installed: true, authenticated: true },
      { provider: "claude", installed: true, authenticated: true },
      { provider: "codex", installed: false },
    ] });
    expect([...container.querySelectorAll(".onb-row-name")].map((name) => name.textContent)).toEqual(["ChatGPT", "Claude", "Cursor", "Pi"]);
    expect(button("Chat with Claude")).toBeTruthy();
    act(() => container.querySelector<HTMLInputElement>('input[aria-label="Start with Cursor"]')!.click());
    act(() => button("Chat with Cursor").click());
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith("cursor");
  });

  it("starts with the default model's agent when that one is signed in", () => {
    render({ settings: { ...DEFAULT_SETTINGS, defaultModel: { provider: "cursor", model: "sample" } }, providers: [
      { provider: "codex", installed: true, authenticated: true },
      { provider: "cursor", installed: true, authenticated: true },
    ] });
    press("Enter");
    expect(button("Chat with Cursor")).toBeTruthy();
  });

  it("shows an install before running exactly that, then signs in and ends at the chat", async () => {
    render({ initialStep: "Account", providers: [{ provider: "codex", installed: false }] });
    expect(container.querySelector(".onb-command")).toBeNull();
    act(() => button("Set up ChatGPT").click());
    const shown = container.querySelector(".onb-step .onb-command-text")!.textContent;
    expect(shown).toBe(CODEX_INSTALL);
    expect(container.textContent).toContain("downloads Codex from chatgpt.com");
    expect(props.agentSetup.start).not.toHaveBeenCalled();
    await act(async () => button("Install Codex").click());
    expect(props.agentSetup.start).toHaveBeenCalledExactlyOnceWith({ provider: "codex", action: "install", command: shown });

    report({ action: "install", command: CODEX_INSTALL, output: "\u001b[32mDownloading\u001b[0m\n" });
    expect(container.querySelector(".onb-output pre")!.textContent).toBe("Downloading");
    expect(button("Hide ChatGPT setup").disabled).toBe(true);
    act(() => button("Stop").click());
    expect(props.agentSetup.stop).toHaveBeenCalledOnce();

    report({ action: "install", command: CODEX_INSTALL, status: "done" });
    render({ providers: [{ provider: "codex", installed: true, authenticated: false }] });
    // Installing was agreed to; signing in is asked for on its own.
    expect(props.agentSetup.start).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Klein never sees your password");
    await act(async () => button("Sign in").click());
    expect(props.agentSetup.start).toHaveBeenLastCalledWith({ provider: "codex", action: "signIn", command: "codex login" });
    report({ url: "https://auth.openai.com/authorize?state=sample" });
    expect(container.querySelector<HTMLAnchorElement>(".onb-run a")!.href).toBe("https://auth.openai.com/authorize?state=sample");
    act(() => button("Stop").focus());

    report({ status: "done" });
    render({ providers: [{ provider: "codex", installed: true, authenticated: true }] });
    expect(container.querySelector(".onb-command")).toBeNull();
    // The keyboard is on the way into the chat, not lost with the button that went away.
    expect(document.activeElement).toBe(button("Chat with ChatGPT"));
  });

  it("starts with the account just connected, not with one that was there before", () => {
    const claude = { provider: "claude", installed: true, authenticated: true } as const;
    render({ initialStep: "Account", providers: [claude, { provider: "cursor", installed: true, authenticated: false }] });
    expect(button("Chat with Claude")).toBeTruthy();
    report({ provider: "cursor", command: "agent login", status: "done" });
    render({ providers: [claude, { provider: "cursor", installed: true, authenticated: true }] });
    expect(button("Chat with Cursor")).toBeTruthy();
  });

  it("explains a failure, offers it again and keeps the terminal way open", async () => {
    vi.mocked(props.agentSetup.start).mockRejectedValueOnce(new Error("Another setup step is still running."));
    render({ initialStep: "Account", providers: [{ provider: "codex", installed: true, authenticated: false }] });
    // Only signing in is missing, so that is already open.
    await act(async () => button("Sign in").click());
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("still running");
    report({ status: "failed", error: "Sign-in didn't finish.", output: "Not today" });
    await act(async () => button("Try again").click());
    expect(props.agentSetup.start).toHaveBeenCalledTimes(2);
    expect(container.querySelector(".onb-manual")!.textContent).toContain("codex login");
    expect(button("Copy codex login")).toBeTruthy();
    act(() => button("Hide ChatGPT setup").click());
    expect(container.querySelector(".onb-command")).toBeNull();
  });

  it("sends sign-ins that ask questions to a terminal", () => {
    render({ initialStep: "Account", providers: [{ provider: "pi", installed: true, authenticated: false }] });
    expect([...container.querySelectorAll(".onb-command-text")].map((code) => code.textContent)).toEqual(["pi", "/login"]);
    expect(() => button("Sign in")).toThrow();
  });

  it("looks again when the person comes back to the window, except during a setup step", async () => {
    render({ initialStep: "Account", providers: [{ provider: "codex", installed: true, authenticated: false }] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(props.onRecheck).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 10_000);
    report({});
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(props.onRecheck).toHaveBeenCalledOnce();
    report({ status: "stopped" });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(props.onRecheck).toHaveBeenCalledTimes(2);
  });

  it("keeps folders, editor and the command line out of the way, and recovers from their errors", async () => {
    render({
      providers: [],
      onAddProject: vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue("My folder"),
      onInstallCli: vi.fn().mockRejectedValueOnce(new Error("Access denied")).mockResolvedValue("Installed"),
    });
    press("Enter");
    press("Enter");
    expect(container.textContent).toContain("Couldn’t check your accounts");
    await act(async () => button("Check again").click());
    expect(props.onRecheck).toHaveBeenCalledOnce();
    expect(container.querySelector(".onb-progress")!.textContent).toBe("WelcomeAccount");
    act(() => button("Extras").click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Extras, optional");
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
    expect(container.textContent).toContain("Show welcome");
    act(() => button("Set up later").click());
    act(() => vi.advanceTimersByTime(0));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(undefined);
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
