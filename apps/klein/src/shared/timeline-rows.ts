/**
 * A chat's timeline as it is stored and sent: one row per item. What a folded
 * row doesn't show (long tool output and input, diffs) is cut from the row and
 * kept beside it, to be read when the row opens. Cut or not, an item keeps its
 * shape, so everything that draws or counts rows works on either.
 */
import { testOutcome } from "./checks.js";

/** On an item whose long text was cut: which stored body has the rest. */
export interface Cut {
  id: number;
  /**
   * The body the row had before the item grew. A window still showing the
   * item as it loaded it goes on from there, so it stays as long as the row.
   */
  was?: number;
  /** What a cut command's test run came to: only the whole command tells. */
  tests?: "passed" | "failed" | "run";
}

/** The fields a cut item was cut in, whole. */
export type Body = Record<string, unknown>;

type Item = Record<string, unknown> & { kind?: unknown; id?: unknown; cut?: Cut; items?: unknown };

/** A cut text keeps this much of its start. */
export const CUT_LENGTH = 200;
/** Cutting an item has to save at least this many characters. */
const MIN_CUT = 400;
/** A row uses these whole: to name files, open them and load their images. */
const WHOLE_KEYS = new Set(["path", "file_path", "filePath", "notebook_path", "oldPath", "cwd", "url"]);
const MAX_PATH = 4_096;
/** Drawn from their input and output without being opened: Klein's visualizations, media and sites. */
const DRAWN = /show_visualization|show_media|publish_site/;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

export function clipText(text: string): string {
  if (text.length <= CUT_LENGTH) return text;
  // Not between the halves of an emoji.
  const last = text.charCodeAt(CUT_LENGTH - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? CUT_LENGTH - 1 : CUT_LENGTH);
}

/** `value` with every long text in it clipped; the same value when there is none. */
function clip(value: unknown, saved: { chars: number }): unknown {
  if (typeof value === "string") {
    const text = clipText(value);
    saved.chars += value.length - text.length;
    return text;
  }
  if (!isObject(value)) return value;
  let out: Record<string, unknown> | undefined;
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (typeof entry === "string" && entry.length < MAX_PATH && WHOLE_KEYS.has(key)) continue;
    const next = clip(entry, saved);
    if (next !== entry) (out ??= (Array.isArray(value) ? value.slice() : { ...value }) as Record<string, unknown>)[key] = next;
  }
  return out ?? value;
}

const CUT_FIELDS: Record<string, readonly string[]> = { tool: ["title", "input", "output"], changes: ["files"] };

function commandOf(input: unknown): string | undefined {
  const command = isObject(input) ? input["command"] : undefined;
  if (typeof command === "string") return command;
  return Array.isArray(command) && command.every((part) => typeof part === "string") ? command.join(" ") : undefined;
}

/**
 * An item without its long texts. `store` keeps what was taken out and returns
 * its id; `load` gives back an earlier body, for a cut item that has grown
 * since. A subagent's steps are cut one by one.
 */
export function lighten(value: unknown, store: (body: Body) => number, load: (id: number) => Body | undefined, trim?: (item: unknown) => unknown, was?: number): unknown {
  if (!isObject(value)) return value;
  const item = value as Item;
  if (item.kind === "subagent" && Array.isArray(item.items)) {
    const items = item.items;
    let next: unknown[] | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const light = lighten(items[i], store, load, trim);
      if (light !== items[i]) (next ??= items.slice())[i] = light;
    }
    return next === undefined ? item : { ...item, items: next };
  }
  const fields = CUT_FIELDS[String(item.kind)];
  if (fields === undefined) return item;
  if (item.cut !== undefined) {
    const grown = { chars: 0 };
    for (const field of fields) clip(item[field], grown);
    if (grown.chars === 0) return item;
    const body = load(item.cut.id);
    if (body !== undefined) {
      const full = whole(item, body);
      return lighten(trim ? trim(full) : full, store, load, trim, item.cut.id);
    }
    const { cut: _gone, ...rest } = item;
    return lighten(rest, store, load);
  }
  if (typeof item["name"] === "string" && DRAWN.test(item["name"])) return item;
  const saved = { chars: 0 };
  let light: Item | undefined;
  let body: Body | undefined;
  for (const field of fields) {
    const next = clip(item[field], saved);
    if (next === item[field]) continue;
    (light ??= { ...item })[field] = next;
    (body ??= {})[field] = item[field];
  }
  if (light === undefined || body === undefined || (saved.chars < MIN_CUT && was === undefined)) return item;
  const cut: Cut = { id: store(body), ...(was !== undefined ? { was } : {}) };
  if (item["toolKind"] === "shell" && (item["status"] === "success" || item["status"] === "error")) {
    const command = commandOf(item["input"]);
    const tests = command !== undefined ? testOutcome(command, item["status"] === "success") : undefined;
    if (tests !== undefined) cut.tests = tests;
  }
  light.cut = cut;
  return light;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/**
 * A cut item with its body back in place. A field that changed after it was
 * cut wins over the body's, and text added to the end of one follows it.
 */
