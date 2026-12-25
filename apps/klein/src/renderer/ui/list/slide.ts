import { useLayoutEffect, useRef, type RefObject } from "react";
import { reducedMotion } from "../../sidebar-navigation.js";

const SLIDE_MS = 200;

/**
 * Rows glide to their new place when a chat's state moves it (a FLIP: measured
 * before and after, offset back, let go). Anything marked `data-slide` moves;
 * a row that was not drawn before fades in. Off while something is dragged.
 */
export function useSlide(root: RefObject<HTMLElement | null>, order: string, enabled: boolean): void {
  const drawn = useRef(order);
  const before = useRef<Map<string, number> | null>(null);
  // Only when the order changes, as a streaming answer renders this constantly.
  if (order !== drawn.current) {
    drawn.current = order;
    before.current = root.current ? places(root.current).tops : null;
  }
  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (was === null || root.current === null || !enabled || reducedMotion()) return;
    const { tops, elements } = places(root.current);
    const view = root.current.getBoundingClientRect().height;
    for (const [key, top] of tops) {
      const from = was.get(key);
      // Off screen at both ends there is nothing to see.
      if (top > view && (from === undefined || from > view)) continue;
      if (from !== undefined && Math.abs(from - top) < 1) continue;
      elements.get(key)!.animate(
        from === undefined ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: `translateY(${from - top}px)` }, { transform: "none" }],
        { duration: SLIDE_MS, easing: "cubic-bezier(0.25, 0.8, 0.3, 1)" },
      );
    }
  }, [order]);
}

function places(root: HTMLElement) {
  const tops = new Map<string, number>();
  const elements = new Map<string, HTMLElement>();
  const top = root.getBoundingClientRect().top;
  for (const element of root.querySelectorAll<HTMLElement>("[data-slide]")) {
    tops.set(element.dataset["slide"]!, element.getBoundingClientRect().top - top);
    elements.set(element.dataset["slide"]!, element);
  }
  return { tops, elements };
}
