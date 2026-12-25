import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  MoveHorizontal,
  PanelLeft,
  RefreshCw,
  Search,
  SquareDashedMousePointer,
  X,
  ZoomIn,
  ZoomOut,
} from "./icons/index.js";
import { Button, IconButton, ItemButton, TextField } from "./controls.js";
import { ensureVizController, VIZ_MISSING_EVENT } from "./viz-frames.js";
import type { DirTarget, HtmlDocumentFile } from "../shared/ipc.js";
import {
  findMatches,
  recallPlace,
  regionBetween,
  rememberPlace,
  repairText,
  stepZoom,
  ZOOM_MAX,
  ZOOM_MIN,
  type DocumentMatch,
  type PageText,
  type Region,
} from "./document-links.js";
import { ContextMenu, type MenuEntry } from "./menu.js";
import { useDevicePixelRatio } from "./hooks.js";
import { loadPdfjs, openPdf, type PdfDocument, type PdfPage } from "./pdf.js";

type TextContent = Awaited<ReturnType<PdfPage["getTextContent"]>>;

/** What the app asked the pane to show; `nonce` changes on every ask, even for the same file. */
export interface DocumentOpen {
  path: string;
  /** The chat whose folder a relative path is in; null once the path is absolute. */
  target: DirTarget | null;
  page?: number;
  nonce: number;
}

/** "Ask about this": a passage's text, or a region as a PNG, with the page it is on. */
export type DocumentAsk =
  | { kind: "text"; path: string; name: string; page: number; text: string }
  | { kind: "region"; path: string; name: string; page: number; image: ArrayBuffer };

/** CSS pixels per PDF point at 100%, as every PDF reader sizes pages. */
const CSS_UNITS = 96 / 72;
/** Space around and between the pages. */
const PAD = 16;
const GAP = 12;
const THUMB_WIDTH = 76;
/** A page canvas never gets more pixels than this (a 4x zoom on a big poster would). */
const MAX_CANVAS_PIXELS = 24_000_000;
/** A dragged box smaller than this (in CSS pixels) is a click, not a region. */
const MIN_REGION_PX = 8;
const THUMBS_KEY = "klein.documents.thumbnails";

interface LoadedDocument {
  path: string;
  name: string;
  modified: number;
  pdf: PdfDocument;
  destroy: () => Promise<void>;
  /** Every page's size at 100%, in CSS pixels. */
  sizes: { width: number; height: number }[];
}

/** A selection or a dragged box, waiting on "Ask about this". */
type Pending =
  | { kind: "text"; page: number; text: string; box: Box }
  | { kind: "region"; page: number; region: Region };

/** A rectangle within a page, in CSS pixels from its top-left corner. */
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The document pane shows a PDF or HTML beside the chat. PDF pages render as they scroll into
 * view; text can be selected, and a box dragged over a formula or diagram;
 * either goes to the composer with "Ask about this".
 */
