// The Klein extension's service worker: the browser's end of Klein's browser
// tools. It keeps one native-messaging port to Klein (the dev.klein.browser
// host Klein registers, which relays to Klein's socket) and runs what Klein
// asks, for one chat at a time:
//
// - Each chat gets a tab group of its own in the user's window ("Klein ·
//   <chat>"). An agent opens tabs only there, in the background, and acts
//   only on tabs in its group: the user's other tabs are theirs. Dragging a
//   tab into the group hands it to that chat.
// - Reading a page and choosing options run in the extension's isolated world
//   (page.js). Clicks, typing, keys and screenshots go through the debugger
//   (CDP), so pages get real input; it is attached only while an agent acts
//   and detached after a short idle, which takes Chrome's "started debugging"
//   bar away again.
//
// Klein decides everything else (which sites, risky steps, credentials); this
// worker only refuses to act outside the chat's own tabs.

const HOST = "dev.klein.browser";
const PROTOCOL = 1;
const DETACH_AFTER_MS = 20_000;
const LOAD_TIMEOUT_MS = 20_000;
const SUBRESOURCE_GRACE_MS = 1000;
const NAV_START_TIMEOUT_MS = 150;
const SHOT_TIMEOUT_MS = 8_000;
const MAX_SHOT = { width: 1280, height: 800 };
const GROUP_COLOR = "purple";
const MARK_COLOR = "#8b5cf6";

let port;
let connected = false;
/** Klein's last word on its chats (for the popup and the badge). */
let chats = [];
let lastError;

// ---------------------------------------------------------------------------
// The connection to Klein

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (error) {
    port = undefined;
    lastError = String(error?.message ?? error);
    scheduleReconnect();
    return;
  }
  port.onMessage.addListener((message) => void onMessage(message));
  port.onDisconnect.addListener(() => {
    lastError = chrome.runtime.lastError?.message;
    port = undefined;
    connected = false;
    chats = [];
    void publish();
    scheduleReconnect();
  });
  send({
    type: "hello",
    protocol: PROTOCOL,
    version: chrome.runtime.getManifest().version,
    extensionId: chrome.runtime.id,
    browser: navigator.userAgentData?.brands?.map((brand) => brand.brand).find((brand) => !/Not.A.Brand|Chromium/i.test(brand)) ?? "Chromium",
    userAgent: navigator.userAgent,
  });
}

function scheduleReconnect() {
  // A quick second try (Klein may have just started), then once a minute.
  setTimeout(connect, 3000);
  void chrome.alarms.create("klein-reconnect", { periodInMinutes: 1 });
}

function send(message) {
  try {
    port?.postMessage(message);
  } catch {
    // The port died between the check and the post: onDisconnect follows.
  }
}

async function publish() {
  await chrome.storage.session.set({ status: { connected, chats, lastError: connected ? undefined : lastError } }).catch(() => {});
  const busy = chats.some((chat) => chat.busy);
  await chrome.action.setBadgeBackgroundColor({ color: MARK_COLOR }).catch(() => {});
  await chrome.action.setBadgeText({ text: busy ? "•" : "" }).catch(() => {});
  await chrome.action.setTitle({ title: connected ? (busy ? "Klein: an agent is using this browser" : "Klein: connected") : "Klein: not connected (is Klein running?)" }).catch(() => {});
}

const calls = new Map();

async function onMessage(message) {
  if (!message || typeof message !== "object") return;
  switch (message.type) {
    case "welcome":
      connected = true;
      lastError = undefined;
      await chrome.alarms.clear("klein-reconnect").catch(() => {});
      void publish();
      return;
    case "unavailable":
      lastError = message.message;
      return;
    case "state":
      chats = Array.isArray(message.chats) ? message.chats : [];
      void publish();
      return;
    case "cancel":
      calls.get(message.id)?.abort();
      return;
    case "call": {
      const controller = new AbortController();
      calls.set(message.id, controller);
      try {
        const handler = HANDLERS[message.method];
        if (!handler) throw new KleinError("UNKNOWN_METHOD", `the extension has no method ${message.method}; update it from Klein's Settings > Computer use.`);
        const result = await handler(message.params ?? {}, controller.signal);
        send({ type: "result", id: message.id, result });
      } catch (error) {
        send({
          type: "error",
          id: message.id,
          code: error instanceof KleinError ? error.code : "FAILED",
          message: String(error?.message ?? error),
        });
      } finally {
        calls.delete(message.id);
      }
      return;
    }
  }
}

