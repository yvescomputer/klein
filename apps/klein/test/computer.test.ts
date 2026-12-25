import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { BridgeClient, bridgeSocketName, MacHelper, resultError, writeDesktopRecord, toolsFor } from "@klein-kit/computer";
import type { ToolResult } from "@klein-kit/computer";
import type { DesktopEntry } from "@klein-kit/computer";
import { DEFAULT_COMPUTER_SETTINGS } from "@klein-kit/computer/settings";
import type { ComputerSettings } from "@klein-kit/computer/settings";
import { Omarchy } from "../src/main/omarchy.js";
import { computerCommand, computerSettings, KleinComputer, looksOnly, unpackedPath, validComputerInput } from "../src/main/computer.js";
import type { ComputerHostOptions } from "../src/main/computer.js";
import type { ComputerEvent } from "../src/shared/ipc.js";
import type { ComputerSession } from "../src/main/omarchy.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * A KleinComputer that cannot reach this machine: no compositor (an agent
 * desktop never starts on the user's Hyprland), agent profiles, apps and
 * dependencies of its own; `extra` overrides any of it.
 */
async function host(settings: Partial<ComputerSettings> = {}, extra: (dir: string) => Partial<ComputerHostOptions> = () => ({}), nativePlatform = false) {
  const dir = await mkdtemp(join(tmpdir(), "klein-computer-host-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const events: ComputerEvent[] = [];
  const paused: boolean[] = [];
  const options = extra(dir);
  const computer = new KleinComputer({
    userData: dir,
    nativeDir: join(dir, "native"),
    mcpScript: join(dir, "computer-mcp.mjs"),
    settings: () => ({ ...DEFAULT_COMPUTER_SETTINGS, ...settings }),
    saveSettings: () => {},
    send: (event) => events.push(event),
    onPausedChange: (value) => paused.push(value),
    // The Linux backend unless a test asks for macOS's, whatever OS runs the tests.
    ...(!nativePlatform ? { platform: "linux" as const } : {}),
    ...options,
    service: {
      host: () => undefined,
      homesDir: join(dir, "homes"),
      support: async () => ({ available: true, dependencies: [] }),
      apps: async () => [],
      audit: null,
      ...options.service,
    },
  });
  cleanups.push(() => computer.dispose());
  return { computer, events, paused, dir };
}

const UUID = "2f1c3a9e-0000-4000-8000-000000000000";

describe("klein --computer-stop / --computer-show", () => {
  it.each<[string[], ReturnType<typeof computerCommand>]>([
    [["/usr/bin/klein", "--computer-stop"], { command: "stop" }],
    [["/usr/bin/klein", "--computer-stop", UUID], { command: "stop", chatId: UUID }],
    [["/usr/bin/klein", `--computer-stop=${UUID}`], { command: "stop", chatId: UUID }],
    [["klein", "--computer-show=abc-1"], { command: "show", chatId: "abc-1" }],
    // A second instance's argv as Electron 44 hands it over: switches first, Chromium's own mixed in, positionals last.
    [["/opt/electron/electron", "--ozone-platform=headless", "--computer-stop", "--allow-file-access-from-files", "/home/me/klein/apps/klein", UUID], { command: "stop", chatId: UUID }],
    [["/opt/Klein/klein", "--computer-show", "--allow-file-access-from-files", "/opt/Klein/resources/app.asar", UUID], { command: "show", chatId: UUID }],
    [["/opt/Klein/klein", `--computer-show=${UUID}`, "--allow-file-access-from-files"], { command: "show", chatId: UUID }],
    [["klein", "--computer-stop", "--allow-file-access-from-files"], { command: "stop" }],
    [["klein", "--computer-show"], undefined],
    // A separate id is only taken when it is a chat id; a stray positional (an app dir) is not one.
    [["electron", "--computer-show", "--allow-file-access-from-files", "klein"], undefined],
    [["klein", "--computer-stop=../../etc"], { command: "stop" }],
    [["klein", "."], undefined],
  ])("%j", (argv, expected) => {
    expect(computerCommand(argv)).toEqual(expected);
  });

  it("stops without raising Klein, and shows a chat only when asked to", async () => {
    const { computer, events, paused } = await host();
    let shown = 0;
    expect(computer.handleArgv(["klein", "--computer-stop"], () => shown++)).toBe(true);
    await expect.poll(() => computer.service.paused).toBe(true);
    expect(shown).toBe(0);
    expect(paused).toEqual([true]);
    expect(computer.handleArgv(["klein", "--computer-show=chat-7"], () => shown++)).toBe(true);
    expect(shown).toBe(1);
    expect(events).toContainEqual({ type: "show", chatId: "chat-7" });
    expect(computer.handleArgv(["klein"], () => shown++)).toBe(false);
    computer.resume();
    expect(paused).toEqual([true, false]);
  });
});

describe("attaching klein-computer to a chat", () => {
  it.runIf(process.platform === "win32")("attaches browser tools on Windows without a native desktop backend", async () => {
    const { computer } = await host({ enabled: true }, (dir) => ({
      browserHostScript: join(dir, "browser-host.mjs"),
      browserExtension: join(dir, "extension"),
      runtimeDir: dir,
      service: { support: async () => ({ available: false, reason: "Native desktop unavailable", dependencies: [] }) },
    }), true);
    const attached = (await computer.attach("windows-browser"))!;
    expect(attached.config.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const response = await fetch(attached.config.url!, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const body = await response.json() as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((tool) => tool.name)).toEqual(toolsFor("browser").map((tool) => tool.name));
    const status = await computer.service.call({ chatId: "windows-browser" }, "computer_status", {});
    expect(JSON.parse((status.content[0] as { text: string }).text)).toMatchObject({ enabled: true, mode: "browser", browser_connected: false });
    await computer.startBrowser();
    expect((await computer.overview()).browser).toMatchObject({ serving: true, connections: [] });
  });
  it.skipIf(process.platform !== "linux")("attaches while the feature is off, and the agent's first call asks to turn it on", async () => {
    let settings: ComputerSettings = { ...DEFAULT_COMPUTER_SETTINGS, enabled: false };
    const { computer, events } = await host({}, (dir) => ({
      runtimeDir: dir,
      transport: "bridge",
      settings: () => settings,
      saveSettings: (next) => (settings = next),
    }));
    const server = (await computer.attach("chat-1", "ask"))!;
    expect(server.config.name).toBe("klein-computer");
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_COMPUTER_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    const call = client.call("list_apps", {});
    await expect.poll(() => events.find((event) => event.type === "prompt")).toBeDefined();
    const prompt = events.find((event): event is Extract<ComputerEvent, { type: "prompt" }> => event.type === "prompt")!.prompt;
    expect(prompt.kind).toBe("enable");
    expect(computer.respond(prompt.id, "allow")).toBe(true);
    expect(resultError(await call)).toBeUndefined();
    expect(settings.enabled).toBe(true);
    expect(events).toContainEqual({ type: "settings", computer: settings });
  });

  it("attaches nothing off Linux and macOS", async () => {
    const { computer } = await host({ enabled: true }, () => ({ platform: null }));
    expect(await computer.attach("chat-1")).toBeUndefined();
  });

  const CHROMIUM: DesktopEntry = {
    id: "chromium",
    name: "Chromium",
    keywords: [],
    categories: ["WebBrowser"],
    exec: ["chromium", "%U"],
    path: "/usr/share/applications/chromium.desktop",
  };
  const attached = (apps: DesktopEntry[] = []) =>
    host({ enabled: true }, (dir) => ({ runtimeDir: dir, transport: "bridge", service: { apps: async () => apps } }));

  it.skipIf(process.platform !== "linux")("defaults to in-process HTTP on Linux without spawning an Electron stdio bridge", async () => {
    const { computer } = await host({ enabled: true }, (dir) => ({ runtimeDir: dir }));
    const server = (await computer.attach("chat-1", "ask"))!;
    expect(server.config.name).toBe("klein-computer");
    expect(server.config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//);
    expect(server.config.command).toBeUndefined();
    const callStatus = (id: number) =>
      fetch(server.config.url!, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "computer_status", arguments: {} } }),
      });
    // Peer check fails closed before agentStarted(token, pid) and for non-ancestor PIDs.
    expect((await callStatus(0)).status).toBe(403);
    computer.agentStarted(server.token, 999_999_999);
    expect((await callStatus(1)).status).toBe(403);
    // Once bound to the spawned agent PID, the call succeeds over loopback HTTP.
    computer.agentStarted(server.token, process.pid);
    const res = await callStatus(2);
    expect(res.status).toBe(200);
    computer.bindSession("session-http", "chat-1", server.token);
    await computer.detach("session-http");
    const afterDetach = await callStatus(3);
    const afterBody = (await afterDetach.json()) as { result: ToolResult };
    expect(resultError(afterBody.result)).toBe("UNAUTHORIZED");
  });

  it.skipIf(process.platform !== "linux")("attaches the shipped server, whose token works until its session ends", async () => {
    const { computer, dir } = await attached();
    const server = (await computer.attach("chat-1", "ask"))!;
    expect(server.config).toEqual({
      name: "klein-computer",
      command: process.execPath,
      args: [join(dir, "computer-mcp.mjs")],
      env: { ELECTRON_RUN_AS_NODE: "1", KLEIN_COMPUTER_SOCKET: join(dir, "klein", await bridgeSocketName()), KLEIN_COMPUTER_TOKEN: server.token },
      autoApprove: true,
      toolTimeoutSec: 1800,
      startupTimeoutSec: 30,
    });
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_COMPUTER_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    expect(resultError(await client.call("computer_status", {}))).toBeUndefined();
    computer.bindSession("session-1", "chat-1", server.token);
    await computer.detach("session-1");
    expect(resultError(await client.call("computer_status", {}))).toBe("UNAUTHORIZED");
  });

  it.skipIf(process.platform !== "linux")("takes the socket away at quit even when Omarchy's cleanup fails", async () => {
    // Fails once: the test's own cleanup disposes again.
    let fail = true;
    const omarchy = { close: async () => (fail ? ((fail = false), Promise.reject(new Error("EISDIR"))) : undefined) } as unknown as Omarchy;
    const { computer, dir } = await host({ enabled: true }, (dir) => ({
      runtimeDir: dir,
      transport: "bridge",
      omarchy,
    }));
    const server = (await computer.attach("chat-1", "ask"))!;
    const socket = server.config.env!.KLEIN_COMPUTER_SOCKET!;
    expect(socket.startsWith(dir)).toBe(true);
    await expect(stat(socket)).resolves.toBeTruthy();
    await expect(computer.dispose()).rejects.toThrow("EISDIR");
    await expect(stat(socket)).rejects.toThrow();
  });

  it.skipIf(process.platform !== "linux")("keeps a read-only session to looking", async () => {
    const { computer } = await attached();
    const server = (await computer.attach("chat-1", "read-only"))!;
    computer.bindSession("session-1", "chat-1", server.token);
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_COMPUTER_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    expect(resultError(await client.call("launch_app", { app_id: "chromium" }))).toBe("READ_ONLY");
    expect(resultError(await client.call("list_apps", {}))).toBeUndefined();
    computer.setMode("session-1", "ask");
    expect(resultError(await client.call("launch_app", { app_id: "chromium" }))).toBe("NO_SUCH_APP");
    computer.setMode("session-1", "read-only");
    expect(resultError(await client.call("launch_app", { app_id: "chromium" }))).toBe("READ_ONLY");
  });

  it.skipIf(process.platform !== "linux")("keeps a session in the agent's own plan mode to looking", async () => {
    const { computer } = await attached();
    const server = (await computer.attach("chat-1", "ask"))!;
    computer.bindSession("session-1", "chat-1", server.token);
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_COMPUTER_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    // Claude Code reports "plan" when the agent calls EnterPlanMode, and its own name for the next mode after ExitPlanMode.
    computer.setMode("session-1", "plan");
    expect(resultError(await client.call("launch_app", { app_id: "chromium" }))).toBe("READ_ONLY");
    expect(resultError(await client.call("clipboard", { action: "write", text: "x" }))).toBe("READ_ONLY");
    computer.setMode("session-1", "acceptEdits");
    expect(resultError(await client.call("launch_app", { app_id: "chromium" }))).toBe("NO_SUCH_APP");
  });

  it.skipIf(process.platform !== "linux")("ends a call that was about to act when its session goes read-only", async () => {
    const { computer, events } = await attached([CHROMIUM]);
    const server = (await computer.attach("chat-1", "ask"))!;
    computer.bindSession("session-1", "chat-1", server.token);
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_COMPUTER_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    const launch = client.call("launch_app", { app_id: "chromium" });
    await expect.poll(() => computer.pendingPrompts()).toHaveLength(1);
    computer.setMode("session-1", "plan");
    expect(resultError(await launch)).toBe("READ_ONLY");
    // Its card went away with it.
    expect(computer.pendingPrompts()).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "prompt-closed", answer: "closed" }));
  });

  it("knows which modes only look", () => {
    for (const mode of ["read-only", "plan"]) expect(looksOnly(mode), mode).toBe(true);
    for (const mode of ["ask", "accept-edits", "full-auto", "default", "acceptEdits", "bypassPermissions", undefined]) expect(looksOnly(mode), String(mode)).toBe(false);
  });
});

