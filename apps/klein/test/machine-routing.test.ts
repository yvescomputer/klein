import { describe, it, expect } from "vitest";
import { observe, PressureWatch, rankMachines, timingKey, wakePacket, type History } from "../src/main/machine-routing.js";
import { DEFAULT_MACHINE_SETTINGS, type MachineView } from "../src/shared/machines.js";

const settings = { ...DEFAULT_MACHINE_SETTINGS, projects: { app: { shareWith: ["desktop"], extras: [] } } };
function machine(id: string): MachineView {
  return { connection: { id, label: id, kind: id === "local" ? "local" : "remote", status: "connected" },
    providers: [{ provider: "codex" }], sampledAt: 1000, history: [], agents: [], commands: [],
    health: { cpuPercent: 10, memoryAvailable: 4, memoryTotal: 10, agents: 0, commands: 0, slots: 1, pressure: "available",
      tools: ["git"], specialties: [], platform: "linux", arch: "x64", cpus: 8, reasons: [], sampledAt: 0, compute: true },
  };
}
describe("Placement", () => {
  const request = { projectId: "app", origin: "local", now: 1234, compute: true, background: true };
  it("keeps work where it starts under any load, unless the request needs or names another computer", () => {
    const local = machine("local"), desktop = machine("desktop"), other = machine("other");
    const eligible = (more: Partial<Parameters<typeof rankMachines>[2]> = {}) =>
      rankMachines([other, desktop, local], settings, { ...request, ...more }).filter((x) => !x.blocked).map((x) => x.id);
    Object.assign(local.health!, { pressure: "overloaded", cpuPercent: 99, onBattery: true, batteryPercent: 5 });
    expect(eligible()).toEqual(["local"]);
    expect(eligible({ tools: ["git"] })[0]).toBe("local");
    expect(eligible({ machine: "desktop" })).toEqual(["desktop"]);
    expect(eligible({ remoteOnly: true })).toEqual(["desktop"]);
    expect(eligible({ anywhere: true })).toEqual(["local", "desktop"]);
    desktop.health!.platform = "darwin";
    expect(eligible({ platform: "darwin" })).toEqual(["desktop"]);
    local.health!.slots = 0;
    expect(eligible()).toEqual([]);
  });
  it("checks requirements, stale and reserved slots, mode ceilings and explicit destinations", () => {
    const views = [machine("local"), machine("desktop")];
    const options = { ...request, machine: "desktop" };
    const eligible = (r: Parameters<typeof rankMachines>[2]) => rankMachines(views, settings, r).filter((x) => !x.blocked);
    expect(eligible({ ...options, now: 50_000 })).toHaveLength(0);
    expect(eligible({ ...options, reserved: new Map([["desktop", 1]]) })).toHaveLength(0);
    expect(eligible({ ...options, platform: "darwin" })).toHaveLength(0);
    expect(eligible({ ...options, provider: "claude" })).toHaveLength(0);
    expect(eligible({ ...options, tools: ["cargo"] })).toHaveLength(0);
    expect(eligible({ ...options, gpuMB: 1024 })).toHaveLength(0);
    views[1]!.connection.permissionModes = ["full-auto"];
    expect(eligible({ ...options, mode: "ask" })).toHaveLength(0);
    expect(eligible({ ...options, mode: "full-auto" })).toHaveLength(1);
  });
  it("learns end-to-end costs privately, and picks between other computers by them and by specialty", () => {
    const local = machine("local"), desktop = machine("desktop"), laptop = machine("laptop");
    const views = [local, laptop, desktop];
    const shared = { ...settings, projects: { app: { shareWith: ["desktop", "laptop"], extras: [] } } };
    const key = timingKey("app", "pnpm test");
    expect(key).not.toContain("pnpm");
    const history: History = {};
    observe(history, key, "laptop", 120000);
    observe(history, key, "desktop", 25000);
    observe(history, key, "desktop", 20000);
    expect(rankMachines(views, shared, { ...request, remoteOnly: true, timing: history[key]! })[0]).toMatchObject({ id: "desktop", estimateMs: 22500 });
    expect(rankMachines(views, shared, { ...request, specialty: "build" })[0]?.id).toBe("local");
    laptop.health!.specialties = ["build"];
    expect(rankMachines(views, shared, { ...request, specialty: "build" })[0]?.id).toBe("laptop");
  });
  it("debounces pressure notifications, including recovery and cooldown", () => {
    const watch = new PressureWatch();
    expect([1, 2, 3, 4].map((at) => watch.observe(true, at))).toEqual([false, false, true, false]);
    for (const now of [10, 20, 30]) watch.observe(false, now);
    expect([50, 60, 70, 130_000].map((at) => watch.observe(true, at))).toEqual([false, false, false, true]);
  });
  it("forms only Wake-on-LAN magic packets", () => {
    expect(wakePacket("00:11:22:33:AA:BB").toString("hex")).toBe("ff".repeat(6) + "00112233aabb".repeat(16));
    expect(() => wakePacket("host")).toThrow();
  });
});