export function DocumentPane({
  request,
  target,
  onResolved,
  onAsk,
  onOpen,
  onCloseDocument,
  onOpenExternally,
}: {
  request: DocumentOpen | null;
  /** The active chat's folder, for the list of its documents; null when it has none here. */
  target: DirTarget | null;
  /** The file a request turned out to be, as an absolute path. */
  onResolved: (path: string) => void;
  /** Resolves to an error to show, or nothing once it is in the composer. */
  onAsk: (ask: DocumentAsk) => Promise<string | undefined>;
  onOpen: (path: string, target: DirTarget | null) => void;
  onCloseDocument: () => void;
  onOpenExternally: (path: string, action: "app" | "folder") => void;
}) {
  const [html, setHtml] = useState<{ file: HtmlDocumentFile; nonce: number } | null>(null);
  const [doc, setDoc] = useState<LoadedDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const docRef = useRef<LoadedDocument | null>(null);
  docRef.current = doc;
  // A page to scroll to once the pages are laid out.
  const [jump, setJump] = useState<{ page: number; nonce: number } | null>(null);
  const [initialZoom, setInitialZoom] = useState<"fit" | number>("fit");

  useEffect(() => {
    if (request === null) return;
    let live = true;
    setError(null);
    setHtml(null);
    const current = docRef.current;
    if (current === null || request.path !== current.path) setLoading(true);
    void (async () => {
      try {
        const file = await window.klein.readDocument(request.target, request.path);
        if (!live) return;
        onResolved(file.path);
        const open = docRef.current;
        if ("src" in file) {
          ensureVizController();
          if (open !== null) void open.destroy();
          setDoc(null);
          setHtml({ file, nonce: request.nonce });
          return;
        }
        if (open !== null && open.path === file.path && open.modified === file.modified) {
          if (request.page !== undefined) setJump({ page: request.page, nonce: request.nonce });
          setLoading(false);
          return;
        }
        const { pdf, destroy } = await openPdf(file.bytes);
        const sizes = await Promise.all(
          Array.from({ length: pdf.numPages }, (_, index) =>
            pdf.getPage(index + 1).then((page) => {
              const viewport = page.getViewport({ scale: CSS_UNITS });
              return { width: viewport.width, height: viewport.height };
            }),
          ),
        );
        if (!live) {
          void destroy();
          return;
        }
        const place = recallPlace(file.path);
        // The same file again (changed on disk) keeps the page it was on.
        const page = request.page ?? (open?.path === file.path ? undefined : place?.page) ?? 1;
        setInitialZoom(place?.zoom ?? "fit");
        setDoc((previous) => {
          if (previous !== null) void previous.destroy();
          return { path: file.path, name: file.name, modified: file.modified, pdf, destroy, sizes };
        });
        setJump({ page: Math.min(page, pdf.numPages), nonce: request.nonce });
      } catch (failure) {
        if (live) setError(message(failure));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [request?.nonce]);

  // Closing the pane lets the document go.
  useEffect(() => () => void docRef.current?.destroy(), []);

  const closeDocument = () => {
    setDoc((previous) => {
      if (previous !== null) void previous.destroy();
      return null;
    });
    setError(null);
    onCloseDocument();
  };

  if (request !== null && html?.nonce === request.nonce) {
    return (
      <HtmlDocumentView
        file={html.file}
        onClose={onCloseDocument}
        onOpenExternally={onOpenExternally}
        onReload={() => onOpen(html.file.path, null)}
      />
    );
  }
  if (request !== null && doc === null && (loading || error === null)) {
    return (
      <div className="document-pane" data-state="loading">
        <div className="document-status">
          <Loader2 className="spin" size={16} />
          <span>Opening {request.path.split(/[\\/]/).pop()}…</span>
        </div>
      </div>
    );
  }
  if (doc === null || request === null) {
    return (
      <div className="document-pane" data-state="list">
        <DocumentList key={JSON.stringify(target)} error={error} target={target} onOpen={onOpen} />
      </div>
    );
  }
  return (
    <DocumentView
      doc={doc}
      error={error}
      initialZoom={initialZoom}
      jump={jump}
      key={doc.path}
      loading={loading}
      onAsk={onAsk}
      onClose={closeDocument}
      onDismissError={() => setError(null)}
      onOpenExternally={onOpenExternally}
    />
  );
}

/** A report scrolls inside the pane at its full height, independently of the chat. */
function HtmlDocumentView({ file, onClose, onOpenExternally, onReload }: {
  file: HtmlDocumentFile;
  onClose: () => void;
  onOpenExternally: (path: string, action: "app" | "folder") => void;
  onReload: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [missing, setMissing] = useState(false);
  useLayoutEffect(() => {
    const element = frame.current;
    const unavailable = () => setMissing(true);
    element?.addEventListener(VIZ_MISSING_EVENT, unavailable);
    return () => element?.removeEventListener(VIZ_MISSING_EVENT, unavailable);
  }, []);

  return (
    <div className="document-pane" data-state="html">
      <div className="document-bar" role="toolbar" aria-label="Document">
        <ItemButton
          kind="trigger"
          className="document-name"
          onClick={() => onOpenExternally(file.path, "folder")}
          title={`Show in folder · ${file.path}`}>
          <FolderOpen size={14} /><span>{file.name}</span>
        </ItemButton>
        <IconButton size="sm" aria-label="Reload document" onClick={onReload} title="Reload document">
          <RefreshCw size={14} />
        </IconButton>
        <IconButton
          size="sm"
          aria-label="Open with default app"
          onClick={() => onOpenExternally(file.path, "app")}
          title="Open with default app">
          <ExternalLink size={14} />
        </IconButton>
        <IconButton size="sm" aria-label="Close document" onClick={onClose} title="Close document">
          <X size={14} />
        </IconButton>
      </div>
      {missing ? (
        <div className="document-error" role="alert">Couldn’t load {file.name}. Reload to try again.</div>
      ) : (
        <iframe className="viz-frame document-frame" ref={frame} sandbox="allow-scripts" src={file.src} title={file.name} />
      )}
    </div>
  );
}

/** Nothing open: the chat folder's documents, and a way to open any other. */
function DocumentList({
  target,
  error,
  onOpen,
}: {
  target: DirTarget | null;
  error: string | null;
  onOpen: (path: string, target: DirTarget | null) => void;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const targetKey = target === null ? "" : JSON.stringify(target);
  useEffect(() => {
    setFiles(null);
    if (target === null) {
      setFiles([]);
      return;
    }
    let live = true;
    window.klein
      .listDocuments(target)
      .then((found) => live && setFiles(found))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [targetKey]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (files ?? []).filter((file) => words.every((word) => file.toLowerCase().includes(word)));
  }, [files, query]);
  const browse = () => {
    void window.klein.pickDocument().then((path) => {
      if (path !== null) onOpen(path, null);
    });
  };
  return (
    <div className="document-list">
      <div className="document-list-intro">
        <span className="document-list-title">Open a PDF or HTML file beside the chat</span>
        <span className="document-list-hint">
          In a PDF, select text or drag a box over a formula or figure, then <b>Ask about this</b> to bring it into the message.
        </span>
      </div>
      {error !== null && <div className="document-error" role="alert">{error}</div>}
      {files !== null && files.length > 8 && (
        <label className="document-list-search">
          <Search size={14} />
          <TextField
            inline
            aria-label="Filter documents"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter documents"
            spellCheck={false}
            value={query}
          />
        </label>
      )}
      <div className="document-list-rows" role="group" aria-label="Documents">
        {files === null ? (
          <div className="document-list-empty" role="status">
            <Loader2 className="spin" size={14} /> Looking for documents…
          </div>
        ) : files.length === 0 ? (
          <div className="document-list-empty" role="status">
            {target === null ? "Open a document from anywhere on this computer." : "No PDFs or HTML files in this chat's folder."}
          </div>
        ) : shown.length === 0 ? (
          <div className="document-list-empty" role="status">
            No matching documents.
            <Button onClick={() => setQuery("")}>Clear filter</Button>
          </div>
        ) : (
          shown.map((file) => {
            const slash = file.lastIndexOf("/");
            return (
              <ItemButton kind="row" className="document-list-row" key={file} onClick={() => onOpen(file, target)} title={file}>
                <FileText size={16} />
                <span className="document-list-name">{file.slice(slash + 1)}</span>
                {slash > 0 && <span className="document-list-dir">{file.slice(0, slash)}</span>}
              </ItemButton>
            );
          })
        )}
      </div>
      <div className="document-list-foot">
        <Button onClick={browse}>
          <FolderOpen size={14} />
          Open a document…
        </Button>
      </div>
    </div>
  );
}

function DocumentView({
  doc,
  jump,
  initialZoom,
  loading,
  error,
  onAsk,
  onClose,
  onDismissError,
  onOpenExternally,
}: {
  doc: LoadedDocument;
  jump: { page: number; nonce: number } | null;
  initialZoom: "fit" | number;
  loading: boolean;
  error: string | null;
  onAsk: (ask: DocumentAsk) => Promise<string | undefined>;
  onClose: () => void;
  onDismissError: () => void;
  onOpenExternally: (path: string, action: "app" | "folder") => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<"fit" | number>(initialZoom);
  const [width, setWidth] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  const [page, setPage] = useState(1);
  const [thumbs, setThumbs] = useState(() => localStorage.getItem(THUMBS_KEY) === "1");
  const [regionMode, setRegionMode] = useState(false);
  const [drag, setDrag] = useState<{ page: number; region: Region } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const dpr = useDevicePixelRatio();
  const pages = doc.sizes.length;

  // ---- layout ----
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    // Whole pixels, rounded down: a fractional width laid out a pixel too wide scrolls sideways.
    const measure = () => setWidth(Math.floor(scroller.getBoundingClientRect().width - (scroller.offsetWidth - scroller.clientWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  const widest = useMemo(() => Math.max(...doc.sizes.map((size) => size.width)), [doc.sizes]);
  const scale = zoom === "fit" ? (width > 0 ? Math.max(ZOOM_MIN, (width - PAD * 2) / widest) : 1) : zoom;
  const tops = useMemo(() => {
    const list: number[] = [];
    let y = PAD;
    for (const size of doc.sizes) {
      list.push(y);
      y += size.height * scale + GAP;
    }
    list.push(y - GAP + PAD);
    return list;
  }, [doc.sizes, scale]);
  const contentHeight = tops[pages] ?? 0;
  const contentWidth = widest * scale + PAD * 2;

  /** The page at `y` in the scroller's content. */
  const pageAt = useCallback(
    (y: number) => {
      let low = 0;
      let high = pages - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if ((tops[middle] ?? 0) <= y) low = middle;
        else high = middle - 1;
      }
      return low + 1;
    },
    [tops, pages],
  );

  // Where the reader is, as a page and a fraction down it: a zoom, or the pane
  // changing width (a fitted page grows), puts them back there. `anchor` is a
  // zoom's own pick; `reading` follows the scrolling.
  const anchor = useRef<{ page: number; offset: number } | null>(null);
  const reading = useRef<{ page: number; offset: number } | null>(null);
  const placeOf = (scrollTop: number) => {
    const at = pageAt(scrollTop);
    const height = (doc.sizes[at - 1]?.height ?? 1) * scale;
    return { page: at, offset: (scrollTop - (tops[at - 1] ?? 0)) / height };
  };
  // Before the scroll handler below sees the new layout with the old scrollTop.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const kept = anchor.current ?? reading.current;
    if (scroller === null || kept === null) return;
    anchor.current = null;
    const height = (doc.sizes[kept.page - 1]?.height ?? 1) * scale;
    scroller.scrollTop = (tops[kept.page - 1] ?? 0) + kept.offset * height;
  }, [scale]);

  const onScroll = (event?: React.UIEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    if (event !== undefined) reading.current = placeOf(scroller.scrollTop);
    setViewport({ top: scroller.scrollTop, height: scroller.clientHeight });
    // The page being read: the top one, until less than half of it is left on screen
    // (or a third of the screen, for pages taller than it).
    const top = pageAt(scroller.scrollTop);
    const height = (doc.sizes[top - 1]?.height ?? 0) * scale;
    setPage(pageAt(scroller.scrollTop + Math.min(scroller.clientHeight / 3, height / 2)));
  };
  useLayoutEffect(() => onScroll(), [tops]);

  const goTo = useCallback(
    (target: number, behavior: ScrollBehavior = "auto") => {
      const scroller = scrollerRef.current;
      const clamped = Math.min(Math.max(1, Math.round(target)), pages);
      if (scroller === null) return;
      const top = (tops[clamped - 1] ?? 0) - PAD / 2;
      scroller.scrollTo({ top, behavior });
      // Held even if the layout changes before the scroll lands.
      reading.current = placeOf(top);
      setPage(clamped);
    },
    [tops, pages],
  );

  // A requested page, once there is a width to lay the pages out at.
  const jumped = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (jump === null || width === 0 || jumped.current === jump.nonce) return;
    jumped.current = jump.nonce;
    goTo(jump.page);
  }, [jump, width, goTo]);

  // Zooming keeps the page being read where it was on screen.
  const changeZoom = (next: "fit" | number) => {
    const scroller = scrollerRef.current;
    if (scroller !== null) anchor.current = placeOf(scroller.scrollTop);
    setPending(null);
    setZoom(next === "fit" ? "fit" : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next)));
  };

  // Ctrl+wheel zooms, as in every reader; plain wheel scrolls.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((current) => {
        const base = current === "fit" ? scale : current;
        anchor.current = (() => {
          const at = pageAt(scroller.scrollTop);
          const height = (doc.sizes[at - 1]?.height ?? 1) * base;
          return { page: at, offset: (scroller.scrollTop - (tops[at - 1] ?? 0)) / height };
        })();
        return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, base * Math.exp(-event.deltaY / 400)));
      });
    };
    scroller.addEventListener("wheel", wheel, { passive: false });
    return () => scroller.removeEventListener("wheel", wheel);
  }, [scale, tops, pageAt, doc.sizes]);

  // The page (and zoom) each file was left at.
  useEffect(() => {
    const timer = setTimeout(() => rememberPlace(doc.path, { page, zoom }), 400);
    return () => clearTimeout(timer);
  }, [doc.path, page, zoom]);

  useEffect(() => {
    localStorage.setItem(THUMBS_KEY, thumbs ? "1" : "0");
  }, [thumbs]);

  // ---- which pages are drawn ----
  const first = pageAt(Math.max(0, viewport.top - viewport.height));
  const last = pageAt(viewport.top + viewport.height * 2);

  // ---- text, for find ----
  const texts = useRef(new Map<number, Promise<TextContent>>());
  const textOf = useCallback(
    (number: number) => {
      let text = texts.current.get(number);
      if (text === undefined) {
        // Mended where the PDF misencodes umlauts, for selecting, quoting and find alike.
        text = doc.pdf
          .getPage(number)
          .then((proxy) => proxy.getTextContent())
          .then((content) => ({
            ...content,
            items: content.items.map((item) => ("str" in item ? { ...item, str: repairText(item.str) } : item)),
          }));
        texts.current.set(number, text);
      }
      return text;
    },
    [doc.pdf],
  );
  // Each drawn page's text layer spans, by page, for find's highlights.
  const [layers, setLayers] = useState<ReadonlyMap<number, HTMLElement[]>>(() => new Map());
  const registerLayer = useCallback((number: number, spans: HTMLElement[] | null) => {
    setLayers((current) => {
      const next = new Map(current);
      if (spans === null) next.delete(number);
      else next.set(number, spans);
      return next;
    });
  }, []);

  // ---- selecting text ----
  const onPointerUp = () => {
    if (regionMode) return;
    // After the browser settles the selection.
    requestAnimationFrame(() => {
      const selection = window.getSelection();
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return;
      const text = selection.toString().trim();
      const range = selection.getRangeAt(0);
      const pageElement = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest<HTMLElement>("[data-page]");
      if (!text || pageElement === null || pageElement === undefined || !scrollerRef.current?.contains(pageElement)) return;
      const number = Number(pageElement.dataset["page"]);
      const pageBox = pageElement.getBoundingClientRect();
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      const lastRect = rects[rects.length - 1] ?? range.getBoundingClientRect();
      const firstRect = rects[0] ?? lastRect;
      setAskError(null);
      setPending({
        kind: "text",
        page: number,
        text,
        box: {
          x: Math.min(firstRect.left, lastRect.left) - pageBox.left,
          y: firstRect.top - pageBox.top,
          width: Math.max(firstRect.right, lastRect.right) - Math.min(firstRect.left, lastRect.left),
          height: lastRect.bottom - firstRect.top,
        },
      });
    });
  };
  useEffect(() => {
    const changed = () => {
      const selection = window.getSelection();
      if (selection === null || selection.isCollapsed) setPending((current) => (current?.kind === "text" ? null : current));
    };
    document.addEventListener("selectionchange", changed);
    return () => document.removeEventListener("selectionchange", changed);
  }, []);

  // ---- dragging a region ----
  const regionStart = useRef<{ page: number; x: number; y: number; element: HTMLElement } | null>(null);
  const pointOn = (element: HTMLElement, event: { clientX: number; clientY: number }) => {
    const box = element.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const onRegionDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!regionMode || event.button !== 0) return;
    const element = (event.target as HTMLElement).closest<HTMLElement>("[data-page]");
    if (element === null) return;
    event.preventDefault();
    // preventDefault keeps the focus where it was; the pane takes it, so Esc ends region mode.
    scrollerRef.current?.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    const point = pointOn(element, event);
    regionStart.current = { page: Number(element.dataset["page"]), ...point, element };
    setPending(null);
    setAskError(null);
    setDrag({ page: regionStart.current.page, region: regionBetween(point, point) });
  };
  const onRegionMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = regionStart.current;
    if (start === null) return;
    setDrag({ page: start.page, region: regionBetween(start, pointOn(start.element, event)) });
  };
  const onRegionUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = regionStart.current;
    if (start === null) return;
    regionStart.current = null;
    const region = regionBetween(start, pointOn(start.element, event));
    const size = doc.sizes[start.page - 1];
    setDrag(null);
    if (size === undefined || region.width * size.width * scale < MIN_REGION_PX || region.height * size.height * scale < MIN_REGION_PX) return;
    setPending({ kind: "region", page: start.page, region });
  };

  // ---- asking ----
  const ask = async () => {
    if (pending === null || asking) return;
    setAsking(true);
    setAskError(null);
    try {
      const failure =
        pending.kind === "text"
          ? await onAsk({ kind: "text", path: doc.path, name: doc.name, page: pending.page, text: pending.text })
          : await onAsk({
              kind: "region",
              path: doc.path,
              name: doc.name,
              page: pending.page,
              image: await regionImage(doc.pdf, pending.page, pending.region),
            });
      if (failure !== undefined) {
        setAskError(failure);
        return;
      }
      setPending(null);
      window.getSelection()?.removeAllRanges();
    } catch (failure) {
      setAskError(message(failure));
    } finally {
      setAsking(false);
    }
  };

  // ---- keys ----
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "Escape") {
      if (pending !== null || drag !== null) {
        setPending(null);
        setDrag(null);
        regionStart.current = null;
        window.getSelection()?.removeAllRanges();
      } else if (regionMode) setRegionMode(false);
      else return;
      event.preventDefault();
      return;
    }
    if (mod && (event.key === "=" || event.key === "+")) {
      event.preventDefault();
      changeZoom(stepZoom(scale, 1));
      return;
    }
    if (mod && event.key === "-") {
      event.preventDefault();
      changeZoom(stepZoom(scale, -1));
      return;
    }
    if (mod && event.key === "0") {
      event.preventDefault();
      changeZoom("fit");
      return;
    }
    if (mod && event.key === "Enter" && pending !== null) {
      event.preventDefault();
      void ask();
      return;
    }
    const field = (event.target as HTMLElement).closest("input, textarea");
    if (field !== null || mod || event.altKey) return;
    if (event.key === "PageDown" || event.key === "PageUp") {
      // Page by page, as slides read, rather than by a screenful.
      event.preventDefault();
      goTo(page + (event.key === "PageDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      goTo(event.key === "Home" ? 1 : pages);
    }
  };

  // ⌘F with the pane focused finds in the document, not in the chat (app.tsx sends it here).
  useEffect(() => {
    const open = () => setFindOpen(true);
    window.addEventListener(FIND_DOCUMENT_EVENT, open);
    return () => window.removeEventListener(FIND_DOCUMENT_EVENT, open);
  }, []);

  const [pageField, setPageField] = useState<string | null>(null);
  const zoomLabel = `${Math.round(scale * 100)}%`;
  const menuItems: MenuEntry[] = [
    { label: "Open with default app", onSelect: () => onOpenExternally(doc.path, "app") },
    { label: "Show in folder", onSelect: () => onOpenExternally(doc.path, "folder") },
    { label: "Close document", divided: true, onSelect: onClose },
  ];

  return (
    <div
      className="document-pane"
      data-state="open"
      onKeyDown={onKeyDown}
      ref={paneRef}
    >
      <div className="document-bar" role="toolbar" aria-label="Document">
        <IconButton
          size="sm"
          aria-label={thumbs ? "Hide pages" : "Show pages"}
          aria-pressed={thumbs}
          data-on={thumbs ? "true" : "false"}
          onClick={() => setThumbs((shown) => !shown)}
          title={thumbs ? "Hide pages" : "Show pages"}
        >
          <PanelLeft size={14} />
        </IconButton>
        <ItemButton
          kind="trigger"
          className="document-name"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.bottom + 4 });
          }}
          title={doc.path}
        >
          <span>{doc.name}</span>
          <ChevronDown size={12} />
        </ItemButton>
        {loading && <Loader2 className="spin document-busy" size={14} />}
        <span className="document-page">
          <TextField
            inline
            aria-label="Page"
            className="document-page-field"
            inputMode="numeric"
            onBlur={() => setPageField(null)}
            onChange={(event) => setPageField(event.target.value.replace(/\D/g, ""))}
            onFocus={(event) => {
              setPageField(String(page));
              event.currentTarget.select();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const wanted = Number(pageField);
                if (wanted > 0) goTo(wanted);
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            size={Math.max(1, String(pages).length)}
            value={pageField ?? String(page)}
          />
          <span className="document-page-count">/ {pages}</span>
        </span>
        <span className="document-bar-rule" />
        <IconButton size="sm" aria-label="Zoom out" disabled={scale <= ZOOM_MIN} onClick={() => changeZoom(stepZoom(scale, -1))} title="Zoom out">
          <ZoomOut size={14} />
        </IconButton>
        <ItemButton
          kind="trigger"
          aria-label="Fit width"
          className="document-zoom"
          data-fit={zoom === "fit" ? "true" : "false"}
          onClick={() => changeZoom(zoom === "fit" ? 1 : "fit")}
          title={zoom === "fit" ? "Fitted to the width: click for 100%" : "Fit to width"}
        >
          {zoom === "fit" ? <MoveHorizontal size={12} /> : null}
          {zoomLabel}
        </ItemButton>
        <IconButton size="sm" aria-label="Zoom in" disabled={scale >= ZOOM_MAX} onClick={() => changeZoom(stepZoom(scale, 1))} title="Zoom in">
          <ZoomIn size={14} />
        </IconButton>
        <span className="document-bar-rule" />
        <IconButton
          size="sm"
          aria-label="Select a region"
          aria-pressed={regionMode}
          data-on={regionMode ? "true" : "false"}
          onClick={() => {
            setRegionMode((on) => !on);
            setPending(null);
            window.getSelection()?.removeAllRanges();
          }}
          title={regionMode ? "Stop selecting regions  Esc" : "Select a region: drag a box over a formula or figure"}
        >
          <SquareDashedMousePointer size={14} />
        </IconButton>
        <IconButton
          size="sm"
          aria-label="Find in document"
          aria-pressed={findOpen}
          data-on={findOpen ? "true" : "false"}
          onClick={() => setFindOpen((open) => !open)}
          title="Find in document"
        >
          <Search size={14} />
        </IconButton>
      </div>
      {regionMode && (
        // Region mode stays on for one box after another; this says so, and how to stop.
        <div className="document-mode" role="status">
          <SquareDashedMousePointer size={14} />
          <span>Drag a box over a formula or figure to ask about it.</span>
          <Button
            size="sm"
            onClick={() => {
              setRegionMode(false);
              setPending(null);
              setDrag(null);
            }}
            title="Back to selecting text  Esc"
          >
            Done
          </Button>
        </div>
      )}
      {findOpen && (
        <FindRow
          layers={layers}
          pages={pages}
          textOf={textOf}
          onClose={() => setFindOpen(false)}
          onGoTo={(number) => {
            const top = tops[number - 1] ?? 0;
            const scroller = scrollerRef.current;
            // Only when it's off screen: stepping through hits on one page doesn't jump about.
            if (scroller !== null && (top > scroller.scrollTop + scroller.clientHeight || (tops[number] ?? 0) < scroller.scrollTop)) goTo(number);
          }}
        />
      )}
      {error !== null && (
        <div className="document-error" role="alert">
          <span>{error}</span>
          <IconButton size="sm" aria-label="Dismiss" onClick={onDismissError}>
            <X size={12} />
          </IconButton>
        </div>
      )}
      <div className="document-body">
        {thumbs && <Thumbnails current={page} doc={doc} onPick={(number) => goTo(number)} />}
        <div
          className="document-scroller"
          data-mode={regionMode ? "region" : "text"}
          onPointerDown={onRegionDown}
          onPointerMove={onRegionMove}
          onPointerUp={(event) => {
            onRegionUp(event);
            onPointerUp();
          }}
          onScroll={onScroll}
          ref={scrollerRef}
          tabIndex={-1}
        >
          <div className="document-pages" style={{ height: contentHeight, width: contentWidth > width + 1 ? contentWidth : "100%" }}>
            {doc.sizes.map((size, index) => {
              const number = index + 1;
              const shown = number >= first && number <= last;
              const box = pending !== null && pending.page === number ? pending : null;
              return (
                <PageView
                  active={shown}
                  dpr={dpr}
                  height={size.height * scale}
                  key={number}
                  left={Math.max(PAD, (Math.max(contentWidth, width) - size.width * scale) / 2)}
                  number={number}
                  pdf={doc.pdf}
                  scale={scale}
                  textOf={textOf}
                  top={tops[index] ?? 0}
                  width={size.width * scale}
                  onLayer={registerLayer}
                >
                  {drag !== null && drag.page === number && <RegionBox region={drag.region} />}
                  {box !== null && box.kind === "region" && <RegionBox region={box.region} settled />}
                  {box !== null && (
                    <AskBubble
                      asking={asking}
                      error={askError}
                      place={bubblePlace(box, size.width * scale, size.height * scale)}
                      onAsk={() => void ask()}
                      onDismiss={() => {
                        setPending(null);
                        window.getSelection()?.removeAllRanges();
                      }}
                    />
                  )}
                </PageView>
              );
            })}
          </div>
        </div>
      </div>
      {menu !== null &&
        createPortal(<ContextMenu items={menuItems} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />, document.body)}
    </div>
  );
}