export function whole<T>(light: T, body: Body): T {
  const { cut: _cut, ...item } = light as Item;
  for (const [field, full] of Object.entries(body)) {
    const now = item[field];
    const clipped = clip(full, { chars: 0 });
    if (same(now, clipped)) item[field] = full;
    else if (field === "input" && isObject(now) && !Array.isArray(now) && isObject(full) && isObject(clipped)) {
      // A completed edit adds changes to the input it started with.
      const input = { ...now };
      for (const key of Object.keys(now)) {
        if (Object.hasOwn(full, key) && same(now[key], clipped[key])) input[key] = full[key];
      }
      item[field] = input;
    } else if (typeof now === "string" && typeof clipped === "string" && now.startsWith(clipped)) {
      item[field] = (full as string) + now.slice(clipped.length);
    }
  }
  return item as T;
}

/** The bodies an item was cut to, its steps' included; with `earlier`, the ones kept from before they grew too. */
export function cutIds(value: unknown, earlier = false, out: number[] = []): number[] {
  if (!isObject(value)) return out;
  const item = value as Item;
  if (item.cut !== undefined) out.push(item.cut.id);
  if (earlier && item.cut?.was !== undefined) out.push(item.cut.was);
  if (item.kind === "subagent" && Array.isArray(item.items)) for (const step of item.items) cutIds(step, earlier, out);
  return out;
}

/** Every cut item in `value` made whole again; a body that is gone leaves its item as it is. */
export function wholeDeep<T>(value: T, bodies: ReadonlyMap<number, Body>): T {
  if (!isObject(value)) return value;
  const item = value as Item;
  if (item.kind === "subagent" && Array.isArray(item.items)) {
    const items = item.items;
    let next: unknown[] | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const full = wholeDeep(items[i], bodies);
      if (full !== items[i]) (next ??= items.slice())[i] = full;
    }
    return next === undefined ? value : { ...value, items: next };
  }
  const body = item.cut !== undefined ? bodies.get(item.cut.id) : undefined;
  return body === undefined ? value : whole(value, body);
}

// ---- changes ----------------------------------------------------------------

/** A subagent whose own fields or steps changed: its unchanged steps are named by their place in the saved row. */
export interface StepsChange {
  card: Record<string, unknown>;
  steps: Array<number | { at: number; change: StepsChange } | { item: unknown }>;
}

/**
 * One row of a timeline as the window sends it: a saved row left as it is, a
 * saved row with new contents, or a new one.
 */
export type RowChange = number | { row: number; item: unknown } | { row: number; change: StepsChange } | { item: unknown };

/**
 * What a save changes: `rows` take the place of every saved row past `after`,
 * or of the whole timeline without one. A row's number is never used again, so
 * a change made against rows that were since replaced is noticed.
 */
export interface TimelineChange {
  /** Save count seen by the window. Another window can change a row in place. */
  saves?: number;
  /**
   * Something else saved the chat meanwhile, and these are all of the window's
   * items: they take its place unless a message in it is missing here. The save
   * count goes on from this number, which nobody else can have seen.
   */
  take?: number;
  after?: number;
  rows: RowChange[];
}

type SavedItem = { readonly kind: string; readonly id: string };
type SavedAgent = SavedItem & { readonly items: readonly SavedItem[] };
const isAgent = (item: SavedItem | undefined): item is SavedAgent =>
  item?.kind === "subagent" && Array.isArray((item as { items?: unknown }).items);

/** How `after` differs from the subagent saved as `before`. */
export function stepsChange(before: SavedItem, after: SavedItem): StepsChange | undefined {
  if (!isAgent(before) || !isAgent(after)) return undefined;
  const places = new Map(before.items.map((step, at) => [step.id, at]));
  const { items, ...card } = after;
  return {
    card: card as Record<string, unknown>,
    steps: items.map((step) => {
      const at = places.get(step.id);
      const was = at !== undefined ? before.items[at] : undefined;
      if (at === undefined || was === undefined) return { item: step };
      if (was === step) return at;
      const change = stepsChange(was, step);
      return change !== undefined ? { at, change } : { item: step };
    }),
  };
}

/** The subagent a change makes of the saved one. */
export function applySteps(saved: unknown, change: StepsChange): unknown {
  const before = isObject(saved) && Array.isArray(saved["items"]) ? (saved["items"] as unknown[]) : [];
  const step = (at: number): unknown => {
    if (!(at in before)) throw new StaleTimeline();
    return before[at];
  };
  return {
    ...change.card,
    items: change.steps.map((entry) =>
      typeof entry === "number" ? step(entry) : "item" in entry ? entry.item : applySteps(step(entry.at), entry.change)),
  };
}

/** The saved rows aren't the ones a change was made against: the whole timeline has to be sent. */
export class StaleTimeline extends Error {
  constructor() {
    super(STALE_TIMELINE);
  }
}
/** Errors cross to the window as text. */
export const STALE_TIMELINE = "The saved timeline changed.";