describe("approval cards", () => {
  it("are not posted for a call that has already ended, and are handed to a reloaded renderer", async () => {
    const { computer, events } = await host({ enabled: true });
    const confirm = (signal?: AbortSignal) =>
      computer.service.call({ chatId: "chat-1" }, "confirm_action", { allowed_by: "", summary: "Delete the draft", category: "delete" }, signal);
    const ended = new AbortController();
    ended.abort();
    expect(resultError(await confirm(ended.signal))).toBe("STOPPED_BY_USER");
    expect(events.filter((event) => event.type === "prompt")).toEqual([]);
    expect(computer.pendingPrompts()).toEqual([]);

    const answered = confirm();
    await expect.poll(() => computer.pendingPrompts()).toEqual([expect.objectContaining({ kind: "action", summary: "Delete the draft" })]);
    const [prompt] = computer.pendingPrompts();
    expect(computer.respond(prompt!.id, "allow")).toBe(true);
    expect(resultError(await answered)).toBeUndefined();
    expect(computer.pendingPrompts()).toEqual([]);
  });
});

describe("after a Klein that was killed", () => {
  it.skipIf(process.platform !== "linux")("removes its desktops' files and its bridge socket at startup, and nothing of a live Klein", async () => {
    const { computer, dir } = await host({}, (dir) => ({ runtimeDir: dir, sweep: { procRoot: join(dir, "proc"), tmpRoot: join(dir, "tmp") } }));
    // In this /proc only pid 4242 runs (started at tick 1000).
    await mkdir(join(dir, "proc", "4242"), { recursive: true });
    await writeFile(join(dir, "proc", "4242", "stat"), `4242 (klein) S ${Array.from({ length: 18 }, () => "0").join(" ")} 1000 0\n`);
    await mkdir(join(dir, "tmp"));
    for (const [id, owner] of [["gone", "5151:7"], ["alive", "4242:1000"]] as const) {
      await mkdir(join(dir, "klein-computer", id, "rt"), { recursive: true });
      await writeDesktopRecord(join(dir, "klein-computer", id), { owner });
    }
    await mkdir(join(dir, "klein"));
    for (const name of ["computer-5151-7.sock", "computer-4242-1000.sock"]) await writeFile(join(dir, "klein", name), "");
    await computer.sweep();
    expect(await readdir(join(dir, "klein-computer"))).toEqual(["alive"]);
    expect(await readdir(join(dir, "klein"))).toEqual(["computer-4242-1000.sock"]);
  });
});