/** Where "Ask about this" sits: under what it is about, or over it near the page's foot. */
function bubblePlace(pending: Pending, pageWidth: number, pageHeight: number): { x: number; y: number; above: boolean } {
  const box: Box =
    pending.kind === "text"
      ? pending.box
      : {
          x: pending.region.x * pageWidth,
          y: pending.region.y * pageHeight,
          width: pending.region.width * pageWidth,
          height: pending.region.height * pageHeight,
        };
  const below = box.y + box.height + 8;
  const above = below + 40 > pageHeight && box.y > 48;
  return {
    x: Math.min(Math.max(box.x + box.width / 2, 70), Math.max(70, pageWidth - 70)),
    y: above ? box.y - 8 : Math.min(below, pageHeight - 8),
    above,
  };
}

function AskBubble({
  place,
  asking,
  error,
  onAsk,
  onDismiss,
}: {
  place: { x: number; y: number; above: boolean };
  asking: boolean;
  error: string | null;
  onAsk: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      className="document-ask"
      data-above={place.above ? "true" : "false"}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      style={{ left: place.x, top: place.y }}
    >
      <div className="document-ask-row">
        <Button size="sm" variant="primary" disabled={asking} onClick={onAsk} title="Put it in the message, with the file and page">
          {asking ? <Loader2 className="spin" size={14} /> : <MessageSquarePlus size={14} />}
          Ask about this
        </Button>
        <IconButton size="xs" aria-label="Dismiss" onClick={onDismiss} title="Dismiss">
          <X size={12} />
        </IconButton>
      </div>
      {error !== null && <div className="document-ask-error">{error}</div>}
    </div>
  );
}

