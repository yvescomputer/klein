import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Close an open popover on Escape, on any pointer press outside `wrapRef`, or
 * when the window loses focus, as context menus and selects do. An Escape that
 * something inside already handled (a search field stepping back) is left
 * alone. `close` hears which, since only a key leaves focus with nowhere to go.
 */
export function useDismiss(
  open: boolean,
  wrapRef: React.RefObject<HTMLElement | null>,
  close: (how: "key" | "pointer") => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      close("key");
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) close("pointer");
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    // Focus went to another window: nothing to hand it back to here.
    const onBlur = () => close("pointer");
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, wrapRef, close]);
}

/** What arrow keys step through in a popover: its enabled items, in order. */
const MENU_ITEMS = [
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  "[data-menu-item]",
  // A radio group is one stop, at its checked radio.
  '[role="radio"][aria-checked="true"]',
].map((selector) => `${selector}:not(:disabled)`).join(", ");

function menuItems(list: HTMLElement | null): HTMLElement[] {
  return list === null ? [] : Array.from(list.querySelectorAll<HTMLElement>(MENU_ITEMS));
}

/**
 * Keyboard for a popover list, as Select has: focus lands on the chosen item
 * (else the first) while `active`, arrows wrap through the items, Home and
 * End jump, and Tab closes it. When it closes with focus inside, focus goes
 * back to `returnFocus` instead of being dropped on the page. `open` stays
 * true while the popover only swaps views. `focusItem: false` leaves focus
 * where the view puts it (a search field). Returns the list's onKeyDown.
 */
export function useMenuKeys(
  listRef: React.RefObject<HTMLElement | null>,
  active: boolean,
  { returnFocus, onClose, open = active, focusItem = true }: {
    returnFocus: React.RefObject<HTMLElement | null>;
    onClose: () => void;
    open?: boolean;
    focusItem?: boolean;
  },
): (event: React.KeyboardEvent) => void {
  const openRef = useRef(open);
  openRef.current = open;
  const gone = useRef(false);
  // Declared first so its cleanup runs first on unmount.
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!active) return;
    const list = listRef.current;
    const items = focusItem ? menuItems(list) : [];
    // A chosen option or menu radio, not the effort group's radio: that's a control, not a choice of item.
    const chosen = items.find((item) => item.matches('[aria-selected="true"], [role="menuitemradio"][aria-checked="true"]'));
    (chosen ?? items[0])?.focus();
    return () => {
      if (openRef.current && !gone.current) return;
      // A removed element takes focus with it, to the page.
      const focused = document.activeElement;
      if (focused === null || focused === document.body || list?.contains(focused)) returnFocus.current?.focus();
    };
  }, [active]);
  return useCallback(
    (event: React.KeyboardEvent) => {
      const items = menuItems(listRef.current);
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const last = items.length - 1;
      const moves: Record<string, number> = {
        ArrowDown: at < 0 || at === last ? 0 : at + 1,
        ArrowUp: at <= 0 ? last : at - 1,
        Home: 0,
        End: last,
      };
      const next = moves[event.key];
      if (next !== undefined) {
        event.preventDefault();
        items[next]?.focus();
      } else if (event.key === "Tab") {
        onClose();
      }
    },
    [listRef, onClose],
  );
}

/** Whether a media query matches, kept live as the window changes. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Open modal dialogs, innermost last: only that one answers Escape and keeps Tab. */
const modals: HTMLElement[] = [];

/** Whether a modal dialog is open, so app shortcuts don't act on what's behind it. */
export function modalOpen(): boolean {
  return modals.length > 0;
}

// A frame (a Live UI dialog's HTML) is a stop too: Tab moves between it and the dialog's own controls.
const TABBABLE = 'button, input, textarea, select, a[href], [tabindex], iframe, [contenteditable="true"], summary';

function tabStops(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) =>
    (element.tabIndex >= 0 || (element.isContentEditable && !element.hasAttribute("tabindex"))) &&
    !element.matches(":disabled") &&
    !element.closest('[inert], [aria-hidden="true"]') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible"
  );
}

/** Put focus in the front chat's composer, when there is one to type into. */
export function focusComposer(): void {
  document
    .querySelector<HTMLElement>(
      '.panes :is(.chat, .start)[data-active="true"] .pearl-editor :is(textarea:not(:disabled), .cm-content[aria-disabled="false"])',
    )
    ?.focus();
}

/**
 * What every modal dialog does: Escape closes it, focus moves in when it
 * opens (to whatever took autoFocus, or else the dialog itself, which needs
 * tabIndex -1), Tab stays inside, and on closing focus goes back to where it
 * was — or to the composer, when that's gone. Returns the dialog's ref.
 */
export function useModal(close: () => void): React.RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  // Read while rendering, before autoFocus moves focus into the dialog. The
  // body isn't an opener: closing from there falls through to the composer.
  const [previous] = useState(() => (document.activeElement === document.body ? null : document.activeElement));

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    modals.push(dialog);
    if (!dialog.contains(document.activeElement)) dialog.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      // A popover inside (a Select's list) takes its Escape first.
      if (modals[modals.length - 1] !== dialog || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === "Tab") {
        const stops = tabStops(dialog);
        const first = stops[0];
        const last = stops[stops.length - 1];
        const at = document.activeElement;
        if (first === undefined || last === undefined) {
          event.preventDefault();
          dialog.focus();
        } else if (!dialog.contains(at) || at === dialog) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey ? at === first : at === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      modals.splice(modals.indexOf(dialog), 1);
      // A frame later, so whatever the dialog did on its way out (opening a
      // chat, prefilling the composer) can place focus first.
      requestAnimationFrame(() => {
        if (document.activeElement !== null && document.activeElement !== document.body) return;
        if (previous instanceof HTMLElement && previous.isConnected && previous.getClientRects().length > 0) {
          previous.focus();
          if (document.activeElement === previous) return;
        }
        // The opener went with what the dialog did (a removed server's row):
        // focus stays in the dialog still open under it, if there is one.
        const under = modals[modals.length - 1];
        if (under !== undefined) under.focus();
        else focusComposer();
      });
    };
  }, [previous]);

  return ref;
}

/** The device pixel ratio, kept live as the window moves between screens or the scale changes. */
export function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    // A query for the current ratio stops matching when it changes; the new ratio re-arms it.
    const list = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const update = () => setRatio(window.devicePixelRatio || 1);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [ratio]);
  return ratio;
}

/** Re-renders once a minute so relative times don't go stale on an idle window. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** The window's inner width, kept live as it resizes. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}
