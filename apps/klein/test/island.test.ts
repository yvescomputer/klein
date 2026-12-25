import { describe, expect, it, vi } from "vitest";
import { luaCall } from "@klein-kit/computer";
import { islandToast, notifyKind } from "../src/shared/island.js";

vi.mock("electron", () => ({ BrowserWindow: class {}, ipcMain: { on() {}, removeListener() {} }, screen: {} }));

const { hyprWorkArea, islandBounds, islandSupported, islandWindowRule, validShapes, ISLAND_HEIGHT, ISLAND_WIDTH } = await import("../src/main/island.js");

const approval = { owner: "s1", requestId: "r1" };

describe("island toasts", () => {
  it("answers a plain approval in place", () => {
    const toast = islandToast({ tabId: "t", title: "Fix", body: "Needs your approval: rm", kind: "approval", approval }, "i1", true);
    expect(toast.sticky).toBe(true);
    expect(toast.actions.map((action) => action.id)).toEqual(["deny", "allow"]);
  });

  it("sends questions and unanswerable approvals to Klein", () => {
    expect(islandToast({ tabId: "t", title: "Fix", body: "?", kind: "question", approval }, "i1", true).actions).toEqual([
      { id: "open", label: "Reply", primary: true },
    ]);
    expect(islandToast({ tabId: "t", title: "Fix", body: "x", kind: "approval", approval }, "i1", false).actions).toEqual([
      { id: "open", label: "Review", primary: true },
    ]);
  });

  it("lets finished chats time out", () => {
    const toast = islandToast({ tabId: "t", title: "Fix", body: "Finished.", kind: "done" }, "i1", false);
    expect(toast.sticky).toBe(false);
    expect(toast.actions).toEqual([{ id: "open", label: "Open", primary: false }]);
  });

  it("keeps text to one short line", () => {
    const toast = islandToast({ tabId: "t", title: "a\n  b", body: "x".repeat(400), kind: "done" }, "i1", false);
    expect(toast.title).toBe("a b");
    expect(toast.body.length).toBe(140);
    expect(toast.body.endsWith("…")).toBe(true);
  });

  it("reads requests from before kinds by their urgency", () => {
    expect(notifyKind({ tabId: "t", title: "", body: "", urgency: "critical" })).toBe("approval");
    expect(notifyKind({ tabId: "t", title: "", body: "" })).toBe("done");
  });
});

describe("island placement", () => {
  it("sits centred on the bottom of the work area", () => {
    expect(islandBounds({ x: 0, y: 25, width: 1440, height: 875 })).toEqual({
      x: (1440 - ISLAND_WIDTH) / 2,
      y: 25 + 875 - ISLAND_HEIGHT,
      width: ISLAND_WIDTH,
      height: ISLAND_HEIGHT,
    });
  });

  it("finds the focused Hyprland monitor's work area in logical pixels", () => {
    const area = hyprWorkArea([
      { x: 0, y: 0, width: 1920, height: 1080, scale: 1 },
      { x: 1920, y: 0, width: 2880, height: 1800, scale: 2, focused: true, reserved: [0, 30, 0, 10] },
    ]);
    expect(area).toEqual({ x: 1920, y: 30, width: 1440, height: 860 });
  });

  it("swaps a rotated monitor's sides", () => {
    expect(hyprWorkArea([{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, transform: 1 }])).toEqual({
      x: 0,
      y: 0,
      width: 1080,
      height: 1920,
    });
  });

  it("keeps Omarchy's titlebars off the island's window on Hyprland", () => {
    expect(luaCall("hl.window_rule", islandWindowRule())).toBe(
      'hl.window_rule({ name = "klein-island", match = { title = "^Klein Island$" }, ["hyprbars:no_bar"] = true })',
    );
  });

  it("is there on macOS and X11, and on Wayland only under Hyprland", () => {
    expect(islandSupported("darwin", {})).toBe(true);
    expect(islandSupported("linux", { XDG_SESSION_TYPE: "x11" })).toBe(true);
    expect(islandSupported("linux", { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-1" })).toBe(false);
    expect(
      islandSupported("linux", { XDG_SESSION_TYPE: "wayland", HYPRLAND_INSTANCE_SIGNATURE: "abc_1700000000_123" }),
    ).toBe(true);
  });
});

describe("island blur shapes", () => {
  it("takes six finite numbers per pill", () => {
    expect(validShapes([1, 2, 300, 44, 22, 1])).toEqual(Float64Array.from([1, 2, 300, 44, 22, 1]));
    expect(validShapes([])).toEqual(new Float64Array());
  });

  it("refuses anything else", () => {
    expect(validShapes([1, 2, 3])).toBeUndefined();
    expect(validShapes([1, 2, 3, 4, 5, Number.NaN])).toBeUndefined();
    expect(validShapes(["1", 2, 3, 4, 5, 6])).toBeUndefined();
    expect(validShapes(new Array(6 * 17).fill(1))).toBeUndefined();
    expect(validShapes("shapes")).toBeUndefined();
  });
});
