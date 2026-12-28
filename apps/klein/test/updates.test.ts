import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: vi.fn(() => "0.1.0"), getPath: vi.fn(() => "") },
  powerMonitor: { on: vi.fn() },
}));
const updater = vi.hoisted(() => {
  const instance = {
    channel: "latest",
    allowDowngrade: true,
    allowPrerelease: false,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    disableWebInstaller: false,
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  };
  return {
    touched: false,
    instance,
    get autoUpdater(): unknown {
      // Reading it is what makes electron-updater pick (and build) its updater.
      this.touched = true;
      return instance;
    },
  };
});
vi.mock("electron", () => electron);
vi.mock("electron-updater", () => updater);

const { Updates } = await import("../src/main/updates.js");
const { instance } = updater;
const platform = process.platform;
const resourcesPath = process.resourcesPath;
let resources: string;

function on(os: NodeJS.Platform, image?: string): void {
  Object.defineProperty(process, "platform", { value: os });
  vi.stubEnv("APPIMAGE", image);
}

function release(version = "0.2.0", url = "Klein.exe") {
  return {
    isUpdateAvailable: true,
    updateInfo: { version, tag: `v${version}`, files: [{ url, sha512: Buffer.alloc(64).toString("base64") }] },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("KLEIN_DISABLE_UPDATES", undefined);
  resources = mkdtempSync(join(tmpdir(), "klein-resources-"));
  electron.app.getPath.mockReturnValue(resources);
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
  instance.checkForUpdates.mockResolvedValue(release());
  instance.downloadUpdate.mockResolvedValue([]);
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "resourcesPath", { value: resourcesPath, configurable: true });
  rmSync(resources, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  electron.app.isPackaged = true;
  updater.touched = false;
  instance.allowDowngrade = true;
  instance.autoDownload = true;
  instance.autoInstallOnAppQuit = true;
  vi.useRealTimers();
});

