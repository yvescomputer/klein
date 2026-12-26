import { memo, useEffect, useRef, useState } from "react";
import type { BackdropDensity, BackdropSetting } from "../shared/ipc.js";
import { useDevicePixelRatio, useMediaQuery } from "./hooks.js";

/** Sparse to dense: a cell's brightness picks how much ink it gets. */
const RAMP = " .,:;-~=+*ox%#@";
const FONT_SIZE: Record<BackdropDensity, number> = { fine: 8, medium: 11, coarse: 15 };
/** Keep normal images sharp on a 4K display, while bounding decoded image memory. */
const MAX_SIDE = 4096;
/** Quiet time after the last resize before redrawing, so a drag redraws once. */
const SETTLE_MS = 150;
/** Edge fade fraction on each side, so the backdrop sinks into the window frame. */
const EDGE_FADE = 0.14;
/** Full-background blur radius in CSS pixels, and 3-sigma padding so edges don't bleed transparent. */
const BLUR_RADIUS_CSS = 5;
const BLUR_PAD_CSS = BLUR_RADIUS_CSS * 3;

type Rgb = readonly [number, number, number];

interface BackdropSource {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

interface FrameSize {
  /** Full drawing width from parent's left edge to window's right edge (avoids re-crop on side panels). */
  width: number;
  /** Visible parent width, where the right edge fade completes. */
  visibleWidth: number;
  height: number;
}

/** Decoded images: only the one on screen and the one it replaced stay (see `show`). */
const decoded = new Map<string, Promise<ImageBitmap | null>>();
/** The image Backdrop draws, which must stay open. */
let onScreen = "";

async function shrink(bytes: Uint8Array): Promise<ImageBitmap> {
  const full = await createImageBitmap(new Blob([bytes as BlobPart]));
  const scale = Math.min(1, MAX_SIDE / Math.max(full.width, full.height));
  if (scale === 1) return full;
  try {
    return await createImageBitmap(full, {
      resizeWidth: Math.max(1, Math.round(full.width * scale)),
      resizeHeight: Math.max(1, Math.round(full.height * scale)),
      resizeQuality: "high",
    });
  } finally {
    full.close();
  }
}

/** Decode a library image once; later mounts reuse the bitmap while it is kept. */
function decode(id: string): Promise<ImageBitmap | null> {
  let pending = decoded.get(id);
  if (pending === undefined) {
    pending = window.klein
      .readBackdrop(id)
      .then((bytes) => (bytes === null ? null : shrink(bytes)))
      .catch(() => null);
    decoded.set(id, pending);
    // A failed read may succeed later (e.g. after the image is re-saved).
    void pending.then((bitmap) => {
      if (bitmap === null && decoded.get(id) === pending) decoded.delete(id);
    });
  }
  return pending;
}

function close(id: string): void {
  const pending = decoded.get(id);
  decoded.delete(id);
  void pending?.then((bitmap) => bitmap?.close());
}

/** The drawing on screen, for what shows a part of it again (see ThreadScrim). */
let painted: HTMLCanvasElement | undefined;
const paintListeners = new Set<() => void>();

function setPainted(canvas: HTMLCanvasElement | undefined): void {
  painted = canvas;
  for (const listener of [...paintListeners]) listener();
}

export function paintedBackdrop(): HTMLCanvasElement | undefined {
  return painted;
}

/** Call `listener` whenever the wallpaper is drawn anew or taken away. Returns a function that stops it. */
export function onBackdropPainted(listener: () => void): () => void {
  paintListeners.add(listener);
  return () => void paintListeners.delete(listener);
}

/** Mark `id` as on screen, and close every other bitmap but the one it replaced. */
function show(id: string): void {
  const previous = onScreen;
  onScreen = id;
  for (const key of [...decoded.keys()]) {
    if (key !== id && key !== previous) close(key);
  }
}

/** Brightness value below which `share` of the cells fall. */
function percentile(histogram: Uint32Array, total: number, share: number): number {
  const target = total * share;
  let seen = 0;
  for (let value = 0; value < histogram.length; value += 1) {
    seen += histogram[value] ?? 0;
    if (seen >= target) return value;
  }
  return histogram.length - 1;
}

/** Parse a CSS colour (hex or rgb()) into 0-255 RGB, falling back to canvas resolution or `fallback`. */
export function parseRgb(value: string, fallback: Rgb): Rgb {
  const trimmed = value.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (hex6) {
    const raw = hex6[1]!;
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (hex3) {
    const raw = hex3[1]!;
    return [parseInt(raw[0]! + raw[0]!, 16), parseInt(raw[1]! + raw[1]!, 16), parseInt(raw[2]! + raw[2]!, 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(trimmed);
  if (rgb) {
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[3])))),
    ];
  }
  if (trimmed !== "" && typeof document !== "undefined") {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const context = probe.getContext("2d");
    if (context) {
      context.fillStyle = trimmed;
      context.fillRect(0, 0, 1, 1);
      const pixel = context.getImageData(0, 0, 1, 1).data;
      return [pixel[0] ?? fallback[0], pixel[1] ?? fallback[1], pixel[2] ?? fallback[2]];
    }
  }
  return fallback;
}

