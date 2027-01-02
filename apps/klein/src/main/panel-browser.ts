// The side panel's Browser surfaces: one WebContentsView per tab, laid over
// the spot the renderer keeps for it. The page runs in its own session and
// process, sandboxed, with no preload and no permissions, and only ever shows
// http(s) pages; Klein's window never hosts it as a <webview>.
import { session as electronSession, shell, WebContentsView, type BrowserWindow, type WebContents } from "electron";
import type { PanelBrowserAction, PanelBrowserBounds, PanelBrowserState } from "../shared/ipc.js";

/** Pages kept alive at once; the least recently shown beyond this are let go and reload when shown again. */
export const MAX_VIEWS = 8;
const PARTITION = "persist:klein-panel-browser";

interface Entry {
  view: WebContentsView;
  shownAt: number;
  attached: boolean;
}

/** What a typed address means: a page, else a search. Null for schemes the panel never shows. */
export function panelBrowserUrl(input: string): string | null {
  const text = input.trim();
  if (text === "" || text === "about:blank") return "about:blank";
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).toString();
    } catch {
      return null;
    }
  }
  // Another scheme (file:, javascript:, klein-media:) is not for this panel.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^(localhost|[\w.-]+):\d+/i.test(text)) return null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(text);
  if (local) return `http://${text}`;
  if (!/\s/.test(text) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text)) return `https://${text}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}

function showable(url: string): boolean {
  return url === "about:blank" || url.startsWith("https://") || url.startsWith("http://");
}

let pagesSession: Electron.Session | undefined;

/** The session of every page the panel shows, apart from Klein's own. */
export function panelSession(): Electron.Session {
  if (pagesSession !== undefined) return pagesSession;
  const session = electronSession.fromPartition(PARTITION);
  pagesSession = session;
  // Pages get no camera, microphone, location or notifications from Klein.
  const allowed = (permission: string) => permission === "clipboard-sanitized-write" || permission === "fullscreen";
  session.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed(permission)));
  session.setPermissionCheckHandler((_contents, permission) => allowed(permission));
  session.setSpellCheckerEnabled(false);
  // A download goes to the system browser, which asks where to save it.
  session.on("will-download", (event, item) => {
    event.preventDefault();
    const url = item.getURL();
    if (showable(url) && url !== "about:blank") void shell.openExternal(url);
  });
  return session;
}

/** What a web page Klein shows may do, in the panel or drawn for the native window. */
export const PAGE_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false,
  spellcheck: false,
} as const;

export function pageState(id: string, contents: WebContents): PanelBrowserState {
  const url = contents.getURL();
  return {
    id,
    url: url === "" ? "about:blank" : url,
    title: contents.getTitle(),
    loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
  };
}

/** Keeps a panel page to http(s), and says what it is showing as that changes. */
export function watchPage(id: string, contents: WebContents, emit: (state: PanelBrowserState) => void): void {
  const report = () => {
    if (!contents.isDestroyed()) emit(pageState(id, contents));
  };
  // A link that opens a window opens here instead; one Klein can't show goes to the system.
  contents.setWindowOpenHandler(({ url: next }) => {
    if (showable(next) && next !== "about:blank") void contents.loadURL(next).catch(() => undefined);
    return { action: "deny" };
  });
  const guard = (event: Electron.Event, next: string) => {
    if (showable(next)) return;
    event.preventDefault();
    if (/^(mailto|tel):/i.test(next)) void shell.openExternal(next);
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("did-start-loading", report);
  contents.on("did-stop-loading", report);
  contents.on("did-navigate", report);
  contents.on("did-navigate-in-page", report);
  contents.on("page-title-updated", report);
  contents.on("did-fail-load", (_event, code, description, failedUrl, isMainFrame) => {
    // -3 is a navigation the page or the user cut short.
    if (!isMainFrame || code === -3) return;
    emit({ ...pageState(id, contents), error: `${description} (${failedUrl})` });
  });
  contents.on("render-process-gone", () => emit({ ...pageState(id, contents), error: "The page crashed. Reload to try again." }));
}

/** The panel's toolbar, on a page. */
export function actOnPage(contents: WebContents, action: PanelBrowserAction, url?: string): void {
  switch (action) {
    case "navigate": {
      const target = panelBrowserUrl(String(url ?? ""));
      if (target === null) throw new Error("The panel's browser only opens web pages (http and https).");
      void contents.loadURL(target).catch(() => undefined);
      break;
    }
    case "back":
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      break;
    case "forward":
      if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
      break;
    case "reload":
      contents.reload();
      break;
    case "stop":
      contents.stop();
      break;
    case "external": {
      const current = contents.getURL();
      if (current.startsWith("https://") || current.startsWith("http://")) void shell.openExternal(current);
      break;
    }
    case "devtools":
      contents.openDevTools({ mode: "detach" });
      break;
  }
}

export class PanelBrowsers {
  readonly #entries = new Map<string, Entry>();
  #window: BrowserWindow | undefined;
  readonly #emit: (state: PanelBrowserState) => void;

  constructor(emit: (state: PanelBrowserState) => void) {
    this.#emit = emit;
  }

  /** The window the views go in; a new one (or a reloaded page) starts with none. */
  attach(window: BrowserWindow): void {
    this.closeAll();
    this.#window = window;
    // A reload of Klein's own page forgets which tabs exist: drop their views with it.
    window.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.closeAll();
    });
    window.on("closed", () => {
      this.closeAll();
      this.#window = undefined;
    });
  }

  #create(id: string, url: string): Entry {
    const view = new WebContentsView({ webPreferences: { session: panelSession(), ...PAGE_PREFERENCES } });
    view.setBackgroundColor("#ffffff");
    const contents = view.webContents;
    watchPage(id, contents, this.#emit);
    const entry: Entry = { view, shownAt: Date.now(), attached: false };
    this.#entries.set(id, entry);
    void contents.loadURL(url).catch(() => undefined);
    this.#trim(id);
    return entry;
  }

  /** Beyond MAX_VIEWS, the pages longest out of sight go. */
  #trim(keep: string): void {
    const hidden = [...this.#entries].filter(([id, entry]) => id !== keep && !entry.attached);
    hidden.sort((a, b) => a[1].shownAt - b[1].shownAt);
    while (this.#entries.size > MAX_VIEWS && hidden.length > 0) {
      const [id] = hidden.shift()!;
      this.close(id);
    }
  }

  /** The tab's page, made if it isn't alive; the address loads only for a new page. */
  open(id: string, url: string): PanelBrowserState {
    const target = panelBrowserUrl(url) ?? "about:blank";
    const entry = this.#entries.get(id) ?? this.#create(String(id), target);
    return pageState(id, entry.view.webContents);
  }

  /** Where the tab's spot is now, in the page's CSS pixels; null takes the page off screen. */
  place(id: string, bounds: PanelBrowserBounds | null): void {
    const entry = this.#entries.get(id);
    const window = this.#window;
    if (entry === undefined || window === undefined || window.isDestroyed()) return;
    if (bounds === null || bounds.width < 2 || bounds.height < 2) {
      if (entry.attached) {
        window.contentView.removeChildView(entry.view);
        entry.attached = false;
      }
      return;
    }
    const zoom = window.webContents.getZoomFactor();
    entry.view.setBounds({
      x: Math.round(bounds.x * zoom),
      y: Math.round(bounds.y * zoom),
      width: Math.round(bounds.width * zoom),
      height: Math.round(bounds.height * zoom),
    });
    if (!entry.attached) {
      window.contentView.addChildView(entry.view);
      entry.attached = true;
    }
    entry.shownAt = Date.now();
  }

  act(id: string, action: PanelBrowserAction, url?: string): PanelBrowserState | null {
    const entry = this.#entries.get(id);
    if (entry === undefined) return null;
    actOnPage(entry.view.webContents, action, url);
    return pageState(id, entry.view.webContents);
  }

  close(id: string): void {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    this.#entries.delete(id);
    const window = this.#window;
    if (entry.attached && window !== undefined && !window.isDestroyed()) window.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  closeAll(): void {
    for (const id of [...this.#entries.keys()]) this.close(id);
  }
}
