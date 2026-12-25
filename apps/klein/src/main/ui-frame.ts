// The document served inside sandboxed klein-ui:// frames (interactive custom
// modals, widgets, and banners). Mirrors main/viz-frame.ts: no same-origin
// access to Klein's preload or storage, strict CSP, live Klein theme tokens,
// auto-height measurement, persistent per-surface state, and a typed
// postMessage bridge to run Klein UI actions.

import { UI_SCHEME } from "../shared/live-ui.js";
import { VIZ_CDNS } from "../shared/visualizations.js";
import { FRAME_CONTROLS } from "./frame-controls.js";

const CDNS = VIZ_CDNS.join(" ");

export const UI_FRAME_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS}`,
  `font-src data: ${UI_SCHEME}: ${CDNS}`,
  `img-src data: blob: ${CDNS}`,
  `media-src data: blob:`,
  `connect-src ${CDNS}`,
  "worker-src blob:",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const FRAME_CSS = `
@font-face { font-family: "Geist Klein"; src: url("${UI_SCHEME}://assets/fonts/geist-latin.woff2") format("woff2"); font-weight: 100 900; font-display: block; }
@font-face { font-family: "Geist Mono Klein"; src: url("${UI_SCHEME}://assets/fonts/geist-mono-latin.woff2") format("woff2"); font-weight: 100 900; font-display: block; }
:root {
  color-scheme: light dark;
  --background: #ffffff; --foreground: #161616; --muted-foreground: #636363; --muted: rgb(22 22 22 / 6%);
  --card: #f9f9f9; --card-foreground: var(--foreground); --popover: #ffffff; --popover-foreground: var(--foreground);
  --border: rgb(22 22 22 / 11%); --input: var(--border); --ring: var(--blue);
  --secondary: var(--muted); --secondary-foreground: var(--foreground);
  --accent: var(--blue); --accent-foreground: #ffffff; --destructive: #c2305f;
  --blue: #2762e6; --green: #1e7b35; --orange: #ba4610; --red: #c2305f; --purple: #6e4eeb; --yellow: #9d5b00; --teal: #067878;
  --viz-series-1: var(--blue); --viz-series-2: var(--orange); --viz-series-3: var(--teal);
  --viz-series-4: var(--purple); --viz-series-5: var(--yellow); --viz-series-6: var(--red);
  --font-sans: "Geist Klein", system-ui, sans-serif; --font-mono: "Geist Mono Klein", ui-monospace, monospace;
  --font-size-base: 13.5px; --radius: 8px;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body {
  color: var(--foreground); font-family: var(--font-sans); font-size: var(--font-size-base); line-height: 1.5;
  -webkit-font-smoothing: antialiased; overflow-x: hidden;
  display: flow-root;
}
html.klein-ui-waiting body { visibility: hidden; }
h1, h2, h3 { font-weight: 600; line-height: 1.3; margin: 0 0 0.45em; }
h1 { font-size: 1.25em; } h2 { font-size: 1.1em; } h3 { font-size: 1em; }
p { margin: 0 0 0.55em; }
code, pre, kbd { font-family: var(--font-mono); font-size: 0.9em; }
a { color: var(--blue); }
svg { overflow: visible; }
.card { background: var(--card); color: var(--card-foreground); border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 12px; }
.text-small { font-size: 12px; }
.text-muted { color: var(--muted-foreground); }
.tabular-nums { font-variant-numeric: tabular-nums; }
.badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 500; background: var(--muted); color: var(--foreground); }
.stack { display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; align-items: center; gap: 8px; }
${FRAME_CONTROLS}
`;

const FRAME_SCRIPT = `(() => {
  const root = document.documentElement;
  root.classList.add("klein-ui-waiting");
  // Once init transfers a dedicated MessagePort bound to this document realm, all
  // post-handshake messages flow exclusively over that port (a replacement document
  // after navigation cannot access the old port).
  let channelPort = null;
  const post = (message) => {
    const payload = Object.assign({ kleinUi: 1 }, message);
    if (channelPort) channelPort.postMessage(payload);
    else parent.postMessage(payload, "*");
  };
  let state = null;
  let dark = false;
  let context = { surfaceId: "", slot: "" };
  let mounted = false;

  const applyTheme = (next) => {
    if (!next || typeof next.vars !== "object") return;
    for (const [name, value] of Object.entries(next.vars)) root.style.setProperty("--" + name, String(value));
    dark = next.dark === true;
    root.dataset.theme = dark ? "dark" : "light";
  };

  const setState = (next) => {
    state = next === undefined ? null : next;
    post({ type: "state", state });
    return Promise.resolve();
  };

  const runAction = (action) => {
    if (!action || typeof action !== "object") return Promise.resolve();
    post({ type: "action", action });
    return Promise.resolve();
  };

  const close = () => { post({ type: "close" }); return Promise.resolve(); };
  const sendPrompt = (prompt, opts) => {
    const text = typeof prompt === "string" ? prompt : "";
    if (!text.trim()) return Promise.resolve();
    return runAction({ type: "send-prompt", prompt: text, submit: Boolean(opts && opts.submit) });
  };
  const notify = (message, tone) => {
    if (typeof message !== "string" || !message.trim()) return Promise.resolve();
    return runAction(tone ? { type: "notify", message, tone } : { type: "notify", message });
  };
  const toggleStyle = (styleId) => runAction({ type: "toggle-style", styleId: String(styleId || "") });
  const setTheme = (opts) => runAction(Object.assign({ type: "set-theme" }, opts || {}));

  window.klein = Object.freeze({
    get state() { return state; },
    get theme() { return dark ? "dark" : "light"; },
    get context() { return context; },
    setState,
    runAction,
    close,
    sendPrompt,
    notify,
    toggleStyle,
    setTheme,
  });

  const runScript = (old) => new Promise((resolve) => {
    const script = document.createElement("script");
    for (const attr of old.attributes) script.setAttribute(attr.name, attr.value);
    if (old.src && script.type !== "module") {
      script.onload = script.onerror = () => resolve();
      old.replaceWith(script);
    } else {
      script.textContent = old.textContent;
      old.replaceWith(script);
      resolve();
    }
  });

  const mount = async () => {
    if (mounted) return;
    mounted = true;
    const template = document.getElementById("klein-ui-fragment");
    if (template) {
      const fragment = template.content.cloneNode(true);
      const scripts = [...fragment.querySelectorAll("script")];
      template.replaceWith(fragment);
      root.classList.remove("klein-ui-waiting");
      for (const script of scripts) await runScript(script);
    } else {
      root.classList.remove("klein-ui-waiting");
    }
    document.dispatchEvent(new CustomEvent("klein:ready", { detail: { state, theme: dark ? "dark" : "light", context } }));
  };

  const handleHostMessage = (data) => {
    if (!data || data.kleinUi !== 1) return;
    if (data.type === "init") {
      applyTheme(data.theme);
      state = data.state === undefined ? null : data.state;
      if (data.context && typeof data.context === "object") context = data.context;
      void mount();
    } else if (data.type === "theme") {
      applyTheme(data.theme);
      document.dispatchEvent(new CustomEvent("klein:theme", { detail: { theme: dark ? "dark" : "light" } }));
    } else if (data.type === "context") {
      if (data.context && typeof data.context === "object") {
        context = data.context;
        document.dispatchEvent(new CustomEvent("klein:context", { detail: context }));
      }
    }
  };

  addEventListener("message", (event) => {
    if (event.source !== parent || !event.data || event.data.kleinUi !== 1) return;
    if (event.data.type === "attach" && event.ports && event.ports[0] && !channelPort) {
      channelPort = event.ports[0];
      channelPort.onmessage = (portEvent) => handleHostMessage(portEvent.data);
      channelPort.start();
    }
  });

  setTimeout(() => void mount(), 1200);

  let height = -1;
  const measure = () => {
    const next = Math.ceil(document.body ? document.body.getBoundingClientRect().height : root.scrollHeight);
    if (next !== height) { height = next; post({ type: "size", height: next }); }
  };
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(measure).observe(document.body);
    measure();
    parent.postMessage({ kleinUi: 1, type: "ready" }, "*");
  });
  addEventListener("load", measure);
  addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (/^https?:/i.test(href)) { event.preventDefault(); post({ type: "open", href: link.href }); }
  }, true);
  // Compute real sequential keyboard focus order (positive tabindex ascending, then 0 in DOM order,
  // excluding disabled / fieldset-disabled controls, negative tabindex, and hidden elements;
  // includes contenteditable and position:fixed controls).
  const TABBABLE = 'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [tabindex]';
  const effectiveTabIndex = (el) => {
    if (el.hasAttribute("tabindex")) return el.tabIndex;
    const isEditable = el.isContentEditable || (el.hasAttribute("contenteditable") && el.getAttribute("contenteditable") !== "false");
    return isEditable ? 0 : el.tabIndex;
  };
  const sequentialStops = () => {
    const nodes = [...document.querySelectorAll(TABBABLE)].filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.matches(":disabled")) return false;
      if (effectiveTabIndex(el) < 0) return false;
      if (el.closest("[inert], [hidden]")) return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return el.getClientRects().length > 0;
    });
    const positive = [];
    const zero = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      const ti = effectiveTabIndex(el);
      if (ti > 0) positive.push({ el, ti, i });
      else zero.push(el);
    }
    positive.sort((a, b) => a.ti - b.ti || a.i - b.i);
    return [...positive.map((p) => p.el), ...zero];
  };
  addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !context || context.slot !== "modal") return;
    if (event.key === "Escape") {
      event.preventDefault();
      post({ type: "close" });
      return;
    }
    if (event.key === "Tab") {
      const stops = sequentialStops();
      if (stops.length === 0) {
        event.preventDefault();
        post({ type: "focus-edge", direction: event.shiftKey ? "backward" : "forward" });
        return;
      }
      const atFirst = document.activeElement === stops[0];
      const atLast = document.activeElement === stops[stops.length - 1];
      if (event.shiftKey && atFirst) {
        event.preventDefault();
        post({ type: "focus-edge", direction: "backward" });
      } else if (!event.shiftKey && atLast) {
        event.preventDefault();
        post({ type: "focus-edge", direction: "forward" });
      }
    }
  });
  addEventListener("error", (event) => post({ type: "error", message: String(event.message || event.error || "error") }));
  addEventListener("unhandledrejection", (event) => post({ type: "error", message: String(event.reason && event.reason.message || event.reason) }));
})();`;

/** Skips leading whitespace and HTML comments starting at `offset` in strict O(N) so tag checks never backtrack or match inside comments. */
function skipLeadingComments(input: string, offset = 0): number {
  let i = offset;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i]!)) i += 1;
    if (input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      if (end < 0) return input.length;
      i = end + 3;
      continue;
    }
    break;
  }
  return i;
}

/** Finds the end index (just after `>`) of an opening tag at `offset`, respecting quoted attributes containing `>`. */
function matchOpeningTagAt(input: string, offset: number, name: string): number | null {
  if (input[offset] !== "<") return null;
  const tagName = input.slice(offset + 1, offset + 1 + name.length).toLowerCase();
  if (tagName !== name.toLowerCase()) return null;
  const boundary = input[offset + 1 + name.length];
  if (boundary === undefined || !/[\s/>]/.test(boundary)) return null;
  let quote: '"' | "'" | null = null;
  for (let i = offset + 1 + name.length; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i + 1;
  }
  return null;
}

/** Wraps a Live UI HTML fragment (or full HTML document) with Klein's frame styles and bridge. */
export function uiDocument(content: string): string {
  const head =
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>${FRAME_CSS}</style><script>${FRAME_SCRIPT}</script>`;
  let cursor = skipLeadingComments(content, 0);
  const afterDoctype = matchOpeningTagAt(content, cursor, "!doctype");
  if (afterDoctype !== null) cursor = skipLeadingComments(content, afterDoctype);
  const afterHtml = matchOpeningTagAt(content, cursor, "html");
  if (afterDoctype !== null || afterHtml !== null) {
    const afterHtmlCursor = afterHtml !== null ? skipLeadingComments(content, afterHtml) : cursor;
    const afterHead = matchOpeningTagAt(content, afterHtmlCursor, "head");
    if (afterHead !== null) {
      return `${content.slice(0, afterHead)}${head}${content.slice(afterHead)}`;
    }
    const insertAt = afterHtml ?? afterDoctype ?? cursor;
    return `${content.slice(0, insertAt)}<head>${head}</head>${content.slice(insertAt)}`;
  }
  return `<!doctype html><html><head>${head}</head><body><template id="klein-ui-fragment">${content}</template></body></html>`;
}

export const UI_MISSING_PAGE =
  `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:system-ui;font-size:13px;opacity:0.7;padding:8px;">This custom UI surface is no longer available.</body></html>`;
