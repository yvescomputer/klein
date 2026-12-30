import { describe, it, expect } from "vitest";
import { machineChoices } from "../src/main/machine-routing.js";
import type { MachineView } from "../src/shared/machines.js";

const GB = 1024 ** 3;
function machine(id: string): MachineView {
  return { connection: { id, label: id, kind: id === "local" ? "local" : "remote", status: "connected" },
    providers: [{ provider: "codex" }], sampledAt: 1000,
    health: { cpuPercent: 10, memoryAvailable: 4 * GB, memoryTotal: 10 * GB, agents: 0, commands: 0, slots: 1, pressure: "available",
      tools: ["git"], specialties: [], platform: "linux", arch: "x64", cpus: 8, reasons: [], sampledAt: 0, compute: true },
  };
}
describe("Placement", () => {
  const request = { origin: "local", now: 1234, compute: true, background: true };
  type Request = Parameters<typeof machineChoices>[1];
  const eligible = (views: MachineView[], more: Partial<Request> = {}) =>
    machineChoices(views, { ...request, ...more }).filter((x) => !x.blocked).map((x) => x.id);

  it("keeps work where it starts under any load, unless the request needs or names another computer", () => {
    const local = machine("local"), desktop = machine("desktop"), chats = machine("chats");
    chats.health!.compute = false;
    const views = [chats, desktop, local];
    Object.assign(local.health!, { pressure: "overloaded", cpuPercent: 99, onBattery: true, batteryPercent: 5 });
    expect(eligible(views)).toEqual(["local"]);
    expect(eligible(views, { tools: ["git"] })[0]).toBe("local");
    expect(eligible(views, { machine: "desktop" })).toEqual(["desktop"]);
    expect(eligible(views, { remoteOnly: true })).toEqual(["desktop"]);
    expect(eligible(views, { anywhere: true })).toEqual(["local", "desktop"]);
    desktop.health!.platform = "darwin";
    expect(eligible(views, { platform: "darwin" })).toEqual(["desktop"]);
  });
  it("checks requirements, stale and reserved slots, mode ceilings and explicit destinations", () => {
    const views = [machine("local"), machine("desktop")];
    const to = (more: Partial<Request> = {}) => eligible(views, { machine: "desktop", ...more });
    expect(to()).toEqual(["desktop"]);
    expect(to({ now: 50_000 })).toEqual([]);
    expect(to({ reserved: new Map([["desktop", 1]]) })).toEqual([]);
    expect(to({ platform: "darwin" })).toEqual([]);
    expect(to({ provider: "claude" })).toEqual([]);
    expect(to({ tools: ["cargo"] })).toEqual([]);
    expect(to({ gpuMB: 1024 })).toEqual([]);
    views[1]!.connection.permissionModes = ["full-auto"];
    expect(to({ mode: "ask" })).toEqual([]);
    expect(to({ mode: "full-auto" })).toEqual(["desktop"]);
  });
  it("sends nothing to a computer that allows chats only, nor from one", () => {
    const local = machine("local"), desktop = machine("desktop"), laptop = machine("laptop");
    desktop.health!.compute = false;
    const views = [local, desktop, laptop];
    expect(machineChoices(views, { ...request, machine: "desktop" }).find((x) => x.id === "desktop")?.blocked).toBe("desktop · Allows chats only");
    expect(eligible(views, { origin: "desktop", machine: "laptop" })).toEqual([]);
    expect(eligible(views, { origin: "desktop", machine: "local" })).toEqual([]);
  });
  it("starts nothing in the background where memory is almost gone, but leaves the chat its own", () => {
    const local = machine("local"), desktop = machine("desktop");
    local.health!.memoryAvailable = 0.2 * GB;
    expect(eligible([local, desktop])).toEqual([]);
    expect(eligible([local, desktop], { background: false, compute: false })).toEqual(["local"]);
    desktop.health!.memoryAvailable = 0.2 * GB;
    expect(machineChoices([local, desktop], { ...request, background: false, machine: "desktop" }).find((x) => x.id === "desktop")?.blocked)
      .toBe("desktop · Almost out of memory");
    // A small computer is not almost out of memory all the time.
    Object.assign(desktop.health!, { memoryTotal: 2 * GB, memoryAvailable: 0.2 * GB });
    expect(eligible([local, desktop], { machine: "desktop" })).toEqual(["desktop"]);
  });
});