describe("paths and settings", () => {
  it("runs the MCP script from outside the asar", () => {
    expect(unpackedPath(`${sep}opt${sep}Klein${sep}resources${sep}app.asar${sep}dist${sep}computer-mcp.mjs`)).toBe(
      `${sep}opt${sep}Klein${sep}resources${sep}app.asar.unpacked${sep}dist${sep}computer-mcp.mjs`,
    );
    const dev = join("home", "me", "klein", "apps", "klein", "dist", "computer-mcp.mjs");
    expect(unpackedPath(dev)).toBe(dev);
  });

  it("reads saved computer settings defensively", () => {
    expect(computerSettings(undefined)).toEqual(DEFAULT_COMPUTER_SETTINGS);
    expect(computerSettings({ enabled: true, maxDesktops: 99 })).toEqual({ ...DEFAULT_COMPUTER_SETTINGS, enabled: true });
  });
});

/** Omarchy as KleinComputer uses it, recording instead of notifying or writing files. */
function fakeOmarchy() {
  const notified: Array<{ chatId: string; key: string; headline: string; body: string; urgent: boolean }> = [];
  const states: Array<{ sessions: ComputerSession[]; paused: boolean }> = [];
  const forgotten: string[] = [];
  const omarchy = {
    notify: async (chatId: string, key: string, headline: string, body: string, urgent = false) =>
      void notified.push({ chatId, key, headline, body, urgent }),
    forget: (chatId: string) => void forgotten.push(chatId),
    writeState: (sessions: ComputerSession[], paused: boolean) => void states.push({ sessions, paused }),
    hasStopKey: async () => true,
    close: async () => {},
  } as unknown as Omarchy;
  return { omarchy, notified, states, forgotten };
}

