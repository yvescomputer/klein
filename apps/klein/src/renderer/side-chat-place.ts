/**
 * Where the side chat sits over its chat: its right edge's distance from the
 * pane's right edge, and its top's from the pane's top. Measured from the
 * right so it stays by the scrollbar, where it opens, as the window resizes.
 */
export interface SidePlace {
  right: number;
  top: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Room kept between the side chat and the pane's edges; on the right, past the scrollbar too. */
export const SIDE_MARGIN = 12;
const SCROLLBAR = 10;

export const DEFAULT_PLACE: SidePlace = { right: SCROLLBAR + SIDE_MARGIN, top: SIDE_MARGIN };

const KEY = "klein.side-chat.place";

/** Kept wholly inside the pane; a pane too small for it keeps its top-left corner in. */
export function clampPlace(place: SidePlace, box: Size, pane: Size): SidePlace {
  const fit = (value: number, max: number) => Math.round(Math.min(Math.max(value, SIDE_MARGIN), Math.max(SIDE_MARGIN, max)));
  return {
    right: fit(place.right, pane.width - box.width - SIDE_MARGIN),
    top: fit(place.top, pane.height - box.height - SIDE_MARGIN),
  };
}

/** Where the last side chat was left, so the next opens there; the default for anything unreadable. */
export function loadPlace(storage: Pick<Storage, "getItem"> = localStorage): SidePlace {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
    if (value !== null && typeof value === "object") {
      const { right, top } = value as Record<string, unknown>;
      if (typeof right === "number" && Number.isFinite(right) && typeof top === "number" && Number.isFinite(top)) {
        return { right, top };
      }
    }
  } catch {
    // A hand-edited or older value: the default does.
  }
  return DEFAULT_PLACE;
}

export function savePlace(place: SidePlace, storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(place));
  } catch {
    // Storage full or off: it opens in the default place next time.
  }
}
