// Remote control's rules, against a screen that isn't there and real TLS
// servers on loopback. No real display, input or user data.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import WS from "ws";
import { connect, type RemoteScreen } from "@klein-kit/client";
import { startServer, type RemoteClient, type RemoteSink } from "@klein-kit/server";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

import { ConnectionRegistry } from "../src/main/connections.js";
import { RemoteControls, type RemoteControlsOptions } from "../src/main/remote-control.js";
import { loadScreenHost, registerRemoteIpc, remoteLog, RemoteViewers } from "../src/main/remote-ipc.js";
import { PairedScreens } from "../src/main/remote-peers.js";
import { WorkspaceStore, removeProfile } from "./stores.js";
import { createTlsIdentity } from "../src/main/tls-identity.js";
import { decodeFrame, type RemoteEvent, type RemoteFrame, type RemoteHostMessage, type RemoteLogEntry } from "../src/shared/remote.js";
import { decodeRemoteVideo, encodeRemoteVideo } from "@klein-kit/protocol";
import { createScreenHost } from "./fixtures/screen-host.mjs";

const SECRET = "hunter2 correct horse";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function controls(extra: Partial<RemoteControlsOptions> = {}, on = true) {
  const saved = { enabled: on };
  const screen = createScreenHost();
  const started = vi.fn();
  const states = vi.fn();
  const log: RemoteLogEntry[] = [];
  const remote = new RemoteControls({
    screen, name: () => "Mac mini", enabled: () => saved.enabled, saveEnabled: (enabled) => { saved.enabled = enabled; },
    onStarted: started, onState: states, log: { read: () => [], write: (entries) => { log.splice(0, log.length, ...structuredClone(entries)); } },
    ...extra,
  });
  cleanups.push(() => remote.dispose());
  return { remote, screen, saved, started, states, log };
}

function device(options: { readOnly?: () => boolean } = {}) {
  const abort = new AbortController();
  const client: RemoteClient = { address: "100.64.0.7", readOnly: options.readOnly ?? (() => false), signal: abort.signal };
  return { client, abort };
}

function sink() {
  const messages: RemoteHostMessage[] = [];
  const frames: Uint8Array[] = [];
  const out: RemoteSink = {
    video: (frame) => { frames.push(frame); }, message: (message) => { messages.push(message); }, buffered: () => 0,
    end: (reason, message) => { messages.push({ t: "end", reason, ...(message !== undefined ? { message } : {}) }); },
  };
  return { out, messages, frames, get ended() { const last = messages.at(-1); return last?.t === "end" ? last.reason : undefined; } };
}

const open = (remote: RemoteControls, client: RemoteClient, extra: Partial<Parameters<RemoteControls["open"]>[1]> = {}) =>
  remote.open(client, { computer: "self", device: "iPhone", ...extra });