class KleinError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "klein-reconnect") connect();
});
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  // From the popup.
  if (message?.type === "stop") {
    send({ type: "event", event: "stop", ...(message.chatId ? { chatId: message.chatId } : {}) });
    reply({ ok: true });
  } else if (message?.type === "connect") {
    connect();
    reply({ ok: true });
  }
});
connect();

// ---------------------------------------------------------------------------
// Each chat's tab group

async function groups() {
  return (await chrome.storage.session.get("groups")).groups ?? {};
}

async function groupOf(chatId) {
  const all = await groups();
  const id = all[chatId];
  if (id === undefined) return undefined;
  try {
    return await chrome.tabGroups.get(id);
  } catch {
    delete all[chatId];
    await chrome.storage.session.set({ groups: all });
    return undefined;
  }
}

function groupTitle(chat) {
  const title = (chat.title || "").trim();
  return title ? `Klein · ${title.length > 24 ? `${title.slice(0, 23)}…` : title}` : "Klein";
}

async function addToGroup(chat, tab) {
  const group = await groupOf(chat.id);
  if (group && group.windowId === tab.windowId) {
    await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] });
    return group.id;
  }
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: groupTitle(chat), color: GROUP_COLOR, collapsed: false });
  const all = await groups();
  all[chat.id] = groupId;
  await chrome.storage.session.set({ groups: all });
  return groupId;
}

function tabRef(tab) {
  return {
    tab: tab.id,
    url: tab.pendingUrl || tab.url || "",
    title: tab.title || "",
    loading: tab.status === "loading",
    ...(tab.active ? { active: true } : {}),
  };
}

/** The tab, if it is one of the chat's; refuses anything else. */
async function ownTab(chat, tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(Number(tabId));
  } catch {
    throw new KleinError("NO_SUCH_TAB", `there is no tab t${tabId} any more; call browser_tabs.`);
  }
  const group = await groupOf(chat.id);
  if (!group || tab.groupId !== group.id) {
    throw new KleinError("NOT_YOUR_TAB", `t${tabId} is one of the user's own tabs, not yours. Open the page with browser_open, or ask the user to drag the tab into your "Klein" tab group.`);
  }
  return tab;
}

// Loads and navigations being waited for, by tab. Listeners are registered when
// the worker starts: one added just before a load ends may not reach the browser
// in time to hear about it.
const loadWaiters = new Map();

function notifyTabWaiters(tabId, event) {
  for (const wake of loadWaiters.get(tabId) ?? []) wake(event);
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== undefined || change.url !== undefined) notifyTabWaiters(tabId, change);
});
chrome.tabs.onRemoved?.addListener((tabId) => notifyTabWaiters(tabId, { removed: true }));

function watchTab(tabId, handler) {
  let waiters = loadWaiters.get(tabId);
  if (!waiters) {
    waiters = new Set();
    loadWaiters.set(tabId, waiters);
  }
  waiters.add(handler);
  return () => {
    waiters.delete(handler);
    if (waiters.size === 0) loadWaiters.delete(tabId);
  };
}