function RegionBox({ region, settled = false }: { region: Region; settled?: boolean }) {
  // In a layer clipped to the page, so a settled box dims the rest of its page and nothing else.
  return (
    <div className="document-region-clip">
      <div
        className="document-region"
        data-settled={settled ? "true" : "false"}
        style={{
          left: `${region.x * 100}%`,
          top: `${region.y * 100}%`,
          width: `${region.width * 100}%`,
          height: `${region.height * 100}%`,
        }}
      />
    </div>
  );
}

/**
 * One page: a canvas while it is near the screen (dropped again when it
 * leaves, so a long book doesn't keep every page in memory), with a text
 * layer over it for selecting.
 */
const PageView = memo(function PageView({
  pdf,
  number,
  top,
  left,
  width,
  height,
  scale,
  dpr,
  active,
  textOf,
  onLayer,
  children,
}: {
  pdf: PdfDocument;
  number: number;
  top: number;
  left: number;
  width: number;
  height: number;
  scale: number;
  dpr: number;
  active: boolean;
  textOf: (page: number) => Promise<TextContent>;
  onLayer: (page: number, spans: HTMLElement[] | null) => void;
  children?: ReactNode;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);

  // The canvas, at the screen's pixel density.
  useEffect(() => {
    const holder = holderRef.current;
    if (holder === null) return;
    if (!active) {
      holder.replaceChildren();
      setDrawn(false);
      return;
    }
    let cancelled = false;
    let task: { cancel: () => void } | undefined;
    void (async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const view = page.getViewport({ scale: scale * CSS_UNITS });
      const density = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, view.width * view.height)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(view.width * density));
      canvas.height = Math.max(1, Math.floor(view.height * density));
      canvas.className = "document-canvas";
      const render = page.render({
        canvas,
        viewport: view,
        ...(density !== 1 ? { transform: [density, 0, 0, density, 0, 0] } : {}),
      });
      task = render;
      try {
        await render.promise;
      } catch {
        return;
      }
      if (cancelled) return;
      // Copied onto a fresh canvas in the page: Chromium doesn't always repaint a
      // canvas pdf.js drew into before it was attached. Swapped in whole, so a zoom
      // shows the old drawing stretched until the new one is ready.
      const shown = document.createElement("canvas");
      shown.width = canvas.width;
      shown.height = canvas.height;
      shown.className = "document-canvas";
      shown.getContext("2d")?.drawImage(canvas, 0, 0);
      canvas.width = 0;
      canvas.height = 0;
      holder.replaceChildren(shown);
      setDrawn(true);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, number, scale, dpr, active]);

  // The text layer: invisible text over the drawing, for selecting and find.
  useEffect(() => {
    const container = textRef.current;
    if (container === null || !active) return;
    let cancelled = false;
    let layer: { cancel: () => void } | undefined;
    void (async () => {
      const [lib, page, text] = await Promise.all([loadPdfjs(), pdf.getPage(number), textOf(number)]);
      if (cancelled) return;
      const view = page.getViewport({ scale: scale * CSS_UNITS });
      container.replaceChildren();
      const textLayer = new lib.TextLayer({ textContentSource: text, container, viewport: view });
      layer = textLayer;
      try {
        await textLayer.render();
      } catch {
        return;
      }
      if (cancelled) return;
      // Dragging past the last line keeps selecting to the end, as pdf.js's viewer does.
      const end = document.createElement("div");
      end.className = "endOfContent";
      container.append(end);
      onLayer(number, textLayer.textDivs);
    })();
    return () => {
      cancelled = true;
      layer?.cancel();
      onLayer(number, null);
    };
  }, [pdf, number, scale, active, textOf, onLayer]);

  return (
    <div
      aria-label={`Page ${number}`}
      className="document-page-view"
      data-drawn={drawn ? "true" : "false"}
      data-page={number}
      role="region"
      style={{ top, left, width, height, "--total-scale-factor": scale * CSS_UNITS } as CSSProperties}
    >
      <div className="document-canvas-holder" ref={holderRef} />
      <div
        className="textLayer"
        onPointerDown={(event) => event.currentTarget.classList.add("selecting")}
        onPointerUp={(event) => event.currentTarget.classList.remove("selecting")}
        ref={textRef}
      />
      {children}
    </div>
  );
});

