// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MachinesSection } from "../src/renderer/machines.js";
import { showMoveChat, showRemoteJob } from "../src/renderer/machine-status.js";
import { RemoteDialogs } from "../src/renderer/move-chat.js";
import { RemoteJobs } from "../src/renderer/remote-job.js";
import type { ChatSummary, ConnectionInfo } from "../src/shared/ipc.js";
import { ACCESS_LEVELS, DEFAULT_MACHINE_SETTINGS, type MachineSnapshot, type MachineView } from "../src/shared/machines.js";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const connection = (id: string, extra: Partial<ConnectionInfo> = {}): ConnectionInfo =>
  ({ id, label: id, kind: "remote", status: "connected", url: `wss://${id}.example.test`, ...extra });
const machine = (info: ConnectionInfo, health: Partial<NonNullable<MachineView["health"]>> = {}): MachineView => ({
  connection: info, ...(info.status === "connected" && { sampledAt: 1, health: {
    cpuPercent: 5, memoryAvailable: 8, memoryTotal: 16, agents: 0, commands: 0, slots: 1, pressure: "available", tools: [], specialties: [],
    platform: "linux", arch: "x64", cpus: 8, reasons: [], sampledAt: 1, compute: true, ...health,
  } as NonNullable<MachineView["health"]> }),
});
const here = connection("local", { kind: "local", label: "desk" });

function stub(snapshot: Partial<MachineSnapshot>, answers: Record<string, (params: any) => unknown> = {}, screens: unknown[] = []) {
  const data: MachineSnapshot = { machines: [machine(here)], settings: DEFAULT_MACHINE_SETTINGS, jobs: [], workspaces: [], pending: [], ...snapshot };
  const call = vi.fn(async (action: string, params: unknown) => answers[action]?.(params) ?? data);
  vi.stubGlobal("klein", {
    machines: { call, subscribe: () => () => {} },
    remote: {
      overview: async () => ({ access: ACCESS_LEVELS.chat, remoteAccess: true, log: [], screen: { id: "self", name: "desk", available: true } }),
      computers: async () => screens, onEvent: () => () => {},
    },
  });
  return { call, data };
}
const page = async (connections: ConnectionInfo[]) => act(async () => root.render(
  <MachinesSection
    initial={{}} close={() => {}} revealSetup={false} mobile={{ running: false } as never} onOpenMobile={() => {}} chatsOn={() => 0}
    connections={connections} reconnecting={new Set()} onAdd={vi.fn()} onPairCode={vi.fn()} onReconnect={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()}
  />,
));
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((entry) => (entry.getAttribute("aria-label") ?? entry.textContent) === name);
const press = async (name: string) => { await act(async () => button(name)!.click()); };
const rows = () => [...host.querySelectorAll(".server-row")].map((row) =>
  [row.querySelector(".server-label")!.textContent, row.querySelector(".server-meta")!.textContent]);

it("lists this computer first, then each paired one with a plain line on how it is doing", async () => {
  const connections = [here, connection("studio"), connection("chatty"), connection("attic", { status: "closed" })];
  stub({ machines: [machine(here, { agents: 2 }), machine(connections[1]!, { pressure: "overloaded", reasons: ["CPU 97%"] }),
    machine(connections[2]!, { compute: false }), machine(connections[3]!)] });
  await page(connections);
  expect(rows()).toEqual([
    ["This computer", "Ready, 2 agents working"], ["studio", "Under load (CPU 97%)"], ["chatty", "Ready, allows chats only"], ["attic", expect.any(String)],
  ]);
  expect(host.querySelectorAll('[role="tab"], .mc-pages, .mc-graph')).toHaveLength(0);
  // Nothing to open on a computer that isn't there.
  expect(button("Open screen of studio")).toBeDefined();
  expect(button("Open screen of attic")).toBeUndefined();
});

it("says on the row why a screen or terminal can't be opened, and where that is allowed", async () => {
  const connections = [here, connection("chatty")];
  stub({ machines: [machine(here), machine(connections[1]!, { compute: false })] });
  await page(connections);
  await press("Open terminal on chatty");
  expect(host.querySelector('.server-row [role="alert"]')?.textContent).toMatch(/chatty allows chats only.*Settings → Machines/);
  await press("Open screen of chatty");
  expect(host.querySelector('.server-row [role="alert"]')?.textContent).toMatch(/doesn’t offer its screen/);
});

it("moves a chat only to a computer that is picked, and shows why the others can't take it", async () => {
  const chat = { id: "c1", title: "Fix the tests", connectionId: "local", projectId: "p" } as ChatSummary;
  const connections = [here, connection("studio"), connection("chatty")];
  const { call } = stub({ machines: [machine(here), machine(connections[1]!), machine(connections[2]!, { compute: false })] }, {
    preview: () => [{ id: "studio" }, { id: "chatty", blocked: "chatty · Allows chats only" }],
    move: () => ({ chatId: "c1", result: { sessionId: "s" } }),
  });
  await act(async () => root.render(<RemoteDialogs chat={(id) => (id === chat.id ? chat : undefined)} />));
  await act(async () => showMoveChat("c1"));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Move “Fix the tests”");
  expect(button("Move to chatty")!.disabled).toBe(true);
  expect(document.body.textContent).toContain("Allows chats only");
  expect(call.mock.calls.filter(([action]) => action === "move")).toHaveLength(0);
  await press("Move to studio");
  expect(call).toHaveBeenCalledWith("move", { chatId: "c1", connectionId: "studio", action: "after", resume: false });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows a chat's commands on other computers in its context, and opens one with its output", async () => {
  const summary = { id: "j1", executable: "pnpm", cwd: "/copy", status: "completed" as const, startedAt: 1, endedAt: 5001 };
  const job = { id: "j1", connectionId: "studio", projectId: "p", chatId: "c1", startedAt: 1, summary: summary as never };
  stub({ machines: [machine(here), machine(connection("studio"))], jobs: [job, { ...job, id: "j2", chatId: "another" }] }, {
    job: () => ({ ...summary, output: "42 passed", exitCode: 0, artifacts: [], truncated: false }),
  });
  await act(async () => root.render(<><RemoteJobs chatId="c1" onOpen={() => {}} /><RemoteDialogs chat={() => undefined} /></>));
  expect([...host.querySelectorAll(".context-row")].map((row) => row.textContent)).toEqual(["pnpmstudioDone"]);
  await act(async () => showRemoteJob("j1"));
  expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/pnpm on studio.*42 passed.*Exit 0/s);
});