function nextTabUpdate(tabId, ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve();
    const done = (event) => {
      clearTimeout(timer);
      unwatch();
      signal?.removeEventListener("abort", onAbort);
      resolve(event);
    };
    const onAbort = () => done();
    const unwatch = watchTab(tabId, done);
    const timer = setTimeout(() => done(), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Resolves with the tab once it has loaded (or its DOM is interactive and slow subresources exceed the grace window). */
function waitForLoad(tabId, signal, timeoutMs = LOAD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let finished = false;
    let checking = false;
    let pendingCheck = false;
    let pollTimer;
    let deadlineTimer;
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;

    const finish = async (removed = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(pollTimer);
      clearTimeout(deadlineTimer);
      unwatch();
      signal?.removeEventListener("abort", onAbort);
      resolve(removed ? undefined : await chrome.tabs.get(tabId).catch(() => undefined));
    };
    const onAbort = () => void finish();

    const check = async (event) => {
      if (finished) return;
      if (event?.removed) return void finish(true);
      if (checking) {
        pendingCheck = true;
        return;
      }
      checking = true;
      try {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        if (finished) return;
        if (!tab || (tab.status === "complete" && !tab.pendingUrl) || Date.now() >= deadline) {
          return void finish(!tab);
        }
        // Only probe DOMContentLoaded once a load outlives the 1 s subresource
        // grace window, keeping fast navigations free of extra executeScript
        // work and ensuring deferred/module scripts have finished running.
        if (!tab.pendingUrl && tab.url && !tab.url.startsWith("about:") && Date.now() - startedAt >= SUBRESOURCE_GRACE_MS) {
          const probe = await chrome.scripting
            .executeScript({
              target: { tabId },
              world: "ISOLATED",
              func: () => ({
                url: location.href,
                dclEnd: performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd ?? 0,
              }),
            })
            .then((results) => results?.[0]?.result)
            .catch(() => undefined);
          if (finished) return;
          if (probe && probe.url === tab.url && probe.dclEnd > 0) {
            return void finish(false);
          }
        }
      } finally {
        checking = false;
        if (!finished && pendingCheck) {
          pendingCheck = false;
          void check();
        }
      }
    };

    const schedulePoll = () => {
      if (finished) return;
      const left = deadline - Date.now();
      if (left <= 0) return void finish();
      const untilGrace = SUBRESOURCE_GRACE_MS - (Date.now() - startedAt);
      const step = untilGrace > 0 ? Math.min(untilGrace, left) : Math.min(250, left);
      pollTimer = setTimeout(() => {
        void check().then(schedulePoll);
      }, Math.max(10, step));
    };

    const unwatch = watchTab(tabId, (event) => {
      if (event?.removed) return void finish(true);
      if (event?.status === "complete" || event?.url !== undefined || event?.status === "loading") void check(event);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) return void finish();
    deadlineTimer = setTimeout(() => void finish(), Math.max(0, timeoutMs));
    void check().then(schedulePoll);
  });
}

// ---------------------------------------------------------------------------
// In the page

async function inPage(tabId, method, args = {}) {
  const run = () =>
    chrome.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: (name, input) => (globalThis.__klein?.version === 4 ? globalThis.__klein[name](input) : { missing: true }),
      args: [method, args],
    });
  let results;
  try {
    results = await run();
    if (results?.[0]?.result?.missing) {
      await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", files: ["page.js"] });
      results = await run();
    }
  } catch (error) {
    const text = String(error?.message ?? error);
    if (/cannot access|cannot be scripted|chrome:\/\/|extensions gallery|webstore/i.test(text)) {
      throw new KleinError("PAGE_BLOCKED", "the browser does not let extensions into this page (a browser page, the web store, or another extension's).");
    }
    throw new KleinError("FAILED", text);
  }
  const result = results?.[0]?.result;
  if (result?.error) throw new KleinError(result.error, result.message);
  return result;
}

async function mark(tabId, chat) {
  await inPage(tabId, "mark", { on: true, label: chat.title ? `Klein · ${chat.title.slice(0, 40)}` : "Klein is working here", color: MARK_COLOR }).catch(() => {});
}

// ---------------------------------------------------------------------------
// The debugger: real input and screenshots

const attached = new Map();

chrome.debugger.onDetach.addListener((source) => {
  const entry = attached.get(source.tabId);
  if (entry) clearTimeout(entry.timer);
  attached.delete(source.tabId);
});

