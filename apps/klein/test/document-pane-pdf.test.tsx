// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfDocument, PdfPage } from "../src/renderer/pdf.js";

const mockPdf = {
  openPdf: vi.fn(),
  loadPdfjs: vi.fn(),
};

vi.mock("../src/renderer/pdf.js", () => ({
  openPdf: (...args: unknown[]) => mockPdf.openPdf(...args),
  loadPdfjs: (...args: unknown[]) => mockPdf.loadPdfjs(...args),
}));

import { DocumentPane } from "../src/renderer/document-pane.js";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
    this.scrollTop = typeof options === "number" ? (y ?? 0) : (options?.top ?? 0);
    queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
  };
  HTMLElement.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakePdf(numPages: number, pageSizes?: Record<number, { width: number; height: number }>) {
  const getPage = vi.fn(async (num: number): Promise<PdfPage> => {
    const dim = pageSizes?.[num] ?? { width: 612, height: 792 };
    return {
      getViewport: ({ scale }: { scale: number }) => ({ width: dim.width * scale, height: dim.height * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      getTextContent: async () => ({ items: [{ str: `Page ${num} text`, hasEOL: true }] }),
    } as unknown as PdfPage;
  });
  const pdf = { numPages, getPage } as unknown as PdfDocument;
  return { pdf, getPage, destroy: vi.fn(async () => {}) };
}

describe("DocumentPane PDF scaling and memory bounds", () => {
  it("opens a 500-page PDF lazily without fetching all pages or mounting 500 PageViews", async () => {
    const { pdf, getPage, destroy } = fakePdf(500);
    mockPdf.openPdf.mockResolvedValue({ pdf, destroy });
    mockPdf.loadPdfjs.mockResolvedValue({
      TextLayer: class {
        textDivs: HTMLElement[] = [];
        constructor(private opts: { container: HTMLElement }) {}
        async render() {
          const span = document.createElement("span");
          span.textContent = "hello";
          this.opts.container.appendChild(span);
          this.textDivs = [span];
        }
        cancel() {}
      },
    });
    vi.stubGlobal("klein", {
      readDocument: vi.fn().mockResolvedValue({
        path: "/tmp/book.pdf",
        name: "book.pdf",
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        modified: 1,
      }),
    });

    const origRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("document-scroller")) return new DOMRect(0, 0, 800, 900);
      return origRect.call(this);
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 900 });

    await act(async () => {
      root.render(
        <DocumentPane
          request={{ path: "/tmp/book.pdf", target: null, nonce: 1 }}
          target={null}
          onResolved={vi.fn()}
          onAsk={vi.fn()}
          onOpen={vi.fn()}
          onCloseDocument={vi.fn()}
          onOpenExternally={vi.fn()}
        />,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Must not fetch all 500 pages upfront, and must only mount the near-viewport pages.
    expect(getPage.mock.calls.length).toBeLessThan(20);
    const pageViews = container.querySelectorAll(".document-page-view");
    expect(pageViews.length).toBeGreaterThan(0);
    expect(pageViews.length).toBeLessThan(15);

    // Scrolling far down must drop off-screen text layers (no leaked .textLayer spans on old pages).
    const scroller = container.querySelector<HTMLElement>(".document-scroller")!;
    await act(async () => {
      scroller.scrollTop = 100 * 1000;
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.querySelector('.document-page-view[data-page="1"]')).toBeNull();
    const nonEmptyTextLayers = [...container.querySelectorAll(".textLayer")].filter((el) => el.children.length > 0);
    expect(nonEmptyTextLayers.length).toBeLessThan(15);
  });

  it("evicts off-screen thumbnail canvases when scrolling the thumbnail strip", async () => {
    const { pdf, destroy } = fakePdf(100);
    mockPdf.openPdf.mockResolvedValue({ pdf, destroy });
    mockPdf.loadPdfjs.mockResolvedValue({
      TextLayer: class {
        textDivs: HTMLElement[] = [];
        async render() {}
        cancel() {}
      },
    });
    vi.stubGlobal("klein", {
      readDocument: vi.fn().mockResolvedValue({
        path: "/tmp/thumbs.pdf",
        name: "thumbs.pdf",
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        modified: 1,
      }),
    });

    let ioCallback: IntersectionObserverCallback | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          ioCallback = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    localStorage.setItem("klein.documents.thumbnails", "1");

    await act(async () => {
      root.render(
        <DocumentPane
          request={{ path: "/tmp/thumbs.pdf", target: null, nonce: 2 }}
          target={null}
          onResolved={vi.fn()}
          onAsk={vi.fn()}
          onOpen={vi.fn()}
          onCloseDocument={vi.fn()}
          onOpenExternally={vi.fn()}
        />,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const thumbs = [...container.querySelectorAll<HTMLElement>("[data-thumb]")];
    expect(thumbs).toHaveLength(100);

    // Pages 1..10 enter view.
    act(() => {
      ioCallback!(
        thumbs.slice(0, 10).map((target) => ({ target, isIntersecting: true }) as unknown as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
    });
    expect(container.querySelectorAll(".document-thumb-canvas")).toHaveLength(10);

    // Pages 1..10 leave view as pages 50..60 enter view.
    act(() => {
      ioCallback!(
        [
          ...thumbs.slice(0, 10).map((target) => ({ target, isIntersecting: false }) as unknown as IntersectionObserverEntry),
          ...thumbs.slice(50, 60).map((target) => ({ target, isIntersecting: true }) as unknown as IntersectionObserverEntry),
        ],
        {} as IntersectionObserver,
      );
    });
    expect(container.querySelectorAll(".document-thumb-canvas")).toHaveLength(10);
  });

  it("keeps pages from anchor to focus mounted during a cross-page text selection and releases them when cleared", async () => {
    const { pdf, destroy } = fakePdf(100);
    mockPdf.openPdf.mockResolvedValue({ pdf, destroy });
    mockPdf.loadPdfjs.mockResolvedValue({
      TextLayer: class {
        textDivs: HTMLElement[] = [];
        constructor(private opts: { container: HTMLElement; textContentSource: { items: { str: string }[] } }) {}
        async render() {
          const span = document.createElement("span");
          span.textContent = this.opts.textContentSource.items.map((item) => item.str).join(" ");
          this.opts.container.appendChild(span);
          this.textDivs = [span];
        }
        cancel() {}
      },
    });
    vi.stubGlobal("klein", {
      readDocument: vi.fn().mockResolvedValue({
        path: "/tmp/select.pdf",
        name: "select.pdf",
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        modified: 1,
      }),
    });
    const origRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("document-scroller")) return new DOMRect(0, 0, 800, 900);
      return origRect.call(this);
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 900 });

    await act(async () => {
      root.render(
        <DocumentPane
          request={{ path: "/tmp/select.pdf", target: null, page: 3, nonce: 3 }}
          target={null}
          onResolved={vi.fn()}
          onAsk={vi.fn()}
          onOpen={vi.fn()}
          onCloseDocument={vi.fn()}
          onOpenExternally={vi.fn()}
        />,
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    // Start a text selection on page 3.
    const page3Span = container.querySelector('.document-page-view[data-page="3"] .textLayer span')!;
    expect(page3Span?.textContent).toContain("Page 3 text");
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(page3Span.firstChild!, 0);
    range.setEnd(page3Span.firstChild!, 6);
    act(() => {
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });

    // Scroll down to page 9 so page 3 is well outside the viewport buffer.
    const scroller = container.querySelector<HTMLElement>(".document-scroller")!;
    await act(async () => {
      scroller.scrollTop = 9 * 1050;
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 40));
    });

    // Pages 3 through 9 must all stay mounted with their text layers intact.
    for (let p = 3; p <= 9; p += 1) {
      expect(container.querySelector(`.document-page-view[data-page="${p}"] .textLayer span`)?.textContent).toContain(`Page ${p} text`);
    }
    // Extend selection to page 9 and verify all pages 3..9 are included.
    const page9Span = container.querySelector('.document-page-view[data-page="9"] .textLayer span')!;
    act(() => {
      const extended = document.createRange();
      extended.setStart(page3Span.firstChild!, 0);
      extended.setEnd(page9Span.firstChild!, page9Span.textContent!.length);
      selection.removeAllRanges();
      selection.addRange(extended);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const selectedText = selection.toString();
    for (let p = 3; p <= 9; p += 1) {
      expect(selectedText).toContain(`Page ${p} text`);
    }

    // Clearing the selection releases off-screen pages (page 3 unmounts).
    await act(async () => {
      selection.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.querySelector('.document-page-view[data-page="3"]')).toBeNull();

    // Sanity check upper bound: selecting on page 9 and scrolling to page 90 caps mounted pages.
    const page9Again = container.querySelector('.document-page-view[data-page="9"] .textLayer span')!;
    act(() => {
      const r2 = document.createRange();
      r2.setStart(page9Again.firstChild!, 0);
      r2.setEnd(page9Again.firstChild!, 4);
      selection.removeAllRanges();
      selection.addRange(r2);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await act(async () => {
      scroller.scrollTop = 90 * 1050;
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.querySelectorAll(".document-page-view").length).toBeLessThanOrEqual(45);
    act(() => {
      selection.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
  });
});
