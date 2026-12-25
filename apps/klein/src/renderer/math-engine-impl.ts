/**
 * KaTeX, which only replies with formulas need. The packaged renderer loads
 * this on demand (see math-engine.lazy.ts and the renderer build in build.mjs).
 */
import katex from "katex";

export function renderTex(tex: string, display: boolean): string {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "html" });
}