async function attach(tabId) {
  let entry = attached.get(tabId);
  if (!entry) {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (error) {
      const text = String(error?.message ?? error);
      if (!/already attached/i.test(text)) throw new KleinError("DEBUGGER_REFUSED", `Klein could not attach to the tab: ${text}`);
    }
    entry = { timer: undefined };
    attached.set(tabId, entry);
    // A background tab is still treated as focused and active, so it keeps rendering for screenshots.
    await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    await cdp(tabId, "Page.enable").catch(() => {});
    await cdp(tabId, "Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  }
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    attached.delete(tabId);
    void chrome.debugger.detach({ tabId }).catch(() => {});
  }, DETACH_AFTER_MS);
}

function cdp(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

function staleUpload() {
  return new KleinError("STALE_ELEMENT", "The page or file input changed. Call browser_read again.");
}

// Runtime.enable reports the existing worlds. Bind the upload to Klein's
// isolated world in the main frame, never a page-defined script or selector.
async function uploadContext(tabId) {
  const { frameTree } = await cdp(tabId, "Page.getFrameTree");
  let id;
  const listen = (source, method, { context }) => {
    if (source.tabId !== tabId || method !== "Runtime.executionContextCreated") return;
    if (context.origin === self.location.origin && context.auxData?.frameId === frameTree.frame.id) id = context.uniqueId;
  };
  chrome.debugger.onEvent.addListener(listen);
  try {
    await cdp(tabId, "Runtime.enable");
    if (!id) throw staleUpload();
    return id;
  } finally {
    chrome.debugger.onEvent.removeListener(listen);
    await cdp(tabId, "Runtime.disable").catch(() => {});
  }
}

async function fileInput(tabId, context, { ref, url, count }) {
  const { result, exceptionDetails } = await cdp(tabId, "Runtime.evaluate", {
    uniqueContextId: context,
    expression: `globalThis.__klein?.fileInput(${JSON.stringify({ ref, url, count })})`,
  }).catch((error) => {
    if (/context/i.test(error.message)) throw staleUpload();
    throw error;
  });
  if (result.type === "string") throw new KleinError("INVALID_ARGUMENT", result.value);
  if (exceptionDetails || result.subtype !== "node" || !result.objectId) throw staleUpload();
  return result.objectId;
}

function timeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new KleinError("TIMEOUT", message)), ms);
    }),
  ]);
}

function scaleFor(tab) {
  const width = tab.width || 1280;
  const height = tab.height || 800;
  return Math.min(1, MAX_SHOT.width / width, MAX_SHOT.height / height);
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** A JPEG of the tab's viewport, at most 1280x800; `scale` is screenshot pixels per CSS pixel. */
async function screenshot(tab) {
  const scale = scaleFor(tab);
  const width = Math.round((tab.width || 1280) * scale);
  const height = Math.round((tab.height || 800) * scale);
  await inPage(tab.id, "hideMark", { hidden: true }).catch(() => {});
  try {
    let data;
    try {
      await attach(tab.id);
      // A background tab draws a frame only when something on it changes, and a
      // capture waits for the next frame: ask first, then change one nearly
      // transparent pixel until the frame comes.
      const started = Date.now();
      const capture = cdp(tab.id, "Page.captureScreenshot", { format: "jpeg", quality: 75, fromSurface: true });
      let settled = false;
      capture.finally(() => (settled = true)).catch(() => {});
      void (async () => {
        while (!settled && Date.now() - started < SHOT_TIMEOUT_MS) {
          await delay(50);
          if (!settled) await inPage(tab.id, "nudge", { on: true }).catch(() => {});
        }
      })();
      try {
        ({ data } = await timeout(capture, SHOT_TIMEOUT_MS, "the tab drew no picture in time"));
      } finally {
        settled = true;
        await inPage(tab.id, "nudge", { on: false }).catch(() => {});
      }
    } catch (error) {
      // Without the debugger, only a tab on screen can be captured.
      if (!tab.active) throw error;
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 75 });
      data = url.slice(url.indexOf(",") + 1);
    }
    const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
    if (Math.abs(bitmap.width - width) > 1 || Math.abs(bitmap.height - height) > 1) {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
      data = await toBase64(await canvas.convertToBlob({ type: "image/jpeg", quality: 0.75 }));
    }
    bitmap.close();
    return { data, mimeType: "image/jpeg", width, height, scale };
  } finally {
    await inPage(tab.id, "hideMark", { hidden: false }).catch(() => {});
  }
}

