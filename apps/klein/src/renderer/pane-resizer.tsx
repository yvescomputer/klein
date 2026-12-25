import { useEffect, useRef, useState } from "react";
import { easePanes, startPaneDrag } from "./pane-drag.js";
import { keyedWidth, resizeCursor, type PaneEdge } from "./pane-widths.js";

/**
 * A drag handle on a pane's inner edge. Dragging it, or the arrow keys once
 * it has focus (Shift for bigger steps, Home and End for the limits), sets
 * the pane's width within [min, max]; Escape mid-drag puts back the width
 * that was saved before it, and a double click puts the default back.
 */
export function PaneResizer({
  label,
  edge,
  width,
  min,
  max,
  controls,
  stored,
  className,
  onResize,
  onReset,
}: {
  label: string;
  /** Which side of its pane the handle sits on: dragging away from the pane widens it. */
  edge: PaneEdge;
  /** The pane's width as laid out now, default or dragged. */
  width: number;
  min: number;
  max: number;
  /** The id of the pane it sizes. */
  controls?: string;
  /** The saved width, undefined for the default; the window can squeeze the laid-out one below it. */
  stored: number | undefined;
  className?: string;
  onResize: (width: number) => void;
  onReset: () => void;
}) {
  const bounds = { edge, width, min, max };
  const platform = document.body.dataset["platform"];
  const [dragging, setDragging] = useState(false);
  // The running drag's teardown, so an unmount mid-drag ends it.
  const endRef = useRef<(() => void) | null>(null);
  useEffect(() => () => endRef.current?.(), []);

  return (
    <div
      aria-controls={controls}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={Math.max(min, Math.round(max))}
      aria-valuemin={min}
      aria-valuenow={Math.round(width)}
      className={className === undefined ? "pane-resizer" : `pane-resizer ${className}`}
      data-active={dragging ? "true" : undefined}
      data-edge={edge}
      role="separator"
      style={{ cursor: resizeCursor(bounds, platform) }}
      tabIndex={0}
      onDoubleClick={() => {
        easePanes();
        onReset();
      }}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const next = keyedWidth(event.key, event.shiftKey, bounds);
        if (next === undefined) return;
        event.preventDefault();
        if (next === Math.round(width)) return;
        easePanes();
        onResize(next);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        setDragging(true);
        endRef.current = startPaneDrag({
          handle: event.currentTarget,
          pointerId: event.pointerId,
          startX: event.clientX,
          ...bounds,
          stored,
          platform,
          onResize,
          onReset,
          onEnd: () => {
            endRef.current = null;
            setDragging(false);
          },
        });
      }}
    />
  );
}
