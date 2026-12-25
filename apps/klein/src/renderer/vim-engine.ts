/**
 * The composer's Vim editor engine, available at once. The packaged renderer
 * swaps this module for vim-engine.lazy.ts (build.mjs), which loads the same
 * engine on demand; both expose this interface.
 */
import { vimEngine, type VimEngine } from "./vim-engine-impl.js";

export type { VimEngine };

/** The engine when it has loaded; always, here. */
export function vimEngineNow(): VimEngine | undefined {
  return vimEngine;
}

/** Loads the engine (already loaded, here). */
export function loadVimEngine(): Promise<VimEngine> {
  return Promise.resolve(vimEngine);
}
