/**
 * The packaged renderer's vim-engine.ts (build.mjs substitutes it): CodeMirror
 * and its Vim keymap come in their own chunk, loaded the first time the
 * composer is in Vim mode, so startup doesn't parse ~400 KB nobody may use.
 */
import type { VimEngine } from "./vim-engine-impl.js";

export type { VimEngine };

let engine: VimEngine | undefined;
let loading: Promise<VimEngine> | undefined;

export function vimEngineNow(): VimEngine | undefined {
  return engine;
}

export function loadVimEngine(): Promise<VimEngine> {
  if (loading === undefined) {
    loading = import("./vim-engine-impl.js").then((module) => {
      engine = module.vimEngine;
      return engine;
    });
    loading.catch(() => {
      loading = undefined;
    });
  }
  return loading;
}
