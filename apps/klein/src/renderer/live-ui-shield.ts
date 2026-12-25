// While Klein asks the user something in the window, custom UI stands aside
// (see app.tsx): no custom CSS, no custom surfaces. Any component asking
// (every ConfirmDialog) holds the shield for as long as it's mounted. It's
// taken in a layout effect, and App reads it with useSyncExternalStore, so
// the custom stylesheet is gone before the question first paints.
// No imports: menu.tsx uses it, and must not pull in the rest of Live UI.

import { useLayoutEffect, useSyncExternalStore } from "react";

/** The element useLiveUiStyle keeps the custom CSS in. */
export const LIVE_UI_STYLE_ID = "klein-custom-css";

let holders = 0;
const listeners = new Set<() => void>();
/** Writes the custom CSS App last computed (useLiveUiStyle registers it). */
let restyle: (() => void) | null = null;

/** Lets useLiveUiStyle put its CSS back when the last question goes, if App never rendered it away. */
export function setLiveUiRestyle(write: () => void): () => void {
  restyle = write;
  return () => {
    if (restyle === write) restyle = null;
  };
}
/**
 * Grows every time custom UI gets paused or shielded, at the moment it
 * happens rather than when React next renders: a pause and resume batched
 * into one render still moves it on. See LiveUiToken.
 */
let epoch = 0;

export function bumpLiveUiEpoch(): void {
  epoch += 1;
}

export function getLiveUiEpoch(): number {
  return epoch;
}

/** Whether a question holds the shield right now (before App has re-rendered for it). */
export function liveUiShieldHeld(): boolean {
  return holders > 0;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Holds the shield while mounted (and `active`). */
export function useLiveUiShield(active = true): void {
  useLayoutEffect(() => {
    if (!active) return undefined;
    holders += 1;
    bumpLiveUiEpoch();
    // The custom CSS goes now, in this layout pass, not at App's next render:
    // anything measured from here on (a picker placing its list) sees Klein unstyled.
    const style = document.getElementById(LIVE_UI_STYLE_ID);
    if (style instanceof HTMLStyleElement) style.textContent = "";
    notify();
    return () => {
      holders -= 1;
      // The last one gone: put back what App last computed, in case it never rendered in between.
      if (holders === 0) restyle?.();
      notify();
    };
  }, [active]);
}

/**
 * The same as an element, for a menu that is a component of its own. Effects run children first and
 * then in order, so this has to come before the menu for the CSS to be gone when it measures itself.
 */
export function LiveUiShield(): null {
  useLiveUiShield();
  return null;
}

/** How many questions hold the shield right now. */
export function useLiveUiShieldCount(): number {
  return useSyncExternalStore(subscribe, () => holders, () => 0);
}
