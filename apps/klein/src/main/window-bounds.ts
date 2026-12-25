export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How much of the window must land on a display for the saved spot to count. */
const MIN_VISIBLE = 64;

/**
 * The size and spot to reopen the window at. The saved position is only
 * kept while enough of the window lands on a display that's still
 * connected (a monitor unplugged since would leave it off-screen), and the
 * size never exceeds the display it opens on.
 */
export function restoreBounds(
  saved: { width: number; height: number; x?: number; y?: number } | undefined,
  workAreas: readonly Rect[],
  fallback: { width: number; height: number },
): { width: number; height: number; x?: number; y?: number } {
  const width = saved?.width ?? fallback.width;
  const height = saved?.height ?? fallback.height;
  // Without a spot the window manager places it, on a display of its choosing.
  if (saved?.x === undefined || saved.y === undefined) return { width, height };
  const rect = { x: saved.x, y: saved.y, width, height };
  const area = workAreas.find((candidate) => {
    const across = Math.min(rect.x + rect.width, candidate.x + candidate.width) - Math.max(rect.x, candidate.x);
    const down = Math.min(rect.y + rect.height, candidate.y + candidate.height) - Math.max(rect.y, candidate.y);
    return across >= MIN_VISIBLE && down >= MIN_VISIBLE;
  });
  if (area === undefined) return { width, height };
  return {
    width: Math.min(width, area.width),
    height: Math.min(height, area.height),
    x: rect.x,
    y: rect.y,
  };
}