/**
 * Blend the rendered backdrop source with the pane's solid `--background` in floating point,
 * apply the smoothstep edge fade on all four sides, and add uniform [0, 1) dithering before
 * 8-bit quantization so low-contrast dark blurs never produce visible vertical/horizontal lines.
 */
export function compositeBackdrop(
  source: BackdropSource,
  outWidth: number,
  outHeight: number,
  background: Rgb,
  strength: number,
  dim: number,
  edgeFade = EDGE_FADE,
): Uint8ClampedArray {
  const width = Math.max(1, Math.min(source.width, outWidth));
  const height = Math.max(1, Math.min(source.height, outHeight));
  const dst = new Uint8ClampedArray(width * height * 4);
  const src = source.data;
  const srcStride = source.width;
  const [bgR, bgG, bgB] = background;
  const dimScale = Math.max(0, Math.min(1, 1 - dim));
  const clampedStrength = Math.max(0, Math.min(1, strength));
  const fadeW = width * edgeFade;
  const fadeH = height * edgeFade;

  const fx = new Float32Array(width);
  for (let x = 0; x < width; x += 1) {
    const dist = x < width - 1 - x ? x : width - 1 - x;
    if (fadeW <= 0 || dist >= fadeW) {
      fx[x] = 1;
    } else {
      const t = dist / fadeW;
      fx[x] = t * t * (3 - 2 * t);
    }
  }

  for (let y = 0; y < height; y += 1) {
    const distY = y < height - 1 - y ? y : height - 1 - y;
    let fy = clampedStrength;
    if (fadeH > 0 && distY < fadeH) {
      const t = distY / fadeH;
      fy *= t * t * (3 - 2 * t);
    }
    // Per-row deterministic xorshift32 seed: avoids static flicker during slider drags or resizes.
    let seed = (Math.imul(y + 1, 0x9e3779b1) ^ 0x85ebca6b) | 0;
    if (seed === 0) seed = 0x6d2b79f5;
    let si = y * srcStride * 4;
    let di = y * width * 4;
    for (let x = 0; x < width; x += 1, si += 4, di += 4) {
      const srcAlpha = src[si + 3] ?? 0;
      const alpha = fy * (fx[x] ?? 1) * (srcAlpha * (1 / 255));
      if (alpha <= 0) {
        dst[di] = bgR;
        dst[di + 1] = bgG;
        dst[di + 2] = bgB;
        dst[di + 3] = 255;
        continue;
      }
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      // Uniform [0, 1): unbiased rounding with zero noise on exact integer values like solid edges.
      const u = (seed >>> 0) * (1 / 4294967296);
      const r = bgR + ((src[si] ?? 0) * dimScale - bgR) * alpha;
      const g = bgG + ((src[si + 1] ?? 0) * dimScale - bgG) * alpha;
      const b = bgB + ((src[si + 2] ?? 0) * dimScale - bgB) * alpha;
      dst[di] = Math.floor(r + u);
      dst[di + 1] = Math.floor(g + u);
      dst[di + 2] = Math.floor(b + u);
      dst[di + 3] = 255;
    }
  }
  return dst;
}

