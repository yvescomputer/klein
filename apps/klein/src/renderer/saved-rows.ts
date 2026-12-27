import type { RowChange, TimelineChange } from "../shared/timeline-rows.js";
import { stepsChange } from "../shared/timeline-rows.js";
import type { TimelineItem } from "./timeline.js";

/** Where an item was loaded from: its place in the rows read with it. */
interface Place {
  rows: readonly number[];
  at: number;
  saves: number | undefined;
}

const places = new WeakMap<object, Place>();

/** A timeline was read from its rows. */
export function noteRows(items: readonly unknown[], rows: readonly number[], saves?: number): void {
  // An empty timeline can reopen with items seeded from its transcript.
  if (rows.length === 0) places.set(items, { rows, at: 0, saves });
  else if (items.length !== rows.length) return;
  items.forEach((item, at) => {
    if (item !== null && typeof item === "object") places.set(item, { rows, at, saves });
  });
}

/** `item` is what the window made of `loaded`, the same row still. */
export function keepRow(loaded: object, item: object): void {
  const place = places.get(loaded);
  if (place !== undefined) places.set(item, place);
}

/** A chat's timeline as the database has it, as far as the window knows. */
export interface KnownRows {
  saves: number | undefined;
  items: readonly TimelineItem[];
  /** The row of each item; undefined for one that isn't in a row yet. */
  rows: ReadonlyArray<number | undefined>;
  /** This many items from the start are exactly the first rows. */
  solid: number;
  /** Whether that is all the rows there are, and all the items. */
  complete: boolean;
}

/** What is known of a timeline that was loaded and not saved since. */
export function loadedRows(items: readonly TimelineItem[]): KnownRows {
  const found = items.map((item) => places.get(item));
  const loaded = found.find((place) => place !== undefined) ?? places.get(items);
  const from = loaded?.rows;
  const rows = found.map((place) => (place !== undefined && place.rows === from ? place.rows[place.at] : undefined));
  let solid = 0;
  while (solid < items.length && rows[solid] !== undefined && found[solid]!.at === solid) solid += 1;
  return { items, rows, solid, saves: loaded === undefined ? 0 : loaded.saves, complete: from !== undefined && solid === items.length && solid === from.length };
}

/** Whether `items` were loaded again since `known`: their ids are new, so nothing in it names them. */
export function loadedSince(known: KnownRows, items: readonly TimelineItem[]): boolean {
  const loaded = items.find((item) => places.has(item));
  return loaded !== undefined && !known.items.some((item) => item.id === loaded.id);
}

/** What takes the timeline from `known` to `items`, how many items stay as they are before that. */
export function rowsChange(known: KnownRows, items: readonly TimelineItem[]): { change: TimelineChange; start: number } | undefined {
  let start = 0;
  while (start < known.solid && start < items.length && known.items[start] === items[start]) start += 1;
  if (known.complete && start === items.length && start === known.items.length) return undefined;
  const at = new Map<string, number>();
  for (let i = start; i < known.items.length; i += 1) if (known.rows[i] !== undefined) at.set(known.items[i]!.id, i);
  const rows = items.slice(start).map((item): RowChange => {
    const was = at.get(item.id);
    if (was === undefined) return { item };
    // Each row once, should two items share an id.
    at.delete(item.id);
    const row = known.rows[was]!;
    const before = known.items[was]!;
    if (before === item) return row;
    const change = stepsChange(before, item);
    return change !== undefined ? { row, change } : { row, item };
  });
  const after = start > 0 ? known.rows[start - 1] : undefined;
  return { change: { ...(known.saves !== undefined ? { saves: known.saves } : {}), ...(after !== undefined ? { after } : {}), rows }, start };
}
