import { describe, expect, it } from "vitest";
import { formatAccelerator, SHORTCUTS } from "../src/shared/ipc.js";

describe("formatAccelerator", () => {
  it("writes a Mac's glyphs in their fixed order", () => {
    expect(formatAccelerator("CmdOrCtrl+T", "darwin")).toBe("⌘T");
    expect(formatAccelerator("CmdOrCtrl+Shift+D", "darwin")).toBe("⇧⌘D");
    expect(formatAccelerator("Shift+CmdOrCtrl+T", "darwin")).toBe("⇧⌘T");
    expect(formatAccelerator("Ctrl+Tab", "darwin")).toBe("⌃Tab");
    expect(formatAccelerator("CmdOrCtrl+,", "darwin")).toBe("⌘,");
  });

  it("spells the keys out with Ctrl elsewhere", () => {
    expect(formatAccelerator("CmdOrCtrl+T", "linux")).toBe("Ctrl+T");
    expect(formatAccelerator("CmdOrCtrl+Shift+D", "linux")).toBe("Ctrl+Shift+D");
    expect(formatAccelerator("Shift+CmdOrCtrl+T", "win32")).toBe("Ctrl+Shift+T");
    expect(formatAccelerator("Ctrl+Shift+Tab", "linux")).toBe("Ctrl+Shift+Tab");
    expect(formatAccelerator("CmdOrCtrl+,", "linux")).toBe("Ctrl+,");
  });

  it("keeps a literal plus key", () => {
    expect(formatAccelerator("CmdOrCtrl++", "linux")).toBe("Ctrl++");
    expect(formatAccelerator("CmdOrCtrl++", "darwin")).toBe("⌘+");
  });

  it.each(["linux", "darwin", "win32"])("gives every menu command keys of its own on %s", (platform) => {
    const keys = Object.values(SHORTCUTS).map((accelerator) => formatAccelerator(accelerator, platform));
    expect(formatAccelerator(SHORTCUTS["settle-chat"], platform)).toBe(platform === "darwin" ? "⇧⌘S" : "Ctrl+Shift+S");
    expect(new Set(keys).size).toBe(keys.length);
    expect(formatAccelerator(SHORTCUTS["next-attention"], "linux")).toBe("Ctrl+Shift+A");
    expect(formatAccelerator(SHORTCUTS["next-attention"], "darwin")).toBe("⇧⌘A");
    expect(formatAccelerator(SHORTCUTS["pin-chat"], "linux")).toBe("Ctrl+Shift+P");
    expect(formatAccelerator(SHORTCUTS["pin-chat"], "darwin")).toBe("⇧⌘P");
  });

  it("covers every menu command", () => {
    expect(SHORTCUTS.search).toBe("CmdOrCtrl+K");
    for (const accelerator of Object.values(SHORTCUTS)) {
      expect(formatAccelerator(accelerator, "linux")).not.toMatch(/[⌘⇧⌃⌥]/);
    }
  });
});