/** Draw the cropped wallpaper or ASCII glyphs into an offscreen source, optionally blurred. */
function renderSource(
  image: ImageBitmap,
  width: number,
  height: number,
  backdrop: BackdropSetting,
  foreground: string,
  dark: boolean,
  ratio: number,
): BackdropSource | null {
  // A closed bitmap has no pixels left; keep the last drawing instead of throwing.
  if (image.width === 0) return null;
  const pxW = Math.max(1, Math.round(width * ratio));
  const pxH = Math.max(1, Math.round(height * ratio));
  const blur = backdrop.blur === "full";
  const blurPx = BLUR_RADIUS_CSS * ratio;

  if (backdrop.rendering === "image") {
    const scale = Math.max(width / image.width, height / image.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    const sx = (image.width - sourceWidth) / 2;
    const sy = (image.height - sourceHeight) / 2;

    const target = document.createElement("canvas");
    target.width = pxW;
    target.height = pxH;
    const context = target.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingQuality = "high";

    if (blur) {
      // Pad with edge-clamped 1px strips so Gaussian blur doesn't bleed transparent black inward.
      const pad = Math.ceil(BLUR_PAD_CSS * ratio);
      const padded = document.createElement("canvas");
      padded.width = pxW + pad * 2;
      padded.height = pxH + pad * 2;
      const pctx = padded.getContext("2d");
      if (!pctx) return null;
      pctx.imageSmoothingQuality = "high";
      pctx.drawImage(image, sx, sy, sourceWidth, sourceHeight, pad, pad, pxW, pxH);
      pctx.drawImage(padded, pad, pad, 1, pxH, 0, pad, pad, pxH);
      pctx.drawImage(padded, pad + pxW - 1, pad, 1, pxH, pad + pxW, pad, pad, pxH);
      pctx.drawImage(padded, 0, pad, pxW + pad * 2, 1, 0, 0, pxW + pad * 2, pad);
      pctx.drawImage(padded, 0, pad + pxH - 1, pxW + pad * 2, 1, 0, pad + pxH, pxW + pad * 2, pad);
      context.filter = `blur(${blurPx}px)`;
      context.drawImage(padded, -pad, -pad);
      context.filter = "none";
    } else {
      context.drawImage(image, sx, sy, sourceWidth, sourceHeight, 0, 0, pxW, pxH);
    }
    return { width: pxW, height: pxH, data: context.getImageData(0, 0, pxW, pxH).data };
  }

  const raw = document.createElement("canvas");
  raw.width = pxW;
  raw.height = pxH;
  const context = raw.getContext("2d", { willReadFrequently: !blur });
  if (!context) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  const fontSize = FONT_SIZE[backdrop.density];
  const cellWidth = fontSize * 0.62;
  const cellHeight = fontSize * 1.18;
  const cols = Math.ceil(width / cellWidth);
  const rows = Math.ceil(height / cellHeight);

  // Downsample to one pixel per cell, cropped to cover the area like `background-size: cover`.
  const sample = document.createElement("canvas");
  sample.width = cols;
  sample.height = rows;
  const sampler = sample.getContext("2d", { willReadFrequently: true });
  if (!sampler) return null;
  sampler.imageSmoothingQuality = "high";
  const scale = Math.max((cols * cellWidth) / image.width, (rows * cellHeight) / image.height);
  const sourceWidth = (cols * cellWidth) / scale;
  const sourceHeight = (rows * cellHeight) / scale;
  sampler.drawImage(
    image,
    (image.width - sourceWidth) / 2,
    (image.height - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    0,
    0,
    cols,
    rows,
  );
  const { data } = sampler.getImageData(0, 0, cols, rows);

  // Stretch contrast between the 2nd and 98th percentile so dim images still read.
  const total = cols * rows;
  const luma = new Float32Array(total);
  const histogram = new Uint32Array(256);
  for (let cell = 0; cell < total; cell += 1) {
    const at = cell * 4;
    const value = 0.2126 * (data[at] ?? 0) + 0.7152 * (data[at + 1] ?? 0) + 0.0722 * (data[at + 2] ?? 0);
    luma[cell] = value;
    histogram[Math.min(255, value | 0)] = (histogram[Math.min(255, value | 0)] ?? 0) + 1;
  }
  const low = percentile(histogram, total, 0.02);
  const span = Math.max(1, percentile(histogram, total, 0.98) - low);

  context.clearRect(0, 0, width, height);
  context.font = font(backdrop.density);
  context.textBaseline = "top";
  if (backdrop.style === "mono") context.fillStyle = foreground;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const cell = row * cols + col;
      const level = Math.min(1, Math.max(0, ((luma[cell] ?? 0) - low) / span));
      // Ink follows light on a dark background and shadow on a light one.
      const ink = dark ? level : 1 - level;
      const glyph = RAMP[Math.round(ink * (RAMP.length - 1))];
      if (glyph === undefined || glyph === " ") continue;
      context.globalAlpha = 0.3 + 0.7 * ink;
      if (backdrop.style === "color") {
        const at = cell * 4;
        let red = data[at] ?? 0;
        let green = data[at + 1] ?? 0;
        let blue = data[at + 2] ?? 0;
        if (dark) {
          // Lift dark colours halfway to full brightness so hue survives the dimming.
          const peak = Math.max(red, green, blue, 1);
          const lift = 0.5 + (0.5 * 255) / peak;
          red = Math.min(255, red * lift);
          green = Math.min(255, green * lift);
          blue = Math.min(255, blue * lift);
        } else {
          red *= 0.6;
          green *= 0.6;
          blue *= 0.6;
        }
        context.fillStyle = `rgb(${red | 0} ${green | 0} ${blue | 0})`;
      }
      context.fillText(glyph, col * cellWidth, row * cellHeight);
    }
  }
  context.globalAlpha = 1;

  if (blur) {
    const blurred = document.createElement("canvas");
    blurred.width = pxW;
    blurred.height = pxH;
    const bctx = blurred.getContext("2d", { willReadFrequently: true });
    if (!bctx) return null;
    bctx.filter = `blur(${blurPx}px)`;
    bctx.drawImage(raw, 0, 0);
    bctx.filter = "none";
    return { width: pxW, height: pxH, data: bctx.getImageData(0, 0, pxW, pxH).data };
  }
  return { width: pxW, height: pxH, data: context.getImageData(0, 0, pxW, pxH).data };
}

