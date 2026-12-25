/**
 * Formula typesetting, available at once. The packaged renderer swaps this
 * module for math-engine.lazy.ts (build.mjs), which loads KaTeX on demand;
 * both expose this interface.
 */
import { renderTex } from "./math-engine-impl.js";

/** A formula as HTML, or undefined while KaTeX is still loading (never, here). */
export function renderTexNow(tex: string, display: boolean): string | undefined {
  return renderTex(tex, display);
}

/** Loads KaTeX (already loaded, here). */
export function loadMath(): Promise<void> {
  return Promise.resolve();
}

/** Whether KaTeX is already loaded and ready to render synchronously. */
export function isMathReady(): boolean {
  return true;
}

/** Calls `listener` once KaTeX has loaded; returns an unsubscribe. Nothing waits, here. */
export function onMathReady(_listener: () => void): () => void {
  return () => undefined;
}
