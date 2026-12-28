import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppImageUpdater } from "electron-updater";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Updates } from "../src/main/updates.js";

// Exercise electron-updater's actual GitHub feed selection offline. A package
// install on Linux gives us the release URL without downloading or installing.
const mocks = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: vi.fn(() => "") },
  updater: null as AppImageUpdater | null,
}));
vi.mock("electron", () => ({ app: mocks.app, powerMonitor: { on: vi.fn() } }));
vi.mock("electron-updater", () => ({ get autoUpdater() { return mocks.updater; } }));

const platform = process.platform;
const resourcesPath = process.resourcesPath;
let resources: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("KLEIN_DISABLE_UPDATES", undefined);
  vi.stubEnv("APPIMAGE", undefined);
  vi.stubEnv("TEST_UPDATER_ARCH", "x64");
  resources = mkdtempSync(join(tmpdir(), "klein-provider-"));
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
  Object.defineProperty(process, "platform", { value: "linux" });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "resourcesPath", { value: resourcesPath, configurable: true });
  rmSync(resources, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it.each([
  ["1.0.0", "latest", "1.0.1", "available"],
  ["1.1.0-next.2", "next", "1.1.0-next.3", "available"],
  ["1.2.0-next.1", "next", "1.1.0-next.3", "current"],
])("uses the GitHub feed for %s and refuses downgrades", async (version, channel, expected, state) => {
  const { AppImageUpdater } = await vi.importActual<typeof import("electron-updater")>("electron-updater");
  writeFileSync(join(resources, "app-update.yml"), "provider: github\n");
  mocks.app.getVersion.mockReturnValue(version);
  const updater = new AppImageUpdater(null, { version, isPackaged: true, userDataPath: resources, whenReady: vi.fn() });
  updater.isUpdaterActive = () => true;
  const entries = ["1.1.0-next.3", "1.0.1", "1.1.0-next.2"].map((tag) =>
    `<entry><link href="https://github.com/yvescomputer/klein/releases/tag/v${tag}"/><title>Klein</title></entry>`);
  const request = vi.fn(async ({ path }: { path: string }) => {
    if (path.endsWith(".atom")) return `<feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;
    if (path.endsWith("/latest")) return JSON.stringify({ tag_name: "v1.0.1" });
    return JSON.stringify({ version: expected, files: [{ url: "Klein.AppImage", sha512: Buffer.alloc(64).toString("base64") }] });
  });
  Object.assign(updater, { httpExecutor: { request } });
  updater.setFeedURL({ provider: "github", owner: "yvescomputer", repo: "klein" });
  mocks.updater = updater;
  const updates = new Updates(vi.fn(), vi.fn());
  expect((await updates.check()).state).toBe(state);
  expect(request.mock.calls.at(-1)?.[0].path).toBe(`/yvescomputer/klein/releases/download/v${expected}/${channel}-linux.yml`);
});
