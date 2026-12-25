import { createContext, memo, useContext, useEffect, useRef } from "react";
import { MODE_DRAWS, resolvePreset, type OrbState } from "thinking-orbs";
import type { ToolKind } from "@klein-kit/core";
import { onAmbientTick } from "./ambient.js";
import { useDevicePixelRatio } from "./hooks.js";

export const TOOL_ORB_STATE: Record<ToolKind, OrbState> = {
  shell: "working",
  file_read: "working",
  file_edit: "shaping",
  search: "searching",
  web: "searching",
  mcp: "connecting",
  task: "weaving",
  other: "working",
};

export const REASONING_ORB_STATE: OrbState = "solving";

/**
 * Whether the pane around an orb is the one on screen. Background panes stay
 * mounted but hidden, and an orb's own visibility check can't see that.
 */
export const PaneActiveContext = createContext(true);

/** The library's drawing size nearest ours, scaled down to SHOWN. */
const DRAWN = 20;
const SHOWN = 14;

/**
 * Decorative orb placed beside a visible activity label that carries the accessible name.
 * The library's own component redraws on every frame of the screen and watches the whole
 * page for theme changes, once per orb; this draws the same picture on the shared clock.
 */
export const OrbIcon = memo(function OrbIcon({ state, paused = false }: { state: OrbState; paused?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = !useContext(PaneActiveContext) || paused;
  const ratio = useDevicePixelRatio();
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return undefined;
    const scale = Math.min(2, ratio);
    element.width = element.height = Math.round(DRAWN * scale);
    const { mode, speed, opts } = resolvePreset(state, DRAWN);
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const draw = (now: number) => {
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, DRAWN, DRAWN);
      MODE_DRAWS[mode](context, DRAWN, reduced.matches ? 0.6 : (now / 1000) * speed, dark.matches, opts);
    };
    let visible = true;
    let stop: (() => void) | undefined;
    const update = () => {
      draw(performance.now());
      const moves = visible && !still && !reduced.matches;
      if (moves) stop ??= onAmbientTick(draw);
      else {
        stop?.();
        stop = undefined;
      }
    };
    const seen = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? true;
      update();
    });
    seen.observe(element);
    dark.addEventListener("change", update);
    reduced.addEventListener("change", update);
    update();
    return () => {
      stop?.();
      seen.disconnect();
      dark.removeEventListener("change", update);
      reduced.removeEventListener("change", update);
    };
  }, [ratio, state, still]);
  return <canvas aria-hidden="true" className="orb" ref={canvas} role="presentation" style={{ display: "block", height: SHOWN, width: SHOWN }} />;
});