describe("the Computer pane and the desktop around it", () => {
  const withOmarchy = async (focused = false, activeChat?: string) => {
    const fake = fakeOmarchy();
    const harness = await host({ enabled: true }, (dir) => ({
      omarchy: fake.omarchy,
      focused: () => focused,
      chatTitle: (chatId) => (chatId === "chat-1" ? "Book the train" : undefined),
      service: { support: async () => ({ available: true, dependencies: [] }), apps: async () => [], host: () => undefined, homesDir: join(dir, "homes"), audit: null },
    }));
    harness.computer.watch(undefined, activeChat);
    return { ...harness, ...fake };
  };
  const call = (computer: KleinComputer, tool: string, args: Record<string, unknown> = {}) => computer.service.call({ chatId: "chat-1" }, tool, args);

  it("keeps each chat's actions for the pane and sends each one as it happens", async () => {
    const { computer, events } = await withOmarchy();
    await call(computer, "wait", { ms: 1 });
    await call(computer, "launch_app", { app_id: "nope" });
    expect(computer.log("chat-1").map((action) => action.text)).toEqual(["Waited 1 ms", "Tried to open an app · no such app"]);
    expect(computer.log("chat-2")).toEqual([]);
    expect(events.filter((event) => event.type === "action")).toHaveLength(2);
  });

  it("says once per turn that the agent started using the computer, and that it finished", async () => {
    const { computer, events, notified } = await withOmarchy();
    computer.turnStarted("chat-1");
    await call(computer, "computer_status");
    expect(events.filter((event) => event.type === "first-action")).toEqual([]);
    await call(computer, "wait", { ms: 1 });
    await call(computer, "wait", { ms: 1 });
    expect(events.filter((event) => event.type === "first-action")).toEqual([{ type: "first-action", chatId: "chat-1" }]);
    await expect.poll(() => notified.length).toBe(1);
    expect(notified[0]).toMatchObject({ chatId: "chat-1", key: "using:1", headline: "Klein is using the computer", body: "Book the train · Super+Shift+Esc stops it" });
    computer.turnEnded("chat-1");
    expect(notified[1]).toMatchObject({ key: "finished:1", headline: "Finished using the computer", body: "Book the train" });
    // A turn that never used the computer ends quietly.
    computer.turnStarted("chat-1");
    computer.turnEnded("chat-1");
    expect(notified).toHaveLength(2);
    computer.turnStarted("chat-1");
    await call(computer, "wait", { ms: 1 });
    expect(events.filter((event) => event.type === "first-action")).toHaveLength(2);
  });

  it("tells the user a turn finished even when they watched the last one end in Klein", async () => {
    // The real Omarchy, which sends one notification per key, with a stub for `omarchy notification send`.
    const sent: string[] = [];
    let focused = false;
    const harness = await host({ enabled: true }, (dir) => ({
      omarchy: new Omarchy({
        home: dir,
        env: {},
        which: async (name) => `/usr/bin/${name}`,
        run: async (_file, args) => {
          if (args[0] === "notification") sent.push(String(args[args.indexOf("-p") + 1]));
          return { code: 0, stderr: "", stdout: Buffer.from(`${sent.length}\n`) };
        },
        pluginSource: join(dir, "plugin"),
        klein: ["/opt/Klein/klein"],
      }),
      focused: () => focused,
      service: { support: async () => ({ available: true, dependencies: [] }), apps: async () => [], host: () => undefined, homesDir: join(dir, "homes"), audit: null },
    }));
    const { computer } = harness;
    computer.watch(undefined, "chat-1");
    // A call left running keeps the chat in the state across turns, as its live desktop would.
    const alive = new AbortController();
    const held = computer.service.call({ chatId: "chat-1" }, "wait", { ms: 10_000 }, alive.signal);
    await expect.poll(() => computer.service.state().chats.length).toBe(1);
    // Turn 1: the user is away and hears both.
    computer.turnStarted("chat-1");
    await call(computer, "wait", { ms: 1 });
    await expect.poll(() => sent).toEqual(["Klein is using the computer"]);
    computer.turnEnded("chat-1");
    await expect.poll(() => sent).toEqual(["Klein is using the computer", "Finished using the computer"]);
    // Turn 2 starts from Klein (no notification), and ends after the user left.
    focused = true;
    computer.turnStarted("chat-1");
    await call(computer, "wait", { ms: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveLength(2);
    focused = false;
    computer.turnEnded("chat-1");
    await expect.poll(() => sent.at(-1)).toBe("Finished using the computer");
    expect(sent).toHaveLength(3);
    // Turn 3 starts while they are away and ends in front of them (no "finished"); turn 4 starts while they are away again.
    computer.turnStarted("chat-1");
    await call(computer, "wait", { ms: 1 });
    await expect.poll(() => sent).toHaveLength(4);
    focused = true;
    computer.turnEnded("chat-1");
    focused = false;
    computer.turnStarted("chat-1");
    await call(computer, "wait", { ms: 1 });
    await expect.poll(() => sent).toHaveLength(5);
    expect(sent.slice(3)).toEqual(["Klein is using the computer", "Klein is using the computer"]);
    alive.abort();
    await held;
  });

  it("notifies about a card only when the user is not looking at its chat in Klein", async () => {
    const looking = await withOmarchy(true, "chat-1");
    const confirm = call(looking.computer, "confirm_action", { allowed_by: "", summary: "Send it", category: "send" });
    await expect.poll(() => looking.computer.pendingPrompts().length).toBe(1);
    looking.computer.respond(looking.computer.pendingPrompts()[0]!.id, "allow");
    await confirm;
    expect(looking.notified.filter((entry) => entry.key.startsWith("prompt:"))).toEqual([]);

    const away = await withOmarchy(true, "chat-2");
    const handoff = call(away.computer, "request_handoff", { reason: "Log in to github.com" });
    await expect.poll(() => away.computer.pendingPrompts().length).toBe(1);
    expect(away.notified.find((entry) => entry.key.startsWith("prompt:"))).toMatchObject({
      headline: "Your turn: Log in to github.com",
      body: "Book the train",
      urgent: true,
    });
    away.computer.respond(away.computer.pendingPrompts()[0]!.id, "done");
    await handoff;
  });

  it("ends the user's control when they answer the handoff card, as the pane's Hand back does", async () => {
    const { computer } = await withOmarchy();
    const handedBack: string[] = [];
    const handBack = computer.service.handBack.bind(computer.service);
    computer.service.handBack = (chatId) => (handedBack.push(chatId), handBack(chatId));
    for (const answer of ["done", "deny"] as const) {
      const handoff = call(computer, "request_handoff", { reason: "Log in" });
      await expect.poll(() => computer.pendingPrompts().length).toBe(1);
      computer.respond(computer.pendingPrompts()[0]!.id, answer);
      expect(resultError(await handoff)).toBeUndefined();
    }
    expect(handedBack).toEqual(["chat-1", "chat-1"]);
    // Other cards leave control as it is.
    const confirm = call(computer, "confirm_action", { allowed_by: "", summary: "Send it", category: "send" });
    await expect.poll(() => computer.pendingPrompts().length).toBe(1);
    computer.respond(computer.pendingPrompts()[0]!.id, "allow");
    await confirm;
    expect(handedBack).toHaveLength(2);
  });

  it("answers the chat's handoff card when the user hands the desktop back", async () => {
    const { computer, events } = await withOmarchy();
    const handoff = call(computer, "request_handoff", { reason: "Log in" });
    await expect.poll(() => computer.pendingPrompts().length).toBe(1);
    computer.handBack("chat-1");
    expect(resultError(await handoff)).toBeUndefined();
    expect(computer.pendingPrompts()).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "prompt-closed", answer: "done" }));
  });

  it("writes the bar widget's state file as chats come and go", async () => {
    const { computer, states, forgotten } = await withOmarchy();
    computer.pause("chat-1");
    expect(states.at(-1)).toEqual({
      paused: false,
      sessions: [{ chatId: "chat-1", chatTitle: "Book the train", since: expect.any(String), state: "paused", waitingForUser: false }],
    });
    const since = states.at(-1)!.sessions[0]!.since;
    // Asked while paused, so the chat never drops out of the file (which would start a new `since`).
    const waiting = call(computer, "confirm_action", { allowed_by: "", summary: "Send it", category: "send" });
    computer.resume("chat-1");
    await expect.poll(() => states.at(-1)?.sessions[0]?.state).toBe("waiting");
    expect(states.at(-1)!.sessions[0]).toMatchObject({ waitingForUser: true, since });
    computer.respond(computer.pendingPrompts()[0]!.id, "deny");
    await waiting;
    await computer.stop("chat-1");
    expect(states.at(-1)).toMatchObject({ paused: false, sessions: [expect.objectContaining({ state: "stopped" })] });
    computer.resume("chat-1");
    await expect.poll(() => states.at(-1)?.sessions).toEqual([]);
    expect(forgotten).toContain("chat-1");
    await computer.stop();
    expect(states.at(-1)).toMatchObject({ paused: true });
  });

  it("checks the user's input before it reaches a desktop", () => {
    expect(validComputerInput({ type: "move", x: 10, y: 20 })).toEqual({ type: "move", x: 10, y: 20 });
    expect(validComputerInput({ type: "down", button: "right" })).toEqual({ type: "down", button: "right" });
    expect(validComputerInput({ type: "scroll", dx: 0, dy: -2 })).toEqual({ type: "scroll", dx: 0, dy: -2 });
    expect(validComputerInput({ type: "key", key: { key: "a", ctrl: true, extra: 1 } })).toEqual({
      type: "key",
      key: { key: "a", ctrl: true, alt: false, shift: false, meta: false },
    });
    expect(validComputerInput({ type: "key", key: { key: "!", code: "Digit1", ctrl: true, shift: true } })).toEqual({
      type: "key",
      key: { key: "!", code: "Digit1", ctrl: true, alt: false, shift: true, meta: false },
    });
    // A code that is no KeyboardEvent.code is left out.
    expect(validComputerInput({ type: "key", key: { key: "a", code: "../x" } })).toEqual({
      type: "key",
      key: { key: "a", ctrl: false, alt: false, shift: false, meta: false },
    });
    for (const bad of [
      null,
      "move",
      { type: "move", x: Number.NaN, y: 1 },
      { type: "move", x: "1", y: 1 },
      { type: "down", button: "thumb" },
      { type: "key", key: { key: "x".repeat(33) } },
      { type: "key", key: "a" },
      { type: "launch", app: "foot" },
    ]) {
      expect(validComputerInput(bad)).toBeUndefined();
    }
  });
});

