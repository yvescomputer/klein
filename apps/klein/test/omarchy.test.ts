// Klein Computer's Omarchy glue without Omarchy: a temp home, a stub runner
// standing in for `omarchy` and `hyprctl`. Nothing here writes to the real
// ~/.config or ~/.local/state, sends a notification or touches Hyprland.

import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Hypr, RunOptions, RunResult } from "@klein-kit/computer";
import { Omarchy, omarchyEnabled, parseAccent, PLUGIN_ID, stopBindLines, writeAtomic } from "../src/main/omarchy.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Klein's Omarchy glue is Linux-only; on Windows, file modes, symlinks and pid 1 are not what these tests need.
const posix = process.platform !== "win32";

const PLUGIN_SOURCE = resolve(fileURLToPath(new URL("../resources/omarchy-plugin/klein.computer", import.meta.url)));

interface Ran {
  file: string;
  args: readonly string[];
}

async function setup(
  options: {
    omarchy?: boolean;
    binds?: unknown[];
    configErrors?: string;
    respond?: (file: string, args: readonly string[]) => Partial<RunResult> | undefined | Promise<Partial<RunResult> | undefined>;
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "klein-omarchy-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const ran: Ran[] = [];
  const fallback: Array<[string, string, string]> = [];
  let notifications = true;
  let nextId = 41;
  const run = async (file: string, args: readonly string[], _options?: RunOptions): Promise<RunResult> => {
    ran.push({ file, args });
    const custom = await options.respond?.(file, args);
    if (custom) return { code: 0, stderr: "", stdout: Buffer.alloc(0), ...custom };
    if (args[0] === "notification") return { code: 0, stderr: "", stdout: Buffer.from(`${++nextId}\n`) };
    return { code: 0, stderr: "", stdout: Buffer.alloc(0) };
  };
  let binds = options.binds ?? [];
  const host = {
    json: async (command: string) => {
      if (command !== "binds") throw new Error(`unexpected ${command}`);
      return binds;
    },
    request: async (args: string[]) => (args[0] === "configerrors" ? (options.configErrors ?? "") : ""),
  } as unknown as Hypr;
  const omarchy = new Omarchy({
    home,
    env: {},
    run,
    which: async (name) => (options.omarchy === false ? undefined : `/usr/bin/${name}`),
    host: () => host,
    pluginSource: PLUGIN_SOURCE,
    klein: ["/opt/Klein/klein"],
    notifications: () => notifications,
    fallbackNotify: (headline, body, chatId) => fallback.push([headline, body, chatId]),
    writeDelayMs: 20,
  });
  return {
    home,
    omarchy,
    ran,
    fallback,
    setNotifications: (on: boolean) => (notifications = on),
    setBinds: (next: unknown[]) => (binds = next),
  };
}

describe("parseAccent", () => {
  it("reads the accent of an Omarchy theme, as the shell does", () => {
    expect(parseAccent('mode = "dark"\naccent    = "#39C5BB"\ncolor4 = "#000000"\n')).toBe("#39c5bb");
    // Themes without an accent use color4.
    expect(parseAccent('color4 = "#5fa8e8"\nforeground = "#ffffff"')).toBe("#5fa8e8");
    expect(parseAccent("accent = \"teal\"\n")).toBeUndefined();
    expect(parseAccent("")).toBeUndefined();
  });

  it("follows the current theme's colors.toml", async () => {
    const { home, omarchy } = await setup();
    expect(await omarchy.accent()).toBeUndefined();
    await mkdir(join(home, ".local/state/omarchy/current/theme"), { recursive: true });
    await writeFile(join(home, ".local/state/omarchy/current/theme/colors.toml"), 'accent = "#e12885"\n');
    expect(await omarchy.accent()).toBe("#e12885");
  });
});

describe("the state file", () => {
  it("is this Klein's own, written atomically under ~/.local/state/klein/computer, the last of a burst only", async () => {
    const { home, omarchy } = await setup();
    omarchy.writeState([{ chatId: "c1", chatTitle: "One", since: "t", state: "working", waitingForUser: false }], false);
    omarchy.writeState([{ chatId: "c1", chatTitle: "One", since: "t", state: "waiting", waitingForUser: true, app: "Foot" }], false);
    await omarchy.flush();
    const path = join(home, `.local/state/klein/computer/${process.pid}.json`);
    expect(omarchy.stateFile).toBe(path);
    const written = JSON.parse(await readFile(path, "utf8"));
    expect(written).toMatchObject({
      version: 1,
      active: true,
      paused: false,
      pid: process.pid,
      klein: ["/opt/Klein/klein"],
      sessions: [{ chatId: "c1", chatTitle: "One", state: "waiting", waitingForUser: true, app: "Foot" }],
    });
    // Chat titles are the user's: only they may read the file (no modes on Windows).
    if (posix) expect((await stat(path)).mode & 0o777).toBe(0o600);
    // No temp file left behind.
    expect(await readdir(join(home, ".local/state/klein/computer"))).toEqual([`${process.pid}.json`]);
    omarchy.writeState([], false);
    await omarchy.flush();
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ active: false, sessions: [] });
    // Quitting takes it away.
    await omarchy.close();
    expect(await readdir(join(home, ".local/state/klein/computer"))).toEqual([]);
  });

  it("is never written by a Klein that did not use the computer, not even at quit", async () => {
    const { home, omarchy } = await setup();
    omarchy.writeState([], true);
    await omarchy.flush();
    await omarchy.close();
    await expect(stat(join(home, ".local/state/klein"))).rejects.toThrow();
  });

  it.skipIf(!posix)("leaves other Kleins' files alone, and clears those of Kleins that are gone", async () => {
    const { home, omarchy } = await setup();
    const dir = join(home, ".local/state/klein/computer");
    await mkdir(dir, { recursive: true });
    // pid 1 always runs; 2^22 + 7 is above pid_max's default and never does.
    const other = JSON.stringify({ version: 1, active: true, pid: 1, sessions: [{ chatId: "x" }] });
    await writeFile(join(dir, "1.json"), other);
    await writeFile(join(dir, `${2 ** 22 + 7}.json`), "{}");
    omarchy.writeState([{ chatId: "c1", chatTitle: "One", since: "t", state: "working", waitingForUser: false }], false);
    await omarchy.flush();
    expect((await readdir(dir)).sort()).toEqual(["1.json", `${process.pid}.json`].sort());
    await omarchy.close();
    expect(await readdir(dir)).toEqual(["1.json"]);
    expect(await readFile(join(dir, "1.json"), "utf8")).toBe(other);
  });

  it.skipIf(process.platform !== "linux")("names its Klein by start time too, and clears a file whose pid was reused", async () => {
    const { home, omarchy } = await setup();
    const dir = join(home, ".local/state/klein/computer");
    await mkdir(dir, { recursive: true });
    const startOf = async (pid: number) => {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    };
    // pid 1 runs, but was not started at this time: a Klein that crashed, its pid taken since.
    await writeFile(join(dir, "1.json"), JSON.stringify({ version: 1, active: true, pid: 1, started: "1", sessions: [] }));
    omarchy.writeState([{ chatId: "c1", chatTitle: "One", since: "t", state: "working", waitingForUser: false }], false);
    await omarchy.flush();
    expect(await readdir(dir)).toEqual([`${process.pid}.json`]);
    expect(JSON.parse(await readFile(join(dir, `${process.pid}.json`), "utf8")).started).toBe(await startOf(process.pid));
    await omarchy.close();
  });

  it("is still written, and still taken away at quit, when a gone Klein's entry cannot be cleared", async () => {
    const { home, omarchy } = await setup();
    const dir = join(home, ".local/state/klein/computer");
    // A directory where a gone Klein's file would be: rm fails on it (EISDIR).
    await mkdir(join(dir, `${2 ** 22 + 7}.json`), { recursive: true });
    const session = { chatId: "c1", chatTitle: "One", since: "t", state: "working", waitingForUser: false } as const;
    omarchy.writeState([session], false);
    await omarchy.flush();
    expect(JSON.parse(await readFile(omarchy.stateFile, "utf8"))).toMatchObject({ sessions: [{ chatId: "c1" }] });
    // Later writes are not stuck behind it.
    omarchy.writeState([{ ...session, state: "waiting", waitingForUser: true }], false);
    await omarchy.flush();
    expect(JSON.parse(await readFile(omarchy.stateFile, "utf8"))).toMatchObject({ sessions: [{ state: "waiting" }] });
    await omarchy.close();
    expect(await readdir(dir)).toEqual([`${2 ** 22 + 7}.json`]);
  });

  it("keeps writing after a write fails, and closes cleanly", async () => {
    const { omarchy } = await setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // This Klein's own file is a directory: the write fails.
    await mkdir(omarchy.stateFile, { recursive: true });
    const session = { chatId: "c1", chatTitle: "One", since: "t", state: "working", waitingForUser: false } as const;
    omarchy.writeState([session], false);
    await omarchy.flush();
    expect(warn).toHaveBeenCalledOnce();
    await rm(omarchy.stateFile, { recursive: true });
    // The same state again: it was never written, so it is not skipped.
    omarchy.writeState([session], false);
    await omarchy.flush();
    expect(JSON.parse(await readFile(omarchy.stateFile, "utf8"))).toMatchObject({ sessions: [{ chatId: "c1" }] });
    await expect(omarchy.close()).resolves.toBeUndefined();
  });

  it("honours XDG_STATE_HOME", async () => {
    const home = await mkdtemp(join(tmpdir(), "klein-omarchy-xdg-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const omarchy = new Omarchy({ home, env: { XDG_STATE_HOME: join(home, "state") }, pluginSource: PLUGIN_SOURCE, klein: ["klein"] });
    expect(omarchy.stateFile).toBe(join(home, "state", "klein", "computer", `${process.pid}.json`));
  });

  it("is all off with KLEIN_OMARCHY=0", () => {
    expect(omarchyEnabled({})).toBe(true);
    expect(omarchyEnabled({ KLEIN_OMARCHY: "1" })).toBe(true);
    expect(omarchyEnabled({ KLEIN_OMARCHY: "0" })).toBe(false);
  });

  it("writes in place of a file a reader may hold open, never leaving half of one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-atomic-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "nested", "file.json");
    await writeAtomic(path, "one");
    await writeAtomic(path, "two", 0o664);
    expect(await readFile(path, "utf8")).toBe("two");
    expect(await readdir(join(dir, "nested"))).toEqual(["file.json"]);
    // The mode asked for, whatever the umask.
    if (posix) expect((await stat(path)).mode & 0o777).toBe(0o664);
  });
});

