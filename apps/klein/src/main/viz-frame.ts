// The page a visualization runs in: a sandboxed frame (no same-origin, so
// none of Klein's storage or APIs) holding the agent's fragment, Klein's
// base styles, and a small script that talks to the chat over postMessage
// (renderer/viz-frames.ts). The fragment waits in a <template> until the chat
// has sent its theme and saved state, so its first draw already has both.

import { VIZ_CDNS, VIZ_SCHEME } from "../shared/visualizations.js";
import { FRAME_CONTROLS } from "./frame-controls.js";

const CDNS = VIZ_CDNS.join(" ");

/** What a visualization may load: inline code and the CDNs, nothing it could send the user's data to otherwise. */
export const VIZ_FRAME_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS}`,
  `font-src data: ${VIZ_SCHEME}: ${CDNS}`,
  `img-src data: blob: ${CDNS}`,
  `media-src data: blob:`,
  `connect-src ${CDNS}`,
  "worker-src blob:",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/**
 * Light defaults, until the chat's theme arrives (or for a frame opened on
 * its own), and the few classes visualizations lean on: Codex's fragments
 * use the same names.
 */
const FRAME_EDGE = "html, body { margin: 0; background: transparent; }";
const FRAME_CSS = `
@font-face { font-family: "Geist Klein"; src: url("${VIZ_SCHEME}://assets/fonts/geist-latin.woff2") format("woff2"); font-weight: 100 900; font-display: block; }
@font-face { font-family: "Geist Mono Klein"; src: url("${VIZ_SCHEME}://assets/fonts/geist-mono-latin.woff2") format("woff2"); font-weight: 100 900; font-display: block; }
:root {
  /* The chat's own: a frame whose scheme differs from its page's is painted opaque. */
  color-scheme: light dark;
  --background: #ffffff; --foreground: #161616; --muted-foreground: #636363; --muted: rgb(22 22 22 / 6%);
  --card: #f9f9f9; --card-foreground: var(--foreground); --popover: #ffffff; --popover-foreground: var(--foreground);
  --border: rgb(22 22 22 / 11%); --input: var(--border); --ring: var(--blue);
  --secondary: var(--muted); --secondary-foreground: var(--foreground);
  --accent: var(--muted); --accent-foreground: var(--foreground); --destructive: #c2305f;
  --blue: #2762e6; --green: #1e7b35; --orange: #ba4610; --red: #c2305f; --purple: #6e4eeb; --yellow: #9d5b00; --teal: #067878;
  --viz-series-1: var(--blue); --viz-series-2: var(--orange); --viz-series-3: var(--teal);
  --viz-series-4: var(--purple); --viz-series-5: var(--yellow); --viz-series-6: var(--red);
  --font-sans: "Geist Klein", system-ui, sans-serif; --font-mono: "Geist Mono Klein", ui-monospace, monospace;
  --font-size-base: 14px; --radius: 8px;
}
${FRAME_EDGE}
body {
  color: var(--foreground); font-family: var(--font-sans); font-size: var(--font-size-base); line-height: 1.5;
  -webkit-font-smoothing: antialiased; overflow-x: hidden;
  /* Holds its children's margins, so the height it reports is all of it. */
  display: flow-root;
}
html.klein-viz-waiting body { visibility: hidden; }
h1, h2, h3 { font-weight: 500; line-height: 1.3; margin: 0 0 0.5em; }
h1 { font-size: 1.3em; } h2 { font-size: 1.15em; } h3 { font-size: 1em; }
p { margin: 0 0 0.6em; }
code, pre, kbd { font-family: var(--font-mono); font-size: 0.9em; }
a { color: var(--blue); }
svg { overflow: visible; }
.card { background: var(--card); color: var(--card-foreground); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; }
.text-small { font-size: 12px; }
.text-muted { color: var(--muted-foreground); }
.tabular-nums { font-variant-numeric: tabular-nums; }
${FRAME_CONTROLS}
.tooltip {
  position: absolute; pointer-events: none; z-index: 10; background: var(--popover); color: var(--popover-foreground);
  border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; font-size: 12px; line-height: 1.4;
  box-shadow: 0 6px 20px rgb(0 0 0 / 14%);
}
.viz-dotted-background {
  background-image: radial-gradient(color-mix(in oklab, var(--foreground) 16%, transparent) 1px, transparent 1px);
  background-size: 14px 14px;
}
`;

/**
 * Runs in the frame. Tells the chat it is ready, takes the theme and saved
 * state it sends back, then mounts the fragment: scripts re-made one by one,
 * a src script finishing before the next starts, as if parsed in place.
 * Reports its height for the chat to size the frame by, and passes on
 * links, state, follow-up questions and errors.
 */
const FRAME_SCRIPT = `(() => {
  const root = document.documentElement;
  root.classList.add("klein-viz-waiting");
  const post = (message) => parent.postMessage(Object.assign({ kleinViz: 1 }, message), "*");
  let state = null;
  let dark = false;
  let mounted = false;
  const globals = (changed) =>
    window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: changed } }));
  const theme = (next) => {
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
  const askFollowUp = (prompt) => {
    const text = typeof prompt === "string" ? prompt : prompt && typeof prompt.prompt === "string" ? prompt.prompt : "";
    if (text.trim()) post({ type: "followup", prompt: text });
    return Promise.resolve();
  };
  window.klein = Object.freeze({
    get state() { return state; },
    get theme() { return dark ? "dark" : "light"; },
    setState,
    askFollowUp,
  });
  // Fragments written for Codex's own visualizations.
  window.openai = {
    get widgetState() { return state; },
    get theme() { return dark ? "dark" : "light"; },
    get displayMode() { return "inline"; },
    get locale() { return navigator.language; },
    setWidgetState: setState,
    sendFollowUpMessage: askFollowUp,
    openExternal: (link) => { const href = typeof link === "string" ? link : link && link.href; if (href) post({ type: "open", href: String(href) }); return Promise.resolve(); },
    requestDisplayMode: () => Promise.resolve({ mode: "inline" }),
    callTool: () => Promise.reject(new Error("Klein visualizations can't call tools.")),
  };
  const run = (old) => new Promise((resolve) => {
    const script = document.createElement("script");
    for (const attribute of old.attributes) script.setAttribute(attribute.name, attribute.value);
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
    const template = document.getElementById("klein-viz-fragment");
    if (template) {
      const fragment = template.content.cloneNode(true);
      const scripts = [...fragment.querySelectorAll("script")];
      template.replaceWith(fragment);
      root.classList.remove("klein-viz-waiting");
      for (const script of scripts) await run(script);
    } else {
      root.classList.remove("klein-viz-waiting");
    }
    globals({ widgetState: state, theme: dark ? "dark" : "light" });
    document.dispatchEvent(new Event("klein:ready"));
  };
  addEventListener("message", (event) => {
    if (event.source !== parent || !event.data || event.data.kleinViz !== 1) return;
    if (event.data.type === "init") {
      theme(event.data.theme);
      state = event.data.state === undefined ? null : event.data.state;
      void mount();
    } else if (event.data.type === "theme") {
      theme(event.data.theme);
      globals({ theme: dark ? "dark" : "light" });
    }
  });
  // Opened on its own, nothing answers: draw anyway.
  setTimeout(() => void mount(), 1500);
  let height = -1;
  const measure = () => {
    const next = Math.ceil(document.body ? document.body.getBoundingClientRect().height : root.scrollHeight);
    if (next !== height) { height = next; post({ type: "size", height: next }); }
  };
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(measure).observe(document.body);
    measure();
    post({ type: "ready" });
  });
  addEventListener("load", measure);
  addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (/^https?:/i.test(href)) { event.preventDefault(); post({ type: "open", href: link.href }); }
  }, true);
  addEventListener("error", (event) => post({ type: "error", message: String(event.message || event.error || "error") }));
  addEventListener("unhandledrejection", (event) => post({ type: "error", message: String(event.reason && event.reason.message || event.reason) }));
})();`;

/** A whole document from an agent's file, rather than a fragment. */
const WHOLE_DOCUMENT = /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype|html)\b/i;

/**
 * The frame's page around `content`: a fragment goes in the body, waiting
 * in a template; a whole document keeps its own, with Klein's head added.
 */
export function vizDocument(content: string): string {
  const head =
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>${FRAME_CSS}</style><script>${FRAME_SCRIPT}</script>`;
  if (WHOLE_DOCUMENT.test(content)) {
    if (/<head\b[^>]*>/i.test(content)) return content.replace(/<head\b[^>]*>/i, (tag) => `${tag}${head}`);
    // HTML permits omitting both <html> and <head> after the doctype.
    const start = /<html\b[^>]*>/i.test(content) ? /<html\b[^>]*>/i : /<!doctype\b[^>]*>/i;
    return content.replace(start, (tag) => `${tag}<head>${head}</head>`);
  }
  return `<!doctype html><html><head>${head}</head><body><template id="klein-viz-fragment">${content}</template></body></html>`;
}

/**
 * The same page for a paired device, which keeps it as a file: with no headers
 * to say what it may reach, the policy comes before everything else in it.
 */
export function portablePage(content: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${VIZ_FRAME_CSP}">${vizDocument(content)}`;
}

/**
 * A document for a paired device. What is wider than a phone can be scrolled
 * to, and a page that sets no margin of its own, not even to none, gets one.
 */
export function portableDocument(content: string): string {
  return portablePage(content)
    .replace(FRAME_EDGE, "html { margin: 0; } @layer klein { body { margin: 16px; } }")
    .replace("</style>", "html { overflow-x: auto; } body { overflow-x: visible; }</style>");
}

/** What a frame shows when its visualization can't be found: nothing, and a word to the chat. */
export const VIZ_MISSING_PAGE =
  `<!doctype html><html><head><meta charset="utf-8"><script>parent.postMessage({ kleinViz: 1, type: "missing" }, "*")</script></head><body></body></html>`;
