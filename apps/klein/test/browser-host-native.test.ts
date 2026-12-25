import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserHub, browserSocketPath } from "@klein-kit/computer";
import { nativeFrame, NativeFrames } from "@klein-kit/computer/browser-host";
import { buildBrowserHost } from "../native/build-native.mjs";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const work of cleanup.splice(0).reverse()) await work();
});

describe.runIf(process.platform === "darwin")("standalone macOS browser relay", () => {
  it("relays frames in both directions without Electron or Node", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-host-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const binary = await buildBrowserHost(dir);
    const hub = await BrowserHub.listen({ path: browserSocketPath(dir) });
    cleanup.push(() => hub.close());
    const child = spawn(binary!, ["--socket", hub.path], { stdio: "pipe" });
    cleanup.push(async () => { child.kill(); });
    const frames = new NativeFrames();
    let welcome: () => void;
    const connected = new Promise<void>((resolve) => { welcome = resolve; });
    child.stdout.on("data", (chunk: Buffer) => {
      for (const line of frames.push(chunk)) {
        const message = JSON.parse(line);
        if (message.type === "welcome") welcome();
        if (message.type === "call") child.stdin.write(nativeFrame(JSON.stringify({ type: "result", id: message.id, result: { title: "Grüezi 👋" } })));
      }
    });
    child.stdin.write(nativeFrame(JSON.stringify({ type: "hello", protocol: 1, version: "1.0.0", browser: "Chrome" }, null, 2)));
    await connected;
    expect(await hub.call("tabs.info", { tab: 1 })).toEqual({ title: "Grüezi 👋" });
    child.stdin.end();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    expect(hub.connected).toBe(false);
  }, 30_000);
});
