import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cliLauncher, describeInstall, installCli, pathSetup } from "../src/main/cli-install.js";
import type { CliEnvironment, CliIo } from "../src/main/cli-install.js";

function temporaryHome() {
  const home = mkdtempSync(join(tmpdir(), "klein-cli-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

function environment(overrides: Partial<CliEnvironment> = {}): CliEnvironment {
  return {
    platform: "linux",
    home: overrides.home ?? temporaryHome(),
    env: { SHELL: "/usr/bin/zsh", PATH: "/usr/bin" },
    execPath: "/home/a/Klein/klein",
    appPath: "/home/a/Klein/resources/app.asar",
    ...overrides,
  };
}

/** A shell whose PATH is `path`. */
const shell = (path: string | undefined): CliIo => ({ shellPath: async () => path });

/** Use the host filesystem for the installation, but never the real Windows registry. */
function windowsSetup() {
  const root = temporaryHome();
  const app = join(root, "Program Files", "Klein");
  const local = join(root, "Local App Data");
  const env: CliEnvironment = {
    platform: "win32",
    home: join(root, "My Home"),
    env: { LOCALAPPDATA: local },
    execPath: join(app, "Klein.exe"),
    appPath: join(app, "resources", "app.asar"),
  };
  let path = join(root, "other");
  const io = {
    shellPath: vi.fn(async () => undefined),
    windowsUserPath: {
      get: async () => path,
      set: vi.fn(async (value: string) => { path = value; }),
    },
  };
  return { env, io, dir: join(local, "Klein", "bin"), other: path };
}

describe("cliLauncher", () => {
  it("runs the app's command line with its own Electron as Node", () => {
    const launcher = cliLauncher(environment({ execPath: "/opt/it's/klein" }));
    expect(launcher).toMatchObject({ kind: "script" });
    expect(launcher.kind === "script" && launcher.content).toContain(
      `ELECTRON_RUN_AS_NODE=1 exec '/opt/it'\\''s/klein' '${join("/home/a/Klein/resources/app.asar", "dist/cli.js")}' "$@"`,
    );
  });

  it("links an AppImage itself, which mounts somewhere new each run", () => {
    expect(cliLauncher(environment({ env: { APPIMAGE: "/home/a/Apps/Klein.AppImage" } }))).toEqual({
      kind: "symlink",
      target: "/home/a/Apps/Klein.AppImage",
    });
  });

  it("writes a .cmd on Windows", () => {
    const launcher = cliLauncher(environment({ platform: "win32", execPath: "C:\\Klein\\Klein.exe", appPath: "C:\\Klein\\resources\\app.asar" }));
    expect(launcher.kind === "script" && launcher.content).toContain("set ELECTRON_RUN_AS_NODE=1");
  });
});

describe("pathSetup", () => {
  it("picks the startup file of the user's shell", () => {
    const base = environment({ home: "/home/a" });
    expect(pathSetup(base, posix.join(base.home, ".local/bin"))).toEqual({
      file: join(base.home, ".zshrc"),
      text: '\n# Added by Klein for the klein command\nexport PATH="$HOME/.local/bin:$PATH"\n',
    });
    expect(pathSetup({ ...base, env: { SHELL: "/bin/bash" } }, "/x").file).toBe(join(base.home, ".bashrc"));
    expect(pathSetup({ ...base, env: { SHELL: "/usr/bin/fish" } }, "/x").file).toBe(join(base.home, ".config/fish/conf.d/klein.fish"));
    expect(pathSetup({ ...base, env: {} }, "/x").file).toBe(join(base.home, ".profile"));
  });
});

describe("installCli", () => {
  // PATH separators, shell startup files, execute bits and symlink targets are OS-specific.
  const posixTest = it.skipIf(process.platform === "win32");
  posixTest("installs a launcher, and puts its folder on the shell's PATH once", async () => {
    const env = environment();
    const result = await installCli(env, shell("/nonexistent/bin"));
    const bin = join(env.home, ".local/bin/klein");
    expect(result).toEqual({ status: "installed", path: "~/.local/bin/klein", onPath: false, pathAddedTo: "~/.zshrc" });
    expect(statSync(bin).mode & 0o111).not.toBe(0);
    expect(readFileSync(join(env.home, ".zshrc"), "utf8")).toContain('export PATH="$HOME/.local/bin:$PATH"');
    // Again: nothing to do, and the line isn't added twice.
    expect(await installCli(env, shell("/nonexistent/bin"))).toMatchObject({ status: "present" });
    expect(readFileSync(join(env.home, ".zshrc"), "utf8").match(/Added by Klein/g)).toHaveLength(1);
    expect(describeInstall(result)).toBe("Installed klein · open a new terminal (PATH set in ~/.zshrc)");
  });

  posixTest("leaves the shell alone when the folder is on its PATH already, and refreshes an old launcher", async () => {
    const env = environment();
    const dir = join(env.home, ".local/bin");
    await installCli(env, shell(`${dir}:/nonexistent/bin`));
    const moved = { ...env, execPath: "/new/klein" };
    expect(await installCli(moved, shell(`${dir}:/nonexistent/bin`))).toEqual({ status: "updated", path: "~/.local/bin/klein", onPath: true });
    expect(() => lstatSync(join(env.home, ".zshrc"))).toThrow();
  });

  posixTest("links an AppImage", async () => {
    const env = environment({ env: { SHELL: "/bin/bash", APPIMAGE: "/home/a/Klein-1.0.AppImage" } });
    await installCli(env, shell(join(env.home, ".local/bin")));
    expect(readlinkSync(join(env.home, ".local/bin/klein"))).toBe("/home/a/Klein-1.0.AppImage");
  });

  it("won't replace another program's klein", async () => {
    const env = environment();
    mkdirSync(join(env.home, ".local/bin"), { recursive: true });
    writeFileSync(join(env.home, ".local/bin/klein"), "#!/bin/sh\necho other\n");
    await expect(installCli(env, shell("/usr/bin"))).rejects.toThrow("another program's");
  });

  posixTest("says when another klein comes first on the PATH", async () => {
    const env = environment();
    const other = join(env.home, "other");
    mkdirSync(other);
    writeFileSync(join(other, "klein"), "");
    const result = await installCli(env, shell(`${other}:${join(env.home, ".local/bin")}`));
    expect(result.shadowedBy).toBe(join(other, "klein"));
    expect(describeInstall(result)).toBe(`Installed ~/.local/bin/klein, but ${join(other, "klein")} runs first`);
  });
});

describe("installCli on Windows", () => {
  it("installs a quoted command script and adds its directory to the user PATH once", async () => {
    const { env, io, dir, other } = windowsSetup();
    const path = join(dir, "klein.cmd");
    const result = await installCli(env, io);
    expect(result).toEqual({ status: "installed", path, onPath: false, pathAddedTo: "your user PATH" });
    expect(readFileSync(path, "utf8")).toContain(
      `set ELECTRON_RUN_AS_NODE=1\r\n"${env.execPath}" "${join(env.appPath, "dist", "cli.js")}" %*\r\n`,
    );
    expect(await io.windowsUserPath.get()).toBe(`${other};${dir}`);
    expect(await installCli(env, io)).toEqual({ status: "present", path, onPath: true });
    expect(io.windowsUserPath.set).toHaveBeenCalledOnce();
    expect(io.shellPath).not.toHaveBeenCalled();
  });

  it("refreshes a launcher without duplicating an existing case-insensitive PATH entry", async () => {
    const { env, io, dir } = windowsSetup();
    io.windowsUserPath.get = async () => `${dir.toUpperCase()}\\`;
    await installCli(env, io);
    const moved = { ...env, execPath: join(env.home, "New Folder", "Klein.exe") };
    const path = join(dir, "klein.cmd");
    expect(await installCli(moved, io)).toEqual({ status: "updated", path, onPath: true });
    expect(readFileSync(path, "utf8")).toContain(`"${moved.execPath}"`);
    expect(io.windowsUserPath.set).not.toHaveBeenCalled();
  });

  it("reports a program earlier on PATH even when LOCALAPPDATA is missing", async () => {
    const { env, io, other } = windowsSetup();
    const exe = join(other, "klein.exe");
    mkdirSync(other);
    writeFileSync(exe, "");
    const result = await installCli({ ...env, env: {} }, io);
    expect(result.shadowedBy).toBe(exe);
    expect(readFileSync(join(env.home, "AppData", "Local", "Klein", "bin", "klein.cmd"), "utf8")).toContain("setlocal");
  });

  it("leaves an unrelated .cmd and the user PATH untouched", async () => {
    const { env, io, dir } = windowsSetup();
    const path = join(dir, "klein.cmd");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, "@echo other\r\n");
    await expect(installCli(env, io)).rejects.toThrow("another program's");
    expect(readFileSync(path, "utf8")).toBe("@echo other\r\n");
    expect(io.windowsUserPath.set).not.toHaveBeenCalled();
  });
});
