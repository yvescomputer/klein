// What the tests call, with what, and what they get: one line of JSON for each call, for `tests/recorded.rs`.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.env.KLEIN_RECORDED, `${process.pid}-${Math.random().toString(36).slice(2)}.jsonl`);
const SKIP = Symbol("skip");
/** One call this long is mostly padding. */
const MOST_TEXT = 40_000;

function plain(value, above = []) {
  if (typeof value === "function" || typeof value === "symbol" || value instanceof Promise) throw SKIP;
  if (typeof value === "number" && !Number.isFinite(value)) return { $number: String(value) };
  if (typeof value !== "object" || value === null) return value;
  if (above.includes(value)) throw SKIP;
  const within = [...above, value];
  if (Array.isArray(value)) return value.map((entry) => plain(entry, within));
  if (value instanceof Map) return { $map: [...value].map((entry) => plain(entry, within)) };
  if (value instanceof Set) return { $set: [...value].map((entry) => plain(entry, within)) };
  if (ArrayBuffer.isView(value)) return { $bytes: [...value] };
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw SKIP;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plain(entry, within)]));
}

function written(value) {
  try {
    return JSON.stringify(plain(value));
  } catch (error) {
    if (error === SKIP) return undefined;
    throw error;
  }
}

/** The projects that share folders, last told to project-groups: many answers depend on them. */
let projects = [];

/** The function as it was, writing down its calls. Anything else is left alone, as are calls that take functions. */
export function rec(name, fn) {
  if (typeof fn !== "function") return fn;
  return function recorded(...args) {
    const now = Date.now();
    if (name === "project-groups.setGroupedProjects") projects = args[0];
    const given = written(args);
    const result = fn.apply(this, args);
    const gave = given === undefined ? undefined : written([result === undefined ? null : result]);
    if (gave !== undefined && given.length + gave.length < MOST_TEXT) appendFileSync(file, `{"fn":${JSON.stringify(name)},"now":${now},"projects":${JSON.stringify(projects)},"args":${given},"result":${gave.slice(1, -1)}}\n`);
    return result;
  };
}
