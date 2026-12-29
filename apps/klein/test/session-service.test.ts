import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { connectWorkspace, listenForWindow, WorkspaceHandlers, WorkspaceLink } from "../src/main/session-service.js";
import { LegacySuggestions } from "../src/main/legacy-suggestions.js";
import { DEFAULT_SETTINGS } from "../src/shared/ipc.js";
import { WindowHandoff } from "../src/main/window-handoff.js";

describe("window handoff", () => {
  it("replays events in order once, after the new window takes the snapshot", () => {
    const received: unknown[] = [];
    const stream = new WindowHandoff((_, value) => received.push(value));
    stream.send("klein:events", "before");
    stream.pause();
    stream.send("klein:events", "approval");
    stream.save([]);
    stream.pause(); // the old process exits
    stream.send("klein:computer-frame", "stale");
    stream.send("klein:workspace", "included in bootstrap");
    expect(stream.bootstrap()).toEqual([]);
    stream.send("klein:workspace", "after bootstrap");
    stream.send("klein:connections", "finished");
    expect(received).toEqual(["before"]);
    stream.resume();
    stream.resume();
    stream.send("klein:events", "live");
    expect(received).toEqual(["before", "approval", "after bootstrap", "finished", "live"]);
    expect(stream.bootstrap()).toBeUndefined();
  });

  it("falls back to live sessions when disconnected output exceeds the memory budget", () => {
    const received: unknown[] = [];
    const stream = new WindowHandoff((_, value) => received.push(value), 128);
    stream.pause();
    stream.save([]);
    stream.send("klein:events", "x".repeat(500));
    expect(stream.bootstrap()).toBeUndefined();
    stream.send("klein:events", "new");
    stream.resume();
    expect(received).toEqual(["new"]);
  });

  it("retains the suggestion opt-in across older hosts until the new service accepts it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "klein-suggestions-"));
    try {
      const pending = new LegacySuggestions(dir);
      const call = vi.fn().mockResolvedValueOnce({}).mockResolvedValue({ composerSuggestions: true });
      expect(pending.enabled).toBe(false);
      pending.save(true);
      pending.save(undefined); // An unrelated patch.
      expect(pending.settings(DEFAULT_SETTINGS).composerSuggestions).toBe(true);
      const next = new LegacySuggestions(dir);
      await next.migrate({ call });
      expect(new LegacySuggestions(dir).enabled).toBe(true);
      await next.migrate({ call });
      expect(call).toHaveBeenCalledWith("invoke", { channel: "settings:patch", args: [{ composerSuggestions: true }] });
      expect(new LegacySuggestions(dir).enabled).toBe(false);
      next.save(true);
      next.save(false);
      await new LegacySuggestions(dir).migrate({ call });
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a host busy through async requests and rejects unknown channels", async () => {
    const handlers = new WorkspaceHandlers();
    handlers.handle("session:start", (_, input) => Promise.resolve(input));
    const opening = handlers.invoke("session:start", ["agent"], false);
    expect(handlers.busy).toBe(true);
    expect(await opening).toBe("agent");
    expect(handlers.busy).toBe(false);
    await expect(handlers.invoke("quit", [], false)).rejects.toThrow();
    await expect(handlers.invoke("session:start", [], true)).rejects.toThrow();
  });
});

describe.skipIf(process.platform !== "linux")("workspace socket", () => {
  it("handles concurrent calls, large binary data, errors and a second desktop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "klein-link-"));
    const path = join(dir, "test.sock");
    const events: unknown[] = [];
    let count = 0;
    const close = await listenForWindow(path, (socket) => {
      count++;
      const peer = new WorkspaceLink(socket, (method, data) => {
        if (method === "fail") throw new Error("Provider failed");
        if (method === "hang") return new Promise(() => {});
        peer.send("progress", count);
        return data;
      });
    });
    const open = () => connectWorkspace(path, () => { throw new Error("duplicate service"); }, (_, value) => events.push(value));
    try {
      const first = await open();
      const bytes = new Uint8Array(1024 * 1024).fill(3);
      const a = first.call<Uint8Array>("echo", bytes);
      const b = first.call("echo", { empty: undefined });
      expect(Buffer.compare(await a, bytes)).toBe(0);
      expect(await b).toStrictEqual({ empty: undefined });
      await expect(first.call("fail")).rejects.toThrow("Provider failed");
      const pending = first.call("hang");
      first.end();
      await expect(pending).rejects.toThrow("disconnected");
      const second = await open();
      expect(await second.call("echo", "still here")).toBe("still here");
      second.end();
      await second.closed;
      expect(events).toEqual([1, 1, 2]);
    } finally {
      close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
