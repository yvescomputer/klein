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

describe("Klein's browser navigation and waits", () => {
  it("navigates without a fixed 150 ms sleep and waits for DOMContentLoaded before exiting early on slow subresources", async () => {
    const updated: Array<(tabId: number, change: Record<string, unknown>) => void> = [];
    const listener = { addListener: vi.fn() };
    let state = { id: 5, width: 1200, height: 800, groupId: 12, url: "https://example.org/a", title: "A", status: "complete" };
    let dclEnd = 0;
    const chrome = {
      runtime: {
        onStartup: listener, onInstalled: listener, onMessage: listener,
        getManifest: () => ({ version: "test" }),
        connectNative: () => ({ onMessage: listener, onDisconnect: listener, postMessage: vi.fn() }),
      },
      alarms: { onAlarm: listener },
      storage: { session: { get: async () => ({ groups: { chat: 12 } }) } },
      tabGroups: { get: async () => ({ id: 12 }) },
      tabs: {
        onUpdated: { addListener: (fn: (tabId: number, change: Record<string, unknown>) => void) => updated.push(fn) },
        onRemoved: listener,
        get: async () => ({ ...state }),
        update: async (_id: number, { url }: { url: string }) => {
          state = { ...state, url, title: "B", status: "loading" };
          queueMicrotask(() => {
            state = { ...state, status: "complete" };
            for (const fn of updated) fn(5, { status: "complete" });
          });
          return { ...state };
        },
        reload: async () => {
          state = { ...state, status: "loading" };
          dclEnd = 0;
          queueMicrotask(() => {
            for (const fn of updated) fn(5, { status: "loading" });
          });
        },
      },
      scripting: {
        executeScript: async ({ args }: { args?: [string] }) => {
          if (!args) return [{ result: { url: state.url, dclEnd } }];
          return [{ result: { ok: true } }];
        },
      },
      debugger: { onDetach: listener, attach: vi.fn(), sendCommand: vi.fn() },
    };
    const navigate = runInNewContext(script("background.js") + '\nHANDLERS["tabs.navigate"]', {
      chrome, navigator: {}, AbortController, clearTimeout, setTimeout,
    }) as (params: Record<string, unknown>, signal: AbortSignal) => Promise<{ url: string; loading: boolean }>;

    const t0 = performance.now();
    const fast = await navigate({ chat: { id: "chat" }, tab: 5, url: "https://example.org/b" }, new AbortController().signal);
    const fastMs = performance.now() - t0;
    expect(fast).toMatchObject({ url: "https://example.org/b", loading: false });
    // Without the fix, tabs.navigate unconditionally slept 150 ms.
    expect(fastMs).toBeLessThan(100);

    // Slow subresource keeps status="loading", and DOMContentLoaded finishes at 1150 ms
    // (simulating a deferred/module script finishing after readyState === "interactive").
    let settled = false;
    setTimeout(() => { dclEnd = 1150; }, 1150);
    const t1 = performance.now();
    const slowPromise = navigate({ chat: { id: "chat" }, tab: 5, action: "reload" }, new AbortController().signal).then((r) => {
      settled = true;
      return r;
    });
    // Must still be waiting at 1050 ms because domContentLoadedEventEnd is still 0.
    await new Promise((resolve) => setTimeout(resolve, 1050));
    expect(settled).toBe(false);
    const slow = await slowPromise;
    const slowMs = performance.now() - t1;
    expect(slow).toMatchObject({ url: "https://example.org/b", loading: true });
    expect(slowMs).toBeGreaterThanOrEqual(1100);
    expect(slowMs).toBeLessThan(2000);
  });

  it("matches browser_wait on URL events and DOM mutations without 250 ms polling or waiting for slow subresources, and upgrades v3 page scripts", async () => {
    const updated: Array<(tabId: number, change: Record<string, unknown>) => void> = [];
    const listener = { addListener: vi.fn() };
    let state = { id: 5, width: 1200, height: 800, groupId: 12, url: "https://example.org/start", title: "Start", status: "loading" };
    document.body.innerHTML = "<p>Initial</p>";
    if (!Object.getOwnPropertyDescriptor(document.body, "innerText")) {
      Object.defineProperty(document.body, "innerText", { configurable: true, get: () => document.body.textContent ?? "" });
    }
    const pageCtx: Record<string, unknown> = {
      document, location: { href: state.url }, URL, MutationObserver, setTimeout, clearTimeout,
      getComputedStyle: () => ({ opacity: 1 }),
      // Simulate an already-injected older v3 script that lacks waitForText.
      __klein: { version: 3 },
    };
    let injectedFiles = 0;
    let scriptCalls = 0;
    const chrome = {
      runtime: {
        onStartup: listener, onInstalled: listener, onMessage: listener,
        getManifest: () => ({ version: "test" }),
        connectNative: () => ({ onMessage: listener, onDisconnect: listener, postMessage: vi.fn() }),
      },
      alarms: { onAlarm: listener },
      storage: { session: { get: async () => ({ groups: { chat: 12 } }) } },
      tabGroups: { get: async () => ({ id: 12 }) },
      tabs: {
        onUpdated: { addListener: (fn: (tabId: number, change: Record<string, unknown>) => void) => updated.push(fn) },
        onRemoved: listener,
        get: async () => ({ ...state }),
      },
      scripting: {
        executeScript: async (call: { files?: string[]; func?: (name: string, input: unknown) => unknown; args?: [string, Record<string, unknown>] }) => {
          if (call.files?.includes("page.js")) {
            injectedFiles++;
            runInNewContext(script("page.js"), pageCtx);
            return [{ result: undefined }];
          }
          scriptCalls++;
          const res = await runInNewContext(`(${call.func!.toString()})(...__args)`, { ...pageCtx, __args: call.args ?? [] });
          return [{ result: res }];
        },
      },
      debugger: { onDetach: listener, attach: vi.fn(), sendCommand: vi.fn() },
    };
    const waitHandler = runInNewContext(script("background.js") + '\nHANDLERS["page.wait"]', {
      chrome, navigator: {}, AbortController, clearTimeout, setTimeout,
    }) as (params: Record<string, unknown>, signal: AbortSignal) => Promise<{ matched: boolean; url: string }>;

    setTimeout(() => {
      const p = document.createElement("p");
      p.textContent = "Ready Now";
      document.body.appendChild(p);
    }, 25);
    const t0 = performance.now();
    const textRes = await waitHandler({ chat: { id: "chat" }, tab: 5, ms: 2000, text: "Ready Now" }, new AbortController().signal);
    const textMs = performance.now() - t0;
    expect(textRes.matched).toBe(true);
    expect(textMs).toBeLessThan(150);
    expect(injectedFiles).toBe(1);
    expect(scriptCalls).toBe(2); // 1 missing check against v3 + 1 waitForText call after v4 injection

    setTimeout(() => {
      state = { ...state, url: "https://example.org/done", status: "complete" };
      for (const fn of updated) fn(5, { url: state.url });
    }, 25);
    const t1 = performance.now();
    const urlRes = await waitHandler({ chat: { id: "chat" }, tab: 5, ms: 2000, url: "/done" }, new AbortController().signal);
    const urlMs = performance.now() - t1;
    expect(urlRes).toMatchObject({ matched: true, url: "https://example.org/done" });
    expect(urlMs).toBeLessThan(150);
  });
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
