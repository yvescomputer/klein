import { clampWidth, resizeCursor, type PaneEdge } from "./pane-widths.js";

// The pending end of the current easing, restarted by each step.
let easing: ReturnType<typeof setTimeout> | undefined;

/**
 * Marks a width that changes in one step (a key, a double click, Escape
 * giving up a drag) for the panes to ease to: the side panel then slides
 * like the sidebar, which always does. Drags and the window's own resizing
 * leave it unset, so the panel tracks them exactly. Held a little past the
 * 200ms transition, so a held arrow key keeps easing and the last step
 * finishes its slide.
 */
export function easePanes(body: { dataset: Record<string, string | undefined> } = document.body): void {
  body.dataset["easing"] = "true";
  clearTimeout(easing);
  easing = setTimeout(() => {
    easing = undefined;
    delete body.dataset["easing"];
  }, 250);
}

/** The handle being dragged: an element that can hold the pointer. */
export interface DragHandle extends EventTarget {
  setPointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
  releasePointerCapture(pointerId: number): void;
}

/**
 * One drag of a pane's edge, from pointerdown to its end; returns the
 * teardown, which the handle also calls if it unmounts mid-drag (⌘B, or the
 * panel closed from the keyboard), since its lostpointercapture then goes to
 * the document. Kept apart from the component so the drag can be driven
 * without a DOM.
 */
export function startPaneDrag({
  handle,
  pointerId,
  startX,
  edge,
  width,
  stored,
  min,
  max,
  platform,
  keys = window,
  body = document.body,
  frames = { request: (callback) => requestAnimationFrame(callback), cancel: (id) => cancelAnimationFrame(id) },
  onResize,
  onReset,
  onEnd,
}: {
  handle: DragHandle;
  pointerId: number;
  startX: number;
  edge: PaneEdge;
  /** The pane's width as laid out now: what the drag starts from. */
  width: number;
  /**
   * The saved width, undefined for the default. It can differ from the
   * laid-out width when the window is too small for it, and it's what
   * Escape puts back, so a cancelled drag doesn't save the squeezed width.
   */
  stored: number | undefined;
  min: number;
  max: number;
  platform?: string | undefined;
  /** Where Escape is caught (the window). */
  keys?: EventTarget;
  /** Carries data-resizing, which pins the cursor over everything. */
  body?: { dataset: Record<string, string | undefined> };
  frames?: { request: (callback: () => void) => number; cancel: (frame: number) => void };
  onResize: (width: number) => void;
  onReset: () => void;
  onEnd: () => void;
}): () => void {
  const sign = edge === "right" ? 1 : -1;
  handle.setPointerCapture(pointerId);
  // Pins the resize cursor over everything and holds off the panes' own
  // transitions, so the edge follows the pointer exactly.
  body.dataset["resizing"] = resizeCursor({ edge, width, min, max }, platform);
  // Pointer events can outpace frames; the width is set once a frame.
  let pending: number | undefined;
  let frame: number | undefined;
  const apply = () => {
    frame = undefined;
    if (pending === undefined) return;
    const next = pending;
    pending = undefined;
    onResize(next);
    body.dataset["resizing"] = resizeCursor({ edge, width: next, min, max }, platform);
  };
  const move = (event: Event) => {
    pending = clampWidth(width + sign * ((event as PointerEvent).clientX - startX), min, max);
    frame ??= frames.request(apply);
  };
  // Escape gives up the drag: the pane gets back the width it had saved.
  // Caught before anything else sees it, so the panel doesn't also close.
  const cancel = (event: Event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    pending = undefined;
    easePanes(body);
    if (stored === undefined) onReset();
    else onResize(stored);
    // The capture is only given up at the next pointer event, so the drag
    // ends here rather than waiting for that.
    end();
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  };
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (frame !== undefined) frames.cancel(frame);
    apply();
    delete body.dataset["resizing"];
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("lostpointercapture", end);
    keys.removeEventListener("keydown", cancel, { capture: true });
    onEnd();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("lostpointercapture", end);
  keys.addEventListener("keydown", cancel, { capture: true });
  return end;
}