describe("notifications", () => {
  it("go through omarchy notification send, replacing the chat's previous one, and open the chat when clicked", async () => {
    const { omarchy, ran, fallback } = await setup();
    await omarchy.notify("c1", "using", "Klein is using Foot", "Book the train");
    await omarchy.notify("c1", "waiting", "Waiting for you: approval", "Book the train", true);
    expect(ran.map((entry) => [entry.file, ...entry.args])).toEqual([
      ["/usr/bin/omarchy", "notification", "send", "--app-name", "Klein", "-g", "󰍹", "-u", "low", "-p", "Klein is using Foot", "Book the train", "--exec", "/opt/Klein/klein", "--computer-show=c1"],
      [
        "/usr/bin/omarchy",
        "notification",
        "send",
        "--app-name",
        "Klein",
        "-g",
        "󰍹",
        "-u",
        "normal",
        "-r",
        "42",
        "-p",
        "Waiting for you: approval",
        "Book the train",
        "--exec",
        "/opt/Klein/klein",
        "--computer-show=c1",
      ],
    ]);
    expect(fallback).toEqual([]);
  });

  it("replace each other in order even when they overlap", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent = 0;
    const { omarchy, ran } = await setup({
      respond: async (_file, args) => {
        if (args[0] !== "notification") return undefined;
        // The first send takes a while to say its id.
        if (++sent === 1) await held;
        return { stdout: Buffer.from(`${100 + sent}\n`) };
      },
    });
    const first = omarchy.notify("c1", "prompt:1", "Waiting for you: approval", "x", true);
    const second = omarchy.notify("c1", "using", "Klein is using Foot", "x");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The second waits for the first's id.
    expect(ran).toHaveLength(1);
    release();
    await Promise.all([first, second]);
    expect(ran[1]!.args).toEqual(expect.arrayContaining(["-r", "101"]));
  });

  it("are sent once per state", async () => {
    const { omarchy, ran } = await setup();
    await omarchy.notify("c1", "using", "Klein is using Foot", "x");
    await omarchy.notify("c1", "using", "Klein is using Foot", "x");
    await omarchy.notify("c2", "using", "Klein is using Foot", "x");
    expect(ran).toHaveLength(2);
    omarchy.forget("c1");
    await omarchy.notify("c1", "using", "Klein is using Foot", "x");
    // A new one, not a replacement of a notification that is long gone.
    expect(ran.at(-1)!.args).not.toContain("-r");
  });

  it("fall back to Electron's without Omarchy, or when Omarchy's fail", async () => {
    const without = await setup({ omarchy: false });
    await without.omarchy.notify("c1", "using", "Klein is using Foot", "body");
    expect(without.fallback).toEqual([["Klein is using Foot", "body", "c1"]]);
    const failing = await setup({ respond: () => ({ code: 1, stderr: "no daemon" }) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await failing.omarchy.notify("c1", "using", "Klein is using Foot", "body");
    expect(failing.fallback).toEqual([["Klein is using Foot", "body", "c1"]]);
    expect(warn).toHaveBeenCalledWith("klein computer: omarchy notification failed (exit 1).");
  });

  it("stay quiet when the user turned notifications off", async () => {
    const { omarchy, ran, fallback, setNotifications } = await setup();
    setNotifications(false);
    await omarchy.notify("c1", "using", "Klein is using Foot", "x");
    expect(ran).toEqual([]);
    expect(fallback).toEqual([]);
  });
});

describe("the stop key", () => {
  const bindings = (home: string) => join(home, ".config", "hypr", "bindings.lua");
  const writeBindings = async (home: string, text: string) => {
    await mkdir(join(home, ".config", "hypr"), { recursive: true });
    await writeFile(bindings(home), text);
  };

  it("is a shell-quoted klein --computer-stop bound with Omarchy's o.bind", () => {
    expect(stopBindLines(["/opt/Klein/klein"])).toBe(
      '\n-- Klein Computer: stop every agent using this computer (added by Klein).\no.bind("SUPER + SHIFT + ESCAPE", "Stop Klein Computer", "/opt/Klein/klein --computer-stop")\n',
    );
    expect(stopBindLines(["/home/me/My Apps/electron", "/home/me/klein"])).toContain(`"'/home/me/My Apps/electron' /home/me/klein --computer-stop"`);
  });

  it("is unavailable without Omarchy's Lua bindings file", async () => {
    const { omarchy } = await setup();
    expect(await omarchy.stopBind()).toMatchObject({ state: "unavailable", reason: expect.stringMatching(/bindings\.lua/) });
  });

  it("is offered with the exact lines when the key is free", async () => {
    const { home, omarchy } = await setup({ binds: [{ modmask: 64, key: "ESCAPE", description: "System menu" }] });
    await writeBindings(home, "-- mine\n");
    expect(await omarchy.stopBind()).toEqual({ state: "available", file: bindings(home), lines: stopBindLines(["/opt/Klein/klein"]) });
  });

  it("says what Super+Shift+Escape is bound to already", async () => {
    const { home, omarchy } = await setup({ binds: [{ modmask: 65, key: "Escape", description: "Lock the screen" }] });
    await writeBindings(home, "");
    expect(await omarchy.stopBind()).toEqual({ state: "conflict", file: bindings(home), boundTo: "Lock the screen" });
  });

  it("appends the lines after a backup, and reports it installed once Hyprland has it", async () => {
    const { home, omarchy, setBinds } = await setup();
    await writeBindings(home, "-- mine\no.bind(\"SUPER + B\", \"Browser\", \"chromium\")");
    const adding = omarchy.addStopBind();
    // Hyprland picks the file up a moment after it is written.
    setTimeout(() => setBinds([{ modmask: 65, key: "ESCAPE" }]), 80);
    expect(await adding).toEqual({ state: "installed", file: bindings(home), applied: true });
    const text = await readFile(bindings(home), "utf8");
    expect(text).toBe(`-- mine\no.bind("SUPER + B", "Browser", "chromium")\n${stopBindLines(["/opt/Klein/klein"])}`);
    const backups = (await readdir(join(home, ".config", "hypr"))).filter((name) => name.startsWith("bindings.lua.bak."));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(home, ".config", "hypr", backups[0]!), "utf8")).toBe('-- mine\no.bind("SUPER + B", "Browser", "chromium")');
    expect(await omarchy.stopBind()).toEqual({ state: "installed", file: bindings(home) });
    expect(await omarchy.hasStopKey()).toBe(true);
  });

  it.skipIf(!posix)("writes through a bindings.lua that links into the user's dotfiles, keeping the link and the mode", async () => {
    const { home, omarchy, setBinds } = await setup();
    const dotfiles = join(home, "dotfiles", "hypr");
    await mkdir(dotfiles, { recursive: true });
    await writeFile(join(dotfiles, "bindings.lua"), "-- mine\n");
    await chmod(join(dotfiles, "bindings.lua"), 0o640);
    await mkdir(join(home, ".config", "hypr"), { recursive: true });
    await symlink(join(dotfiles, "bindings.lua"), bindings(home));
    setTimeout(() => setBinds([{ modmask: 65, key: "ESCAPE" }]), 50);
    expect(await omarchy.addStopBind()).toMatchObject({ state: "installed", applied: true });
    expect((await lstat(bindings(home))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(dotfiles, "bindings.lua"), "utf8")).toBe(`-- mine\n${stopBindLines(["/opt/Klein/klein"])}`);
    expect((await stat(join(dotfiles, "bindings.lua"))).mode & 0o777).toBe(0o640);
    // No temp file left in either folder.
    expect(await readdir(dotfiles)).toEqual(["bindings.lua"]);
  });

  it.skipIf(!posix)("puts the old file back through the link, when Hyprland reports an error in it", async () => {
    const { home, omarchy } = await setup({ configErrors: "bindings.lua:12: unexpected symbol" });
    const dotfiles = join(home, "dotfiles");
    await mkdir(dotfiles, { recursive: true });
    await writeFile(join(dotfiles, "bindings.lua"), "-- mine\n");
    await mkdir(join(home, ".config", "hypr"), { recursive: true });
    await symlink(join(dotfiles, "bindings.lua"), bindings(home));
    await expect(omarchy.addStopBind()).rejects.toThrow(/put the old file back/);
    expect((await lstat(bindings(home))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(dotfiles, "bindings.lua"), "utf8")).toBe("-- mine\n");
  });

  it("puts the old file back when Hyprland reports an error in it", async () => {
    const { home, omarchy } = await setup({ configErrors: "bindings.lua:12: unexpected symbol" });
    await writeBindings(home, "-- mine\n");
    await expect(omarchy.addStopBind()).rejects.toThrow(/put the old file back/);
    expect(await readFile(bindings(home), "utf8")).toBe("-- mine\n");
  });

  it("never writes over a conflict", async () => {
    const { home, omarchy } = await setup({ binds: [{ modmask: 65, key: "ESCAPE", description: "Mine" }] });
    await writeBindings(home, "-- mine\n");
    expect(await omarchy.addStopBind()).toMatchObject({ state: "conflict" });
    expect(await readFile(bindings(home), "utf8")).toBe("-- mine\n");
  });
});

