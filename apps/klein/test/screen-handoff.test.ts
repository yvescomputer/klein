// hand_off_screen and request_handoff, from the agent's call to the user's
// answer, on this computer or on a phone. Nothing here reaches a real desktop.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resultError, type ToolResult } from "@klein-kit/computer";
import { DEFAULT_COMPUTER_SETTINGS } from "@klein-kit/computer/settings";
import { KleinComputer, type ComputerHostOptions } from "../src/main/computer.js";
import { RemoteControls } from "../src/main/remote-control.js";
import { SCREEN_TOOL } from "../src/main/screen-handoff.js";
import type { ComputerEvent, ComputerPrompt } from "../src/shared/ipc.js";
import { createScreenHost } from "./fixtures/screen-host.mjs";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const phone = { address: "100.64.0.7", readOnly: () => false, signal: new AbortController().signal };
const body = (result: ToolResult) => JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;

async function setup({ remoteOn = true, enabled = false, extra = {} }: { remoteOn?: boolean; enabled?: boolean; extra?: Partial<ComputerHostOptions> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "klein-handoff-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const events: ComputerEvent[] = [];
  let on = remoteOn;
  const remote = new RemoteControls({
    screen: createScreenHost(), name: () => "Mac mini", enabled: () => on, saveEnabled: (next) => { on = next; },
    peers: {
      list: async () => [{ id: "studio", name: "Studio", available: true }, { id: "tv", name: "TV", available: false, unavailable: "no-screen" }],
      soon: async () => [],
      name: (id) => ({ studio: "Studio", tv: "TV", old: "Old PC" })[id],
      open: async () => { throw new Error("not here"); },
    },
  });
  const computer = new KleinComputer({
    userData: dir, nativeDir: join(dir, "native"), mcpScript: join(dir, "computer-mcp.mjs"), platform: "linux",
    settings: () => ({ ...DEFAULT_COMPUTER_SETTINGS, enabled }), saveSettings: () => {},
    send: (event) => events.push(event), onPausedChange: () => {}, chatTitle: () => "Set up the server",
    remote: () => remote, ...extra,
    service: { host: () => undefined, homesDir: join(dir, "homes"), support: async () => ({ available: true, dependencies: [] }), apps: async () => [], audit: null },
  });
  cleanups.push(() => computer.dispose(), () => remote.dispose());
  const abort = new AbortController();
  const call = (args: Record<string, unknown> = { reason: "Type the sudo password" }, chatId = "chat", tool: string = SCREEN_TOOL.name) =>
    computer.call({ chatId, readOnly: true, fullAccess: false }, tool, args, abort.signal);
  const card = async () => {
    await vi.waitFor(() => expect(computer.pendingPrompts()).toHaveLength(1));
    return computer.pendingPrompts()[0]!;
  };
  return { computer, remote, events, call, card, abort };
}

describe("hand_off_screen", () => {
  it("asks here and on the phone, even in a read-only chat with computer use off, and hands back once", async () => {
    const { computer, remote, events, call, card } = await setup();
    const waiting = call();
    const prompt = await card();
    expect(prompt).toEqual({ id: expect.any(String), chatId: "chat", kind: "screen", reason: "Type the sudo password", computer: "self", computerName: "Mac mini" });
    expect(remote.handoffs()).toEqual([expect.objectContaining({
      id: prompt.id, sessionId: "chat", chatTitle: "Set up the server", computer: "self", reason: "Type the sudo password", target: "screen",
    })]);
    expect(remote.answer(phone, { handoff: prompt.id, answer: "done", note: "used the new one" })).toEqual({ accepted: true });
    expect(body(await waiting)).toMatchObject({ handed_back: true, user_note: "used the new one", note: expect.stringContaining("Check") });
    expect(events.at(-1)).toEqual({ type: "prompt-closed", chatId: "chat", id: prompt.id, answer: "done" });
    expect(remote.handoffs()).toEqual([]);
    expect(remote.answer(phone, { handoff: prompt.id, answer: "done" })).toEqual({ accepted: false });
    expect(computer.pendingPrompts()).toEqual([]);
  });

  it("is settled from the card too, and says when the user can't", async () => {
    const { computer, remote, call, card } = await setup();
    const waiting = call();
    computer.respond((await card()).id, "deny");
    const result = await waiting;
    expect(result.isError).toBeFalsy();
    expect(body(result)).toMatchObject({ handed_back: false, declined: true });
    expect(remote.handoffs()).toEqual([]);
  });

  it("notifies the user, unless they are looking at the chat", async () => {
    const notifyTurn = vi.fn();
    let focused = false;
    const { computer, call, card } = await setup({ extra: { notifyTurn, focused: () => focused } });
    const waiting = call();
    computer.respond((await card()).id, "done");
    await waiting;
    expect(notifyTurn.mock.calls).toEqual([["chat", "Your turn on Mac mini: Type the sudo password", "Set up the server"]]);
    focused = true;
    computer.watch(undefined, "chat");
    const again = call();
    computer.respond((await card()).id, "done");
    await again;
    expect(notifyTurn).toHaveBeenCalledTimes(1);
  });

  it("gives the agent words only: no picture, id or ticket", async () => {
    const { computer, call, card } = await setup();
    const waiting = call();
    const { id } = await card();
    computer.respond(id, "done");
    const result = await waiting;
    expect(result.content.map(({ type }) => type)).toEqual(["text"]);
    expect(JSON.stringify(result)).not.toContain(id);
    expect(Object.keys(body(result)).sort()).toEqual(["handed_back", "note"]);
  });

  it("works on a paired computer without this one's setting, and shows nothing to phones then", async () => {
    const { computer, remote, call, card } = await setup({ remoteOn: false });
    const waiting = call({ reason: "Unlock it", machine: "studio" });
    const prompt = await card();
    expect(prompt).toMatchObject({ computer: "studio", computerName: "Studio" });
    expect(remote.handoffs()).toEqual([]);
    computer.respond(prompt.id, "done");
    expect(body(await waiting)).toMatchObject({ handed_back: true });
  });

  it.each([
    [{ remoteOn: false }, undefined, /off on Mac mini.*Settings → Machines → Screen/],
    [{}, "old", /Old PC doesn't offer its screen/],
    [{}, "tv", /TV: Nobody is signed in/],
    [{}, "nope", /list_computers/],
  ])("says why nobody can be asked (%j, %s)", async (options, machine, reason) => {
    const { computer, call } = await setup(options);
    const result = await call({ reason: "x", ...(machine !== undefined ? { machine } : {}) });
    expect(resultError(result)).toBe("DISABLED");
    expect((result.content[0] as { text: string }).text).toMatch(reason);
    expect(computer.pendingPrompts()).toEqual([]);
  });

  it("refuses an empty reason and a second one in the same chat", async () => {
    const { computer, call, card } = await setup();
    expect(resultError(await call({ reason: "  " }))).toBe("INVALID_ARGUMENT");
    const waiting = call();
    const prompt = await card();
    expect(resultError(await call())).toBe("FAILED");
    const other = call({ reason: "Another step" }, "other");
    await vi.waitFor(() => expect(computer.pendingPrompts()).toHaveLength(2));
    computer.respond(prompt.id, "done");
    computer.respond(computer.pendingPrompts()[0]!.id, "done");
    await Promise.all([waiting, other]);
    // And another once the first is settled.
    const again = call();
    computer.respond((await card()).id, "done");
    expect(body(await again)).toMatchObject({ handed_back: true });
  });

  it("times out without pretending it was done", async () => {
    const { computer, remote, call } = await setup({ extra: { handoffMs: 30 } });
    expect(body(await call())).toMatchObject({ handed_back: false, timed_out: true });
    expect(computer.pendingPrompts()).toEqual([]);
    expect(remote.handoffs()).toEqual([]);
  });

  it.each([
    ["the call ends", ({ abort }: Awaited<ReturnType<typeof setup>>) => abort.abort()],
    ["the turn is interrupted", ({ computer }: Awaited<ReturnType<typeof setup>>) => computer.interrupt("chat")],
    ["the chat closes", ({ computer }: Awaited<ReturnType<typeof setup>>) => void computer.stop("chat", true)],
  ])("is taken back when %s", async (_what, end) => {
    const all = await setup();
    const waiting = all.call();
    const { id } = await all.card();
    end(all);
    expect(resultError(await waiting)).toBe("STOPPED_BY_USER");
    expect(all.computer.pendingPrompts()).toEqual([]);
    expect(all.remote.handoffs()).toEqual([]);
    expect(all.events).toContainEqual({ type: "prompt-closed", chatId: "chat", id, answer: "closed" });
  });

  it("is among the tools of every chat that has Klein's computer tools", async () => {
    const { computer } = await setup();
    const attached = (await computer.attach("chat"))!;
    computer.agentStarted(attached.token, process.pid);
    const response = await fetch(attached.config.url!, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const { result } = await response.json() as { result: { tools: { name: string }[] } };
    expect(result.tools.map(({ name }) => name)).toContain("hand_off_screen");
  });
});

describe("request_handoff", () => {
  it("can be answered from the phone, with a note for the agent", async () => {
    const { computer, remote } = await setup({ enabled: true });
    const waiting = computer.call({ chatId: "chat", readOnly: true, fullAccess: false }, "request_handoff", { reason: "Log in" }, new AbortController().signal);
    await vi.waitFor(() => expect(remote.handoffs()).toHaveLength(1));
    const [handoff] = remote.handoffs();
    expect(handoff).toMatchObject({ reason: "Log in", target: "screen", computer: "self" });
    expect((computer.pendingPrompts()[0] as ComputerPrompt).kind).toBe("handoff");
    remote.answer(phone, { handoff: handoff!.id, answer: "done", note: "logged in as me" });
    const result = await waiting;
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain("The user added: logged in as me");
    expect(remote.handoffs()).toEqual([]);
  });

  it("leaves the phone when it is handed back here", async () => {
    const { computer, remote } = await setup({ enabled: true });
    const waiting = computer.call({ chatId: "chat", readOnly: false, fullAccess: false }, "request_handoff", { reason: "Log in" }, new AbortController().signal);
    await vi.waitFor(() => expect(remote.handoffs()).toHaveLength(1));
    computer.respond(computer.pendingPrompts()[0]!.id, "done");
    await waiting;
    expect(remote.handoffs()).toEqual([]);
  });
});
