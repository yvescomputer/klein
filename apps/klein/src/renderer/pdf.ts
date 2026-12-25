import type * as Pdfjs from "pdfjs-dist";

export type PdfLib = typeof Pdfjs;
export type PdfDocument = Pdfjs.PDFDocumentProxy;
export type PdfPage = Pdfjs.PDFPageProxy;

/**
 * pdf.js ships beside the renderer (build.mjs copies it to dist/pdfjs) and
 * loads the first time a document opens, so the app starts without it. It
 * all comes from Klein's own files: no network, under the page's CSP.
 */
const BASE = "./pdfjs/";

let loading: Promise<PdfLib> | undefined;

function asset(path: string): string {
  return new URL(`${BASE}${path}`, window.location.href).href;
}

export function loadPdfjs(): Promise<PdfLib> {
  loading ??= (import(/* @vite-ignore */ asset("pdf.min.mjs")) as Promise<PdfLib>).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = asset("pdf.worker.min.mjs");
    return lib;
  });
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

type DataKind = "cMapUrl" | "standardFontDataUrl" | "wasmUrl";

/**
 * Reads pdf.js's CMaps, standard fonts and decoders. Its own reader falls back
 * to XMLHttpRequest for file: URLs, which Klein's page can't use; fetch can.
 * Without the fonts, text set in a PDF's unembedded Helvetica comes out as
 * the wrong characters (ä as ‰).
 */
class FileDataFactory {
  readonly #urls: Record<DataKind, string | null>;

  constructor({ cMapUrl = null, standardFontDataUrl = null, wasmUrl = null }: Partial<Record<DataKind, string | null>>) {
    this.#urls = { cMapUrl, standardFontDataUrl, wasmUrl };
  }

  async fetch({ kind, filename }: { kind: DataKind; filename: string }): Promise<Uint8Array> {
    const base = this.#urls[kind];
    if (base === null) throw new Error(`No ${kind} given.`);
    const response = await fetch(`${base}${filename}`);
    if (!response.ok) throw new Error(`Unable to load ${filename}.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/**
 * Opens a PDF from its bytes, which go to the worker (pass a copy you can
 * lose). `destroy` lets the document and its worker go.
 */
export async function openPdf(bytes: Uint8Array): Promise<{ pdf: PdfDocument; destroy: () => Promise<void> }> {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data: bytes,
    cMapUrl: asset("cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: asset("standard_fonts/"),
    wasmUrl: asset("wasm/"),
    BinaryDataFactory: FileDataFactory,
    useWorkerFetch: false,
    // The pane is for reading: no XFA forms, and links and forms in the PDF stay inert.
    enableXfa: false,
  });
  try {
    return { pdf: await task.promise, destroy: () => task.destroy() };
  } catch (error) {
    void task.destroy();
    throw error;
  }
}