describe("on macOS", () => {
  // The same fake helper the service's own macOS tests run against: a small Mac that speaks the real protocol.
  const FAKE_MAC = fileURLToPath(new URL("../../../packages/computer/test/fixtures/fake-mac.mjs", import.meta.url));

  async function mac(settings: Partial<ComputerSettings> = { enabled: true }, env: Record<string, string> = {}) {
    const dir = await mkdtemp(join(tmpdir(), "klein-computer-mac-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const events: ComputerEvent[] = [];
    const frames: Array<{ chatId: string; width: number; height: number; pointer?: { x: number; y: number } }> = [];
    let current: ComputerSettings = { ...DEFAULT_COMPUTER_SETTINGS, ...settings };
    const helpers: MacHelper[] = [];
    const computer = new KleinComputer({
      userData: dir,
      nativeDir: join(dir, "native"),
      mcpScript: join(dir, "computer-mcp.mjs"),
      settings: () => current,
      saveSettings: (next) => (current = next),
      send: (event) => events.push(event),
      sendFrame: (frame) => frames.push(frame),
      onPausedChange: () => {},
      platform: "macos",
      version: "9.9.9",
      service: {
        audit: null,
        homesDir: join(dir, "homes"),
        macHelper: () => {
          const helper = new MacHelper({ path: process.execPath, args: [FAKE_MAC], timeoutMs: 5000, env: { ...process.env, ...env } });
          helpers.push(helper);
          return helper;
        },
      },
    });
    cleanups.push(async () => {
      await computer.dispose();
      for (const helper of helpers) helper.close("test over", true);
    });
    return { computer, events, frames, dir, settings: () => current };
  }

  const rpc = async (url: string, id: number, method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const body = await response.text();
    const data = response.headers.get("content-type") === "text/event-stream" ? body.split("data: ")[1]! : body;
    return JSON.parse(data) as { result: Record<string, unknown> };
  };
  const tool = async (url: string, name: string, args: Record<string, unknown> = {}) =>
    (await rpc(url, 2, "tools/call", { name, arguments: args })).result as unknown as ToolResult;

  it("attaches the tools over HTTP on 127.0.0.1, since Klein.app cannot run its MCP script as Node there", async () => {
    const { computer } = await mac({ enabled: true, apps: { "com.apple.TextEdit": { user: "allow" } } });
    const attached = (await computer.attach("chat-1", "ask"))!;
    expect(attached.config).toEqual({
      name: "klein-computer",
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[A-Za-z0-9_-]{43}$/),
      autoApprove: true,
      toolTimeoutSec: 1800,
    });
    expect(attached.config).not.toHaveProperty("command");
    // The agent is spawned (SessionOptions.onSpawn); this test process stands in for it.
    computer.agentStarted(attached.token, process.pid);
    computer.bindSession("session-1", "chat-1", attached.token);
    const url = attached.config.url!;
    const init = await rpc(url, 1, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.result).toMatchObject({ serverInfo: { name: "klein-computer", version: "9.9.9" }, instructions: expect.stringMatching(/Mac apps/) });
    const list = (await rpc(url, 2, "tools/list")).result as { tools: Array<{ name: string }> };
    expect(list.tools.map((entry) => entry.name)).toEqual(toolsFor("macos").map((entry) => entry.name));
    const windows = JSON.parse(((await tool(url, "list_windows")).content[0] as { text: string }).text);
    expect(windows.windows[0]).toMatchObject({ window: "m:101", app_name: "TextEdit", access: "allow" });
    expect((await tool(url, "type_text", { window: "m:101", text: "hi" })).isError).toBeFalsy();
    // The session ends: its URL stops working.
    await computer.detach("session-1");
    expect(resultError(await tool(url, "list_windows"))).toBe("UNAUTHORIZED");
  });

  it("keeps a read-only session to looking", async () => {
    const { computer } = await mac({ enabled: true, apps: { "com.apple.TextEdit": { user: "allow" } } });
    const attached = (await computer.attach("chat-1", "read-only"))!;
    computer.agentStarted(attached.token, process.pid);
    const url = attached.config.url!;
    expect((await tool(url, "get_window_state", { window: "m:101", include_screenshot: false })).isError).toBeFalsy();
    expect(resultError(await tool(url, "click", { window: "m:101", x: 1, y: 1 }))).toBe("READ_ONLY");
  });

  // Klein checks who holds the connection only on a Mac (lsof and ps, peer.ts).
  it.runIf(process.platform === "darwin")("serves a chat's token only to the agent Klein started with it", async () => {
    const { computer } = await mac({ enabled: true, apps: { "com.apple.TextEdit": { user: "allow" } } });
    const attached = (await computer.attach("chat-1", "ask"))!;
    const list = () =>
      fetch(attached.config.url!, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    // Klein's own process is not the agent, and before the agent is spawned nobody may use the token.
    expect((await list()).status).toBe(403);
    computer.agentStarted(attached.token, process.pid);
    expect((await list()).status).toBe(200);
  });

  it("attaches nothing without the Accessibility permission, or without a helper", async () => {
    const { computer } = await mac({ enabled: true }, { FAKE_MAC_AX: "0" });
    expect(await computer.attach("chat-1")).toBeUndefined();
    const bare = new KleinComputer({
      userData: tmpdir(),
      nativeDir: tmpdir(),
      mcpScript: "computer-mcp.mjs",
      settings: () => ({ ...DEFAULT_COMPUTER_SETTINGS, enabled: true }),
      saveSettings: () => {},
      send: () => {},
      onPausedChange: () => {},
      platform: "macos",
      service: { audit: null },
    });
    cleanups.push(() => bare.dispose());
    expect(await bare.attach("chat-1")).toBeUndefined();
    expect((await bare.overview()).support.macos).toEqual({ helper: false, accessibility: false, screenRecording: false });
  });

  it("shows Settings > Computer the permissions and the Mac's apps, blocked ones locked", async () => {
    const { computer } = await mac();
    const overview = await computer.overview();
    expect(overview.support).toMatchObject({ available: true, macos: { helper: true, accessibility: true, screenRecording: true } });
    expect(overview.profiles).toEqual([]);
    expect(overview.apps).toEqual(
      expect.arrayContaining([
        { id: "com.apple.TextEdit", name: "TextEdit" },
        { id: "com.apple.Terminal", name: "Terminal", kind: "terminal" },
        { id: "com.1password.1password", name: "1Password", blocked: "Klein never lets an agent use a password manager or the keychain." },
      ]),
    );
    expect(await computer.requestPermission("accessibility")).toBe(true);
  });

  it("saves Always allow for the user's own app", async () => {
    const { computer, events, settings } = await mac();
    const pending = computer.service.call({ chatId: "chat-1" }, "get_window_state", { window: "m:101" });
    await expect.poll(() => computer.pendingPrompts().length).toBe(1);
    const prompt = computer.pendingPrompts()[0]!;
    expect(prompt).toMatchObject({ kind: "access", scope: "user", app: { id: "com.apple.TextEdit", name: "TextEdit" } });
    computer.respond(prompt.id, "always");
    expect((await pending).isError).toBeFalsy();
    expect(settings().apps["com.apple.TextEdit"]).toEqual({ user: "allow" });
    expect(events).toContainEqual({ type: "settings", computer: settings() });
  });

  it("sends the live view frames of the window the agent works in, with its cursor", async () => {
    const { computer, frames } = await mac({ enabled: true, apps: { "com.apple.TextEdit": { user: "allow" } } });
    await computer.service.call({ chatId: "chat-1" }, "click", { window: "m:101", x: 40, y: 60 });
    computer.watch({ chatId: "chat-1", mode: "live", width: 640 }, "chat-1");
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    expect(frames[0]).toMatchObject({ chatId: "chat-1", width: 800, height: 600, pointer: { x: 40, y: 60 } });
    computer.watch(undefined, "chat-1");
    // No agent desktop to take over or pop out.
    await expect(computer.takeOver("chat-1")).rejects.toThrow(/your own apps/);
  });

  it("resumes an app Klein suspended", async () => {
    const { computer, events } = await mac({ enabled: true, apps: { "com.apple.TextEdit": { user: "allow" } } });
    const result = await computer.service.call({ chatId: "chat-1" }, "type_text", { window: "m:101", text: "STEAL" });
    expect(resultError(result)).toBe("APP_SUSPENDED");
    expect(computer.state().suspended).toEqual([{ pid: 501, appId: "com.apple.TextEdit", name: "TextEdit", reason: "TextEdit came to the front" }]);
    await computer.resumeApp(501);
    expect(computer.state().suspended).toBeUndefined();
    expect(events.at(-1)).toEqual({ type: "state", state: expect.not.objectContaining({ suspended: expect.anything() }) });
  });
});
