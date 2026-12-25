// The Computer pane's side of Klein Computer against a real agent desktop:
// the live view's frame pump (rates for the open pane and the thumbnail, and
// none while Klein is hidden), the action events its ripple and highlight
// come from, Pause, Take over with the user's pointer and keys forwarded
// into the desktop, Hand back, and Pop out / Send back. Everything runs
// inside PR1's disposable test host, which stands in for the user's
// compositor: Pop out moves the desktop's window onto one of the test
// host's workspaces, never the user's, and the host guard fails the run if
// a test window was ever shown or focused on the real screen.
//
// Opt-in: KLEIN_GUI_TESTS=1 on Linux under Hyprland (`pnpm test:gui`).

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_COMPUTER_SETTINGS,
  findExecutable,
  Hypr,
  hostInstance,
  imageSize,
  listDesktopEntries,
  listInstances,
  reapOrphans,
} from "../../../../packages/computer/src/index.js";
import type { ComputerAction, ComputerSettings, DesktopEntry, PromptAnswer, ToolResult } from "../../../../packages/computer/src/index.js";
import { createScreenHost } from "@klein-kit/computer";
import type { Hypr as KleinHypr } from "@klein-kit/computer";
import { KleinComputer } from "../../src/main/computer.js";
import { RemoteControls } from "../../src/main/remote-control.js";
import type { ComputerFrame } from "../../src/shared/ipc.js";
import { decodeFrame, type RemoteHostMessage } from "../../src/shared/remote.js";
import { buildHelper, guiEnabled, has, startTestHost, waitFor } from "../../../../packages/computer/test/gui/harness.js";
import type { TestHost } from "../../../../packages/computer/test/gui/harness.js";
import { HostGuard } from "../../../../packages/computer/test/gui/host-guard.js";

const here = dirname(fileURLToPath(import.meta.url));
const inputLog = resolve(here, "../../../../packages/computer/test/gui/apps/input-log.py");
const metrics: Record<string, string> = {};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const CHAT = "pane-chat";

const text = (result: ToolResult) => (result.content[0] as { text: string }).text;
const json = <T = Record<string, unknown>>(result: ToolResult) => {
  if (result.isError) throw new Error(text(result));
  return JSON.parse(text(result)) as T;
};