function paintCanvas(
  canvas: HTMLCanvasElement,
  source: BackdropSource,
  visibleWidth: number,
  height: number,
  ratio: number,
  background: Rgb,
  strength: number,
  dim: number,
): void {
  const outW = Math.max(1, Math.min(source.width, Math.round(visibleWidth * ratio)));
  const outH = Math.max(1, Math.min(source.height, Math.round(height * ratio)));
  canvas.width = outW;
  canvas.height = outH;
  // Sized here rather than by CSS, so the old drawing is never stretched while a new one waits.
  canvas.style.width = `${outW / ratio}px`;
  canvas.style.height = `${outH / ratio}px`;
  const context = canvas.getContext("2d");
  if (!context) return;
  const pixels = compositeBackdrop(source, outW, outH, background, strength, dim, EDGE_FADE);
  context.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, outW, outH), 0, 0);
  canvas.dataset.drawn = "true";
  setPainted(canvas);
}

function readThemeColors(dark: boolean): { background: string; foreground: string } {
  const styles = getComputedStyle(document.documentElement);
  return {
    background: styles.getPropertyValue("--background").trim() || (dark ? "#161616" : "#ffffff"),
    foreground: styles.getPropertyValue("--foreground").trim() || (dark ? "#ececec" : "#161616"),
  };
}

function font(density: BackdropDensity): string {
  const mono = getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || "monospace";
  return `${FONT_SIZE[density]}px ${mono}`;
}

/**
 * The chosen background image, drawn normally or as ASCII to fill its positioned parent.
 * The source drawing reaches from the parent's left edge to the window's right edge, while
 * the visible canvas clips to the parent and fades cleanly into `--background`, so a side
 * panel opening covers part of the image instead of re-cropping it.
 */
