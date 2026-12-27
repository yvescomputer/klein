import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * A pane behind the open one stays mounted, and under content-visibility:
 * hidden Chromium keeps its whole layout too and goes through it again after
 * every layout and frame of the open chat. Twenty long chats made each token
 * cost over 20 ms. A parked pane has no layout at all (display: none); its
 * elements, state, drafts and scroll positions stay as they were.
 */

/** Without layout these would start over, stop or shrink: their pane keeps its layout while hidden. */
const NEEDS_LAYOUT = "iframe, video, audio, embed, object";

const SETTLED_TURN = '.turn-block[data-settled="true"]';

/**
 * Everything inside `root` that plays once by the clock: not spinners, nor a list's fade, which goes by its
 * scrolling. The flash that points out an agent just jumped to is let play.
 */
function finishEntrances(root: Element): void {
  for (const animation of root.getAnimations({ subtree: true })) {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect) || effect.target === root || animation.timeline !== document.timeline) continue;
    if ((animation as CSSAnimation).animationName === "agent-flash") continue;
    if (effect.getComputedTiming().endTime !== Infinity) animation.finish();
  }
}

/** Parks the pane in `ref` while it isn't `active`, and brings it back as it was left. */
export function useParkedPane(ref: RefObject<HTMLElement>, active: boolean): void {
  const seen = useRef(false);
  const wasParked = useRef(false);

  useLayoutEffect(() => {
    const pane = ref.current;
    if (active || pane === null) return undefined;
    const park = () => {
      const parked = pane.querySelector(NEEDS_LAYOUT) === null;
      pane.toggleAttribute("data-parked", parked);
      // One never looked at yet still has its entrances to play.
      wasParked.current ||= parked && seen.current;
    };
    park();
    // A frame can still arrive: a turn that ends in there draws one, and so does custom UI.
    const observer = new MutationObserver(park);
    observer.observe(pane, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [active, ref]);

  // Laid out afresh, everything in the pane would play its entrance again: only the pane's own should show.
  useLayoutEffect(() => {
    const pane = ref.current;
    if (!active || pane === null) return undefined;
    seen.current = true;
    pane.removeAttribute("data-parked");
    if (!wasParked.current) return undefined;
    wasParked.current = false;
    // What eases open would push the thread about and lose the scroll of boxes inside it, so it doesn't
    // begin to (styles.css). Settled turns off screen are only drawn once they are scrolled near.
    pane.setAttribute("data-back", "");
    for (const turn of pane.querySelectorAll(SETTLED_TURN)) turn.setAttribute("data-back", "");
    const drawn = new Set<Element>();
    let frame = 0;
    const settle = () => {
      frame = 0;
      pane.removeAttribute("data-back");
      for (const turn of drawn) turn.removeAttribute("data-back");
      drawn.clear();
    };
    const onDrawn = (event: Event) => {
      const turn = event.target;
      if ((event as ContentVisibilityAutoStateChangeEvent).skipped) return;
      // One that settles from here on folds its work as it always did.
      if (!(turn instanceof Element) || turn === pane || !turn.hasAttribute("data-back")) return;
      finishEntrances(turn);
      drawn.add(turn);
      if (frame === 0) frame = requestAnimationFrame(settle);
    };
    pane.addEventListener("contentvisibilityautostatechange", onDrawn);
    // The rest has begun once the frame is laid out, and an observer is told before it is painted.
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      finishEntrances(pane);
      if (frame === 0) frame = requestAnimationFrame(settle);
    });
    observer.observe(pane);
    return () => {
      pane.removeEventListener("contentvisibilityautostatechange", onDrawn);
      observer.disconnect();
      cancelAnimationFrame(frame);
      settle();
    };
  }, [active, ref]);
}

/** For whoever measures inside a pane: a parked one says 0 to everything, and has nothing new to say. */
export function inHiddenPane(element: Element): boolean {
  return element.closest(".chat, .start")?.getAttribute("data-active") === "false";
}
