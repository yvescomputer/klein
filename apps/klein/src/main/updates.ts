import { constants, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { app } from "electron";
import { autoUpdater, type UpdateInfo } from "electron-updater";
import type { UpdateReady, UpdateStatus } from "../shared/ipc.js";
import { releaseChannel, RELEASES_URL } from "../shared/releases.js";

/** Let startup (window, sessions, mobile server) settle before touching the network. */
const FIRST_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

type UpdateMode =
  | { mode: "install" | "notify"; channel: "latest" | "next" }
  | { mode: "off"; note: string };

/**
 * Only AppImages replace themselves on Linux. A pacman, deb or rpm updater
 * may otherwise run privileged package-manager commands as the app quits.
 */
function updateMode(): UpdateMode {
  if (!app.isPackaged) return { mode: "off", note: "Development build: updates are off." };
  if (process.env["KLEIN_DISABLE_UPDATES"] === "1") {
    return { mode: "off", note: "Updates paused by KLEIN_DISABLE_UPDATES." };
  }
  const channel = releaseChannel(app.getVersion());
  if (!channel) return { mode: "off", note: "This build has no release channel." };
  // APPIMAGE can also be inherited from another app which launched Klein.
  // Use the same package marker that selects electron-updater's package updater.
  if (process.platform === "linux" && (!process.env["APPIMAGE"] || existsSync(join(process.resourcesPath, "package-type")))) {
    return existsSync(join(process.resourcesPath, "app-update.yml"))
      ? { mode: "notify", channel }
      : { mode: "off", note: "Updates arrive through your package manager." };
  }
  return { mode: "install", channel };
}

/**
 * The GitHub provider can fall back to latest.yml if a prerelease feed
 * is missing. Require our tag, channel and an installer for this platform
 * before giving electron-updater permission to download and verify it.
 */
function validRelease(info: UpdateInfo, mode: Exclude<UpdateMode, { mode: "off" }>): boolean {
  if (releaseChannel(info.version) !== mode.channel || !("tag" in info) || info.tag !== `v${info.version}`) {
    return false;
  }
  if (mode.mode === "notify") return true;
  const suffix = process.platform === "darwin" ? ".zip" : process.platform === "win32" ? ".exe" : ".appimage";
  return Array.isArray(info.files)
    && info.files.every((file) =>
      typeof file?.url === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._ -]+$/.test(file.url)
      && typeof file.sha512 === "string" && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512))
    && info.files.some((file) => file.url.toLowerCase().endsWith(suffix));
}

/**
 * electron-updater removes the original AppImage before moving in the
 * new one. Keep one private copy even if the replacement fails to launch.
 * A failed copy, e.g. a full disk, must leave the last recovery file intact.
 */
async function preserveAppImage(): Promise<void> {
  const source = process.env["APPIMAGE"];
  if (!source || !isAbsolute(source)) throw new Error("Missing AppImage");
  const dir = join(app.getPath("userData"), "update-recovery");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(dir, "pending-"));
  try {
    const file = join(temp, "Klein.AppImage");
    await copyFile(source, file, constants.COPYFILE_FICLONE);
    await chmod(file, 0o700);
    await rename(file, join(dir, "Klein.previous.AppImage"));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export class Updates {
  #ready: UpdateReady | null = null;
  #status: UpdateStatus;
  #timer: ReturnType<typeof setInterval> | undefined;
  readonly #mode = updateMode();
  readonly #onReady: (update: UpdateReady) => void;
  readonly #onStatus: (status: UpdateStatus) => void;

  constructor(onReady: (update: UpdateReady) => void, onStatus: (status: UpdateStatus) => void) {
    this.#onReady = onReady;
    this.#onStatus = onStatus;
    this.#status = this.#mode.mode === "off" ? { state: "unsupported", note: this.#mode.note } : { state: "idle" };
  }

  get ready(): UpdateReady | null {
    return this.#ready;
  }

  get status(): UpdateStatus {
    return this.#status;
  }

  #set(status: UpdateStatus): void {
    this.#status = status;
    this.#onStatus(status);
  }

  #fail(error: string): void {
    autoUpdater.autoInstallOnAppQuit = false;
    this.#ready = null;
    this.#set({ state: "error", checkedAt: Date.now(), error });
  }

  start(): void {
    if (this.#mode.mode === "off" || this.#timer !== undefined) return;
    autoUpdater.channel = this.#mode.channel;
    autoUpdater.allowPrerelease = this.#mode.channel === "next";
    // Setting channel implicitly enables downgrades in electron-updater.
    autoUpdater.allowDowngrade = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    // Raw updater logs can include HTTP bodies and local paths.
    autoUpdater.logger = null;
    autoUpdater.on("error", () => {
      // Check/download errors also reject the corresponding promise below.
      if (this.#ready) this.#fail("The installer failed. Try again or reinstall from Releases.");
    });
    setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS);
    this.#timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
  }

  /** Resolve as soon as the check finishes. Downloads run in the background. */
  async check(): Promise<UpdateStatus> {
    const { state } = this.#status;
    if (this.#mode.mode === "off" || state === "ready" || state === "checking" || state === "downloading") {
      return this.#status;
    }
    this.start();
    this.#set({ state: "checking" });
    try {
      const result = await autoUpdater.checkForUpdates();
      const checkedAt = Date.now();
      if (!result) {
        this.#fail("Update service unavailable. Try again later.");
      } else if (!result.isUpdateAvailable) {
        this.#set({ state: "current", checkedAt });
      } else if (!validRelease(result.updateInfo, this.#mode)) {
        this.#fail("Unexpected release metadata. Check Releases before updating.");
      } else {
        const { version } = result.updateInfo;
        if (this.#mode.mode === "notify") {
          this.#set({ state: "available", checkedAt, version, url: `${RELEASES_URL}/tag/v${version}` });
        } else {
          this.#set({ state: "downloading", checkedAt, version });
          void this.#download(version);
        }
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      this.#fail(code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS"
        ? "No releases have been published for this channel yet."
        : "Couldn’t check for updates. Check your connection and try again.");
    }
    return this.#status;
  }

  async #download(version: string): Promise<void> {
    if (process.platform === "linux") {
      try {
        await preserveAppImage();
      } catch {
        this.#fail("Couldn’t save a recovery copy of Klein. Check disk space and try again.");
        return;
      }
    }
    try {
      autoUpdater.autoInstallOnAppQuit = true;
      await autoUpdater.downloadUpdate();
    } catch {
      this.#fail("Couldn’t download or verify the update. Try again or reinstall from Releases.");
      return;
    }
    this.#ready = { version };
    this.#set({ state: "ready", checkedAt: Date.now(), version });
    this.#onReady(this.#ready);
  }

  /** Quit into the downloaded installer. Callers wind the app down first. */
  install(): void {
    if (this.#ready === null) return;
    autoUpdater.quitAndInstall();
  }
}
