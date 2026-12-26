// Two real TLS sockets on loopback and a fake macOS helper. No access to
// real apps, the host screen, browser or user data.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMPUTER_SETTINGS, MacHelper, normalizeComputerSettings, resultError, type ToolResult } from "@klein-kit/computer";
import { connect } from "@klein-kit/client";
import { startServer } from "@klein-kit/server";
import { KleinComputer } from "../src/main/computer.js";
import { ConnectionRegistry } from "../src/main/connections.js";
import type { WorkspaceStore } from "../src/main/store.js";
import { createTlsIdentity } from "../src/main/tls-identity.js";

const fake = fileURLToPath(new URL("../../../packages/computer/test/fixtures/fake-mac.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const first = (result: ToolResult) => (result.content[0] as { text: string }).text;

async function setup(options: { sharing?: boolean; host?: boolean; local?: boolean; restricted?: boolean; both?: boolean; trusted?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "klein-paired-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  let connections: ConnectionRegistry;
  let reverse: ConnectionRegistry;
  const allowHere = vi.fn(async (_message: string, _detail: string, _accept: string) => options.local ?? true);
  const allowThere = vi.fn(async (_message: string, _detail: string, _accept: string) => options.host ?? true);
  let sharing = options.sharing ?? true;
  function create(destination: boolean) {
    const root = join(dir, destination ? "there" : "here");
    const computer = new KleinComputer({
      platform: "macos",
      userData: root, mcpScript: join(root, "noop.mjs"), nativeDir: root,
      settings: () => ({ ...DEFAULT_COMPUTER_SETTINGS, enabled: true, allowPaired: (destination || options.both === true) && sharing, alwaysConfirmRisky: false,
        ...(options.trusted ? { apps: { "com.apple.TextEdit": { user: "allow" } }, sites: { "example.org": "allow" } } : {}),
      }),
      saveSettings: () => {}, send: () => {}, onPausedChange: () => {},
      service: {
        host: () => undefined, homesDir: join(root, "homes"), audit: null,
        macHelper: () => new MacHelper({ path: process.execPath, args: [fake], kleinPids: [process.pid], timeoutMs: 5000 }),
      },
      pairing: { connections: () => destination ? reverse : connections, confirm: destination ? allowThere : allowHere },
    });
    cleanups.push(() => computer.dispose());
    return computer;
  }
  const here = create(false);
  const there = create(true);
  const server = await startServer({
    host: "127.0.0.1", port: 0, tls: await createTlsIdentity(), pairedComputer: there.paired!.host,
    ...(options.restricted ? { permissionModes: ["read-only"] } : {}),
  });
  cleanups.push(() => server.close());
  function registry(host: typeof server, ids: string[]) {
    const store = {
      servers: () => ids.map((id) => ({
        id, label: id, url: host.url, encrypted: false, token: host.token, fingerprint: host.certFingerprint,
      })),
      serverToken: () => host.token,
    } as unknown as WorkspaceStore;
    const peers = new ConnectionRegistry(store, "This computer", () => {});
    cleanups.push(() => peers.disposeAll());
    return peers;
  }
  connections = registry(server, ["one", "two"]);
  if (options.both) {
    const source = await startServer({
      host: "127.0.0.1", port: 0, tls: await createTlsIdentity(), pairedComputer: here.paired!.host,
    });
    cleanups.push(() => source.close());
    reverse = registry(source, ["back"]);
    await reverse.require("back").client!();
  } else reverse = registry(server, []);
  const one = await connections.require("one").client!();
  const two = await connections.require("two").client!();
  const binding = { chatId: "local-chat", readOnly: false, fullAccess: true };
  const call = (tool: string, args: Record<string, unknown> = {}, machine = "one") =>
    here.paired!.call(binding, "remote_computer", { machine, tool, arguments: args }, new AbortController().signal);
  return { here, there, server, one, two, binding, call, allowHere, allowThere,
    disable: () => { sharing = false; there.settingsChanged(); },
  };
}

describe("Computer tools over paired connections", () => {
  it("keeps simultaneous grants in opposite directions independent, including when chat ids coincide", async () => {
    const { here, there, binding, call, allowHere, allowThere } = await setup({ both: true });
    const reverseBinding = { ...binding, readOnly: true, fullAccess: false };
    const back = (tool: string) => there.paired!.call(reverseBinding, "remote_computer", {
      machine: "back", tool, arguments: { window: "m:101" },
    }, new AbortController().signal);
    expect((await call("get_window_state", { window: "m:101" })).isError).toBeFalsy();
    expect((await back("get_window_state")).isError).toBeFalsy();
    expect(allowHere).toHaveBeenCalledTimes(3);
    expect(allowThere).toHaveBeenCalledTimes(3);
    const incoming = here.state().chats.find((chat) => chat.pairedFrom)!;
    expect(incoming.pairedReadOnly).toBe(true);
    expect(there.state().chats.find((chat) => chat.pairedFrom)?.pairedReadOnly).toBe(false);
    expect(resultError(await back("click"))).toBe("READ_ONLY");
    await here.stop(incoming.chatId);
    expect(resultError(await back("list_windows"))).toBe("UNAUTHORIZED");
    expect((await call("list_windows")).isError).toBeFalsy();
    expect(here.paired!.preview(binding.chatId, "one")).toBeTruthy();
    expect(there.paired!.preview(reverseBinding.chatId, "back")).toBeUndefined();
  });

  it("keeps Computer access off plaintext listeners even if a host was provided", async () => {
    const { there } = await setup();
    const server = await startServer({ host: "127.0.0.1", port: 0, pairedComputer: there.paired!.host });
    cleanups.push(() => server.close());
    const client = await connect(server.url, { token: server.token });
    cleanups.push(() => client.close());
    expect(client.serverCapabilities.has("paired-computer")).toBe(false);
    expect(await client.request("computer.describe", {})).toEqual({ enabled: false });
    await expect(client.request("computer.open", { channel: randomUUID(), readOnly: false })).rejects.toThrow(/no Computer access/);
  });

  it("is opt-in, and disabling Computer Use clears the incoming grant", async () => {
    expect(normalizeComputerSettings({ allowPaired: true }).allowPaired).toBeFalsy();
    expect(normalizeComputerSettings({ enabled: true, allowPaired: "true" }).allowPaired).toBeFalsy();
    const { one, call, allowHere, allowThere } = await setup({ sharing: false });
    expect(await one.request("computer.describe", {})).toEqual({ enabled: false });
    expect(resultError(await call("list_apps"))).toBe("DISABLED");
    await expect(one.request("computer.open", { channel: randomUUID(), readOnly: false })).rejects.toThrow(/off/);
    expect(allowHere).not.toHaveBeenCalled();
    expect(allowThere).not.toHaveBeenCalled();
  });

  it("keeps grants socket-bound, validates input and enforces the destination's read-only ceiling", async () => {
    const { one, two, allowThere, disable } = await setup({ restricted: true });
    const channel = randomUUID();
    const invoke = { channel, tool: "click", args: { window: "m:101", x: 10, y: 20 } };
    await expect(one.request("computer.open", { channel: "../", readOnly: false })).rejects.toThrow(/channel/);
    await expect(one.request("computer.call", { ...invoke, args: { data: "a".repeat(1024 ** 2) } })).rejects.toThrow(/arguments/);
    expect(await one.request("computer.open", { channel, readOnly: false })).toEqual({ readOnly: true });
    expect(await one.request("computer.activity", { channel })).toMatchObject({ active: true });
    expect(await two.request("computer.activity", { channel })).toMatchObject({ active: false });
    expect(resultError(await two.request("computer.call", invoke))).toBe("UNAUTHORIZED");
    await two.request("computer.release", { channel });
    expect(resultError(await one.request("computer.call", invoke))).toBe("READ_ONLY");
    expect(resultError(await one.request("computer.call", { ...invoke, tool: "act_and_observe" }))).toBe("READ_ONLY");
    expect(resultError(await one.request("computer.call", { ...invoke, tool: "remote_computer" }))).toBe("UNKNOWN_TOOL");
    expect(resultError(await one.request("computer.call", { ...invoke, tool: "browser_upload" }))).toBe("UNKNOWN_TOOL");
    expect(resultError(await one.request("computer.call", { ...invoke, tool: "browser_tabs", args: { all: true } }))).toBe("UNAUTHORIZED");
    expect(allowThere).toHaveBeenCalledOnce();
    disable();
    expect(await one.request("computer.activity", { channel })).toMatchObject({ active: false });
    expect(resultError(await one.request("computer.call", invoke))).toBe("UNAUTHORIZED");
  });

  it("does not reuse local Always Allow decisions or reveal window titles before approval", async () => {
    const { call, allowThere } = await setup({ trusted: true });
    const windows = JSON.parse(first(await call("list_windows")));
    expect(windows.windows[0]).toMatchObject({ access: "ask", app_name: "TextEdit" });
    expect(windows.windows[0]).not.toHaveProperty("title");
    allowThere.mockResolvedValueOnce(false);
    expect(resultError(await call("get_window_state", { window: "m:101" }))).toBe("APP_DENIED");
    allowThere.mockResolvedValueOnce(false);
    expect(resultError(await call("browser_open", { url: "https://example.org" }))).toBe("SITE_DENIED");
    expect(allowThere).toHaveBeenCalledTimes(3);
  });

  it("requires approval here before it asks the other desktop", async () => {
    const { call, allowHere, allowThere } = await setup({ local: false });
    expect(resultError(await call("get_window_state", { window: "m:101" }))).toBe("STOPPED_BY_USER");
    expect(allowHere).toHaveBeenCalledOnce();
    expect(allowThere).not.toHaveBeenCalled();
  });

  it("fails closed if the destination denies a full-access origin", async () => {
    const { call, allowThere, here, there } = await setup({ host: false });
    const refused = await call("get_window_state", { window: "m:101" });
    expect(refused.isError).toBe(true);
    expect(first(refused)).toMatch(/declined/);
    expect(allowThere).toHaveBeenCalledOnce();
    expect(here.state().chats).toEqual([]);
    expect(there.state().chats).toEqual([]);
  });

  it("checks remote app and risky-step gates, scopes previews per target, and releases all hosts on Stop", async () => {
    const { here, there, binding, allowHere, allowThere, call } = await setup();
    const computers = await here.paired!.call(binding, "list_computers", {}, new AbortController().signal);
    expect(JSON.parse(first(computers)).computers).toMatchObject([
      { id: "one", platform: "macos", available: true }, { id: "two", platform: "macos", available: true },
    ]);
    const screen = await call("get_window_state", { window: "m:101" });
    expect(screen.content.at(-1)).toMatchObject({ type: "image" });
    expect(allowHere).toHaveBeenCalledOnce();
    expect(allowThere).toHaveBeenCalledTimes(2);
    expect(allowThere.mock.calls[1]?.[1]).toContain("TextEdit");
    const confirmation = await call("confirm_action", { allowed_by: "", category: "settings", summary: "Update preferences" });
    expect(JSON.parse(first(confirmation))).toMatchObject({ approved: true });
    expect(allowThere.mock.calls[2]?.[1]).toContain("Update preferences");
    expect((await call("list_windows", {}, "two")).isError).toBeFalsy();
    expect(here.paired!.preview(binding.chatId, "one")).toBeTruthy();
    expect(here.paired!.preview(binding.chatId, "two")).toBeUndefined();
    expect(here.paired!.preview("unrelated", "one")).toBeUndefined();
    expect(here.state().chats[0]?.pairedTargets).toHaveLength(2);
    expect(there.state().chats.filter((item) => item.pairedFrom)).toHaveLength(2);
    await here.stop(binding.chatId);
    expect(resultError(await call("list_windows"))).toBe("STOPPED_BY_USER");
    expect(here.paired!.preview(binding.chatId, "one")).toBeUndefined();
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
  });

  it("requires a separate live grant, hides frames during handoffs and closes one viewer on demand", async () => {
    const { call, here, there, binding, allowThere } = await setup();
    await call("get_window_state", { window: "m:101" });
    const viewer = randomUUID();
    const view = (action: string, id = viewer) => here.paired!.view(binding.chatId, "one", id, action);
    expect(await view("frame")).toEqual({ state: "ended" });
    allowThere.mockResolvedValueOnce(false);
    expect(await view("begin")).toEqual({ state: "denied" });
    expect(await view("frame")).toEqual({ state: "ended" });
    expect(await view("begin")).toEqual({ state: "active" });
    expect(allowThere).toHaveBeenLastCalledWith(expect.stringContaining("live view"), expect.any(String), "Share live view");
    expect(there.state().chats[0]?.pairedViewing).toBe(true);
    expect(await view("frame", randomUUID())).toEqual({ state: "ended" });
    expect(await view("frame")).toEqual({ state: "active", image: expect.any(String) });
    const id = there.state().chats[0]!.chatId;
    there.pause(id);
    expect(await view("frame")).toEqual({ state: "hidden" });
    there.resume(id);
    expect(await view("end")).toEqual({ state: "ended" });
    expect(there.state().chats[0]?.pairedViewing).toBeFalsy();
    expect(await view("frame")).toEqual({ state: "ended" });
    expect(await view("begin")).toEqual({ state: "active" });
    here.paired!.endOutgoing(binding.chatId, "one");
    expect(await view("frame")).toEqual({ state: "ended" });
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
  });

  it("discards an in-flight frame when a handoff begins, even if the host immediately hands back", async () => {
    const { call, here, there, binding, allowThere } = await setup();
    await call("get_window_state", { window: "m:101" });
    const viewer = randomUUID();
    const view = (action: string) => here.paired!.view(binding.chatId, "one", viewer, action);
    expect(await view("begin")).toEqual({ state: "active" });
    let complete!: () => void;
    const capture = vi.spyOn(there.service, "liveFrame").mockImplementationOnce(async () =>
      new Promise((resolve) => { complete = () => resolve({ image: Buffer.from("private"), width: 1, height: 1 }); }));
    const pending = view("frame");
    await expect.poll(() => capture.mock.calls.length).toBe(1);
    const done = await call("request_handoff", { window: "m:101", reason: "Please check the document" });
    expect(JSON.parse(first(done))).toMatchObject({ handed_back: true });
    expect(allowThere).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining("check the document"), "Hand back");
    complete();
    expect(await pending).toEqual({ state: "hidden" });
    expect(await view("end")).toEqual({ state: "ended" });
    capture.mockRestore();
  });

  it("drops pending live approvals on switch and isolates viewers by authenticated socket", async () => {
    const { one, two, there, allowThere } = await setup();
    const channel = randomUUID();
    await one.request("computer.open", { channel, readOnly: true });
    await one.request("computer.call", { channel, tool: "get_window_state", args: { window: "m:101" } });
    const viewer = randomUUID();
    let allow!: () => void;
    allowThere.mockImplementationOnce(() => new Promise<boolean>((resolve) => { allow = () => resolve(true); }));
    const pending = one.request("computer.view", { channel, viewer, action: "begin" });
    await expect.poll(() => allowThere.mock.calls.length).toBe(3);
    await one.request("computer.view", { channel, viewer, action: "end" });
    allow();
    expect(await pending).toEqual({ state: "ended" });
    expect(await one.request("computer.view", { channel, viewer, action: "frame" })).toEqual({ state: "ended" });
    expect(await one.request("computer.view", { channel, viewer, action: "begin" })).toEqual({ state: "active" });
    expect(await two.request("computer.view", { channel, viewer, action: "frame" })).toEqual({ state: "ended" });
    await one.close();
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
  });

  it("round-trips the agent's HTTP MCP tools over TLS and releases access on plan mode and detach", async () => {
    const { here, there } = await setup();
    const { config, token } = (await here.attach("chat-1", "ask"))!;
    here.agentStarted(token, process.pid);
    here.bindSession("session-1", "chat-1", token);
    let id = 0;
    async function rpc<T>(method: string, params = {}) {
      const response = await fetch(config.url!, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      });
      return ((await response.json()) as { result: T }).result;
    }
    const list = await rpc<{ tools: { name: string }[] }>("tools/list");
    expect(list.tools.map((item) => item.name)).toEqual(expect.arrayContaining([
      "list_computers", "remote_computer", "release_computer", "observe_ui", "act_and_observe",
    ]));
    const run = (tool: string, args: Record<string, unknown>) => rpc<ToolResult>("tools/call", {
      name: "remote_computer", arguments: { machine: "one", tool, arguments: args },
    });
    expect(here.holds("chat-1")).toBe(false);
    expect((await run("get_window_state", { window: "m:101" })).content.at(-1)).toMatchObject({ type: "image" });
    expect(here.holds("chat-1")).toBe(true);
    here.setMode("session-1", "plan");
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
    expect(resultError(await run("click", { window: "m:101", x: 50, y: 50 }))).toBe("READ_ONLY");
    expect((await run("list_windows", {})).isError).toBeFalsy();
    await here.detach("session-1");
    expect(resultError(await run("list_windows", {}))).toBe("UNAUTHORIZED");
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
  });

  it("holds the next step during Pause and honors Stop during an uncompleted approval", async () => {
    const { here, binding, allowHere, allowThere, call } = await setup();
    let resume!: () => void;
    allowHere.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resume = () => resolve(true); }));
    here.pause(binding.chatId);
    const result = call("list_windows");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(allowHere).not.toHaveBeenCalled();
    here.resume(binding.chatId);
    await expect.poll(() => allowHere.mock.calls.length).toBe(1);
    await here.stop(binding.chatId);
    expect(resultError(await result)).toBe("STOPPED_BY_USER");
    resume();
    expect(allowThere).not.toHaveBeenCalled();
  });

  it("lets the destination revoke one remote grant without interrupting a second desktop", async () => {
    const { here, there, call, binding } = await setup();
    await call("list_windows");
    await call("list_windows", {}, "two");
    const first = there.state().chats.find((entry) => entry.pairedFrom)!;
    await there.stop(first.chatId);
    expect(resultError(await call("list_windows"))).toBe("UNAUTHORIZED");
    expect((await call("list_windows", {}, "two")).isError).toBeFalsy();
    expect(here.state().chats.find((entry) => entry.chatId === binding.chatId)?.pairedTargets).toMatchObject([{ id: "two" }]);
    const released = await here.paired!.call(binding, "release_computer", { machine: "two" }, new AbortController().signal);
    expect(released.isError).toBeFalsy();
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
  });

  it("clears both sides and cached observations when the host rotates its token", async () => {
    const { here, there, server, binding, call } = await setup();
    expect((await call("get_window_state", { window: "m:101" })).isError).toBeFalsy();
    expect(here.paired!.preview(binding.chatId, "one")).toBeTruthy();
    expect(await here.paired!.view(binding.chatId, "one", randomUUID(), "begin")).toEqual({ state: "active" });
    server.setToken(randomUUID());
    await expect.poll(() => there.state().chats.filter((item) => item.pairedFrom)).toEqual([]);
    await expect.poll(() => here.paired!.preview(binding.chatId, "one")).toBeUndefined();
    expect(here.state().chats.flatMap((item) => item.pairedTargets ?? [])).toEqual([]);
  });

  it("drops pending grants and ignores late native approval on disconnect", async () => {
    const { one, there, allowThere } = await setup();
    let allow!: () => void;
    allowThere.mockImplementationOnce(() => new Promise<boolean>((resolve) => { allow = () => resolve(true); }));
    const pending = one.request("computer.open", { channel: randomUUID(), readOnly: false }).catch(() => undefined);
    await expect.poll(() => allowThere.mock.calls.length).toBe(1);
    await one.close();
    await pending;
    allow();
    await expect.poll(() => there.state().chats).toEqual([]);
  });
});
