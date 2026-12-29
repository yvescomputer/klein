// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = (file: string) => readFileSync(join(process.cwd(), "resources/browser-extension", file), "utf8");

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Klein's isolated browser page script", () => {
  it("paginates rows, returns actionable refs and excludes passwords and non-web links", () => {
    document.body.innerHTML = `
      <input type="hidden" value="private">
      <label>PIN <input type="password" value="secret"></label>
      <div role="textbox" aria-placeholder="Passcode">private</div>
      <a href="data:text/plain,no">Data</a>
      <a href="https://user:pass@example.org/detail">Details</a>
      <table><tr><th>City</th><th>Quantity</th></tr><tr><td>Zurich</td><td>3</td></tr></table>
      <div id="host"></div>`;
    const shadow = document.querySelector("#host")!.attachShadow({ mode: "open" });
    shadow.innerHTML = "<h3>Shadow heading</h3>";
    // JSDOM doesn't lay out a page.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(2, 4, 100, 60));
    for (const element of [...document.querySelectorAll("*"), ...shadow.querySelectorAll("*")]) {
      Object.defineProperty(element, "innerText", { get: () => element.textContent ?? "" });
    }
    const url = "https://example.org/";
    const api = runInNewContext(script("page.js") + "\nglobalThis.__klein", {
      document, location: { href: url }, URL, getComputedStyle: () => ({ opacity: 1 }),
    }) as { extract(input: Record<string, unknown>): { items: unknown[]; next_offset?: number; error?: string } };
    const read = (kind: string, offset = 0, query?: string) => api.extract({ kind, offset, limit: 1, url, query });
    const headers = read("rows");
    expect(headers).toMatchObject({ next_offset: 1, items: [{ table: 1, cells: ["City", "Quantity"] }] });
    const rows = read("rows", headers.next_offset);
    expect(rows.items).toMatchObject([{ table: 1, cells: ["Zurich", "3"] }]);
    expect(rows.next_offset).toBeUndefined();
    expect(read("rows", 0, "ZURICH").items).toEqual(rows.items);
    const fields = read("fields");
    expect(fields.items).toMatchObject([{ type: "password", name: "PIN" }]);
    expect(JSON.stringify(fields)).not.toMatch(/secret|private/);
    expect(read("fields", 1).items).toMatchObject([{ name: "Passcode" }]);
    expect(read("fields", 0, "private").items).toEqual([]);
    expect(read("links", 0, "href").items).toEqual([]);
    expect(read("links")).toMatchObject({ items: [{ ref: expect.stringMatching(/^r\d+$/), name: "Details", href: "https://example.org/detail" }] });
    expect(read("headings")).toMatchObject({ items: [{ name: "Shadow heading", level: 3 }] });
    expect(api.extract({ url: "https://different.invalid/" }).error).toBe("STALE_ELEMENT");
  });
});

