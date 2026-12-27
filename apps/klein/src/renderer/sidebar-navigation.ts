import type { KeyboardEvent } from "react";
import type { MenuEntry } from "./menu.js";

/** Menu and palette share the same action as the list's Settle button. */
export const SETTLE_CHAT_EVENT = "klein:settle-chat";
export function settleActiveChat(): void {
  window.dispatchEvent(new Event(SETTLE_CHAT_EVENT));
}

/** Ctrl+W: settle the open chat and leave it, for a new one if nothing else is open. False when it can't be settled. */
export function putAwayActiveChat(): boolean {
  return !window.dispatchEvent(new CustomEvent(SETTLE_CHAT_EVENT, { cancelable: true, detail: "leave" }));
}

/** Bring back the chat last settled by hand. False when none was settled since `after`. */
export const REOPEN_SETTLED_EVENT = "klein:reopen-settled";
export function reopenSettled(after: number): boolean {
  return !window.dispatchEvent(new CustomEvent(REOPEN_SETTLED_EVENT, { cancelable: true, detail: after }));
}

/** On to the next chat in the list that waits for the user, or has something to read. */
export const NEXT_CHAT_EVENT = "klein:next-chat";
export function goToNextChat(): void {
  window.dispatchEvent(new Event(NEXT_CHAT_EVENT));
}

export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Every visible tablist needs an entry point, even when the current chat
 * is in another list, filtered out, or inside a collapsed family. */
export function tabStopId(rows: readonly { id: string }[], activeId: string | undefined): string | undefined {
  return rows.some((row) => row.id === activeId) ? activeId : rows[0]?.id;
}

export interface TabMenuTarget {
  tabId: string;
  /** A history row with no open tab. */
  savedChatId?: string;
  /** Settle and Snooze, or the way back from them. None for a row that can't be put away by itself. */
  shelving?: MenuEntry[];
  x: number;
  y: number;
  /** Opened from the keyboard, so the menu takes focus. */
  keyboard?: boolean;
}

function visibleRows(row: HTMLElement): HTMLElement[] {
  const list = row.closest("[data-tab-list]");
  return [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].filter(
    (entry) => entry.closest('[aria-hidden="true"]') === null,
  );
}

/** Keep keyboard focus in this list. A filed parent takes its children with it. */
export function focusAfterTriage(row: HTMLElement, wholeFamily: boolean): void {
  const rows = visibleRows(row);
  const index = rows.indexOf(row);
  if (index < 0) return;
  const next = rows.slice(index + 1).find((item) => !wholeFamily || !item.hasAttribute("data-nested"));
  const target = next ?? rows[index - 1] ?? row.closest("nav")?.querySelector<HTMLElement>(".list-nav button");
  if (!target) return;
  const focus = () => {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  focus();
  // Opening another chat can focus its composer during React's layout effects.
  queueMicrotask(() => {
    if (target.isConnected && document.activeElement?.closest(".pearl-editor")) focus();
  });
}

/** Scroll the active tab into a list's view, if it has scrolled out. */
export function revealActive(list: HTMLElement, activeTabId: string | undefined, behavior: ScrollBehavior): void {
  if (activeTabId === undefined) return;
  list
    .querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`)
    // An explicit behavior overrides the CSS reduced-motion rule, so check it here.
    ?.scrollIntoView({ behavior: behavior === "smooth" && reducedMotion() ? "auto" : behavior, block: "nearest", inline: "nearest" });
}

/**
 * Keyboard for a chat in the sidebar:
 * arrows and Home/End move focus along the list, Enter or Space opens the
 * chat, Delete puts it away, and Shift+F10 or the menu key opens its context
 * menu under the row. E settles, S snoozes and U marks unread when available.
 */
export function onTabKey(
  event: KeyboardEvent<HTMLElement>,
  id: string,
  actions: {
    onActivate: (tabId: string) => void;
    onClose: (tabId: string) => void;
    onMenu: (target: TabMenuTarget) => void;
    onSettle?: (() => void) | undefined;
    onSnooze?: (() => void) | undefined;
    onMarkUnread?: (() => void) | undefined;
  },
): void {
  if (event.target !== event.currentTarget) return;
  const row = event.currentTarget;
  if (!event.defaultPrevented && !event.nativeEvent.isComposing && !event.repeat
    && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    const key = event.key.toLowerCase();
    const act = key === "e" ? actions.onSettle : key === "s" ? actions.onSnooze : key === "u" ? actions.onMarkUnread : undefined;
    if (act) {
      event.preventDefault();
      // A snooze moves focus only when a time is chosen. Escape goes back here.
      act();
      if (key !== "s") focusAfterTriage(row, key === "e");
      return;
    }
  }
  const rows = visibleRows(row);
  const index = rows.indexOf(row);
  const focus = (target: HTMLElement | undefined) => {
    event.preventDefault();
    if (!target) return;
    // focus() would leave a half-hidden row where it is; scrolling it in
    // explicitly honours the list's scroll padding (sticky heads, fades).
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const key = event.key;
  if (key === "ArrowDown") focus(rows[index + 1]);
  else if (key === "ArrowUp") focus(rows[index - 1]);
  else if (key === "Home") focus(rows[0]);
  else if (key === "End") focus(rows[rows.length - 1]);
  else if (key === "Enter" || key === " ") {
    event.preventDefault();
    actions.onActivate(id);
  } else if (key === "Delete") {
    // Focus stays in the list rather than falling back to the page.
    focus(rows[index + 1] ?? rows[index - 1]);
    actions.onClose(id);
  } else if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
    event.preventDefault();
    const box = row.getBoundingClientRect();
    actions.onMenu({ tabId: id, x: box.left + 8, y: box.bottom, keyboard: true });
  }
}
