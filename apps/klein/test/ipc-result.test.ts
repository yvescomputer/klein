import { expect, it, vi } from "vitest";
import { ipcReply, ipcValue } from "../src/shared/ipc-result.js";

it("returns provider failures to preload without throwing into Electron's logger", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const fail of [
      () => { throw new Error("private prompt"); },
      () => Promise.reject(new Error("private prompt")),
    ]) {
      const reply = await ipcReply(fail);
      expect(reply).toEqual({ ok: false, message: "private prompt" });
      expect(() => ipcValue(reply)).toThrow("private prompt");
    }
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
    warn.mockRestore();
  }
});

it("passes through provider data even if it resembles an IPC error", async () => {
  for (const value of [false, null, undefined, { ok: false, message: "a reply" }, new Uint8Array([42])]) {
    expect(ipcValue(structuredClone(await ipcReply(() => value)))).toEqual(value);
  }
});