export const Backdrop = memo(function Backdrop({ backdrop }: { backdrop: BackdropSetting }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [size, setSize] = useState<FrameSize>({ width: 0, visibleWidth: 0, height: 0 });
  const [source, setSource] = useState<BackdropSource | null>(null);
  const dark = useMediaQuery("(prefers-color-scheme: dark)");
  const [themeColors, setThemeColors] = useState(() => readThemeColors(dark));
  const ratio = useDevicePixelRatio();
  // The parent unmounts the entire layer when backgrounds are off.
  useEffect(() => () => {
    setPainted(undefined);
    onScreen = "";
    for (const id of decoded.keys()) close(id);
  }, []);

  // Pick up live colour-theme changes (`applyTheme` writes CSS custom properties on <html>).
  useEffect(() => {
    const sync = () => {
      const next = readThemeColors(dark);
      setThemeColors((current) =>
        current.background === next.background && current.foreground === next.foreground ? current : next,
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
    return () => observer.disconnect();
  }, [dark]);

  useEffect(() => {
    let live = true;
    const id = backdrop.image;
    void decode(id).then((bitmap) => {
      if (!live) return;
      // The old image stays up until the new one is ready, so switching never flashes.
      setImage(bitmap);
      show(bitmap === null ? "" : id);
    });
    return () => {
      live = false;
    };
  }, [backdrop.image]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let timer = 0;
    const measure = () => {
      const box = frame.getBoundingClientRect();
      const width = Math.round(window.innerWidth - box.left);
      const visibleWidth = Math.max(0, Math.min(width, Math.round(box.width)));
      const height = Math.round(box.height);
      setSize((current) =>
        current.width === width && current.visibleWidth === visibleWidth && current.height === height
          ? current
          : { width, visibleWidth, height },
      );
    };
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, SETTLE_MS);
    };
    measure();
    const observer = new ResizeObserver(settle);
    observer.observe(frame);
    window.addEventListener("resize", settle);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", settle);
      window.clearTimeout(timer);
    };
  }, []);

  // Render the cropped image or ASCII glyphs (and full blur when active). Opening a side panel
  // only changes `visibleWidth`, so it reuses this cached source without re-cropping or re-blurring.
  const asciiForeground = backdrop.rendering === "ascii" && backdrop.style === "mono" ? themeColors.foreground : "";
  useEffect(() => {
    if (!image || size.width === 0 || size.height === 0) return;
    let live = true;
    let frame = 0;
    // Only ASCII needs to wait for Outremer Mono before drawing.
    const ready = backdrop.rendering === "image" ? Promise.resolve() : document.fonts.load(font(backdrop.density));
    void ready
      .catch(() => undefined)
      .then(() => {
        if (!live) return;
        frame = requestAnimationFrame(() => {
          const rendered = renderSource(image, size.width, size.height, backdrop, themeColors.foreground, dark, ratio);
          if (live && rendered) setSource(rendered);
        });
      });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [image, size.width, size.height, backdrop.rendering, backdrop.style, backdrop.density, backdrop.blur, asciiForeground, dark, ratio]);

  // Fast dithered composite pass: reacts smoothly to strength, dim, theme and side-panel width changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source || size.visibleWidth === 0 || size.height === 0) return;
    const background = parseRgb(themeColors.background, dark ? [22, 22, 22] : [255, 255, 255]);
    const frame = requestAnimationFrame(() => {
      paintCanvas(canvas, source, size.visibleWidth, size.height, ratio, background, backdrop.strength, backdrop.dim);
    });
    return () => cancelAnimationFrame(frame);
  }, [source, size.visibleWidth, size.height, ratio, themeColors.background, dark, backdrop.strength, backdrop.dim]);

  return (
    <div aria-hidden="true" className="chat-backdrop" ref={frameRef}>
      {image && <canvas ref={canvasRef} />}
    </div>
  );
});

/** Drop a decoded image, e.g. once it is removed from the library. */
export function forgetBackdrop(id: string): void {
  if (id !== onScreen) close(id);
}

/**
 * A small JPEG of a library image, big enough to cover a 3:2 tile on a 2x
 * screen, and the image's size: for images the main process can't decode (it
 * reads only PNG and JPEG). Null when the image can't be read.
 */
export async function makeThumbnail(id: string): Promise<{ jpeg: Uint8Array; resolution: string } | null> {
  const bytes = await window.klein.readBackdrop(id);
  if (bytes === null) return null;
  const image = await createImageBitmap(new Blob([bytes as BlobPart]));
  try {
    const scale = Math.min(1, Math.max(450 / image.width, 300 / image.height));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    );
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), resolution: `${image.width}x${image.height}` };
  } finally {
    image.close();
  }
}
