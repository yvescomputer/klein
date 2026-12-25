// The klein-computer MCP server end to end, as an agent drives it: the built
// computer-mcp.mjs, started exactly as KleinComputer.attach() tells Claude
// Code or Codex to (its command, args and env: Electron's binary as Node, as
// Klein's own is when it ships), speaking MCP on stdio to this
// test (standing in for the agent), forwarding over Klein's bridge to its
// ComputerService, whose agent desktops run inside PR1's disposable test
// host; the cards go through KleinComputer as they would to the renderer. Nothing here touches the user's desktop: the only
// write to the real compositor is the test host's hidden spawn, and the
// host guard fails the run if a test window was ever shown or focused.
//
// Opt-in: KLEIN_GUI_TESTS=1 on Linux under Hyprland (`pnpm test:gui`).

import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuditLog,
  DEFAULT_COMPUTER_SETTINGS,
  findExecutable,
  helperEnv,
  Hypr,
  hostInstance,
  imageSize,
  listDesktopEntries,
  reapOrphans,
} from "../../../../packages/computer/src/index.js";
import type { ComputerPrompt, ComputerSettings, DesktopEntry, PromptAnswer, ToolResult } from "../../../../packages/computer/src/index.js";
import { runFile } from "../../../../packages/computer/src/proc.js";
// Klein's own copy of the package, as KleinComputer sees it.
import type { Hypr as KleinHypr } from "@klein-kit/computer";
import { KleinComputer } from "../../src/main/computer.js";
import { buildHelper, guiEnabled, has, seatState, startTestHost, waitFor } from "../../../../packages/computer/test/gui/harness.js";
import type { TestHost } from "../../../../packages/computer/test/gui/harness.js";
import { HostGuard } from "../../../../packages/computer/test/gui/host-guard.js";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "../..");
const inputLog = resolve(appDir, "../../packages/computer/test/gui/apps/input-log.py");
const a11yApp = resolve(appDir, "../../packages/computer/test/gui/apps/a11y-app.py");
const metrics: Record<string, string> = {};
const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;

/** A minimal MCP client over the server's stdio, as Claude Code or Codex would be. */
class McpClient {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();
  #next = 1;
  stderr = "";

  constructor(child: ChildProcessWithoutNullStreams) {
    this.#child = child;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => (this.stderr += chunk));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
      this.#pending.get(message.id)?.(message);
      this.#pending.delete(message.id);
    });
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result as T)));
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    return this.request<ToolResult>("tools/call", { name, arguments: args });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.#child.exitCode !== null) return resolve();
      this.#child.once("exit", () => resolve());
      this.#child.stdin.end();
    });
  }
}

const text = (result: ToolResult) => (result.content[0] as { text: string }).text;
const json = <T = Record<string, unknown>>(result: ToolResult) => {
  if (result.isError) throw new Error(text(result));
  return JSON.parse(text(result)) as T;
};

