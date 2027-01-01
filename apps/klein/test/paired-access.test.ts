import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPairedAccess } from "../src/main/paired-access.js";
import { ACCESS_LEVELS, accessLevel, type AccessLevel, type PairedAccess } from "../src/shared/machines.js";
import { closeStores, removeProfile, WorkspaceStore } from "./stores.js";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

function setup(now: PairedAccess, answer = true) {
  const access = { ...now };
  const steps: string[] = [];
  const confirm = vi.fn(async (_message: string, _detail: string, _action: string) => answer);
  const options = {
    get: () => ({ ...access }), confirm,
    setWork: async (on: boolean) => { access.work = on; steps.push(`work ${on}`); },
    setScreen: (on: boolean) => { access.screen = on; steps.push(`screen ${on}`); },
    setAgents: (on: boolean) => { access.agents = on; steps.push(`agents ${on}`); },
  };
  return { access, confirm, steps, options, to: (level: AccessLevel) => setPairedAccess(options, level) };
}

describe("what paired devices may do here", () => {
  it("asks before it gives more, and gives nothing without a yes", async () => {
    const no = setup(ACCESS_LEVELS.chat, false);
    await no.to("screen");
    await no.to("work");
    expect(no.confirm).toHaveBeenCalledTimes(2);
    expect(no.access).toEqual(ACCESS_LEVELS.chat);
    expect(no.steps).toEqual([]);

    const yes = setup(ACCESS_LEVELS.chat);
    await yes.to("work");
    expect(yes.access).toEqual(ACCESS_LEVELS.work);
    expect(yes.confirm.mock.calls[0]![1]).not.toMatch(/screen/);
    await yes.to("screen");
    expect(yes.access).toEqual(ACCESS_LEVELS.screen);
    expect(yes.confirm.mock.calls[1]![1]).toMatch(/every device.*screen/s);
  });
  it("takes access away at once, screen and agents before the rest", async () => {
    const { access, confirm, steps, to } = setup(ACCESS_LEVELS.screen);
    await to("chat");
    expect(confirm).not.toHaveBeenCalled();
    expect(access).toEqual(ACCESS_LEVELS.chat);
    expect(steps).toEqual(["agents false", "screen false", "work false"]);
  });
  it("leaves the screen shut when letting them work fails", async () => {
    const { access, options } = setup(ACCESS_LEVELS.chat);
    options.setWork = async () => { throw new Error("disk full"); };
    await expect(setPairedAccess(options, "screen")).rejects.toThrow("disk full");
    expect(access).toEqual(ACCESS_LEVELS.chat);
  });
  it("keeps an earlier mix as it was until there is a new choice, and asks when that adds something", async () => {
    const mix = { work: false, screen: true, agents: false };
    expect(accessLevel(mix)).toBeUndefined();
    const { access, confirm, to } = setup(mix);
    await to("work");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(access).toEqual(ACCESS_LEVELS.work);
  });
  it("refuses a level it doesn't know", async () => {
    const { access, to } = setup(ACCESS_LEVELS.chat);
    for (const level of ["everything", "constructor", undefined]) await expect(to(level as AccessLevel)).rejects.toThrow(/Choose/);
    expect(access).toEqual(ACCESS_LEVELS.chat);
  });
});

describe("the choice of an older profile", () => {
  const dirs: string[] = [];
  afterEach(() => { closeStores(); for (const dir of dirs.splice(0)) removeProfile(dir); });
  /** A profile whose computer settings were saved by a Klein with "Allow paired computers". */
  const profile = (allowPaired: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "klein-paired-"));
    dirs.push(dir);
    const store = new WorkspaceStore(dir);
    const settings = store.settings();
    writeFileSync(join(dir, "workspace.json"), JSON.stringify({
      version: 1, projects: [], chats: [], settings: { ...settings, computer: { ...settings.computer, enabled: true, allowPaired } },
    }));
    return dir;
  };

  it("carries over, and a settings patch can't widen it", () => {
    const off = new WorkspaceStore(profile(false));
    expect(off.pairedAgents()).toBe(false);
    off.saveSettings({ ...off.settings(), computer: { ...off.settings().computer, enabled: true, allowPaired: true } });
    expect(off.pairedAgents()).toBe(false);
  });
  it("stays off for an older Klein once it is taken away", () => {
    const dir = profile(true);
    const store = new WorkspaceStore(dir);
    expect(store.pairedAgents()).toBe(true);
    store.setPairedAgents(false);
    expect(store.settings().computer.allowPaired).toBeUndefined();
    expect(new WorkspaceStore(dir).pairedAgents()).toBe(false);
  });
});
