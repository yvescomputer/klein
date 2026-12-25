// Klein's Hyprland plugin end to end, as the Settings switch drives it: Klein
// builds klein-hypr, self-tests it in a throwaway nested Hyprland, loads it,
// and the agent's clicks and keys reach one of "the user's" windows through
// it. Here "the user's Hyprland" is an agent desktop inside the hidden test
// host; the real one is checked to have no plugin before and after.
//
// Opt-in: KLEIN_GUI_TESTS=1 on Linux under Hyprland (`pnpm test:gui`).

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentDesktop, DEFAULT_COMPUTER_SETTINGS, Hypr, hostInstance, reapOrphans } from "../../../../packages/computer/src/index.js";
import type { ComputerSettings, HyprClient, ToolResult, UserSession } from "../../../../packages/computer/src/index.js";
import type { Hypr as KleinHypr } from "@klein-kit/computer";
import { KleinComputer } from "../../src/main/computer.js";
import { buildHelper, guiEnabled, has, startTestHost, waitFor } from "../../../../packages/computer/test/gui/harness.js";
import type { TestHost } from "../../../../packages/computer/test/gui/harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "../..");
const inputLog = resolve(appDir, "../../packages/computer/test/gui/apps/input-log.py");
const text = (result: ToolResult) => (result.content[0] as { text: string }).text;

/** The real compositor's plugins: Klein must never put one there in a test. */
async function realPlugins(): Promise<string> {
  const signature = hostInstance();
  return signature ? await new Hypr(signature).request(["plugin", "list"]) : "";
}

describe.skipIf(!guiEnabled)("Klein's Hyprland plugin, switched on in Settings", () => {
  let host: TestHost;
  let user: AgentDesktop;
  let klein: KleinComputer;
  let settings: ComputerSettings;
  let target: HyprClient;
  let log: string;
  let realBefore: string;
  const entries = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  beforeAll(async () => {
    realBefore = await realPlugins();
    host = await startTestHost();
    const helper = await buildHelper(join(host.dir, "native"));
    user = await AgentDesktop.start({
      host: host.hypr,
      stateDir: join(host.dir, "user-state"),
      homesDir: join(host.dir, "user-homes"),
      idleTimeoutMs: 0,
      ...(helper ? { inputHelper: helper } : {}),
    });
    if (await has("foot")) {
      log = join(host.dir, "plugin-e2e.jsonl");
      target = await user.waitForWindow(await user.launch(["foot", "--app-id=kleinagent-target", "python3", inputLog, log]));
      await waitFor("the logger", async () => (await entries()).some((entry) => entry.ready) || undefined);
      // The user is in another window, with the pointer there.
      const other = await user.waitForWindow(await user.launch(["foot", "--app-id=kleinagent-other"]));
      await user.focus(other.address);
      const now = (await user.clients()).find((client) => client.address === other.address) ?? other;
      await (await user.pointer()).move(Math.round(now.at[0] + now.size[0] / 2), Math.round(now.at[1] + now.size[1] / 2));
    }
    const userHypr = new Hypr(user.hypr.instance);
    const session: UserSession = { hypr: userHypr, socket: user.socket, a11y: async () => undefined };
    settings = { ...DEFAULT_COMPUTER_SETTINGS, enabled: true, windowPlugin: true, apps: { "kleinagent-target": { user: "allow" } } };
    klein = new KleinComputer({
      userData: host.dir,
      nativeDir: join(host.dir, "native"),
      mcpScript: join(host.dir, "unused.mjs"),
      settings: () => settings,
      saveSettings: (next) => (settings = next),
      send: () => {},
      onPausedChange: () => {},
      runtimeDir: host.dir,
      pluginSource: resolve(appDir, "native/klein-hypr/klein-hypr.cpp"),
      pluginHost: () => userHypr as unknown as KleinHypr,
      service: { host: () => host.hypr as unknown as KleinHypr, homesDir: join(host.dir, "homes"), userSession: async () => session as never, apps: async () => [] },
    });
  });

  afterAll(async () => {
    await klein?.dispose();
    await user?.stop();
    await reapOrphans({ desktops: user ? [user.id] : [], includeLive: true });
    await host?.stop();
    expect(await realPlugins()).toBe(realBefore);
  });

  it("builds, self-tests in a throwaway nested Hyprland, and loads", async () => {
    await klein.syncPlugin();
    expect(klein.windowPlugin).toEqual({ state: "on" });
    expect(await new Hypr(user.hypr.instance).request(["plugin", "list"])).toMatch(/klein-hypr/);
    expect(await realPlugins()).toBe(realBefore);
  });

  it("gives the agent clicks and keys in the user's window, never their seat", async ({ skip }) => {
    if (!target) skip();
    const window = `u:${target.address}`;
    const call = (tool: string, args: Record<string, unknown>) => klein.service.call({ chatId: "plugin-chat" }, tool, { window, ...args });
    expect(text(await call("type_text", { text: "hi" }))).toMatch(/"via":"plugin"/);
    expect(text(await call("press_key", { keys: "Return" }))).toMatch(/"ok":true/);
    const typed = await waitFor("the keys", async () => {
      const all = (await entries()).flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : [])).join("");
      return all.includes("\r") ? all : undefined;
    });
    expect(typed).toBe("hi\r");
    expect(text(await call("click", { x: 20, y: 20 }))).toMatch(/"via":"plugin"/);
    await waitFor("the click", async () => (await entries()).find((entry) => entry.press === true));
  });

  it("unloads when the setting goes off", async () => {
    settings = { ...settings, windowPlugin: false };
    await klein.syncPlugin();
    expect(klein.windowPlugin).toEqual({ state: "off" });
    expect(await new Hypr(user.hypr.instance).request(["plugin", "list"])).not.toMatch(/klein-hypr/);
  });
});