const BUTTON = { left: "left", right: "right", middle: "middle" };

async function pointer(tab, x, y, button = "left", count = 1) {
  await attach(tab.id);
  await inPage(tab.id, "hideMark", { hidden: true }).catch(() => {});
  try {
    await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (let click = 1; click <= count; click++) {
      await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: BUTTON[button], clickCount: click });
      await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: BUTTON[button], clickCount: click });
    }
  } finally {
    await inPage(tab.id, "hideMark", { hidden: false }).catch(() => {});
  }
}

// Key names Klein passes (XKB keysyms as on the agent desktop, or DOM names) to CDP's key events.
const KEYS = {
  enter: ["Enter", "Enter", 13, "\r"],
  return: ["Enter", "Enter", 13, "\r"],
  kp_enter: ["Enter", "NumpadEnter", 13, "\r"],
  tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  insert: ["Insert", "Insert", 45],
  space: [" ", "Space", 32, " "],
  up: ["ArrowUp", "ArrowUp", 38],
  down: ["ArrowDown", "ArrowDown", 40],
  left: ["ArrowLeft", "ArrowLeft", 37],
  right: ["ArrowRight", "ArrowRight", 39],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  prior: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  next: ["PageDown", "PageDown", 34],
  plus: ["+", "Equal", 187, "+"],
  minus: ["-", "Minus", 189, "-"],
};
for (let n = 1; n <= 12; n++) KEYS[`f${n}`] = [`F${n}`, `F${n}`, 111 + n];

const MODIFIERS = { alt: 1, ctrl: 2, control: 2, meta: 4, super: 4, cmd: 4, shift: 8 };

function keyEvent(name, modifiers) {
  const known = KEYS[name.toLowerCase()];
  if (known) {
    const [key, code, keyCode, text] = known;
    return { key, code, windowsVirtualKeyCode: keyCode, ...(text && !(modifiers & 7) ? { text } : {}) };
  }
  if ([...name].length === 1) {
    const char = name;
    const upper = char.toUpperCase();
    const letter = /[a-z]/i.test(char);
    const digit = /[0-9]/.test(char);
    const shifted = modifiers & 8 && letter ? upper : char;
    return {
      key: shifted,
      ...(letter ? { code: `Key${upper}` } : digit ? { code: `Digit${char}` } : {}),
      windowsVirtualKeyCode: letter || digit ? upper.charCodeAt(0) : 0,
      ...(!(modifiers & 7) ? { text: shifted } : {}),
    };
  }
  throw new KleinError("INVALID_ARGUMENT", `unknown key ${JSON.stringify(name)}; use names like Return, Tab, Escape, BackSpace, Up, F5, a or ctrl+a.`);
}

async function pressChord(tabId, chord) {
  const parts = chord.split("+").filter(Boolean);
  if (chord.endsWith("++")) parts.push("+");
  const keyName = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const bit = MODIFIERS[part.toLowerCase()];
    if (bit === undefined) throw new KleinError("INVALID_ARGUMENT", `unknown modifier ${JSON.stringify(part)} in ${JSON.stringify(chord)}`);
    modifiers |= bit;
  }
  const event = keyEvent(keyName, modifiers);
  await cdp(tabId, "Input.dispatchKeyEvent", { type: event.text ? "keyDown" : "rawKeyDown", modifiers, ...event });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...event, text: undefined });
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

// ---------------------------------------------------------------------------
// What Klein asks for. Every method gets params.chat = { id, title }.

