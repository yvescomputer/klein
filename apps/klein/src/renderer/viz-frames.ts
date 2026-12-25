// The chat's side of Klein Visualizations' frames (main/viz-frame.ts runs
// inside them). One listener for every frame on the page: it answers a
// frame's hello with the chat's theme and the state it saved, sizes it to
// its content, keeps what it saves, opens its web links in the browser, and
// hands a follow-up question to the chat it is in. A theme change reaches
// every frame as it happens.

import { iconMarkup, Maximize2, X } from "./icons/index.js";
import { frameTheme } from "./frame-theme.js";
import type { VizFrameMessage, VizHostMessage, VizTheme } from "../shared/visualizations.js";

/** Fired on a frame (bubbling) when its visualization asks a follow-up question: detail.prompt. */
export const VIZ_FOLLOWUP_EVENT = "klein-viz-followup";

/** React owns the document frame and renders its own error state. */
export const VIZ_MISSING_EVENT = "klein-viz-missing";

/** Tall enough for a dashboard; past it the frame scrolls inside. */
const MAX_HEIGHT = 1400;
const MIN_HEIGHT = 24;

export function currentVizTheme(): VizTheme {
  return frameTheme("visualization");
}

function frameOf(source: MessageEventSource | null): HTMLIFrameElement | undefined {
  if (source === null) return undefined;
  return [...document.querySelectorAll<HTMLIFrameElement>("iframe.viz-frame")].find((frame) => frame.contentWindow === source);
}

function post(frame: HTMLIFrameElement, message: VizHostMessage): void {
  frame.contentWindow?.postMessage(message, "*");
}

let installed = false;
let lastTheme = "";

/** Starts listening to the page's frames; once is enough, and later calls do nothing. */
export function ensureVizController(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as VizFrameMessage | undefined;
    if (data?.kleinViz !== 1) return;
    const frame = frameOf(event.source);
    if (frame === undefined) return;
    // A file opened in the document pane gets theme updates, but cannot
    // resize the pane, access saved visualization state or prefill a chat.
    if (frame.classList.contains("document-frame")) {
      if (data.type === "ready") post(frame, { kleinViz: 1, type: "init", theme: currentVizTheme(), state: null });
      if (data.type === "missing") frame.dispatchEvent(new Event(VIZ_MISSING_EVENT));
      // An arbitrary local file must not launch the browser on its own.
      if (data.type !== "open" || !navigator.userActivation?.isActive) return;
    }
    const key = frame.dataset["vizKey"] ?? frame.src;
    switch (data.type) {
      case "ready":
        void window.klein
          .vizState(key)
          .catch(() => null)
          .then((state) => post(frame, { kleinViz: 1, type: "init", theme: currentVizTheme(), state }));
        return;
      case "size": {
        const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(Number(data.height) || 0)));
        frame.style.height = `${height}px`;
        frame.closest(".viz")?.removeAttribute("data-loading");
        return;
      }
      case "state":
        void window.klein.setVizState(key, data.state).catch(() => undefined);
        return;
      case "followup":
        if (typeof data.prompt === "string" && data.prompt.trim()) {
          frame.dispatchEvent(new CustomEvent(VIZ_FOLLOWUP_EVENT, { bubbles: true, detail: { prompt: data.prompt.trim() } }));
        }
        return;
      case "open":
        // The main process opens web links in the browser.
        if (typeof data.href === "string" && /^https?:\/\//i.test(data.href)) window.open(data.href);
        return;
      case "error":
        console.warn("klein: a visualization reported an error.");
        return;
      case "missing": {
        // Its file is gone (or never was on this machine): a note in its place.
        const figure = frame.closest(".viz");
        const note = document.createElement("p");
        note.className = "viz-elsewhere";
        note.textContent = `${frame.title || "A visualization"} isn't available any more.`;
        (figure ?? frame).replaceWith(note);
        return;
      }
    }
  });
  // The theme can change under the frames: a new palette, light to dark.
  const broadcast = () => {
    const theme = currentVizTheme();
    const text = JSON.stringify(theme);
    if (text === lastTheme) return;
    lastTheme = text;
    for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe.viz-frame")) {
      post(frame, { kleinViz: 1, type: "theme", theme });
    }
  };
  let pending = 0;
  const soon = () => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      broadcast();
    });
  };
  const watch = { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-mode"] };
  new MutationObserver(soon).observe(document.documentElement, watch);
  new MutationObserver(soon).observe(document.body, watch);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", soon);
  lastTheme = JSON.stringify(currentVizTheme());
}

const EXPAND = iconMarkup(Maximize2, 14);
const SHRINK = iconMarkup(X, 14);

/**
 * Opens a frame over the window and back. A popover lifts the figure itself
 * into the top layer: moving the iframe instead would reload it and lose
 * whatever the user had set in it.
 */
function expandButton(figure: HTMLElement, title: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "viz-expand";
  const draw = (open: boolean) => {
    button.innerHTML = open ? SHRINK : EXPAND;
    button.title = open ? "Close  Esc" : "Open full size";
    button.setAttribute("aria-label", open ? `Close ${title}` : `Open ${title} full size`);
  };
  draw(false);
  button.addEventListener("click", () => {
    if (figure.dataset["expanded"] !== undefined) {
      figure.hidePopover();
      return;
    }
    figure.popover = "auto";
    figure.dataset["expanded"] = "";
    figure.showPopover();
    draw(true);
  });
  figure.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "closed") return;
    delete figure.dataset["expanded"];
    figure.removeAttribute("popover");
    draw(false);
    button.focus({ preventScroll: true });
  });
  return button;
}

/** A visualization's frame, as the chat shows it; Markdown builds the same markup for Codex's references. */
export function vizFrameElement(src: string, title: string, wide: boolean): HTMLElement {
  ensureVizController();
  const figure = document.createElement("figure");
  figure.className = "viz";
  figure.dataset["loading"] = "true";
  if (wide) figure.dataset["wide"] = "true";
  const frame = document.createElement("iframe");
  frame.className = "viz-frame";
  // Scripts, nothing else: no same origin, no popups, no navigating the chat.
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = title;
  frame.src = src;
  frame.dataset["vizKey"] = src;
  figure.append(frame, expandButton(figure, title));
  return figure;
}