describe("gestures in hidden tabs", () => {
  it("keeps a hidden tab ticking only while hover or drag runs, even when canceled", async () => {
    const listener = { addListener: vi.fn() };
    const url = "https://example.org/";
    const events: string[] = [];
    let ticking = false;
    let abortOnStep = false;
    let controller = new AbortController();
    const chrome = {
      runtime: {
        onStartup: listener, onInstalled: listener, onMessage: listener,
        getManifest: () => ({ version: "test" }),
        connectNative: () => ({ onMessage: listener, onDisconnect: listener, postMessage: vi.fn() }),
      },
      alarms: { onAlarm: listener },
      storage: { session: { get: async () => ({ groups: { chat: 12 } }) } },
      tabGroups: { get: async () => ({ id: 12 }) },
      tabs: { onUpdated: listener, get: async (id: number) => ({ id, width: 1200, height: 800, groupId: 12, url }) },
      scripting: { executeScript: async () => [{ result: { x: 12, y: 32 } }] },
      debugger: {
        onDetach: listener, attach: vi.fn(),
        sendCommand: async (_: unknown, method: string, params?: { type?: string }) => {
          if (method === "Page.startScreencast") {
            ticking = true;
            events.push("startScreencast");
          } else if (method === "Page.stopScreencast") {
            ticking = false;
            events.push("stopScreencast");
          } else if (method === "Input.dispatchMouseEvent") {
            if (params?.type === "mouseMoved" && !ticking) throw new Error("stalled waiting for hidden tab frame");
            events.push(params!.type!);
            if (abortOnStep && params?.type === "mousePressed") controller.abort();
          }
        },
      },
    };
    const move = runInNewContext(script("background.js") + '\nHANDLERS["page.pointer"]', {
      chrome, navigator: {}, AbortController, clearTimeout,
      setTimeout: (fn: () => void, ms: number) => ms < 20000 ? setTimeout(fn, 0) : undefined,
    }) as (params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
    const input = { chat: { id: "chat" }, tab: 5, url, x: 12, y: 32, to_x: 64, to_y: 24 };

    await expect(move({ ...input, drag: false }, controller.signal)).resolves.toEqual({ ok: true });
    expect(events).toEqual(["startScreencast", "mouseMoved", "stopScreencast"]);
    expect(ticking).toBe(false);

    events.length = 0;
    await expect(move({ ...input, drag: true }, controller.signal)).resolves.toEqual({ ok: true });
    expect(events[0]).toBe("startScreencast");
    expect(events[1]).toBe("mouseMoved");
    expect(events[2]).toBe("mousePressed");
    expect(events.filter((e) => e === "mouseMoved")).toHaveLength(17);
    expect(events.slice(-2)).toEqual(["mouseReleased", "stopScreencast"]);
    expect(ticking).toBe(false);

    events.length = 0;
    abortOnStep = true;
    controller = new AbortController();
    await expect(move({ ...input, drag: true }, controller.signal)).rejects.toBeDefined();
    expect(events).toEqual(["startScreencast", "mouseMoved", "mousePressed", "mouseReleased", "stopScreencast"]);
    expect(ticking).toBe(false);
  });
});

describe("Klein's browser worker", () => {
  it("sends a drag only to an owned, unchanged tab and releases the button when canceled", async () => {
    const listener = { addListener: vi.fn() };
    const messages: string[] = [];
    const url = "https://example.org/";
    const controller = new AbortController();
    const chrome = {
      runtime: {
        onStartup: listener, onInstalled: listener, onMessage: listener,
        getManifest: () => ({ version: "test" }),
        connectNative: () => ({ onMessage: listener, onDisconnect: listener, postMessage: vi.fn() }),
      },
      alarms: { onAlarm: listener },
      storage: { session: { get: async () => ({ groups: { chat: 12 } }) } },
      tabGroups: { get: async () => ({ id: 12 }) },
      tabs: { onUpdated: listener, get: async (id: number) => ({ id, width: 1200, height: 800, groupId: id === 5 ? 12 : 34, url }) },
      scripting: { executeScript: async () => [{ result: { x: 12, y: 32 } }] },
      debugger: {
        onDetach: listener, attach: vi.fn(),
        sendCommand: async (_: unknown, method: string, params: { type: string }) => {
          if (method === "Input.dispatchMouseEvent") {
            messages.push(params.type);
            if (params.type === "mousePressed") controller.abort();
          }
        },
      },
    };
    const move = runInNewContext(script("background.js") + '\nHANDLERS["page.pointer"]', {
      chrome, navigator: {}, AbortController, clearTimeout, setTimeout: (fn: () => void, ms: number) => ms < 20000 ? setTimeout(fn, ms) : undefined,
    }) as (params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
    const input = { chat: { id: "chat" }, tab: 5, url, x: 12, y: 32, to_x: 64, to_y: 24, drag: true };
    await expect(move({ ...input, tab: 6 }, controller.signal)).rejects.toMatchObject({ code: "NOT_YOUR_TAB" });
    await expect(move({ ...input, url: "https://other.invalid/" }, controller.signal)).rejects.toMatchObject({ code: "STALE_ELEMENT" });
    await expect(move({ ...input, to_x: 1201 }, controller.signal)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(messages).toHaveLength(0);
    await expect(move({ ...input, drag: false }, controller.signal)).resolves.toEqual({ ok: true });
    expect(messages).toEqual(["mouseMoved"]);
    await expect(move(input, controller.signal)).rejects.toBeDefined();
    expect(messages).toEqual(["mouseMoved", "mouseMoved", "mousePressed", "mouseReleased"]);
  });
});
