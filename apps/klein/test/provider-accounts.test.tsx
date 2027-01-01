// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UsageSection } from "../src/renderer/usage.js";
import { AccountsSection } from "../src/renderer/provider-accounts.js";
import { applyEvent } from "../src/renderer/timeline.js";
import { Notice } from "../src/renderer/items.js";
import type { AccountSwitching, AgentEvent, ProviderAccountStatus, ProviderUsage } from "@klein-kit/core";
import type { AccountsUpdate } from "../src/shared/provider-accounts.js";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
const click = async (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

it("shows separate plan meters for each account", async () => {
  const plan = (usedPercent: number) => ({ state: "ok" as const, windows: [{ id: "five_hour", label: "5-hour limit", usedPercent }], spend: [] });
  const usage: ProviderUsage[] = [{ provider: "claude", installed: true, plan: plan(95), fetchedAt: Date.now(), accounts: [
    { account: { id: "default", provider: "claude", name: "Default account", enabled: true }, plan: plan(95) },
    { account: { id: "work", provider: "claude", name: "Work", enabled: true }, plan: plan(12) },
  ] }];
  vi.stubGlobal("klein", { fetchUsage: async () => usage, onUsageUpdate: () => () => {} });
  await act(async () => root.render(<UsageSection />));
  const card = container.querySelector('section[aria-label="Claude Code"]')!;
  expect(card.querySelectorAll('[role="meter"]').length).toBe(2);
  expect(card.querySelector('[aria-label="Claude Code: Work"] [aria-valuenow="12"]')).not.toBeNull();
});

function accounts(list: ProviderAccountStatus[]) {
  const listeners = new Set<(update: AccountsUpdate) => void>();
  let switching: AccountSwitching = "automatic";
  const api = {
    list: vi.fn(async (provider: string) => list.filter((account) => account.provider === provider)),
    standing: vi.fn(async (provider: string) => ({ accounts: list.filter((account) => account.provider === provider), switching })),
    setSwitching: vi.fn(async (next: AccountSwitching) => { switching = next; }),
    prefer: vi.fn(async () => {}),
    signIn: vi.fn(async (_provider: string, _id?: string): Promise<ProviderAccountStatus | undefined> => undefined),
    signingIn: async () => null,
    stop: vi.fn(async () => {}),
    change: vi.fn(async () => {}),
    subscribe: (listener: (update: AccountsUpdate) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  vi.stubGlobal("klein", { accounts: api });
  return { api, tell: (update: AccountsUpdate) => act(async () => { for (const listener of listeners) listener(update); }) };
}
const CLAUDE = [{ provider: "claude" as const, installed: true }];
const own: ProviderAccountStatus = { id: "default", provider: "claude", name: "sam@example.com", email: "sam@example.com", enabled: true, signedIn: true };
const work: ProviderAccountStatus = { id: "work", provider: "claude", name: "Work", label: "Work", email: "sam@studio.example", enabled: true, signedIn: true, loginCommand: "claude auth login" };
const rows = () => [...container.querySelectorAll(".account-row")].map((row) => row.textContent);
const named = (name: string) => [...container.querySelectorAll("button")].find((button) => (button.getAttribute("aria-label") ?? button.textContent) === name)!;

it("says which account is in use, which is used up, and hides one that was never finished", async () => {
  accounts([
    { ...own, limitedUntil: Date.now() + 86_400_000 * 20 }, work,
    { ...work, id: "off", name: "Old", label: "Old", enabled: false },
    { id: "left", provider: "claude", name: "Account 4", enabled: false, signedIn: false, loginCommand: "claude auth login" },
  ]);
  await act(async () => root.render(<AccountsSection agents={CLAUDE} />));
  expect(rows()).toEqual([expect.stringMatching(/^sam@example\.comUsed up until /), "Worksam@studio.exampleIn use", "Oldsam@studio.exampleOff"]);
  expect(container.textContent).toContain("Not set up here: ChatGPT, Google, Cursor.");
});

it("switches by itself or leaves it to the user, and lets them say which one is used", async () => {
  const { api, tell } = accounts([{ ...own, preferred: true, limitedUntil: Date.now() + 86_400_000 * 20 }, work, { ...work, id: "spare", name: "Spare", label: "Spare" }]);
  await act(async () => root.render(<AccountsSection agents={CLAUDE} />));
  const option = (name: string) => [...container.querySelectorAll('[role="radio"]')].find((entry) => entry.textContent === name)!;
  expect(option("Automatic").getAttribute("aria-checked")).toBe("true");
  expect(rows().map((row) => row?.replace(/ until .*/, ""))).toEqual(["sam@example.comUsed up", "Worksam@studio.exampleIn use", "Sparesam@studio.exampleNext"]);
  await click(option("Manual"));
  expect(api.setSwitching).toHaveBeenCalledExactlyOnceWith("manual");
  await tell({ signIn: null, changed: true });
  expect(container.textContent).toContain("the chat stops and asks you");
  expect(rows()[1]).toBe("Worksam@studio.exampleReady");
  await click(named("More for Spare"));
  await click([...document.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent === "Use this account")!);
  expect(api.prefer).toHaveBeenCalledExactlyOnceWith("claude", "spare");
});

it("has nothing to say about an account that is the only one", async () => {
  accounts([own]);
  await act(async () => root.render(<AccountsSection agents={CLAUDE} />));
  expect(rows()).toEqual(["sam@example.com"]);
});

it("adds an account in the browser, then asks what to call it", async () => {
  const list = [own];
  const { api, tell } = accounts(list);
  let finish!: (account: ProviderAccountStatus) => void;
  api.signIn.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => root.render(<AccountsSection agents={CLAUDE} add="claude" />));
  // Asked for from a chat, it starts at once, and only once.
  expect(api.signIn.mock.calls).toEqual([["claude", undefined]]);
  await tell({ signIn: { provider: "claude", status: "browser", url: "https://claude.ai/oauth" } });
  expect(container.querySelector(".account-progress")?.textContent).toContain("Sign in to the account in your browser.");
  expect(container.querySelector<HTMLAnchorElement>(".account-progress a")?.href).toBe("https://claude.ai/oauth");
  expect(named("Add account for Claude").disabled).toBe(true);
  const { label: _label, ...added } = { ...work, name: "sam@studio.example" };
  list.push(added);
  await tell({ signIn: null, changed: true });
  await act(async () => finish(added));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Label for sam@studio.example");
  await click(named("Work"));
  expect(api.change).toHaveBeenCalledWith("claude", "work", { label: "Work" });
  expect(api.signIn).toHaveBeenCalledOnce();
});

it("shows why a sign-in didn't work, and signs in again to one that is signed out", async () => {
  const { api } = accounts([own, { ...work, signedIn: false }]);
  api.signIn.mockRejectedValueOnce(new Error("Sign-in didn't finish."));
  await act(async () => root.render(<AccountsSection agents={CLAUDE} />));
  await click(named("Sign in to Work"));
  expect(api.signIn).toHaveBeenCalledWith("claude", "work");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Sign-in didn't finish.");
});

it("says in the chat which account it goes on with, and why", async () => {
  const event = {
    type: "notice", level: "info", message: "Using Work. Personal reached its usage limit.", provider: "claude", sessionId: "s", timestamp: 0,
    accountSwitch: { from: { id: "default", name: "Personal" }, to: { id: "work", name: "Work" }, reason: "limit", resetsAt: new Date(2026, 4, 4, 15, 0).getTime() },
  } as AgentEvent;
  const [item] = applyEvent([], event);
  if (item?.kind !== "notice") throw new Error("No notice");
  await act(async () => root.render(<Notice item={item} />));
  expect(container.textContent).toMatch(/^Using WorkPersonal is used up until /);
  await act(async () => root.render(<Notice item={{ ...item, accountSwitch: { ...item.accountSwitch!, reason: "chosen" } }} />));
  expect(container.textContent).toBe("Using Work");
});

it("lists the accounts of a connected computer, and changes which one its chats use", async () => {
  const { api } = accounts([own]);
  const there = [{ ...own, name: "Studio", preferred: true as const }, { ...work, name: "Studio work" }];
  const standing = vi.fn(async (provider: string, connectionId?: string) => ({
    accounts: connectionId === "amadeus" ? there.filter((account) => account.provider === provider) : [own], switching: "automatic" as const,
  }));
  const prefer = vi.fn(async (_provider: string, _id: string, _connectionId?: string): Promise<void> => undefined);
  Object.assign(api, { standing, prefer });
  const machine = { id: "amadeus", kind: "remote" as const, label: "Amadeus", status: "connected" as const };
  await act(async () => root.render(<AccountsSection agents={CLAUDE} connections={[machine, { ...machine, id: "sora", label: "Sora", status: "closed" }]} />));
  const group = container.querySelector('[aria-label="Claude on Amadeus"]')!;
  expect([...group.querySelectorAll(".account-row")].map((row) => row.textContent)).toEqual(["StudioIn use", "Studio workNextUse"]);
  expect(container.textContent).not.toContain("Sora");
  expect(standing).not.toHaveBeenCalledWith(expect.anything(), "sora");
  await click(named("Use Studio work on Amadeus"));
  expect(prefer).toHaveBeenCalledExactlyOnceWith("claude", "work", "amadeus");
  prefer.mockRejectedValueOnce(new Error("Account not found"));
  await click(named("Use Studio work on Amadeus"));
  expect(group.querySelector('[role="alert"]')!.textContent).toBe("Account not found");
});
