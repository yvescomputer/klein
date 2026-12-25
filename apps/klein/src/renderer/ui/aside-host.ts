// The chat's context: a card at the window's right edge. It stays away until the
// pointer goes to that edge or to its button, unless it is pinned: then it is part
// of the margin beside the column, and the column makes room for it.

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

/** The margin right of the column only holds the chat's context from this width. */
export const ASIDE_FROM = 1360;
const PINNED_KEY = "klein:context-pinned";
/** This close to the window's edge, for this long, brings it out. */
const EDGE = 12;
const DWELL = 90;
/** Time to get from the edge or the button to the card. */
const LINGER = 320;

export interface ContextCard {
  /** Where the context draws itself, seen or not; null without a chat. */
  host: HTMLElement | null;
  /** In the margin to stay, rather than over the thread for now. */
  docked: boolean;
  shown: boolean;
  /** Whether pinning would put it in the margin. */
  canDock: boolean;
  /** The button: pins or unpins it; without room in the margin it only stays until dismissed. */
  press: (byKeyboard: boolean) => void;
  /** Something in it was used: it goes away, unless it is docked. */
  done: () => void;
}

export const AsideHost = createContext<ContextCard>({ host: null, docked: false, shown: false, canDock: false, press: () => undefined, done: () => undefined });

/**
 * The margin for one pane: null in every pane but the one with the keyboard, so
 * chats kept alive behind it never write there, and while the card isn't docked.
 * A part that lives over the composer draws into it when it is set, and keeps its
 * state either way.
 */
export const PaneAside = createContext<HTMLElement | null>(null);

const savedPin = () => {
  try { return localStorage.getItem(PINNED_KEY) === "1"; } catch { return false; }
};
const inCard = (target: EventTarget | null) => target instanceof Element && target.closest(".aside") !== null;
const onButton = (target: EventTarget | null) => target instanceof Element && target.closest(".context-pin") !== null;

/** `tabId` is the chat in front, if any; `fromEdge` whether the window's right edge is the thread's. */
export function useContextCard(host: HTMLElement | null, tabId: string | undefined, canDock: boolean, fromEdge: boolean): ContextCard {
  const [pinned, setPinned] = useState(savedPin);
  const [held, setHeld] = useState(false);
  const [near, setNear] = useState(false);
  const want = useRef(false);
  const docked = pinned && canDock;
  const shown = docked || held || near;

  useEffect(() => setHeld(false), [tabId, docked]);

  useEffect(() => {
    if (docked || tabId === undefined) {
      want.current = false;
      setNear(false);
      return undefined;
    }
    let timer: number | undefined;
    const go = (next: boolean) => {
      if (next === want.current) return;
      want.current = next;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setNear(next), next ? DWELL : LINGER);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const { target } = event;
      const atEdge = fromEdge && event.buttons === 0 && event.clientX >= window.innerWidth - EDGE
        && target instanceof Element && target.closest(".panes") !== null;
      go(atEdge || inCard(target) || onButton(target));
    };
    const onLeave = () => go(false);
    // Tabbing on out of it ends it too; a click inside is not a reason to stay.
    const onFocus = (event: FocusEvent) => {
      if (inCard(event.target) && (event.target as Element).matches(":focus-visible")) go(true);
      else if (inCard(event.relatedTarget) && !inCard(event.target)) go(false);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", onLeave);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("blur", onLeave);
      document.removeEventListener("focusin", onFocus);
    };
  }, [docked, tabId, fromEdge]);

  const done = useCallback(() => {
    setHeld(false);
    setNear(false);
  }, []);

  // Held open, it goes like a menu does.
  useEffect(() => {
    if (docked || !shown) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const inside = inCard(document.activeElement);
      if (!held && !inside) return;
      event.preventDefault();
      done();
      if (inside) document.querySelector<HTMLElement>(".context-pin")?.focus();
    };
    const onDown = (event: PointerEvent) => {
      if (!inCard(event.target) && !onButton(event.target)) setHeld(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [docked, shown, held, done]);

  const press = useCallback((byKeyboard: boolean) => {
    if (!canDock) {
      setHeld(!held);
      if (held) setNear(false);
      else if (byKeyboard) requestAnimationFrame(() => host?.querySelector("button")?.focus());
      return;
    }
    setPinned(!pinned);
    try { localStorage.setItem(PINNED_KEY, pinned ? "0" : "1"); } catch { /* This session only. */ }
    // Unpinned under the pointer, it stays until the pointer goes.
    if (pinned && !byKeyboard) {
      requestAnimationFrame(() => {
        want.current = true;
        setNear(true);
      });
    }
  }, [canDock, held, pinned, host]);

  return useMemo(
    () => ({ host: tabId === undefined ? null : host, docked, shown, canDock, press, done }),
    [host, tabId, docked, shown, canDock, press, done],
  );
}