describe("Updates", () => {
  it("reports the exact release for a Linux package without starting an installer", async () => {
    on("linux");
    writeFileSync(join(resources, "app-update.yml"), "provider: github\n");
    const ready = vi.fn();
    const updates = new Updates(ready, vi.fn());
    updates.start();
    expect(instance.autoDownload).toBe(false);
    expect(instance.autoInstallOnAppQuit).toBe(false);
    expect(await updates.check()).toMatchObject({
      state: "available", version: "0.2.0", url: "https://github.com/yvescomputer/klein/releases/tag/v0.2.0",
    });
    updates.install();
    expect(instance.downloadUpdate).not.toHaveBeenCalled();
    expect(instance.quitAndInstall).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  });

  it("leaves a package built without the release feed to its package manager, never loading the updater", async () => {
    on("linux");
    const updates = new Updates(vi.fn(), vi.fn());
    updates.start();
    expect(updates.status).toEqual({ state: "unsupported", note: "Updates arrive through your package manager." });
    expect(await updates.check()).toMatchObject({ state: "unsupported" });
    expect(updater.touched).toBe(false);
  });

  it("honours the package marker even if a parent process exported APPIMAGE", async () => {
    on("linux", join(resources, "another-app.AppImage"));
    writeFileSync(join(resources, "app-update.yml"), "provider: github\n");
    writeFileSync(join(resources, "package-type"), "pacman");
    const updates = new Updates(vi.fn(), vi.fn());
    expect((await updates.check()).state).toBe("available");
    expect(instance.downloadUpdate).not.toHaveBeenCalled();
    expect(instance.autoInstallOnAppQuit).toBe(false);
  });

  it("preserves a recovery copy before handing an AppImage to the auto-installer", async () => {
    const image = join(resources, "Klein.AppImage");
    on("linux", image);
    writeFileSync(image, "running image");
    instance.checkForUpdates.mockResolvedValue(release("0.2.0", "Klein-0.2.0.AppImage"));
    const ready = vi.fn();
    const updates = new Updates(ready, vi.fn());
    expect((await updates.check()).state).toBe("downloading");
    expect(instance.autoInstallOnAppQuit).toBe(false);
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith({ version: "0.2.0" }));
    expect(instance.autoInstallOnAppQuit).toBe(true);
    writeFileSync(image, "updated");
    const dir = join(resources, "update-recovery");
    expect(readdirSync(dir)).toEqual(["Klein.previous.AppImage"]);
    expect(readFileSync(join(dir, "Klein.previous.AppImage"), "utf8")).toBe("running image");
    updates.install();
    expect(instance.quitAndInstall).toHaveBeenCalledOnce();
  });

  it("blocks installation if the old AppImage cannot be saved", async () => {
    on("linux", join(resources, "missing.AppImage"));
    instance.checkForUpdates.mockResolvedValue(release("0.2.0", "Klein.AppImage"));
    const updates = new Updates(vi.fn(), vi.fn());
    await updates.check();
    await vi.waitFor(() => expect(updates.status.state).toBe("error"));
    expect(updates.status.error).toContain("recovery");
    expect(instance.autoInstallOnAppQuit).toBe(false);
    expect(instance.downloadUpdate).not.toHaveBeenCalled();
  });

  it("pins the next channel for preview builds and checks immediately when requested", async () => {
    on("darwin");
    electron.app.getVersion.mockReturnValue("1.0.0-next.4");
    instance.checkForUpdates.mockResolvedValue(release("1.0.0-next.5", "Klein-1.0.0-next.5-arm64-mac.zip"));
    const updates = new Updates(vi.fn(), vi.fn());
    await updates.check();
    expect(instance).toMatchObject({ channel: "next", allowPrerelease: true, allowDowngrade: false });
    expect(updates.ready).toEqual({ version: "1.0.0-next.5" });
  });

  it("checks stable builds on schedule without allowing downgrades or web installers", async () => {
    on("win32");
    instance.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false });
    const updates = new Updates(vi.fn(), vi.fn());
    updates.start();
    updates.start();
    expect(instance).toMatchObject({ channel: "latest", allowPrerelease: false, allowDowngrade: false, disableWebInstaller: true });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(instance.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(updates.status.state).toBe("current");
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(instance.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["preview from stable", "0.1.0", release("0.2.0-next.1")],
    ["fallback to stable from preview", "0.1.0-next.1", release()],
    ["mismatched tag", "0.1.0", { isUpdateAvailable: true, updateInfo: { ...release().updateInfo, tag: "v0.1.0" } }],
    ["missing SHA-512", "0.1.0", { isUpdateAvailable: true, updateInfo: { ...release().updateInfo, files: [{ url: "Klein.exe" }] } }],
    ["wrong platform", "0.1.0", release("0.2.0", "Klein.zip")],
    ["external URL", "0.1.0", release("0.2.0", "https://example.com/Klein.exe")],
  ] as const)("rejects %s before downloading", async (_, current, result) => {
    on("win32");
    electron.app.getVersion.mockReturnValue(current);
    instance.checkForUpdates.mockResolvedValue(result);
    const updates = new Updates(vi.fn(), vi.fn());
    expect((await updates.check()).state).toBe("error");
    expect(instance.downloadUpdate).not.toHaveBeenCalled();
    expect(instance.autoInstallOnAppQuit).toBe(false);
  });

  it("allows retry after failures, hides raw responses and never offers an unverified installer", async () => {
    on("win32");
    instance.checkForUpdates.mockRejectedValueOnce(new Error("private response"));
    instance.downloadUpdate.mockRejectedValueOnce(new Error("private failure"));
    const updates = new Updates(vi.fn(), vi.fn());
    expect((await updates.check()).state).toBe("error");
    expect(updates.status.error).not.toContain("private");
    await updates.check();
    expect(updates.status.state).toBe("error");
    expect(updates.status.error).not.toContain("private");
    updates.install();
    expect(instance.quitAndInstall).not.toHaveBeenCalled();
    expect(instance.autoInstallOnAppQuit).toBe(false);
    await updates.check();
    expect(updates.ready).toEqual({ version: "0.2.0" });
    instance.on.mock.calls[0]![1](new Error("native installer failed"));
    expect(updates.ready).toBeNull();
    expect(updates.status.state).toBe("error");
  });

  it("tries a failed check again by itself, then waits for the schedule", async () => {
    on("darwin");
    instance.checkForUpdates.mockRejectedValue(new Error("offline"));
    const updates = new Updates(vi.fn(), vi.fn());
    updates.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(updates.status).toMatchObject({ state: "error", retryAt: Date.now() + 60_000 });
    for (const [index, minutes] of [1, 5, 15, 60].entries()) {
      await vi.advanceTimersByTimeAsync(minutes * 60_000 - 1);
      expect(instance.checkForUpdates).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(instance.checkForUpdates).toHaveBeenCalledTimes(index + 2);
    }
    expect(updates.status.state).toBe("error");
    expect(updates.status.retryAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(instance.checkForUpdates).toHaveBeenCalledTimes(5);
  });

  it("downloads after a retry finds the network back, and cancels a retry a manual check beat", async () => {
    on("win32");
    instance.checkForUpdates.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    const updates = new Updates(vi.fn(), vi.fn());
    await updates.check();
    await updates.check();
    expect(updates.status.retryAt).toBe(Date.now() + 5 * 60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(updates.ready).toEqual({ version: "0.2.0" });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(instance.downloadUpdate).toHaveBeenCalledOnce();
  });

  it("checks after waking when one is overdue or the last one failed, not on every wake", async () => {
    on("win32");
    instance.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false });
    const updates = new Updates(vi.fn(), vi.fn());
    updates.start();
    await vi.advanceTimersByTimeAsync(15_000);
    const wake = electron.powerMonitor.on.mock.calls.find(([name]) => name === "resume")![1] as () => void;
    wake();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(instance.checkForUpdates).toHaveBeenCalledTimes(1);
    // The clock moves on during sleep; timers don't.
    vi.setSystemTime(Date.now() + 7 * 60 * 60 * 1000);
    wake();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(instance.checkForUpdates).toHaveBeenCalledTimes(2);
    instance.checkForUpdates.mockRejectedValueOnce(new Error("offline"));
    await updates.check();
    wake();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(instance.checkForUpdates).toHaveBeenCalledTimes(4);
    expect(updates.status.state).toBe("current");
  });

  it("reports download progress in whole steps, and only while downloading", async () => {
    on("win32");
    let finish = () => {};
    instance.downloadUpdate.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const status = vi.fn();
    const updates = new Updates(vi.fn(), status);
    await updates.check();
    status.mockClear();
    const progress = instance.on.mock.calls.find(([name]) => name === "download-progress")![1] as (info: { percent: number }) => void;
    for (const percent of [42.1, 42.9, 43]) progress({ percent });
    expect(status.mock.calls.map(([value]) => value.percent)).toEqual([42, 43]);
    expect(updates.status).toMatchObject({ state: "downloading", version: "0.2.0", percent: 43 });
    finish();
    await vi.waitFor(() => expect(updates.status.state).toBe("ready"));
    progress({ percent: 100 });
    expect(updates.status.state).toBe("ready");
  });

  it("never checks from a development run or an explicit recovery launch", async () => {
    on("darwin");
    electron.app.isPackaged = false;
    expect((await new Updates(vi.fn(), vi.fn()).check()).state).toBe("unsupported");
    electron.app.isPackaged = true;
    vi.stubEnv("KLEIN_DISABLE_UPDATES", "1");
    expect((await new Updates(vi.fn(), vi.fn()).check()).note).toContain("paused");
    expect(updater.touched).toBe(false);
  });
});
