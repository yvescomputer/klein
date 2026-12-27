// Going through the open chats from the keyboard: Ctrl+Tab by when each was
// last on screen, Ctrl+PageDown and PageUp down and up the list.

import { useCallback, useEffect, useRef, useState } from "react";
import { loadDeferred, type DeferredChat } from "./sidebar-shelves.js";
import { replaceableDraft, type Tab } from "./state.js";

/**
 * The chat in front, then the others by when they were last on screen. One
 * settled or snoozed since then is left out, like an empty new-chat page.
 * `visits` holds when each came on screen while Klein ran; before that the
 * time saved with the tab counts.
 */
export function recentOrder(
  tabs: readonly Tab[],
  activeId: string | undefined,
  visits: ReadonlyMap<string, number>,
  away: ReadonlyMap<string, DeferredChat>,
): string[] {
  const seen = (tab: Tab) => (tab.id === activeId ? Infinity : visits.get(tab.id) ?? tab.openedAt ?? 0);
  return tabs
    .filter((tab) => tab.id === activeId
      || (!replaceableDraft(tab) && (away.get(tab.chatId ?? "")?.at ?? -1) < (visits.get(tab.id) ?? 0)))
    .sort((a, b) => seen(b) - seen(a))
    .map((tab) => tab.id);
}

type Way = "recent" | "list";

export function useChatWalk({ activeTabId, activeId, open, listed, activate }: {
  activeTabId: string | undefined;
  /** The same, already right between a press and the next render. */
  activeId: () => string | undefined;
  /** Every open chat that can be gone to. */
  open: () => readonly Tab[];
  /** The chats in the order they are shown. */
  listed: () => readonly Tab[];
  activate: (tabId: string) => void;
}) {
  // A walk keeps the order it began with, and the sidebar holds still
  // meanwhile: a chat passed on the way would otherwise jump to the top and
  // send the next step back where it came from.
  const walk = useRef<{ way: Way; order: string[]; at: string } | null>(null);
  const [walking, setWalking] = useState(false);
  const visits = useRef(new Map<string, number>());
  const ctrl = useRef(false);

  useEffect(() => {
    if (activeTabId === undefined || walk.current?.at === activeTabId) return;
    walk.current = null;
    setWalking(false);
    visits.current.set(activeTabId, Date.now());
  }, [activeTabId]);

  /** Letting go of Ctrl is what picks a chat. Those passed on the way were not opened. */
  const arrive = useCallback(() => {
    ctrl.current = false;
    if (walk.current === null) return;
    visits.current.set(walk.current.at, Date.now());
    if (walk.current.way === "list") return;
    walk.current = null;
    setWalking(false);
  }, []);

  useEffect(() => {
    const look = (event: KeyboardEvent | PointerEvent) => {
      if (event.ctrlKey) ctrl.current = true;
      // The release itself can go to another window or a page in a frame.
      else arrive();
    };
    window.addEventListener("keydown", look, true);
    window.addEventListener("keyup", look, true);
    window.addEventListener("pointerdown", look, true);
    window.addEventListener("blur", arrive);
    return () => {
      window.removeEventListener("keydown", look, true);
      window.removeEventListener("keyup", look, true);
      window.removeEventListener("pointerdown", look, true);
      window.removeEventListener("blur", arrive);
    };
  }, [arrive]);

  const step = useCallback((way: Way, direction: 1 | -1) => {
    const known = new Set([...open(), ...listed()].map((tab) => tab.id));
    const order = walk.current?.way === way
      ? walk.current.order.filter((id) => known.has(id))
      : way === "recent"
        ? recentOrder(open(), activeId(), visits.current, loadDeferred())
        : listed().map((tab) => tab.id);
    if (order.length === 0) return;
    const index = order.indexOf(activeId() ?? "");
    // A filter or folded project can hide the current chat. Start at
    // the nearest end instead of skipping the last row when going back.
    const next = index < 0
      ? order[direction === 1 ? 0 : order.length - 1]!
      : order[(index + direction + order.length) % order.length]!;
    walk.current = { way, order, at: next };
    setWalking(true);
    activate(next);
    // Picked from the menu bar: there is no key to let go of.
    if (!ctrl.current) arrive();
  }, [activate, activeId, arrive, listed, open]);

  return { walking, step };
}
