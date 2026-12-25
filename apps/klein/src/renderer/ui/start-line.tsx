import { useEffect, useRef, useState } from "react";
import { parseRgb } from "../backdrop.js";
import { useMediaQuery } from "../hooks.js";
import { createLine, PASS_S, poseAt, REST_S, type LineLook, type Rgb } from "./start-line-draw.js";

/** As long as the line takes to fade (start.css), so it isn't cut off when a chat opens. */
const FADE_MS = 600;
/** It is all soft edges: past this many pixels, more of them can't be seen. */
const MAX_PIXELS = 2_200_000;
/**
 * 60 frames a second on 60, 120 and 240 Hz screens. Each one redraws the whole
 * window, so more are dear, and on edges this soft they can't be told apart.
 * A little under a sixtieth, so that a frame which comes early still counts.
 */
const FRAME_MS = 14;
/** What stands still where motion is off. */
const STILL_S = 5;

/** Each new chat starts on the next curve. */
let opened = 0;

function readLook(): LineLook {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string): Rgb => {
    const [r, g, b] = parseRgb(styles.getPropertyValue(name), [128, 128, 128]);
    return [r / 255, g / 255, b / 255];
  };
  const [ground, text, tint] = [read("--background"), read("--foreground"), read("--accent")];
  // Light on a dark ground; on a light one, a stroke of thin ink.
  if (ground[0] * 0.3 + ground[1] * 0.6 + ground[2] * 0.1 < 0.4) return { ink: text, tint, line: 0.9, glow: 0.2 };
  const ink = text.map((value, i) => value * 0.4 + tint[i]! * 0.6) as unknown as Rgb;
  return { ink, tint, line: 0.6, glow: 0.12 };
}

/** One long curve of light crossing the window behind a new chat, sharp where it is in focus and blurred where it is not. */
export function StartLine({ shown }: { shown: boolean }) {
  const [kept, setKept] = useState(shown);
  useEffect(() => {
    if (shown) return setKept(true);
    const timer = window.setTimeout(() => setKept(false), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return kept || shown ? <Drawing shown={shown} /> : null;
}

function Drawing({ shown }: { shown: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");

  useEffect(() => {
    const canvas = ref.current;
    const line = canvas === null ? undefined : createLine(canvas);
    if (canvas === null || line === undefined) return;
    const cycle = PASS_S + REST_S;
    let look = readLook();
    let time = still ? STILL_S : cycle * opened++;
    let last: number | undefined;
    let frame = 0;
    let nap = 0;

    const draw = () => line.draw(poseAt(time), look);
    const resize = () => {
      const width = canvas.clientWidth * devicePixelRatio, height = canvas.clientHeight * devicePixelRatio;
      const scale = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      draw();
    };
    const step = (now: number) => {
      frame = 0;
      // Asked for in the middle of a frame, a fast screen answers with that same one.
      if (last !== undefined && now - last < FRAME_MS) {
        frame = requestAnimationFrame(step);
        return;
      }
      // A gap (another workspace, a busy moment) holds the line rather than skipping it ahead.
      time += Math.min(now - (last ?? now), 50) / 1000;
      last = now;
      draw();
      const rest = cycle - (time % cycle);
      if (rest > REST_S) return sleep(FRAME_MS - (performance.now() - now));
      // The dark between two crossings needs no frames. Behind other windows it waits there.
      if (!document.hasFocus()) return stop();
      time += rest;
      last = undefined;
      sleep(rest * 1000);
    };
    const sleep = (ms: number) => {
      nap = window.setTimeout(() => {
        nap = 0;
        frame = requestAnimationFrame(step);
      }, Math.max(0, ms));
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(nap);
      frame = nap = 0;
      last = undefined;
    };
    const start = () => {
      if (!still && frame === 0 && nap === 0) frame = requestAnimationFrame(step);
    };
    const recolour = () => {
      look = readLook();
      draw();
    };

    const size = new ResizeObserver(resize);
    size.observe(canvas);
    const theme = new MutationObserver(recolour);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme-overrides"] });
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", recolour);
    window.addEventListener("focus", start);
    canvas.addEventListener("webglcontextlost", stop);
    resize();
    start();
    return () => {
      stop();
      size.disconnect();
      theme.disconnect();
      dark.removeEventListener("change", recolour);
      window.removeEventListener("focus", start);
      canvas.removeEventListener("webglcontextlost", stop);
      line.dispose();
    };
  }, [still]);

  return <canvas aria-hidden="true" className="start-line" data-shown={shown ? "true" : "false"} ref={ref} />;
}
