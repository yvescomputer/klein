import { useEffect, useRef } from "react";
import { onBackdropPainted, paintedBackdrop } from "../../backdrop.js";

/** The band's blur, as `.thread-scrim::before` has it. */
const BLUR_CSS = 4;
/** Quiet time before the band is drawn: a resize, a slider or the picture's fade-in ends first. */
const SETTLE_MS = 300;

/** Draw the wallpaper behind `band`, blurred, into `canvas`. False when there is nothing to draw. */
function draw(picture: HTMLCanvasElement, band: HTMLElement, canvas: HTMLCanvasElement): boolean {
  const from = picture.getBoundingClientRect();
  const to = band.getBoundingClientRect();
  if (from.width === 0 || to.width === 0 || to.height === 0) return false;
  const ratio = picture.width / from.width;
  canvas.width = Math.round(to.width * ratio);
  canvas.height = Math.round(to.height * ratio);
  const context = canvas.getContext("2d");
  if (context === null) return false;
  const x = (from.left - to.left) * ratio;
  const y = (from.top - to.top) * ratio;
  // Sharp first: at the window's edge the blur fades out, and this is what it fades to.
  context.drawImage(picture, x, y);
  context.filter = `blur(${BLUR_CSS * ratio}px)`;
  context.drawImage(picture, x, y);
  return true;
}

/**
 * The soft band of wallpaper a conversation stands on.
 *
 * A live `backdrop-filter` blurs its whole area again for every frame drawn over it, and an agent's
 * spinner draws 30 a second. The picture behind it stands still, so once things settle the band is
 * drawn blurred a single time; until then, and whenever it moves, the live blur shows the same.
 */
export function ThreadScrim({ active }: { active: boolean }) {
  const bandRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const band = bandRef.current;
    const canvas = canvasRef.current;
    if (!active || band === null || canvas === null) return;
    let timer = 0;
    const live = () => {
      delete band.dataset.still;
      // A chat kept behind the open one holds no picture.
      canvas.width = canvas.height = 0;
    };
    const settle = () => {
      if (band.dataset.still !== undefined) live();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const picture = paintedBackdrop();
        if (picture === undefined) return;
        // Still fading in, and nothing tells when that ends: look again.
        if (getComputedStyle(picture).opacity !== "1") settle();
        else if (draw(picture, band, canvas)) band.dataset.still = "";
      }, SETTLE_MS);
    };
    const observer = new ResizeObserver(settle);
    observer.observe(band);
    // The band has a widest size: past it, only the chat's own width tells that it moved.
    if (band.parentElement !== null) observer.observe(band.parentElement);
    const stop = onBackdropPainted(settle);
    window.addEventListener("resize", settle);
    settle();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      stop();
      window.removeEventListener("resize", settle);
      live();
    };
  }, [active]);

  return (
    <div aria-hidden="true" className="thread-scrim" ref={bandRef}>
      <canvas height={0} ref={canvasRef} width={0} />
    </div>
  );
}