const HANDLERS = {
  async "tabs.list"({ chat, all }) {
    const group = await groupOf(chat.id);
    const tabs = await chrome.tabs.query({});
    const own = group ? tabs.filter((tab) => tab.groupId === group.id) : [];
    return {
      tabs: own.map(tabRef),
      ...(all ? { user_tabs: tabs.filter((tab) => !group || tab.groupId !== group.id).map((tab) => ({ tab: tab.id, url: tab.url || "", title: tab.title || "", ...(tab.active ? { active: true } : {}) })) } : {}),
    };
  },

  async "tabs.open"({ chat, url, active }, signal) {
    const group = await groupOf(chat.id);
    let windowId = group?.windowId;
    if (windowId === undefined) {
      const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
      windowId = window?.id;
    }
    let tab;
    if (windowId === undefined) {
      const window = await chrome.windows.create({ url, focused: false });
      tab = window.tabs[0];
    } else {
      tab = await chrome.tabs.create({ windowId, url, active: !!active });
    }
    await addToGroup(chat, tab);
    // The user asked to see it: their window comes forward too.
    if (active) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    tab = (await waitForLoad(tab.id, signal)) ?? tab;
    await mark(tab.id, chat);
    return tabRef(tab);
  },

  async "tabs.navigate"({ chat, tab: tabId, url, action }, signal) {
    const tab = await ownTab(chat, tabId);
    // Watch for the navigation transition before triggering it so we never
    // need a fixed sleep before waitForLoad, yet don't mistake the old page's
    // "complete" status for the new one.
    let started = false;
    let wakeStart;
    const unwatchStart = watchTab(tab.id, (event) => {
      if (event?.removed || event?.status === "loading" || event?.status === "complete" || event?.url !== undefined) {
        started = true;
        wakeStart?.();
      }
    });
    try {
      let updated;
      if (url) updated = await chrome.tabs.update(tab.id, { url });
      else if (action === "back") await chrome.tabs.goBack(tab.id);
      else if (action === "forward") await chrome.tabs.goForward(tab.id);
      else if (action === "reload") await chrome.tabs.reload(tab.id);
      if (updated && (updated.status === "loading" || updated.pendingUrl || (updated.url && updated.url !== tab.url))) {
        started = true;
      }
      if (!started && !signal?.aborted) {
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            wakeStart = undefined;
            resolve();
          };
          wakeStart = done;
          const timer = setTimeout(done, NAV_START_TIMEOUT_MS);
          signal?.addEventListener("abort", done, { once: true });
        });
      }
    } finally {
      unwatchStart();
    }
    const loaded = (await waitForLoad(tab.id, signal)) ?? tab;
    await mark(tab.id, chat);
    return tabRef(loaded);
  },

  async "tabs.close"({ chat, tab: tabId }) {
    const tab = await ownTab(chat, tabId);
    await chrome.tabs.remove(tab.id);
    return { closed: true };
  },

  async "tabs.info"({ chat, tab: tabId }) {
    return tabRef(await ownTab(chat, tabId));
  },

  /** For a handoff: the chat's tab, in front, in a focused window. */
  async "tabs.show"({ chat, tab: tabId }) {
    const tab = await ownTab(chat, tabId);
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return tabRef(tab);
  },

  async "page.read"({ chat, tab: tabId, text = true, screenshot: shot = true, query, textOffset = 0, maxText = 8000 }) {
    const tab = await ownTab(chat, tabId);
    const scale = scaleFor(tab);
    const snapshot = await inPage(tab.id, "snapshot", { scale, query, text, textOffset, maxText });
    let image;
    let imageError;
    if (shot) {
      try {
        image = await screenshot(tab);
      } catch (error) {
        imageError = String(error?.message ?? error);
      }
    }
    const current = await ownTab(chat, tabId);
    if (current.pendingUrl || current.url !== snapshot.url || tab.url !== snapshot.url) {
      throw new KleinError("STALE_ELEMENT", "The tab navigated during the read. Read it again.");
    }
    return { tab: tab.id, ...snapshot, scale, ...(image ? { screenshot: image } : {}), ...(imageError ? { screenshot_error: imageError } : {}) };
  },

  async "page.extract"({ chat, tab: tabId, url, kind, query, offset, limit }) {
    const tab = await ownTab(chat, tabId);
    if (tab.pendingUrl || tab.url !== url) throw new KleinError("STALE_ELEMENT", "The tab navigated. Read it again.");
    return inPage(tab.id, "extract", { url, kind, query, offset, limit });
  },

  async "page.pointer"({ chat, tab: tabId, url, ref, x, y, drag, to_x, to_y }, signal) {
    const check = async () => {
      const tab = await ownTab(chat, tabId);
      if (tab.pendingUrl || tab.url !== url) throw new KleinError("STALE_ELEMENT", "The tab navigated. Read it again.");
      signal.throwIfAborted();
      return tab;
    };
    const tab = await check();
    const scale = scaleFor(tab);
    const start = await inPage(tab.id, "target", { ref, x, y, scale });
    const end = drag ? { x: to_x / scale, y: to_y / scale } : start;
    for (const point of [start, end]) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 ||
          point.x >= tab.width || point.y >= tab.height) {
        throw new KleinError("INVALID_ARGUMENT", "The point falls outside this tab's viewport.");
      }
    }
    await mark(tab.id, chat);
    await attach(tab.id);
    await check();
    const mouse = (type, point, extra = {}) => cdp(tab.id, "Input.dispatchMouseEvent", { type, x: point.x, y: point.y, ...extra });
    await mouse("mouseMoved", start);
    if (!drag) return { ok: true };
    await check();
    let at = start;
    try {
      await mouse("mousePressed", at, { button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 16; i++) {
        await delay(16, signal);
        await check();
        at = { x: start.x + (end.x - start.x) * i / 16, y: start.y + (end.y - start.y) * i / 16 };
        await mouse("mouseMoved", at, { button: "left", buttons: 1 });
      }
    } finally {
      // A canceled gesture must never leave a button held.
      await mouse("mouseReleased", at, { button: "left", buttons: 0, clickCount: 1 });
    }
    return { ok: true };
  },

  async "page.screenshot"({ chat, tab: tabId }) {
    const tab = await ownTab(chat, tabId);
    return screenshot(tab);
  },

  async "page.target"({ chat, tab: tabId, ref, x, y }) {
    const tab = await ownTab(chat, tabId);
    return inPage(tab.id, "target", { ref, x, y, scale: scaleFor(tab) });
  },

  async "page.click"({ chat, tab: tabId, x, y, button = "left", count = 1, ref }) {
    const tab = await ownTab(chat, tabId);
    await mark(tab.id, chat);
    try {
      await pointer(tab, x, y, button, count);
    } catch (error) {
      // The debugger refused (the user cancelled its bar): a plain click from the page itself.
      if (!(error instanceof KleinError && error.code === "DEBUGGER_REFUSED") || !ref || button !== "left") throw error;
      for (let n = 0; n < count; n++) await inPage(tab.id, "click", { ref });
    }
    return { ok: true };
  },

  async "page.focus"({ chat, tab: tabId, ref, replace }) {
    const tab = await ownTab(chat, tabId);
    return inPage(tab.id, "focus", { ref, replace });
  },

  async "page.insert"({ chat, tab: tabId, text, ref, replace }) {
    const tab = await ownTab(chat, tabId);
    await mark(tab.id, chat);
    try {
      await attach(tab.id);
      await cdp(tab.id, "Input.insertText", { text });
    } catch (error) {
      if (!(error instanceof KleinError && error.code === "DEBUGGER_REFUSED")) throw error;
      await inPage(tab.id, "insertText", { ref, text, replace });
    }
    return { ok: true };
  },

  async "page.keys"({ chat, tab: tabId, keys }) {
    const tab = await ownTab(chat, tabId);
    await mark(tab.id, chat);
    await attach(tab.id);
    for (const chord of keys) await pressChord(tab.id, chord);
    return { ok: true };
  },

  async "page.scroll"({ chat, tab: tabId, ref, x, y, dx, dy }) {
    const tab = await ownTab(chat, tabId);
    await mark(tab.id, chat);
    return inPage(tab.id, "scroll", { ref, x, y, dx, dy, scale: scaleFor(tab) });
  },

  async "page.select"({ chat, tab: tabId, ref, value }) {
    const tab = await ownTab(chat, tabId);
    await mark(tab.id, chat);
    return inPage(tab.id, "select", { ref, value });
  },

  async "page.uploadTarget"(params) {
    const tab = await ownTab(params.chat, params.tab);
    await attach(tab.id);
    const context = await uploadContext(tab.id);
    const objectId = await fileInput(tab.id, context, params);
    await cdp(tab.id, "Runtime.releaseObject", { objectId });
    return { context };
  },

  async "page.upload"(params, signal) {
    const { chat, context, files } = params;
    const tab = await ownTab(chat, params.tab);
    if (!context || tab.pendingUrl || tab.url !== params.url) throw staleUpload();
    await mark(tab.id, chat);
    await attach(tab.id);
    // The user may have taken time to answer. Resolve the ref again in
    // the same document. Only Chrome receives local paths, never page JS.
    const objectId = await fileInput(tab.id, context, params);
    try {
      signal.throwIfAborted();
      await cdp(tab.id, "DOM.setFileInputFiles", { objectId, files });
      return { ok: true };
    } finally {
      await cdp(tab.id, "Runtime.releaseObject", { objectId }).catch(() => {});
    }
  },

  async "page.wait"({ chat, tab: tabId, ms = 1000, text, url }, signal) {
    const tab = await ownTab(chat, tabId);
    if (text === undefined && url === undefined) {
      await delay(ms, signal);
      return { waited_ms: ms };
    }
    const deadline = Date.now() + ms;
    for (;;) {
      const now = await chrome.tabs.get(tab.id).catch(() => undefined);
      if (!now) throw new KleinError("NO_SUCH_TAB", `t${tab.id} was closed.`);
      const urlOk = url === undefined || (now.url || "").includes(url);
      if (urlOk && text === undefined) return { matched: true, url: now.url, title: now.title };
      const remaining = deadline - Date.now();
      if (signal.aborted) return { matched: false, url: now.url, title: now.title };
      if (urlOk && text !== undefined && !now.pendingUrl) {
        // Observe DOM mutations inside the page instead of polling innerText
        // every 250 ms, and do not wait for slow subresources (status=complete).
        const budget = Math.min(Math.max(0, remaining), 2000);
        let cancelRace;
        const raced = new Promise((resolve) => {
          const done = (value) => {
            clearTimeout(budgetTimer);
            unwatch();
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          };
          const onAbort = () => done({ aborted: true });
          const unwatch = watchTab(tab.id, (event) => {
            if (event?.removed || event?.url !== undefined || event?.status === "loading") done({ changed: true });
          });
          // Service-worker timer enforces the exact budget even when the page's
          // own setTimeout is throttled to 1 s in a background tab.
          const budgetTimer = setTimeout(() => done({ timedOut: true }), budget);
          cancelRace = () => done({ finished: true });
          signal.addEventListener("abort", onAbort, { once: true });
        });
        const found = await Promise.race([
          inPage(tab.id, "waitForText", { text, ms: budget }).catch(() => ({ found: false, retry: true })),
          raced,
        ]);
        cancelRace();
        if (found?.found) {
          const latest = await chrome.tabs.get(tab.id).catch(() => undefined);
          if (!latest) throw new KleinError("NO_SUCH_TAB", `t${tab.id} was closed.`);
          if (url === undefined || (latest.url || "").includes(url)) {
            return { matched: true, url: latest.url, title: latest.title };
          }
          continue;
        }
        if (found?.changed) continue;
        if (found?.aborted || Date.now() >= deadline) {
          const latest = (await chrome.tabs.get(tab.id).catch(() => undefined)) ?? now;
          return { matched: false, url: latest.url, title: latest.title };
        }
        if (found?.retry) await nextTabUpdate(tab.id, Math.min(100, Math.max(0, deadline - Date.now())), signal);
        continue;
      }
      if (remaining <= 0) return { matched: false, url: now.url, title: now.title };
      await nextTabUpdate(tab.id, Math.min(250, remaining), signal);
    }
  },
};
