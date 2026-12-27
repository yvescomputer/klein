import { useEffect, useMemo, useRef, useState } from "react";
import { cutIds, whole, wholeDeep, type Body } from "../shared/timeline-rows.js";
import type { TimelineItem } from "./timeline.js";

/** Bodies read lately are kept for a row that is closed and opened again. */
const MAX_KEPT = 100;
const kept = new Map<number, Body>();
let waiting: { ids: Set<number>; bodies: Promise<Map<number, Body>> } | undefined;

/** Read long texts cut from saved rows; everything asked for at once goes in one request. */
export function readBodies(ids: readonly number[]): Promise<ReadonlyMap<number, Body>> {
  if (waiting === undefined) {
    const asked = new Set<number>();
    waiting = {
      ids: asked,
      bodies: Promise.resolve().then(() => {
        waiting = undefined;
        return window.klein.timelineBodies([...asked]);
      }),
    };
  }
  for (const id of ids) waiting.ids.add(id);
  return waiting.bodies;
}

function keep(id: number, body: Body): void {
  kept.delete(id);
  kept.set(id, body);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
}

type Cuttable = Extract<TimelineItem, { kind: "tool" | "changes" }>;

/**
 * An item with its long texts, read once `wanted`. Until `ready` it is the
 * item as its folded row shows it.
 */
export function useWhole<T extends Cuttable>(item: T, wanted: boolean): { item: T; ready: boolean } {
  const id = item.cut?.id;
  const [read, setRead] = useState<{ id: number; body: Body | undefined }>();
  const body = id === undefined ? undefined : read?.id === id ? read.body : kept.get(id);
  const missing = id !== undefined && body === undefined && read?.id !== id;
  useEffect(() => {
    if (!wanted || !missing) return;
    let dropped = false;
    const done = (found: Body | undefined) => {
      if (found !== undefined) keep(id!, found);
      if (!dropped) setRead({ id: id!, body: found });
    };
    // One that can't be read shows what the row still has.
    readBodies([id!]).then((bodies) => done(bodies.get(id!)), () => done(undefined));
    return () => {
      dropped = true;
    };
  }, [id, missing, wanted]);
  // Closing find hands back the cut item of a row that was whole meanwhile.
  const seen = useRef<T | undefined>(undefined);
  const full = useMemo(
    () => (body !== undefined ? whole(item, body) : id !== undefined && seen.current?.id === item.id ? seen.current : item),
    [body, id, item],
  );
  if (full.cut === undefined) seen.current = full;
  return { item: full, ready: !missing || full.cut === undefined };
}

/** A chat's items with every long text in them, once `wanted` and `ready`. */
export function useWholeItems(items: TimelineItem[], wanted: boolean): { items: TimelineItem[]; ready: boolean } {
  const [bodies, setBodies] = useState<ReadonlyMap<number, Body>>(NONE);
  const missing = useMemo(
    () => (wanted ? items.flatMap((item) => cutIds(item)).filter((id) => !bodies.has(id)) : []),
    [bodies, items, wanted],
  );
  useEffect(() => {
    if (!wanted) return setBodies(NONE);
    if (missing.length === 0) return;
    let dropped = false;
    void readBodies(missing).then((found) => {
      if (dropped) return;
      // One that is gone is noted too, or it would be asked for again.
      setBodies((now) => new Map([...now, ...missing.map((id): [number, Body] => [id, found.get(id) ?? {}])]));
    }, () => {
      if (!dropped) setBodies((now) => new Map([...now, ...missing.map((id): [number, Body] => [id, {}])]));
    });
    return () => {
      dropped = true;
    };
  }, [missing, wanted]);
  const made = useMemo(() => new WeakMap<TimelineItem, TimelineItem>(), [bodies]);
  const full = useMemo(() => {
    if (!wanted || bodies.size === 0) return items;
    return items.map((item) => {
      let full = made.get(item);
      if (full === undefined) made.set(item, (full = wholeDeep(item, bodies)));
      return full;
    });
  }, [bodies, items, made, wanted]);
  return { items: full, ready: missing.length === 0 };
}

const NONE: ReadonlyMap<number, Body> = new Map();