describe.skipIf(!guiEnabled)("klein-computer over MCP against a real agent desktop", () => {
  let guard: HostGuard;
  let host: TestHost;
  let klein: KleinComputer;
  let service: KleinComputer["service"];
  let client: McpClient;
  let seatBefore: Awaited<ReturnType<typeof seatState>>;
  let settings: ComputerSettings;
  const prompts: ComputerPrompt[] = [];
  let foot: DesktopEntry | undefined;

  beforeAll(async () => {
    guard = await HostGuard.start(new Hypr(hostInstance()!));
    host = await startTestHost();
    seatBefore = await seatState(host.hypr);
    const helper = await buildHelper(join(host.dir, "native"));
    foot = (await listDesktopEntries()).find((entry) => entry.id === "foot");

    // The server exactly as Klein ships it, bundled from its entry.
    const script = join(host.dir, "computer-mcp.mjs");
    await build({
      entryPoints: [join(appDir, "src/computer-mcp/server.ts")],
      outfile: script,
      bundle: true,
      platform: "node",
      format: "esm",
      define: { KLEIN_VERSION: '"gui-test"' },
      logLevel: "silent",
    });

    settings = { ...DEFAULT_COMPUTER_SETTINGS, enabled: true, allowTerminals: true, idleMinutes: 0 };
    klein = new KleinComputer({
      // Its state (and audit log) under <userData>/computer, as in Klein.
      userData: host.dir,
      nativeDir: dirname(helper ?? join(host.dir, "native", "klein-input")),
      mcpScript: script,
      settings: () => settings,
      saveSettings: () => {},
      // The user, answering every card: this chat may use the app, risky steps are fine, handoffs come back.
      send: (event) => {
        if (event.type !== "prompt" || event.prompt.kind === "screen") return;
        prompts.push(event.prompt);
        const answer: PromptAnswer = event.prompt.kind === "access" ? "chat" : event.prompt.kind === "action" ? "allow" : "done";
        queueMicrotask(() => klein.respond(event.prompt.id, answer));
      },
      onPausedChange: () => {},
      runtimeDir: host.dir,
      // What Klein's own binary is when it ships: Electron, run as Node (under vitest, process.execPath is plain Node).
      runtime: (await import("electron")).default as unknown as string,
      // The test host instead of the user's Hyprland, and its own agent profiles.
      service: { host: () => host.hypr as unknown as KleinHypr, homesDir: join(host.dir, "homes"), apps: async () => (foot ? [foot] : []) },
    });
    service = klein.service;
    // The server as attach() hands it to the agent.
    const attached = await klein.attach("gui-chat", "ask");
    if (!attached) throw new Error("KleinComputer.attach() attached nothing; is Klein Computer supported here?");
    klein.bindSession("gui-session", "gui-chat", attached.token);
    const { command, args, env } = attached.config;
    expect(command).toBe((await import("electron")).default);
    const child = spawn(command!, args ?? [], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    client = new McpClient(child);
  });

  afterAll(async () => {
    await client?.close();
    await klein?.dispose();
    const testWindow = host ? (await host.realHost.clients()).find((entry) => entry.pid === host.pid) : undefined;
    await host?.stop();
    await reapOrphans();
    if (guard) {
      const problems = await guard.violations(testWindow ? [testWindow.address] : []);
      guard.stop();
      console.log(`\nklein-computer MCP GUI metrics:\n${Object.entries(metrics).map(([k, v]) => `  ${k}: ${v}`).join("\n")}`);
      expect(problems).toEqual([]);
    }
  });

  it("initializes and lists the tools", async () => {
    const init = await client.request<{ protocolVersion: string; serverInfo: { name: string }; instructions: string }>("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "klein-gui-test", version: "0" },
    });
    client.notify("notifications/initialized");
    expect(init.serverInfo.name).toBe("klein-computer");
    expect(init.instructions).toMatch(/request_handoff/);
    const { tools } = await client.request<{ tools: Array<{ name: string }> }>("tools/list");
    expect(tools).toHaveLength(18);
    const status = json<{ enabled: boolean; desktops: unknown[]; capabilities: { pointer: boolean } }>(await client.call("computer_status"));
    expect(status).toMatchObject({ enabled: true, desktops: [] });
  });

  describe("with foot", () => {
    let window: string;
    let log: string;
    const entries = async () =>
      (await readFile(log, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    let ready = false;
    beforeAll(async () => {
      if (!foot || !(await has("python3")) || !(await has("wtype")) || !(await has("grim"))) return;
      log = join(host.dir, "mcp-input.jsonl");
      const start = process.hrtime.bigint();
      // The agent's request; the user is asked once (answered "Allow for this chat").
      // launch_app passes on absolute paths only (no switches, no bare words).
      const python = await findExecutable("python3");
      const launched = json<{ window: string; app_id: string; size: [number, number] }>(
        await client.call("launch_app", { app_id: "foot", args: [python!, inputLog, log] }),
      );
      metrics["launch_app foot over MCP (cold: desktop start + window)"] = `${ms(start).toFixed(0)} ms`;
      window = launched.window;
      expect(launched).toMatchObject({ window: "a1:1", app_id: "foot" });
      expect(prompts).toEqual([expect.objectContaining({ kind: "access", app: { id: "foot", name: foot!.name }, warning: expect.stringMatching(/shell/) })]);
      await waitFor("the logger", async () => (await entries()).some((entry) => entry.ready) || undefined);
      ready = true;
    });

    it("types Unicode text and presses keys into the window", async ({ skip }) => {
      if (!ready) skip();
      let start = process.hrtime.bigint();
      expect(json(await client.call("type_text", { window, text: "héllo klein ✓" }))).toMatchObject({ ok: true, typed: 13 });
      metrics["type_text 13 chars over MCP"] = `${ms(start).toFixed(0)} ms`;
      start = process.hrtime.bigint();
      expect(json(await client.call("press_key", { window, keys: "Return" }))).toEqual({ ok: true });
      metrics["press_key over MCP"] = `${ms(start).toFixed(0)} ms`;
      const typed = await waitFor("the typed text", async () => {
        const all = (await entries()).flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : [])).join("");
        return all.includes("\r") ? all : undefined;
      });
      expect(typed).toBe("héllo klein ✓\r");
    });

    it("returns a JPEG of the window at its size", async ({ skip }) => {
      if (!ready) skip();
      const start = process.hrtime.bigint();
      const state = await client.call("get_window_state", { window });
      metrics["get_window_state with screenshot over MCP"] = `${ms(start).toFixed(0)} ms`;
      const info = json<{ size: [number, number]; focused: boolean; app_id: string }>(state);
      expect(info).toMatchObject({ app_id: "foot", focused: true });
      const image = state.content[1] as { type: string; mimeType: string; data: string };
      expect(image).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      const bytes = Buffer.from(image.data, "base64");
      metrics["window screenshot (JPEG)"] = `${info.size.join("x")}, ${(bytes.length / 1024).toFixed(0)} KiB`;
      expect(imageSize(bytes)).toEqual({ width: info.size[0], height: info.size[1] });
    });

    it("clicks at window coordinates with the agent's own pointer", async ({ skip }) => {
      if (!ready) skip();
      const status = json<{ capabilities: { pointer: boolean } }>(await client.call("computer_status"));
      if (!status.capabilities.pointer) skip();
      const { size } = json<{ size: [number, number] }>(await client.call("get_window_state", { window, include_screenshot: false }));
      const start = process.hrtime.bigint();
      expect(json(await client.call("click", { window, x: Math.floor(size[0] / 2), y: Math.floor(size[1] / 2) }))).toMatchObject({ ok: true });
      metrics["click over MCP"] = `${ms(start).toFixed(0)} ms`;
      // The middle of the window is where the agent's pointer starts: no motion of its own.
      const press = await waitFor("the click", async () => (await entries()).find((entry) => entry.press === true && entry.button === 0));
      // foot's cells are about 8x17 px here; the click lands near the middle of the grid.
      const grid = (await entries()).find((entry) => entry.size)!.size as [number, number];
      expect(Math.abs(Number(press.col) - grid[0] / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(Number(press.row) - grid[1] / 2)).toBeLessThanOrEqual(2);
    });

    it("lists the window, and keeps the agent desktop's clipboard to itself", async ({ skip }) => {
      if (!ready) skip();
      const { windows } = json<{ windows: Array<{ window: string; app_id: string; focused_in_agent_desktop: boolean }> }>(
        await client.call("list_windows", { scope: "agent" }),
      );
      expect(windows).toEqual([expect.objectContaining({ window, app_id: "foot", focused_in_agent_desktop: true })]);
      // The test host stands in for the user's compositor; the real clipboard is never read or written.
      // wl-copy forks a server that holds the selection, so wait for the parent to exit rather than for its pipes.
      if (!(await has("wl-copy"))) skip();
      const copied = await new Promise((resolve) =>
        spawn("wl-copy", ["host-clipboard"], { env: helperEnv(host.socket), stdio: "ignore" }).once("exit", resolve),
      );
      expect(copied).toBe(0);
      expect(json(await client.call("clipboard", { action: "write", text: "agent-only ✓" }))).toEqual({ ok: true });
      expect(json(await client.call("clipboard", { action: "read" }))).toEqual({ text: "agent-only ✓" });
      const hostClipboard = await runFile("wl-paste", ["--no-newline"], { env: helperEnv(host.socket), timeoutMs: 5000 });
      expect(hostClipboard.stdout.toString()).toBe("host-clipboard");
    });

    it("waits for a title, confirms risky steps and hands off through Klein's cards", async ({ skip }) => {
      if (!ready) skip();
      expect(json(await client.call("wait", { ms: 2000, until_title: "foot" }))).toMatchObject({ matched: true, window });
      expect(json(await client.call("confirm_action", { allowed_by: "", summary: "Delete the draft", category: "delete", window }))).toEqual({ approved: true });
      expect(prompts.at(-1)).toMatchObject({ kind: "action", category: "delete", app: { id: "foot" }, preview: expect.any(String) });
      expect(json(await client.call("request_handoff", { reason: "Log in" }))).toMatchObject({ handed_back: true });
    });

    it("stops on the kill switch and resumes", async ({ skip }) => {
      if (!ready) skip();
      await service.stop();
      const stopped = await client.call("type_text", { window, text: "nope" });
      expect(stopped.isError).toBe(true);
      expect(text(stopped)).toMatch(/^STOPPED_BY_USER/);
      service.resume();
      expect(json(await client.call("focus_window", { window }))).toEqual({ ok: true });
    });

    it("closes the window, and the user's seat in the test host never moved", async ({ skip }) => {
      if (!ready) skip();
      expect(json(await client.call("close_window", { window }))).toMatchObject({ closed: true });
      expect(await seatState(host.hypr)).toEqual(seatBefore);
      const audit = await new AuditLog(join(host.dir, "computer", "audit")).read("gui-chat");
      expect(audit.map((entry) => entry.tool)).toEqual(
        expect.arrayContaining(["launch_app", "type_text", "get_window_state", "confirm_action", "close_window"]),
      );
      expect(audit.find((entry) => entry.tool === "launch_app")).toMatchObject({ app: "foot", decision: "allowed for this chat", approver: "user", ok: true });
    });
  });

  // Larger than a screenshot: the picture is scaled down to 1280 wide, and the agent's coordinates scaled back up.
  describe("with foot filling a 1920x1080 desktop", () => {
    let window: string;
    let log: string;
    const entries = async () =>
      (await readFile(log, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    let ready = false;
    beforeAll(async () => {
      if (!foot || !(await has("python3")) || !(await has("wtype")) || !(await has("grim"))) return;
      // The 1280x800 desktop goes, and the chat's next one is the new size.
      await service.stop("gui-chat", { closeDesktops: true });
      service.resume("gui-chat");
      settings = { ...settings, desktopSize: "1920x1080" };
      log = join(host.dir, "mcp-input-1080.jsonl");
      const python = await findExecutable("python3");
      window = json<{ window: string }>(await client.call("launch_app", { app_id: "foot", args: [python!, inputLog, log] })).window;
      await waitFor("the logger", async () => (await entries()).some((entry) => entry.ready) || undefined);
      ready = true;
    });

    it("returns a JPEG of exactly the size it reports", async ({ skip }) => {
      if (!ready) skip();
      const status = json<{ desktops: Array<{ size: string }> }>(await client.call("computer_status"));
      expect(status.desktops).toEqual([expect.objectContaining({ size: "1920x1080" })]);
      const state = await client.call("get_window_state", { window });
      const info = json<{ size: [number, number] }>(state);
      // Tiled with no gaps, foot fills the desktop: 1920x1080 at 2/3.
      expect(info.size).toEqual([1280, 720]);
      const bytes = Buffer.from((state.content[1] as { data: string }).data, "base64");
      expect(imageSize(bytes)).toEqual({ width: 1280, height: 720 });
    });

    it("clicks where the agent pointed in the scaled picture", async ({ skip }) => {
      if (!ready) skip();
      const status = json<{ capabilities: { pointer: boolean } }>(await client.call("computer_status"));
      if (!status.capabilities.pointer) skip();
      const grid = (await entries()).find((entry) => entry.size)!.size as [number, number];
      // A quarter in from the right and the top: unscaled, it would land halfway across and a sixth down.
      expect(json(await client.call("click", { window, x: 960, y: 180 }))).toMatchObject({ ok: true });
      const press = await waitFor("the click", async () => (await entries()).find((entry) => entry.press === true && entry.button === 0));
      expect(Math.abs(Number(press.col) - (grid[0] * 3) / 4)).toBeLessThanOrEqual(2);
      expect(Math.abs(Number(press.row) - grid[1] / 4)).toBeLessThanOrEqual(2);
      // The last pixel of the picture is the window's last cell.
      expect(json(await client.call("click", { window, x: 1279, y: 719 }))).toMatchObject({ ok: true });
      const last = await waitFor("the second click", async () => (await entries()).filter((entry) => entry.press === true && entry.button === 0)[1]);
      expect(Math.abs(Number(last.col) - grid[0])).toBeLessThanOrEqual(1);
      expect(Math.abs(Number(last.row) - grid[1])).toBeLessThanOrEqual(1);
      expect(await seatState(host.hypr)).toEqual(seatBefore);
    });
  });

  // The semantic layer: a GTK app's accessibility tree, read and acted on by element id.
  describe("with a GTK app's accessibility tree", () => {
    let window: string;
    let log: string;
    const entries = async () =>
      (await readFile(log, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    /** The id of the element in a tree's text, e.g. `e3 button "Send report"`. */
    const idOf = (tree: string, role: string, name: string) => new RegExp(`(e\\d+) ${role} ${JSON.stringify(name)}`).exec(tree)?.[1];
    const state = async () => {
      const result = await client.call("get_window_state", { window, include_screenshot: false });
      return { info: json<{ rev: number; tree_note?: string }>(result), tree: (result.content[1] as { text?: string } | undefined)?.text ?? "" };
    };

    let ready = false;
    beforeAll(async () => {
      if (!foot || !(await has("python3")) || !(await has("wtype")) || !(await has("grim"))) return;
      if (!json<{ capabilities: { atspi: boolean } }>(await client.call("computer_status")).capabilities.atspi) return;
      log = join(host.dir, "mcp-a11y.jsonl");
      const python = await findExecutable("python3");
      // foot runs the fixture: its GTK window is the launch's second window.
      await client.call("launch_app", { app_id: "foot", args: [python!, a11yApp, log] });
      await waitFor("the fixture", async () => (await entries()).some((entry) => entry.ready) || undefined, 15_000);
      window = await waitFor("its window", async () =>
        json<{ windows: Array<{ window: string; title: string }> }>(await client.call("list_windows", { scope: "agent" })).windows.find(
          (entry) => entry.title === "A11y fixture",
        )?.window,
      );
      ready = true;
    });

    it("lists the window's elements with ids, frames and a rev", async ({ skip }) => {
      if (!ready) skip();
      const start = process.hrtime.bigint();
      const { info, tree } = await waitFor("the tree", async () => {
        const got = await state();
        return got.tree.includes("Send report") ? got : undefined;
      });
      metrics["get_window_state tree (GTK3 fixture)"] = `${ms(start).toFixed(0)} ms, ${tree.split("\n").length} lines`;
      expect(info.rev).toBeGreaterThan(0);
      expect(tree).toMatch(/e\d+ button "Send report" .*actions:click .*@\d+,\d+,\d+,\d+/);
      expect(tree).toMatch(/e\d+ password text "Password" .*password/);
    });

    it("presses a button through accessibility, with no card of Klein's own", async ({ skip }) => {
      if (!ready) skip();
      const { info, tree } = await state();
      const button = idOf(tree, "button", "Send report")!;
      const asked = prompts.length;
      expect(json(await client.call("click", { window, element: button, rev: info.rev }))).toMatchObject({ ok: true, via: "accessibility" });
      // Whether "Send report" needs the user's yes is the agent's call (confirm_action), not the button's name.
      expect(prompts.slice(asked)).toEqual([]);
      await waitFor("the press", async () => (await entries()).some((entry) => entry.clicked === "Send report") || undefined);
    });

    it("fills a field by id, a password field too", async ({ skip }) => {
      if (!ready) skip();
      const { info, tree } = await state();
      const subject = idOf(tree, "text", "Subject")!;
      expect(json(await client.call("type_text", { window, element: subject, rev: info.rev, text: "Quarterly numbers", replace: true }))).toMatchObject({
        ok: true,
        via: "accessibility",
        value: "Quarterly numbers",
      });
      await waitFor("the text", async () => (await entries()).some((entry) => entry.subject === "Quarterly numbers") || undefined);
      const password = idOf(tree, "password text", "Password")!;
      for (const [tool, extra] of [["type_text", { text: "hunter2" }], ["set_value", { value: "hunter2" }]] as const) {
        expect(json(await client.call(tool, { window, element: password, rev: info.rev, ...extra }))).toMatchObject({ ok: true, value: "(hidden)" });
      }
      await waitFor("the password", async () => (await entries()).some((entry) => entry.password_changed) || undefined);
    });

    it("toggles a check box with perform_action, and turns down an id from an older rev", async ({ skip }) => {
      if (!ready) skip();
      const { info, tree } = await state();
      const remember = idOf(tree, "check box", "Remember me")!;
      expect(json(await client.call("perform_action", { window, element: remember, rev: info.rev, action: "click" }))).toMatchObject({ ok: true, action: "click" });
      await waitFor("the toggle", async () => (await entries()).some((entry) => entry.remember === true) || undefined);
      await state();
      const stale = await client.call("perform_action", { window, element: remember, rev: info.rev, action: "click" });
      expect(text(stale)).toMatch(/^STALE_ELEMENT/);
      expect(await seatState(host.hypr)).toEqual(seatBefore);
    });
  });
});
