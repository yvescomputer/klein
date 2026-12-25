// What a row at the list's foot opens into. The row rises and its chats unfold
// under it, while the list above gives up the room and stays where it was.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { reducedMotion } from "../../sidebar-navigation.js";

/** As long as `.drawer-body` moves (css/list.css). */
const MOVE_MS = 280;

/** How tall the list's own chats are, though its box may be taller or shorter. */
function contentHeight(list: HTMLElement): number {
  const last = list.lastElementChild;
  if (last === null) return 0;
  return last.getBoundingClientRect().bottom - list.getBoundingClientRect().top + list.scrollTop + parseFloat(getComputedStyle(list).paddingBottom || "0");
}

export function DrawerBody({ open, activeId, fitKey, children }: {
  open: boolean;
  /** Brought into view as it opens, if it is in here. */
  activeId: string | undefined;
  /** Changes when the list above may have become taller or shorter. */
  fitKey: string;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // It closes with what was in it.
  const last = useRef(children);
  if (open) last.current = children;
  if (open && !mounted) setMounted(true);

  /** As tall as its rows, up to half the room, or to what the list above leaves free. */
  const fit = () => {
    const box = outer.current;
    const list = box?.closest(".list")?.querySelector<HTMLElement>(":scope > .list-scroll");
    if (!box || !inner.current || !content.current || !list) return;
    const bodies = box.parentElement!.querySelectorAll<HTMLElement>(":scope > .drawer-body");
    const room = [...bodies].reduce((sum, body) => sum + body.offsetHeight, list.offsetHeight);
    const wanted = content.current.offsetHeight + parseFloat(getComputedStyle(inner.current).paddingBottom || "0");
    const height = `${Math.floor(Math.min(wanted, Math.max(room / 2, room - contentHeight(list))))}px`;
    inner.current.style.height = height;
    box.style.height = height;
  };

  useLayoutEffect(() => {
    const box = outer.current;
    if (!mounted || !box) return undefined;
    if (!open && box.offsetHeight === 0) {
      setMounted(false);
      return undefined;
    }
    const still = reducedMotion();
    if (!still) box.dataset["moving"] = "";
    // From the height it has: none at first, or wherever a quick second click caught it.
    box.style.height = `${box.offsetHeight}px`;
    void box.offsetHeight;
    if (open) {
      fit();
      const row = activeId === undefined ? null : inner.current!.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`);
      // By hand: scrollIntoView would scroll the whole list to a drawer that is still shut.
      if (row) inner.current!.scrollTop = row.getBoundingClientRect().top - content.current!.getBoundingClientRect().top - inner.current!.offsetHeight / 2;
    } else box.style.height = "0px";
    const timer = setTimeout(() => {
      delete box.dataset["moving"];
      if (!open) setMounted(false);
    }, still ? 0 : MOVE_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  useLayoutEffect(() => {
    if (open && mounted) fit();
  }, [open, mounted, fitKey]);

  useLayoutEffect(() => {
    if (!open || !mounted || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(content.current!);
    observer.observe(outer.current!.closest(".list")!);
    return () => observer.disconnect();
  }, [open, mounted]);

  if (!mounted) return null;
  return (
    <div className="drawer-body" data-open={open} ref={outer} {...(open ? {} : { inert: "" })}>
      <div className="list-scroll" data-tab-list ref={inner}>
        <div ref={content}>{last.current}</div>
      </div>
    </div>
  );
}
