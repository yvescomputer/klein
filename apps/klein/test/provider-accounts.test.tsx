// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UsageSection } from "../src/renderer/usage.js";
import type { ProviderUsage } from "@klein-kit/core";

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

it("shows separate plan meters for each account and exposes the isolated-profile sign-in flow", async () => {
  const plan = (usedPercent: number) => ({ state: "ok" as const, windows: [{ id: "five_hour", label: "5-hour limit", usedPercent }], spend: [] });
  const usage: ProviderUsage[] = [{ provider: "claude", installed: true, plan: plan(95), fetchedAt: Date.now(), accounts: [
    { account: { id: "default", provider: "claude", name: "Default account", enabled: true }, plan: plan(95) },
    { account: { id: "work", provider: "claude", name: "Work", enabled: true }, plan: plan(12) },
  ] }];
  const disable = vi.fn(async () => {});
  vi.stubGlobal("klein", undefined);
  Object.defineProperty(window, "klein", { configurable: true, value: {
    listProviderAccounts: vi.fn(async () => [{ id: "work", provider: "claude", name: "Work", enabled: true, loginCommand: "CLAUDE_CONFIG_DIR='/profiles/work' claude auth login" }]),
    fetchUsage: vi.fn(async () => usage),
    onUsageUpdate: vi.fn(() => () => {}),
    updateProviderAccount: disable,
  } });
  await act(async () => root.render(<UsageSection />));
  const card = container.querySelector('section[aria-label="Claude Code"]')!;
  expect(card.querySelectorAll('[role="meter"]').length).toBe(2);
  expect(card.querySelector('[aria-valuenow="95"]')).not.toBeNull();
  expect(card.querySelector('[aria-label="Claude Code: Work"] [aria-valuenow="12"]')).not.toBeNull();
  expect(container.querySelector("code")?.textContent).toContain("CLAUDE_CONFIG_DIR='/profiles/work'");
  await click(container.querySelector('input[type="checkbox"]')!);
  expect(disable).toHaveBeenCalledWith("work", false);
  const add = [...container.querySelectorAll("button")].find((button) => button.textContent === "Add account")!;
  await click(add);
  expect(container.querySelector("form select")?.textContent).toContain("Claude");
  expect(container.textContent).toContain("Creates a separate CLI profile");
});