describe("the owner's consent", () => {
  it("is off until turned on, and says how", async () => {
    const { remote, screen } = controls({}, false);
    const { computers } = await remote.list();
    expect(computers).toEqual([expect.objectContaining({ id: "self", available: false, unavailable: "off", message: expect.stringContaining("Settings") })]);
    await expect(open(remote, device().client)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(() => remote.answer(device().client, { handoff: "x", answer: "done" })).toThrow(/off/);
    expect(screen.opened).toHaveLength(0);
  });

  it("ends every session the moment it is turned off", async () => {
    const { remote, screen } = controls();
    const out = sink();
    (await open(remote, device().client)).channel.start(out.out);
    remote.setEnabled(false);
    expect(out.ended).toBe("off");
    expect(screen.sessions[0]!.closed).toBe("off");
    expect(remote.state()).toEqual({ enabled: false, controllers: [] });
  });

  it("doesn't let a device in that asked just before it was turned off", async () => {
    const { remote, screen } = controls();
    const opening = open(remote, device().client);
    remote.setEnabled(false);
    await expect(opening).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(screen.sessions.every((session) => session.closed !== undefined)).toBe(true);
  });

  it("survives a restart, and no settings patch reaches it", () => {
    const dir = mkdtempSync(join(tmpdir(), "klein-remote-"));
    cleanups.push(() => removeProfile(dir));
    const store = new WorkspaceStore(dir);
    expect(store.remoteControl()).toBe(false);
    // What a paired phone's settings.update and imports all end in.
    store.saveSettings({ ...store.settings(), remoteControl: true, computer: { ...store.settings().computer, remoteControl: true } } as never);
    expect(store.remoteControl()).toBe(false);
    expect(new WorkspaceStore(dir).remoteControl()).toBe(false);
    store.setRemoteControl(true);
    expect(new WorkspaceStore(dir).remoteControl()).toBe(true);
  });

  it("is turned on by the window's own channel and nothing else in Klein", () => {
    const root = fileURLToPath(new URL("../src", import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name) && statSync(join(root, name)).isFile());
    const users = (pattern: RegExp) => files.filter((name) => pattern.test(readFileSync(join(root, name), "utf8"))).map((name) => name.replaceAll("\\", "/")).sort();
    expect(users(/setRemoteControl\(/)).toEqual(["main/main.ts", "main/store.ts"]);
    expect(readFileSync(join(root, "main/main.ts"), "utf8").match(/setRemoteControl\(/g)).toHaveLength(1);
    expect(users(/(handle|call|invoke)\("remote:set-access"/)).toEqual(["main/remote-ipc.ts", "preload.ts"]);
    expect(users(/remote\.setAccess\(/)).toEqual(["renderer/remote-settings.tsx"]);
    expect(users(/setPairedAccess\(/)).toEqual(["main/main.ts", "main/paired-access.ts"]);
  });

  it("explains why the screen can't be shown", async () => {
    const screen = createScreenHost({ status: { available: false, unavailable: "permission", message: "Allow Screen Recording." } });
    const { remote } = controls({ screen });
    expect((await remote.list()).computers[0]).toMatchObject({ available: false, unavailable: "permission", message: "Allow Screen Recording." });
    await expect(open(remote, device().client)).rejects.toThrow("Allow Screen Recording.");
    const { remote: none } = controls({ screen: undefined });
    expect((await none.list()).computers[0]).toMatchObject({ available: false, unavailable: "unsupported" });
  });
});

describe("one device at a time", () => {
  it("gives the screen to the newest, once it is really there", async () => {
    const { remote, screen } = controls();
    const one = sink(), two = sink();
    (await open(remote, device().client)).channel.start(one.out);
    const second = await open(remote, device().client, { device: "iPad" });
    expect(one.ended).toBeUndefined();
    second.channel.start(two.out);
    expect(one.ended).toBe("replaced");
    expect(screen.sessions.map((session) => session.closed)).toEqual(["replaced", undefined]);
    expect(remote.state().controllers.map((entry) => entry.device)).toEqual(["iPad"]);
    second.channel.message({ t: "key", code: "KeyA", down: true });
    expect(screen.sessions[1]!.got).toEqual([{ t: "key", code: "KeyA", down: true }]);
  });

  it("lets one that only watches stay, and passes on none of its input", async () => {
    const { remote, screen } = controls();
    const watching = sink(), typing = sink();
    const watcher = await open(remote, device().client, { viewOnly: true, device: "iPad" });
    watcher.channel.start(watching.out);
    (await open(remote, device().client)).channel.start(typing.out);
    expect(watching.ended).toBeUndefined();
    expect(remote.state().controllers.map(({ device: name, viewOnly }) => [name, viewOnly])).toEqual([["iPad", true], ["iPhone", false]]);
    watcher.channel.message({ t: "text", id: 1, text: "no" });
    watcher.channel.message({ t: "ack", seq: 1 });
    expect(screen.sessions[0]!.got).toEqual([{ t: "ack", seq: 1 }]);
    expect(screen.opened[0]!.viewOnly).toBe(true);
  });

  it("stops passing input on when the server becomes read-only", async () => {
    const { remote, screen } = controls();
    let readOnly = false;
    const opened = await open(remote, device({ readOnly: () => readOnly }).client);
    opened.channel.start(sink().out);
    opened.channel.message({ t: "wake" });
    readOnly = true;
    opened.channel.message({ t: "lock" });
    expect(screen.sessions[0]!.got).toEqual([{ t: "wake" }]);
  });

  it("ends with the device's connection", async () => {
    const { remote, screen } = controls();
    const { client, abort } = device();
    (await open(remote, client)).channel.start(sink().out);
    abort.abort();
    expect(screen.sessions[0]!.closed).toBe("closed");
    expect(remote.state().controllers).toEqual([]);
  });
});

describe("the person at this computer", () => {
  it("hears who got in, sees them, and can stop one or all", async () => {
    const { remote, started, states } = controls();
    const watcher = sink(), typing = sink();
    (await open(remote, device().client, { viewOnly: true, device: "iPad\n\u202eevil" })).channel.start(watcher.out);
    const opened = await open(remote, device().client);
    expect(started).toHaveBeenCalledTimes(1);
    opened.channel.start(typing.out);
    expect(started.mock.calls.map(([entry]) => entry.device)).toEqual(["iPadevil", "iPhone"]);
    expect(states).toHaveBeenLastCalledWith(remote.state());
    remote.stop(remote.state().controllers[0]!.id);
    expect([watcher.ended, typing.ended]).toEqual(["stopped", undefined]);
    remote.stop();
    expect(typing.ended).toBe("stopped");
  });

  it("isn't told again about a phone that only changed networks", async () => {
    const { remote, started } = controls();
    const first = device();
    (await open(remote, first.client)).channel.start(sink().out);
    first.abort.abort();
    (await open(remote, device().client)).channel.start(sink().out);
    expect(started).toHaveBeenCalledTimes(1);
    expect(remote.state().controllers).toHaveLength(1);
    (await open(remote, device().client, { device: "iPad" })).channel.start(sink().out);
    expect(started).toHaveBeenCalledTimes(2);
  });

  it("is told about another phone of the same name", async () => {
    const { remote, started } = controls();
    const visit = async (extra: object, address = "100.64.0.7") => {
      const { client, abort } = device();
      (await open(remote, { ...client, address }, extra)).channel.start(sink().out);
      abort.abort();
      return started.mock.calls.length;
    };
    expect(await visit({ deviceId: "a" })).toBe(1);
    // Its own, back from another network.
    expect(await visit({ deviceId: "a" }, "100.64.0.8")).toBe(1);
    expect(await visit({ deviceId: "b" })).toBe(2);
    // One that says no more than its name is known by its address.
    expect(await visit({})).toBe(3);
    expect(await visit({})).toBe(3);
    expect(await visit({}, "100.64.0.9")).toBe(4);
    expect(JSON.stringify(started.mock.calls)).not.toContain("deviceId");
  });

  it("keeps when and which device, never what", async () => {
    const dir = mkdtempSync(join(tmpdir(), "klein-remote-"));
    cleanups.push(() => removeProfile(dir));
    const file = join(dir, "remote-control.json");
    const { remote } = controls({ log: remoteLog(file) });
    const opened = await open(remote, device().client);
    opened.channel.start(sink().out);
    opened.channel.message({ t: "text", id: 1, text: SECRET, secret: true });
    opened.channel.message({ t: "unlock", id: 2, password: SECRET });
    opened.channel.close();
    await vi.waitFor(() => expect(remoteLog(file).read()[0]?.endedAt).toBeTypeOf("number"));
    expect(remoteLog(file).read()).toEqual([
      { at: expect.any(Number), endedAt: expect.any(Number), device: "iPhone", address: "100.64.0.7", screen: "Mac mini" },
    ]);
    for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name), "utf8")).not.toContain("hunter2");
    expect(JSON.stringify(await remote.overview())).not.toContain("hunter2");
  });
});

describe("handoffs", () => {
  const info = { id: "h1", sessionId: "chat", computer: "self", reason: "Type the sudo password", target: "screen" as const };

  it("are listed, opened, answered once, and end their session", async () => {
    const { remote } = controls();
    const settle = vi.fn(() => true);
    const changed = vi.fn();
    remote.onHandoffs(changed);
    const withdraw = remote.offer(info, settle)!;
    expect((await remote.list()).handoffs).toEqual([expect.objectContaining({ ...info, computerName: "Mac mini" })]);
    const second = remote.offer({ ...info, id: "h2" }, settle);
    expect(remote.handoffs().map(({ id }) => id)).toEqual(["h1"]);
    const out = sink();
    const opened = await open(remote, device().client, { handoff: "h1" });
    expect(opened.handoff).toMatchObject({ id: "h1" });
    opened.channel.start(out.out);
    expect(remote.handoffs()[0]!.active).toBe(true);
    expect(remote.answer(device().client, { handoff: "h1", answer: "done", note: "  typed it " })).toEqual({ accepted: true });
    expect(settle).toHaveBeenCalledWith("done", "typed it");
    withdraw();
    expect(out.ended).toBe("handoff-ended");
    // The chat's next step, one at a time.
    expect(remote.handoffs().map(({ id }) => id)).toEqual(["h2"]);
    second();
    expect(remote.handoffs()).toEqual([]);
    expect(remote.answer(device().client, { handoff: "h1", answer: "done" })).toEqual({ accepted: false });
    await expect(open(remote, device().client, { handoff: "h1" })).rejects.toThrow(/finished/);
    expect(changed.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("stay on their own computer and aren't shown while remote control is off", async () => {
    const { remote } = controls();
    remote.offer({ ...info, computer: "studio" }, () => true);
    await expect(open(remote, device().client, { handoff: "h1" })).rejects.toThrow(/another computer/);
    remote.setEnabled(false);
    expect(remote.handoffs()).toEqual([]);
  });

  it("open an agent's own desktop, which waits while the user has it", async () => {
    const take = vi.fn(async () => {}), release = vi.fn();
    const { remote, screen } = controls({ agent: { target: async () => ({ nested: true, env: { WAYLAND_DISPLAY: "wayland-9" } }), take, release } });
    const withdraw = remote.offer({ ...info, target: "agent" }, () => true)!;
    const real = sink(), nested = sink();
    (await open(remote, device().client)).channel.start(real.out);
    (await open(remote, device().client, { handoff: "h1" })).channel.start(nested.out);
    expect(screen.opened[1]).toMatchObject({ nested: true, env: { WAYLAND_DISPLAY: "wayland-9" } });
    expect(real.ended).toBeUndefined();
    expect(take).toHaveBeenCalledWith("chat");
    expect(remote.state().controllers[1]).toMatchObject({ agentDesktop: true });
    withdraw();
    expect(nested.ended).toBe("handoff-ended");
    await vi.waitFor(() => expect(release).toHaveBeenCalledWith("chat"));
  });

  it("give the agent its desktop back when they end without an answer, though the device had left before", async () => {
    let told = () => {};
    const take = vi.fn(() => new Promise<void>((resolve) => { told = resolve; })), release = vi.fn();
    const { remote } = controls({ agent: { target: async () => ({ nested: true }), take, release } });
    const withdraw = remote.offer({ ...info, target: "agent" }, () => true);
    const opened = await open(remote, device().client, { handoff: "h1" });
    opened.channel.start(sink().out);
    opened.channel.close();
    withdraw();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Not before it was told to wait, or it would wait for ever.
    expect(release).not.toHaveBeenCalled();
    told();
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    remote.offer({ ...info, target: "agent" }, () => true)();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it("reads the video header as the protocol writes it, without the buffer around it", () => {
  const data = new Uint8Array([0, 0, 0, 1, 9]);
  const wire = encodeRemoteVideo({ seq: 0xfffffffe, keyframe: true, time: 5, width: 1280, height: 800, data });
  const pool = new Uint8Array(4096);
  pool.set(wire, 100);
  const view = pool.subarray(100, 100 + wire.length);
  const frame = decodeFrame("v", view)!;
  expect(frame).toEqual({ viewer: "v", seq: decodeRemoteVideo(view)!.seq, keyframe: true, data });
  expect(frame.data.buffer.byteLength).toBe(5);
  expect(decodeFrame("v", wire.subarray(0, 16))).toBeUndefined();
  expect(decodeFrame("v", new Uint8Array(20))).toBeUndefined();
});

it("takes a stand-in screen only when Klein runs from source", async () => {
  const env = { KLEIN_SCREEN_HOST: fileURLToPath(new URL("./fixtures/screen-host.mjs", import.meta.url)) };
  const stand = await loadScreenHost({ helper: undefined, platform: "win32" }, false, env);
  expect((await stand!.status()).displays[0]?.name).toBe("Studio Display");
  const real = await loadScreenHost({ helper: undefined, platform: "win32" }, true, env);
  expect((await real!.status()).available).toBe(false);
});

// ---- between computers ------------------------------------------------------------

/** Two computers, each with its own server, paired with each other. */
async function pair() {
  const registries: Partial<Record<"near" | "far", ConnectionRegistry>> = {};
  const make = async (name: "near" | "far") => {
    const side = controls({ name: () => name, peers: new PairedScreens(() => registries[name]!) });
    const server = await startServer({ host: "127.0.0.1", port: 0, tls: await createTlsIdentity(), remoteControl: side.remote });
    cleanups.push(() => server.close());
    return { ...side, server };
  };
  const near = await make("near"), far = await make("far");
  const register = (name: "near" | "far", id: string, { server }: typeof far) => {
    const peers = new ConnectionRegistry({
      servers: () => [{ id, label: id, url: server.url, encrypted: false, token: server.token, fingerprint: server.certFingerprint }],
      serverToken: () => server.token,
    } as unknown as WorkspaceStore, "This computer", () => {});
    cleanups.push(() => peers.disposeAll());
    registries[name] = peers;
    return peers.require(id).client!();
  };
  await register("near", "studio", far);
  await register("far", "back", near);
  const phone = await connect(near.server.url, { token: near.server.token, fingerprint: near.server.certFingerprint!, webSocket: (url, init) => new WS(url, init.protocols, init as WS.ClientOptions) as never });
  cleanups.push(() => phone.close());
  return { near, far, phone };
}

function watch(screen: RemoteScreen) {
  const messages: RemoteHostMessage[] = [];
  const frames: Uint8Array[] = [];
  screen.onMessage((message) => messages.push(message));
  screen.onVideo((frame) => frames.push(frame));
  screen.onClose(() => {});
  return { messages, frames };
}

describe("a paired computer's screen", () => {
  it("reaches a phone through this one, acks and all, and names it at both ends", async () => {
    const { near, far, phone } = await pair();
    const { computers } = await phone.request("remote.list", {});
    // The far one relays "back" here; that must not come round again.
    expect(computers.map(({ id, available }) => [id, available])).toEqual([["self", true], ["studio", true]]);
    const screen = await phone.openRemoteScreen({ computer: "studio", device: "iPhone" });
    const seen = watch(screen);
    await vi.waitFor(() => expect(seen.messages[0]?.t).toBe("hello"));
    expect(near.screen.sessions).toHaveLength(0);
    expect(near.remote.state().controllers).toEqual([expect.objectContaining({ device: "iPhone", through: "studio" })]);
    expect(far.remote.state().controllers).toEqual([expect.objectContaining({ device: "iPhone via near" })]);

    const there = far.screen.sessions[0]!;
    const wire = encodeRemoteVideo({ seq: 1, keyframe: true, time: 0, width: 2, height: 2, data: randomBytes(200_000) });
    there.sink.video(wire);
    await vi.waitFor(() => expect(seen.frames).toHaveLength(1));
    expect(Buffer.from(seen.frames[0]!).equals(Buffer.from(wire))).toBe(true);
    // Nothing on the way answers for the phone.
    expect(there.got).toEqual([]);
    screen.send({ t: "ack", seq: 1 });
    screen.send({ t: "text", id: 4, text: SECRET, secret: true });
    await vi.waitFor(() => expect(there.got).toEqual([{ t: "ack", seq: 1 }, { t: "text", id: 4, text: SECRET, secret: true }]));
    await vi.waitFor(() => expect(seen.messages).toContainEqual({ t: "typed", id: 4, ok: true }));

    near.remote.stop();
    await vi.waitFor(() => expect(seen.messages.at(-1)).toMatchObject({ t: "end", reason: "stopped" }));
    await vi.waitFor(() => expect(far.remote.state().controllers).toEqual([]));
    expect(there.closed).toBeDefined();
  });

  it("can't spoil a phone's list, whatever its own answer looks like", async () => {
    const { near, far, phone } = await pair();
    const says = async (answer: unknown) => {
      vi.spyOn(far.remote, "list").mockResolvedValue({ computers: answer, handoffs: [] } as never);
      return (await phone.request("remote.list", {})).computers.slice(1);
    };
    const host = far.server.certFingerprint;
    expect(await says([{ id: "self", name: "x", available: "yes" }])).toEqual([]);
    expect(await says({ a: 1 })).toEqual([]);
    expect(await says([null])).toEqual([]);
    expect(await says([{ id: "self", name: "x", available: false, locked: "no", platform: 7, unavailable: "x", message: { a: 1 }, host: "mine", more: 1 }]))
      .toEqual([{ id: "studio", name: "studio", host, available: false }]);
    expect(await near.remote.peers()).toHaveLength(1);
  });

  it("knows two phones of the same name apart there, too, without passing on their ids", async () => {
    const { far, phone } = await pair();
    const opening = vi.spyOn(far.remote, "open");
    for (const deviceId of ["a", "b", "a"]) {
      const screen = await phone.openRemoteScreen({ computer: "studio", device: "iPhone", deviceId });
      const { messages } = watch(screen);
      await vi.waitFor(() => expect(messages).toHaveLength(1));
      screen.close();
      await vi.waitFor(() => expect(far.remote.state().controllers).toEqual([]));
    }
    expect(far.started).toHaveBeenCalledTimes(2);
    const ids = opening.mock.calls.map(([, { deviceId }]) => deviceId!);
    expect(ids[0]).toBe(ids[2]);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids).not.toContain("a");
  });

  it("isn't opened again for a step that is already answered", async () => {
    const { near, far } = await pair();
    const step = { id: "h1", sessionId: "chat", computer: "studio", reason: "Unlock it", target: "screen" as const };
    const first = near.remote.offer(step, () => true);
    // The chat's second step is only on its card, and has a screen all the same.
    const second = near.remote.offer({ ...step, id: "h2" }, () => true);
    const out = sink();
    (await near.remote.view("studio", { handoff: "h2" })).start(out.out);
    second();
    expect(out.ended).toBe("handoff-ended");
    await expect(near.remote.view("studio", { handoff: "h2" })).rejects.toThrow(/finished/);
    first();
    await vi.waitFor(() => expect(far.remote.state().controllers).toEqual([]));
  });

  it("isn't relayed while this computer's own setting is off, or theirs is", async () => {
    const { near, far, phone } = await pair();
    far.remote.setEnabled(false);
    expect((await phone.request("remote.list", {})).computers.map(({ id }) => id)).toEqual(["self"]);
    await expect(phone.openRemoteScreen({ computer: "studio" })).rejects.toThrow(/off/);
    far.remote.setEnabled(true);
    near.remote.setEnabled(false);
    await expect(phone.openRemoteScreen({ computer: "studio" })).rejects.toThrow(/off/);
    expect(far.screen.opened).toHaveLength(0);
  });

  it("can't be relayed twice", async () => {
    const { near } = await pair();
    // What a paired computer offers is only ever its own screen.
    expect((await near.remote.peers()).map(({ id }) => id)).toEqual(["studio"]);
    await expect(near.remote.view("back", {})).rejects.toThrow(/connected/);
  });

  it("opens in this window with only their setting, and closes with it", async () => {
    const { near, far } = await pair();
    near.remote.setEnabled(false);
    const events: RemoteEvent[] = [];
    const frames: RemoteFrame[] = [];
    const viewers = new RemoteViewers(() => near.remote, (event) => events.push(event), (frame) => frames.push(frame));
    const handlers = new Map<string, (event: unknown, data: any) => unknown>();
    const register = (channel: string, listener: (event: unknown, data: any) => unknown) => { handlers.set(channel, listener); };
    registerRemoteIpc({ handle: register, on: register }, () => near.remote, viewers, {
      get: () => ({ work: false, screen: false, agents: false }), set: async () => {},
    });
    const call = (channel: string, data?: unknown) => handlers.get(channel)!(undefined, data);
    expect(await call("remote:computers")).toEqual([expect.objectContaining({ id: "studio", available: true })]);
    await call("remote:open", { viewer: "v1", computer: "studio" });
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "message", viewer: "v1", message: { t: "hello" } }));
    expect(far.remote.state().controllers).toEqual([expect.objectContaining({ device: "Klein on near" })]);
    // This window's own viewer isn't a visitor here.
    expect(near.remote.state().controllers).toEqual([]);
    const there = far.screen.sessions[0]!;
    there.sink.video(encodeRemoteVideo({ seq: 7, keyframe: false, time: 0, width: 2, height: 2, data: new Uint8Array([1, 2, 3]) }));
    await vi.waitFor(() => expect(frames).toEqual([{ viewer: "v1", seq: 7, keyframe: false, data: new Uint8Array([1, 2, 3]) }]));
    call("remote:send", { viewer: "v1", message: { t: "ack", seq: 7 } });
    await vi.waitFor(() => expect(there.got).toEqual([{ t: "ack", seq: 7 }]));
    viewers.closeAll();
    await vi.waitFor(() => expect(there.closed).toBeDefined());
  });

  it("tells an agent why a computer can't be handed over", async () => {
    const { near, far } = await pair();
    expect(await near.remote.destination(undefined)).toEqual({ computer: "self", name: "near" });
    expect(await near.remote.destination("studio")).toEqual({ computer: "studio", name: "studio" });
    expect(await near.remote.destination("nope")).toEqual({ reason: expect.stringContaining("list_computers") });
    far.remote.setEnabled(false);
    expect(await near.remote.destination("studio")).toEqual({ reason: expect.stringContaining("Settings → Machines") });
    near.remote.setEnabled(false);
    expect(await near.remote.destination(undefined)).toEqual({ reason: expect.stringContaining("off") });
  });
});