/** The page strip down the pane's left side. */
function Thumbnails({ doc, current, onPick }: { doc: LoadedDocument; current: number; onPick: (page: number) => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const shown = entries.filter((entry) => entry.isIntersecting).map((entry) => Number((entry.target as HTMLElement).dataset["thumb"]));
        if (shown.length > 0) setSeen((before) => new Set([...before, ...shown]));
      },
      { root: list, rootMargin: "200px 0px" },
    );
    for (const element of list.querySelectorAll("[data-thumb]")) observer.observe(element);
    return () => observer.disconnect();
  }, [doc]);
  // The page being read stays in sight in the strip.
  useEffect(() => {
    listRef.current?.querySelector(`[data-thumb="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <div aria-label="Pages" className="document-thumbs" ref={listRef} role="group">
      {doc.sizes.map((size, index) => {
        const number = index + 1;
        return (
          <ItemButton
            kind="tile"
            aria-current={number === current ? "page" : undefined}
            aria-label={`Page ${number}`}
            className="document-thumb"
            data-thumb={number}
            key={number}
            onClick={() => onPick(number)}
            tabIndex={number === current ? 0 : -1}
            onKeyDown={(event) => {
              const destination = event.key === "ArrowDown" ? number + 1 : event.key === "ArrowUp" ? number - 1
                : event.key === "Home" ? 1 : event.key === "End" ? doc.sizes.length : undefined;
              if (destination === undefined) return;
              event.preventDefault();
              const next = listRef.current?.querySelector<HTMLButtonElement>(`[data-thumb="${destination}"]`);
              if (next) {
                next.focus();
                onPick(destination);
              }
            }}
          >
            <span className="document-thumb-page" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
              {seen.has(number) && <Thumbnail number={number} pdf={doc.pdf} width={size.width} />}
            </span>
            <span className="document-thumb-number">{number}</span>
          </ItemButton>
        );
      })}
    </div>
  );
}

function Thumbnail({ pdf, number, width }: { pdf: PdfDocument; number: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dpr = useDevicePixelRatio();
  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return;
    let task: { cancel: () => void } | undefined;
    let cancelled = false;
    void pdf.getPage(number).then((page) => {
      if (cancelled) return;
      const view = page.getViewport({ scale: ((THUMB_WIDTH * dpr) / width) * CSS_UNITS });
      canvas.width = Math.floor(view.width);
      canvas.height = Math.floor(view.height);
      const render = page.render({ canvas, viewport: view });
      task = render;
      render.promise.catch(() => undefined);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, number, width, dpr]);
  return <canvas className="document-thumb-canvas" ref={ref} />;
}

/** Sent by app.tsx when ⌘F is pressed with the document pane focused. */
export const FIND_DOCUMENT_EVENT = "klein:find-document";

/** The find row: every hit in the document, stepped through with Enter. */
function FindRow({
  pages,
  textOf,
  layers,
  onGoTo,
  onClose,
}: {
  pages: number;
  textOf: (page: number) => Promise<TextContent>;
  layers: ReadonlyMap<number, HTMLElement[]>;
  onGoTo: (page: number) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DocumentMatch[] | null>(null);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);
  const texts = useRef<(PageText | undefined)[]>([]);

  useEffect(() => {
    inputRef.current?.focus();
    const refocus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener(FIND_DOCUMENT_EVENT, refocus);
    return () => window.removeEventListener(FIND_DOCUMENT_EVENT, refocus);
  }, []);

  // Every page's text, read once, the first time something is searched for.
  useEffect(() => {
    if (query.trim() === "") {
      setMatches(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        if (texts.current.length < pages || texts.current.some((text) => text === undefined)) {
          setSearching(true);
          const all = await Promise.all(
            Array.from({ length: pages }, (_, index) =>
              textOf(index + 1).then(
                (content): PageText => {
                  const items = content.items.filter((item): item is Extract<typeof item, { str: string }> => "str" in item);
                  return { items: items.map((item) => item.str), eol: items.map((item) => item.hasEOL) };
                },
                () => undefined,
              ),
            ),
          );
          texts.current = all;
        }
        if (!live) return;
        setSearching(false);
        const found = findMatches(texts.current, query);
        setMatches(found);
        setActive(0);
        if (found[0] !== undefined) onGoTo(found[0].page);
      })();
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, pages, textOf]);

  // Highlights: every hit on a drawn page, and the current one stronger.
  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HighlightClass = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (registry === undefined || HighlightClass === undefined) return;
    const all: Range[] = [];
    const current: Range[] = [];
    (matches ?? []).forEach((match, index) => {
      const spans = layers.get(match.page);
      if (spans === undefined) return;
      const range = rangeFor(spans, match);
      if (range === null) return;
      (index === active ? current : all).push(range);
    });
    registry.set("klein-document-find", new HighlightClass(...all));
    registry.set("klein-document-find-active", new HighlightClass(...current));
    return () => {
      registry.delete("klein-document-find");
      registry.delete("klein-document-find-active");
    };
  }, [matches, active, layers]);

  const step = (direction: 1 | -1) => {
    if (matches === null || matches.length === 0) return;
    const next = (active + direction + matches.length) % matches.length;
    setActive(next);
    const match = matches[next];
    if (match !== undefined) onGoTo(match.page);
  };
  // The current hit, once its page is drawn, is scrolled to.
  useEffect(() => {
    const match = matches?.[active];
    const spans = match !== undefined ? layers.get(match.page) : undefined;
    spans?.[match!.start.item]?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [matches, active, layers.has(matches?.[active]?.page ?? 0)]);

  const count =
    searching ? "Searching…" : matches === null ? "" : matches.length === 0 ? "No matches" : `${active + 1} of ${matches.length}`;
  return (
    <div className="document-find" role="search">
      <Search size={14} />
      <TextField
        inline
        aria-label="Find in document"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        placeholder="Find in document"
        ref={inputRef}
        spellCheck={false}
        value={query}
      />
      <span className="document-find-count" aria-live="polite">{count}</span>
      <IconButton size="sm" aria-label="Previous match" disabled={!matches?.length} onClick={() => step(-1)} title="Previous  Shift+Enter">
        <ChevronUp size={14} />
      </IconButton>
      <IconButton size="sm" aria-label="Next match" disabled={!matches?.length} onClick={() => step(1)} title="Next  Enter">
        <ChevronDown size={14} />
      </IconButton>
      <IconButton size="sm" aria-label="Close find" onClick={onClose} title="Close  Esc">
        <X size={14} />
      </IconButton>
    </div>
  );
}

/** A DOM range over a hit in a page's text layer; null if the spans don't hold it. */
function rangeFor(spans: readonly HTMLElement[], match: DocumentMatch): Range | null {
  const point = (item: number, offset: number): [Node, number] | null => {
    const node = spans[item]?.firstChild;
    if (node === null || node === undefined) return null;
    return [node, Math.min(offset, node.textContent?.length ?? 0)];
  };
  const start = point(match.start.item, match.start.offset);
  const end = point(match.end.item, match.end.offset);
  if (start === null || end === null) return null;
  const range = document.createRange();
  try {
    range.setStart(...start);
    range.setEnd(...end);
  } catch {
    return null;
  }
  return range;
}

/**
 * A region of a page as a PNG, drawn fresh at a resolution a model can read
 * (around 1600px across, never under twice the page's size).
 */
async function regionImage(pdf: PdfDocument, number: number, region: Region): Promise<ArrayBuffer> {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const across = region.width * base.width;
  const scale = Math.min(8, Math.max(2, 1600 / Math.max(1, across)));
  const view = page.getViewport({ scale });
  const x = Math.floor(region.x * view.width);
  const y = Math.floor(region.y * view.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(region.width * view.width));
  canvas.height = Math.max(1, Math.ceil(region.height * view.height));
  await page.render({ canvas, viewport: view, transform: [1, 0, 0, 1, -x, -y], background: "#ffffff" }).promise;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (blob === null) throw new Error("That region couldn't be captured.");
  return blob.arrayBuffer();
}