describe.skipIf(!guiEnabled)("the Computer pane against a real agent desktop", () => {
  let guard: HostGuard;
  let host: TestHost;
  let klein: KleinComputer;
  let settings: ComputerSettings;
  let foot: DesktopEntry | undefined;
  let ready = false;
  let remote: RemoteControls | undefined;
  let window = "";
  let log = "";
  const frames: Array<ComputerFrame & { received: number }> = [];
  const actions: ComputerAction[] = [];
  /** The user answering every card at once; off where a test answers itself. */
  let autoAnswer = true;
  const call = (tool: string, args: Record<string, unknown> = {}) => klein.service.call({ chatId: CHAT }, tool, args);
  const entries = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  /** Frames that arrive over `ms` while the view is watched as given. */
  const framesOver = async (ms: number) => {
    const from = frames.length;
    await sleep(ms);
    return frames.slice(from);
  };

  beforeAll(async () => {
    guard = await HostGuard.start(new Hypr(hostInstance()!));
    host = await startTestHost();
    const helper = await buildHelper(join(host.dir, "native"));
    foot = (await listDesktopEntries()).find((entry) => entry.id === "foot");
    settings = { ...DEFAULT_COMPUTER_SETTINGS, enabled: true, allowTerminals: true, idleMinutes: 0 };
    klein = new KleinComputer({
      userData: host.dir,
      nativeDir: dirname(helper ?? join(host.dir, "native", "klein-input")),
      mcpScript: join(host.dir, "unused.mjs"),
      settings: () => settings,
      saveSettings: () => {},
      send: (event) => {
        if (event.type === "action") actions.push(event.action);
        if (event.type !== "prompt" || !autoAnswer) return;
        const answer: PromptAnswer = event.prompt.kind === "access" ? "chat" : event.prompt.kind === "action" ? "allow" : "done";
        queueMicrotask(() => klein.respond(event.prompt.id, answer));
      },
      sendFrame: (frame) => frames.push({ ...frame, received: Date.now() }),
      onPausedChange: () => {},
      runtimeDir: host.dir,
      remote: () => remote,
      service: { host: () => host.hypr as unknown as KleinHypr, homesDir: join(host.dir, "homes"), apps: async () => (foot ? [foot] : []) },
    });
    if (!foot || !helper || !(await has("python3")) || !(await has("wtype")) || !(await has("grim"))) return;
    log = join(host.dir, "pane-input.jsonl");
    const python = await findExecutable("python3");
    window = json<{ window: string }>(await call("launch_app", { app_id: "foot", args: [python!, inputLog, log] })).window;
    await waitFor("the logger", async () => (await entries()).some((entry) => entry.ready) || undefined);
    ready = true;
  });

  afterAll(async () => {
    await klein?.dispose();
    const testWindow = host ? (await host.realHost.clients()).find((entry) => entry.pid === host.pid) : undefined;
    await host?.stop();
    await reapOrphans();
    if (guard) {
      const problems = await guard.violations(testWindow ? [testWindow.address] : []);
      guard.stop();
      console.log(`\nComputer pane GUI metrics:\n${Object.entries(metrics).map(([k, v]) => `  ${k}: ${v}`).join("\n")}`);
      expect(problems).toEqual([]);
    }
  });

  it("pumps frames at the pane's rate, the thumbnail's, and not at all while Klein is hidden", async ({ skip }) => {
    if (!ready) skip();
    klein.watch({ chatId: CHAT, mode: "live", width: 920 }, CHAT);
    await waitFor("a first frame", async () => frames.length > 0 || undefined, 5000);
    const live = await framesOver(3000);
    const fps = live.length / 3;
    metrics["live view, pane open (920 px wide)"] = `${fps.toFixed(1)} fps, ${(live.reduce((sum, frame) => sum + frame.image.length, 0) / live.length / 1024).toFixed(0)} KiB a frame`;
    expect(fps).toBeGreaterThanOrEqual(8);
    expect(fps).toBeLessThanOrEqual(13);
    const last = live.at(-1)!;
    expect(last).toMatchObject({ chatId: CHAT, width: 1280, height: 800 });
    // Taken no wider than the pane shows it.
    expect(imageSize(Buffer.from(last.image))).toEqual({ width: 920, height: 575 });

    klein.watch({ chatId: CHAT, mode: "thumbnail", width: 144 }, CHAT);
    await sleep(1200);
    const thumbnail = await framesOver(4000);
    metrics["live view, thumbnail only"] = `${(thumbnail.length / 4).toFixed(2)} fps`;
    expect(thumbnail.length).toBeGreaterThanOrEqual(3);
    expect(thumbnail.length).toBeLessThanOrEqual(5);
    expect(imageSize(Buffer.from(thumbnail.at(-1)!.image))?.width).toBe(144);

    klein.setVisible(false);
    await sleep(1200);
    expect(await framesOver(2000)).toHaveLength(0);
    klein.setVisible(true);
    klein.watch(undefined, CHAT);
    await sleep(1200);
    expect(await framesOver(1500)).toHaveLength(0);
  });

  it("reports each action with where it happened, for the ripple, the highlight and the log", async ({ skip }) => {
    if (!ready) skip();
    const { size } = json<{ size: [number, number] }>(await call("get_window_state", { window, include_screenshot: false }));
    expect(json(await call("click", { window, x: 40, y: 30 }))).toMatchObject({ ok: true });
    const click = actions.findLast((action) => action.tool === "click")!;
    expect(click).toMatchObject({ chatId: CHAT, ok: true, text: "Clicked in Foot", point: { x: expect.any(Number), y: expect.any(Number) } });
    expect(click.rect).toMatchObject({ width: size[0], height: size[1] });
    expect(klein.log(CHAT).map((action) => action.text)).toEqual(expect.arrayContaining(["Opened Foot", "Looked at Foot", "Clicked in Foot"]));
  });

  it("holds the agent's next step while paused, and lets it go on resume", async ({ skip }) => {
    if (!ready) skip();
    klein.pause(CHAT);
    expect(klein.state().chats[0]).toMatchObject({ paused: true });
    let done = false;
    const held = call("press_key", { window, keys: "x" }).then((result) => ((done = true), result));
    await sleep(600);
    expect(done).toBe(false);
    klein.resume(CHAT);
    expect(json(await held)).toEqual({ ok: true });
  });

  it("forwards the user's pointer and keys after Take over, and makes the agent wait until Hand back", async ({ skip }) => {
    if (!ready) skip();
    const before = (await entries()).length;
    // The agent is waiting on something when the user takes over: that call ends.
    const inFlight = call("wait", { ms: 8000 });
    await sleep(200);
    let start = process.hrtime.bigint();
    await klein.takeOver(CHAT);
    metrics["take over"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
    expect(text(await inFlight)).toMatch(/^USER_HAS_CONTROL/);
    expect(klein.state().chats[0]).toMatchObject({ control: "user" });

    // The agent's next step waits for the user.
    let agentDone = false;
    const agentCall = call("type_text", { window, text: "agent" }).then((result) => ((agentDone = true), result));

    // The user clicks in the live view: a move, a press and a release, in desktop pixels.
    start = process.hrtime.bigint();
    klein.input(CHAT, { type: "move", x: 200, y: 150 });
    klein.input(CHAT, { type: "down", button: "left" });
    klein.input(CHAT, { type: "up", button: "left" });
    const press = await waitFor("the user's click", async () =>
      (await entries()).slice(before).find((entry) => entry.press === true && entry.button === 0),
    );
    metrics["user click through the live view (to the app)"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
    const grid = (await entries()).find((entry) => entry.size)!.size as [number, number];
    // foot fills the 1280x800 desktop: 200,150 is about this cell.
    expect(Math.abs(Number(press.col) - Math.round((200 / 1280) * grid[0]))).toBeLessThanOrEqual(2);
    expect(Math.abs(Number(press.row) - Math.round((150 / 800) * grid[1]))).toBeLessThanOrEqual(2);

    // And types, keys as the browser reports them.
    start = process.hrtime.bigint();
    for (const key of ["h", "é", "✓"]) klein.input(CHAT, { type: "key", key: { key } });
    klein.input(CHAT, { type: "key", key: { key: "Enter" } });
    const typed = await waitFor("the user's keys", async () => {
      const all = (await entries()).slice(before).flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : [])).join("");
      return all.includes("\r") ? all : undefined;
    });
    metrics["user typing 3 characters + Enter through the live view"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
    expect(typed).toBe("hé✓\r");
    expect(agentDone).toBe(false);

    await klein.handBack(CHAT);
    // Its step was planned before the user changed things: it is told to look again, not run.
    expect(text(await agentCall)).toMatch(/^USER_HAS_CONTROL: .*handed it back/);
    expect(klein.state().chats[0]).toMatchObject({ control: "agent" });
    expect(json(await call("press_key", { window, keys: "y" }))).toEqual({ ok: true });
  });

  it("answers a handoff when the user hands back after doing the step", async ({ skip }) => {
    if (!ready) skip();
    autoAnswer = false;
    try {
      const handoff = call("request_handoff", { reason: "Log in", window });
      await waitFor("the handoff card", async () => klein.pendingPrompts().find((prompt) => prompt.kind === "handoff"));
      // Taking over keeps the card (that is how the user does the step) ...
      await klein.takeOver(CHAT);
      await sleep(300);
      expect(klein.pendingPrompts()).toEqual([expect.objectContaining({ kind: "handoff", reason: "Log in" })]);
      // ... and handing back answers it.
      await klein.handBack(CHAT);
      expect(json(await handoff)).toMatchObject({ handed_back: true });
      expect(klein.pendingPrompts()).toEqual([]);

      // Answering the card itself ends the user's control just the same: the agent's next call runs.
      const again = call("request_handoff", { reason: "Log in again", window });
      const card = await waitFor("the second handoff card", async () => klein.pendingPrompts().find((prompt) => prompt.kind === "handoff"));
      await klein.takeOver(CHAT);
      klein.respond(card.id, "done");
      expect(json(await again)).toMatchObject({ handed_back: true });
      expect(json(await call("press_key", { window, keys: "y" }))).toEqual({ ok: true });
      expect(klein.state().chats[0]).toMatchObject({ control: "agent" });
    } finally {
      autoAnswer = true;
    }
  });

  it("finds the desktop's own compositor for a phone to open, never the user's", async ({ skip }) => {
    if (!ready) skip();
    const target = (await klein.agentScreen(CHAT))!;
    expect(target.nested).toBe(true);
    const { WAYLAND_DISPLAY, HYPRLAND_INSTANCE_SIGNATURE } = target.env!;
    const nested = (await listInstances()).find((entry) => entry.instance === HYPRLAND_INSTANCE_SIGNATURE)!;
    expect(nested.wl_socket).toBe(WAYLAND_DISPLAY);
    expect([hostInstance()!, host.hypr.instance]).not.toContain(HYPRLAND_INSTANCE_SIGNATURE);
    expect((await new Hypr(nested.instance).clients()).map((client) => client.class)).toContain("foot");
    expect(await klein.agentScreen("another-chat")).toBeUndefined();
  });

  it("lets a phone do a handed-off step on the agent's desktop, and hands it back", async ({ skip }) => {
    const helper = process.env["KLEIN_SCREEN_HELPER"] ?? join(host.dir, "native", "klein-screen");
    if (!ready || !existsSync(helper)) skip();
    autoAnswer = false;
    remote = new RemoteControls({
      screen: createScreenHost({ helper, platform: "linux", log: (line) => console.log("klein-screen:", line) }),
      name: () => "test", enabled: () => true, saveEnabled: () => {},
      agent: {
        target: (chatId) => klein.agentScreen(chatId),
        take: (chatId) => klein.takeOver(chatId),
        release: (chatId) => void klein.handBack(chatId),
      },
    });
    const phone = { address: "test", readOnly: () => false, signal: new AbortController().signal };
    try {
      const waiting = klein.call({ chatId: CHAT, readOnly: false, fullAccess: false }, "request_handoff", { reason: "Type it", window }, new AbortController().signal);
      const [handoff] = await waitFor("the handoff", async () => remote!.handoffs().length ? remote!.handoffs() : undefined);
      // Only ever the nested desktop: this test must not open the real screen.
      expect(handoff!.target).toBe("agent");
      const { channel, computer } = await remote.open(phone, { computer: "self", handoff: handoff!.id, device: "Test phone" });
      expect(computer.available).toBe(true);
      const messages: RemoteHostMessage[] = [];
      const pictures: Uint8Array[] = [];
      channel.start({
        message: (message) => messages.push(message),
        video: (frame) => { pictures.push(frame); channel.message({ t: "ack", seq: decodeFrame("v", frame)!.seq }); },
        end: (reason) => messages.push({ t: "end", reason }),
        buffered: () => 0,
      });
      await waitFor("a picture", async () => pictures.length > 0 || undefined);
      expect(messages[0]).toMatchObject({ t: "hello", platform: "linux", viewOnly: false });
      expect(decodeFrame("v", pictures[0]!)!.keyframe).toBe(true);
      await waitFor("the desktop to be the user's", async () => klein.state().chats[0]?.control === "user" || undefined);
      const before = (await entries()).length;
      const start = process.hrtime.bigint();
      channel.message({ t: "text", id: 1, text: "hé✓", enter: true });
      const typed = await waitFor("what the phone typed", async () => {
        const all = (await entries()).slice(before).flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : [])).join("");
        return all.includes("\r") ? all : undefined;
      });
      metrics["a phone typing 3 characters + Enter"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
      expect(typed).toBe("hé✓\r");
      expect(messages).toContainEqual({ t: "typed", id: 1, ok: true });
      expect(remote.answer(phone, { handoff: handoff!.id, answer: "done", note: "typed it" })).toEqual({ accepted: true });
      expect(JSON.stringify((await waiting).content)).toContain("typed it");
      expect(messages.at(-1)).toEqual({ t: "end", reason: "handoff-ended" });
      await waitFor("the agent to have it back", async () => klein.state().chats[0]?.control === "agent" || undefined);
    } finally {
      autoAnswer = true;
      await remote.dispose();
    }
  });

  it("pops the desktop out onto a workspace of its host and sends it back, without following it", async ({ skip }) => {
    if (!ready) skip();
    const hostWindow = async () => (await host.hypr.clients()).find((client) => client.class === "aquamarine");
    const before = await host.hypr.activeWorkspace();
    const hidden = await hostWindow();
    expect(hidden?.workspace.name).toMatch(/^special:kleinagent-/);

    let start = process.hrtime.bigint();
    expect(await klein.popOut(CHAT, 3)).toBe(3);
    metrics["pop out"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
    const shown = await waitFor("the window on workspace 3", async () => {
      const client = await hostWindow();
      return client?.workspace.name === "3" ? client : undefined;
    });
    expect(shown.address).toBe(hidden!.address);
    // follow = false: the host's view stayed where it was.
    expect((await host.hypr.activeWorkspace()).name).toBe(before.name);
    expect(klein.state().chats[0]?.desktop).toMatchObject({ poppedOut: 3 });
    // It takes focus now that it is the user's to use (no_focus lifted).
    await host.hypr.dispatch("focus", { workspace: "3" });
    await host.hypr.dispatch("focus", { window: `address:${shown.address}` });
    expect((await host.hypr.activeWindow())?.address).toBe(shown.address);
    // It is the user's while it is out: the agent's calls wait, looking included.
    expect(klein.state().chats[0]).toMatchObject({ control: "user" });
    let agentDone = false;
    const agentCall = call("press_key", { window, keys: "z" }).then((result) => ((agentDone = true), result));
    await sleep(400);
    expect(agentDone).toBe(false);

    start = process.hrtime.bigint();
    await klein.sendBack(CHAT);
    metrics["send back"] = `${(Number(process.hrtime.bigint() - start) / 1e6).toFixed(0)} ms`;
    const back = await waitFor("the window back on its hidden workspace", async () => {
      const client = await hostWindow();
      return client?.workspace.name.startsWith("special:kleinagent-") ? client : undefined;
    });
    expect(back.address).toBe(shown.address);
    expect(klein.state().chats[0]?.desktop?.poppedOut).toBeUndefined();
    // Sent back, the agent has it again and is told to look first.
    expect(klein.state().chats[0]).toMatchObject({ control: "agent" });
    expect(text(await agentCall)).toMatch(/^USER_HAS_CONTROL: .*handed it back/);
    expect(json(await call("press_key", { window, keys: "z" }))).toEqual({ ok: true });
    // Unfocusable again: focusing it does nothing.
    await host.hypr.dispatch("focus", { window: `address:${back.address}` }).catch(() => undefined);
    expect((await host.hypr.activeWindow())?.address).not.toBe(back.address);
  });
});
