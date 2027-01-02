// A Browser tab in the side panel. The page itself is a view the main
// process lays over `.browser-viewport` (panel-browser.ts there); this keeps
// it in place, takes it off screen while anything floats over that spot (a
// menu, a dialog), and drives it from an address bar.
import { IconButton, TextField } from "./controls.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Globe2, Lock, RotateCw, X } from "./icons/index.js";
import type { PanelBrowserState } from "../shared/ipc.js";

/** What can float over the page: while one overlaps it, the page steps aside so it shows. */
const OVERLAYS = '[aria-modal="true"], [role="dialog"], [role="menu"], [role="listbox"], .menu, .mode-menu';

function hasOverlay(nodes: NodeList, own: Element): boolean {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!(node instanceof Element) || own.contains(node)) continue;
    if (node.matches(OVERLAYS) || (node.childElementCount > 0 && node.querySelector(OVERLAYS) !== null)) return true;
  }
  return false;
}

function mayAffectOverlay(records: readonly MutationRecord[], own: Element): boolean {
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    const target = record.target;
    if (target instanceof Element) {
      if (own.contains(target)) continue;
      if (target.closest(OVERLAYS) !== null) return true;
    }
    if (hasOverlay(record.addedNodes, own) || hasOverlay(record.removedNodes, own)) return true;
  }
  return false;
}

function overlapped(rect: DOMRect, own: Element): boolean {
  for (const element of document.querySelectorAll(OVERLAYS)) {
    if (own.contains(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    if (box.right > rect.left && box.left < rect.right && box.bottom > rect.top && box.top < rect.bottom) return true;
  }
  return false;
}

/** The address as the bar shows it while not being edited. */
export function shownAddress(url: string): string {
  return url === "about:blank" ? "" : url;
}

export function BrowserSurface({
  id,
  url,
  hidden = false,
  onMeta,
}: {
  id: string;
  /** The address it last showed, which a new page opens at. */
  url: string;
  /** Out of sight (another tab in front): the page goes off screen but stays alive. */
  hidden?: boolean;
  onMeta: (url: string, title: string) => void;
}) {
  const [state, setState] = useState<PanelBrowserState | null>(null);
  const [address, setAddress] = useState(shownAddress(url));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onMetaRef = useRef(onMeta);
  onMetaRef.current = onMeta;
  const api = window.klein.panelBrowser;

  useEffect(() => {
    let live = true;
    void api
      .open(id, url)
      .then((opened) => {
        if (live) setState(opened);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    const unsubscribe = api.onState((next) => {
      if (next.id !== id) return;
      setState(next);
      setError(next.error ?? null);
      if (next.url !== "about:blank" || next.title !== "") onMetaRef.current(next.url, next.title);
    });
    return () => {
      live = false;
      unsubscribe();
    };
    // The address only matters for a page not made yet; it changes as the page navigates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // A new blank tab is for typing an address.
  useEffect(() => {
    if (url === "about:blank" && !hidden) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!editing && state !== null) setAddress(shownAddress(state.url));
  }, [state, editing]);

  const blank = state === null || state.url === "about:blank";

  // Keep the page over its spot, and off screen while hidden, blank or covered.
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const root = rootRef.current;
    if (viewport === null || root === null) return;
    if (hidden || blank) {
      api.place(id, null);
      return;
    }
    let frame = 0;
    let last = "";
    const measure = () => {
      frame = 0;
      const rect = viewport.getBoundingClientRect();
      const off = rect.width < 2 || rect.height < 2 || overlapped(rect, root);
      const bounds = off ? null : { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      const key = JSON.stringify(bounds);
      if (key === last) return;
      last = key;
      api.place(id, bounds);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    const resize = new ResizeObserver(schedule);
    resize.observe(viewport);
    // Menus and dialogs come and go anywhere in the page; ignore unrelated chat/DOM churn.
    const mutations = new MutationObserver((records) => {
      if (mayAffectOverlay(records, root)) schedule();
    });
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    // The panel slides in, and the sidebar eases: follow until they settle.
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("animationend", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("animationend", schedule, true);
      api.place(id, null);
    };
  }, [api, id, hidden, blank]);

  const act = (action: "back" | "forward" | "reload" | "stop") => {
    void api.act(id, action).then((next) => next && setState(next)).catch(() => undefined);
  };
  const go = () => {
    setError(null);
    void api
      .act(id, "navigate", address)
      .then((next) => {
        if (next) setState(next);
        setEditing(false);
        inputRef.current?.blur();
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  };
  const secure = state?.url.startsWith("https://") === true;

  return (
    <div className="browser-surface" data-hidden={hidden ? "true" : undefined} ref={rootRef}>
      <div className="browser-bar">
        <IconButton
          size="sm"
          aria-label="Back"
          disabled={state?.canGoBack !== true}
          onClick={() => act("back")}
          title="Back"
        >
          <ArrowLeft size={14} />
        </IconButton>
        <IconButton
          size="sm"
          aria-label="Forward"
          disabled={state?.canGoForward !== true}
          onClick={() => act("forward")}
          title="Forward"
        >
          <ArrowRight size={14} />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={state?.loading ? "Stop loading" : "Reload"}
          disabled={blank}
          onClick={() => act(state?.loading ? "stop" : "reload")}
          title={state?.loading ? "Stop" : "Reload"}
        >
          {state?.loading ? <X size={14} /> : <RotateCw size={14} />}
        </IconButton>
        <form
          className="browser-address"
          data-loading={state?.loading ? "true" : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            go();
          }}
        >
          {secure ? <Lock aria-hidden size={12} /> : <Globe2 aria-hidden size={12} />}
          <TextField
            inline
            aria-label="Address"
            placeholder="Search or type a web address"
            ref={inputRef}
            spellCheck={false}
            value={address}
            onBlur={() => setEditing(false)}
            onChange={(event) => {
              setEditing(true);
              setAddress(event.target.value);
            }}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !editing) return;
              event.preventDefault();
              event.stopPropagation();
              setEditing(false);
              setAddress(shownAddress(state?.url ?? url));
            }}
          />
        </form>
      </div>
      {error !== null && (
        <div className="browser-error" role="status">
          {error}
        </div>
      )}
      <div className="browser-viewport" ref={viewportRef}>
        {blank && (
          <div className="browser-blank">
            <span>Type an address or a search above.</span>
          </div>
        )}
      </div>
    </div>
  );
}