describe("the bar widget", () => {
  it("ships a manifest Omarchy accepts", async () => {
    const manifest = JSON.parse(await readFile(join(PLUGIN_SOURCE, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      id: PLUGIN_ID,
      kinds: ["bar-widget"],
      activation: "on-demand",
      entryPoints: { barWidget: "Panel.qml" },
    });
    expect(manifest.id).not.toMatch(/^omarchy\./);
    expect((await readdir(PLUGIN_SOURCE)).sort()).toEqual(["Main.qml", "Panel.qml", "README.md", "manifest.json"]);
  });

  it("is unavailable without Omarchy", async () => {
    const { omarchy } = await setup({ omarchy: false });
    expect(await omarchy.plugin()).toMatchObject({ state: "unavailable" });
    expect(await omarchy.installPlugin()).toMatchObject({ state: "unavailable" });
  });

  it("installs on request: validated, copied to ~/.config/omarchy/plugins and enabled", async () => {
    let enabled = false;
    const { home, omarchy, ran } = await setup({
      respond: (_file, args) => {
        if (args[0] === "plugin" && args[1] === "enable") enabled = true;
        if (args[0] === "plugin" && args[1] === "list") return { stdout: Buffer.from(JSON.stringify([{ id: PLUGIN_ID, enabled }])) };
        return undefined;
      },
    });
    const target = join(home, ".config", "omarchy", "plugins", PLUGIN_ID);
    expect(await omarchy.plugin()).toEqual({ state: "available", target });
    expect(await omarchy.installPlugin()).toEqual({ state: "installed", target, enabled: true, outdated: false });
    expect(ran.map((entry) => [entry.file, ...entry.args])).toEqual([
      ["/usr/bin/omarchy", "plugin", "validate", PLUGIN_SOURCE],
      ["/usr/bin/omarchy-shell", "shell", "rescanPlugins"],
      ["/usr/bin/omarchy", "plugin", "enable", PLUGIN_ID],
      ["/usr/bin/omarchy", "plugin", "list", "--json"],
    ]);
    expect((await readdir(target)).sort()).toEqual(["Main.qml", "Panel.qml", "README.md", "manifest.json"]);
  });

  it("is not copied when Omarchy rejects it", async () => {
    const { home, omarchy } = await setup({ respond: (_file, args) => (args[1] === "validate" ? { code: 1, stderr: "symlinks are not allowed" } : undefined) });
    await expect(omarchy.installPlugin()).rejects.toThrow(/symlinks are not allowed/);
    await expect(stat(join(home, ".config", "omarchy", "plugins", PLUGIN_ID))).rejects.toThrow();
  });

  it("says when the installed copy is older than Klein's", async () => {
    const { home, omarchy } = await setup();
    const target = join(home, ".config", "omarchy", "plugins", PLUGIN_ID);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "manifest.json"), JSON.stringify({ version: "0.9.0" }));
    expect(await omarchy.plugin()).toEqual({ state: "installed", target, enabled: false, outdated: true });
  });
});
