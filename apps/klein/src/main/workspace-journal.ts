import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

/**
 * The journal beside workspace.json: what changed since that file was
 * written, one line per save, so a tab changing doesn't rewrite every chat.
 *
 * The first line names the exact workspace.json it adds to, by its SHA-256. A
 * file changed since by anything else (an older Klein, a hand edit) no longer
 * matches, and the journal is left out. Every line starts with its CRC-32;
 * reading stops at the first one a crash cut short.
 *
 * workspace.json.bak is a copy of that same file while the journal grows, so
 * the journal adds to whichever of the two can be read.
 */

/** The workspace as JSON text, piece by piece: what a save compares and writes. */
export interface Pieces {
  /** Top-level fields but `chats`; `layout` without its tabs. */
  fields: Map<string, string>;
  tabs: Map<string, string>;
  /** An unchanged chat keeps the same Buffer. */
  chats: Map<string, Buffer>;
  /** Where each chat's worktree is. */
  worktrees: Map<string, string>;
  /** Two tabs or chats share an id, which a journal can't tell apart. */
  ambiguous: boolean;
}

interface Header {
  v: 1;
  /** SHA-256 of the workspace.json these lines add to. */
  base: string;
}

interface Change {
  fields?: Record<string, unknown>;
  dropped?: string[];
  tabs?: Array<{ id: string }>;
  /** Every tab's id in order, when they didn't just gain some at the end. */
  tabOrder?: string[];
  chats?: Array<{ id: string }>;
  chatOrder?: string[];
}

/**
 * Written out in full, twice: the old value has to leave workspace.json and
 * its backup, not only be outdated by a later line.
 */
const SENSITIVE = ["servers", "removedServers", "mobile", "mobileTls", "removedProjects"];

export const digest = (contents: Buffer): string => createHash("sha256").update(contents).digest("hex");

function line(json: string | Buffer): Buffer {
  const body = Buffer.from(json);
  return Buffer.concat([Buffer.from(`${crc32(body).toString(16).padStart(8, "0")} `), body, Buffer.from("\n")]);
}

export const journalHeader = (base: string): Buffer => line(JSON.stringify({ v: 1, base } satisfies Header));

/** `ids` when they aren't `before` with some added at the end. */
function reordered(before: Iterable<string>, ids: string[]): string[] | undefined {
  let at = 0;
  for (const id of before) if (ids[at++] !== id) return ids;
  return undefined;
}

/**
 * The line that takes `before` to `after`; undefined when nothing changed, and
 * "full" when the whole file has to be written: something was deleted or a
 * secret changed, or a chat's worktree did (another Klein reads those from
 * workspace.json alone, to know which worktrees are in use).
 */
export function changeLine(before: Pieces, after: Pieces): Buffer | "full" | undefined {
  if (before.ambiguous || after.ambiguous) return "full";
  if (SENSITIVE.some((key) => before.fields.get(key) !== after.fields.get(key))) return "full";
  for (const id of before.chats.keys()) if (!after.chats.has(id)) return "full";
  if (before.worktrees.size !== after.worktrees.size) return "full";
  for (const [id, path] of after.worktrees) if (before.worktrees.get(id) !== path) return "full";

  const parts: Buffer[] = [];
  const add = (key: keyof Change, json: string | Buffer[]): void => {
    parts.push(Buffer.from(`${parts.length ? "," : "{"}"${key}":`));
    if (typeof json === "string") parts.push(Buffer.from(json));
    else json.forEach((piece, i) => parts.push(Buffer.from(i ? "," : "["), piece));
    if (typeof json !== "string") parts.push(Buffer.from("]"));
  };
  const fields = [...after.fields].filter(([key, json]) => before.fields.get(key) !== json);
  if (fields.length) add("fields", `{${fields.map(([key, json]) => `${JSON.stringify(key)}:${json}`).join(",")}}`);
  const dropped = [...before.fields.keys()].filter((key) => !after.fields.has(key));
  if (dropped.length) add("dropped", JSON.stringify(dropped));
  const tabs = [...after.tabs].filter(([id, json]) => before.tabs.get(id) !== json);
  if (tabs.length) add("tabs", `[${tabs.map(([, json]) => json).join(",")}]`);
  const tabOrder = reordered(before.tabs.keys(), [...after.tabs.keys()]);
  if (tabOrder) add("tabOrder", JSON.stringify(tabOrder));
  const chats = [...after.chats].filter(([id, json]) => before.chats.get(id) !== json);
  if (chats.length) add("chats", chats.map(([, json]) => json));
  const chatOrder = reordered(before.chats.keys(), [...after.chats.keys()]);
  if (chatOrder) add("chatOrder", JSON.stringify(chatOrder));
  if (!parts.length) return undefined;
  parts.push(Buffer.from("}"));
  return line(Buffer.concat(parts));
}

/** The journal's lines up to the first damaged one. */
function readLines(journal: Buffer): unknown[] {
  const out: unknown[] = [];
  for (let start = 0; start < journal.length;) {
    const end = journal.indexOf(10, start);
    if (end < 0) break;
    const body = journal.subarray(start + 9, end);
    if (journal.toString("latin1", start, start + 9) !== `${crc32(body).toString(16).padStart(8, "0")} `) break;
    try {
      out.push(JSON.parse(body.toString("utf8")));
    } catch {
      break;
    }
    start = end + 1;
  }
  return out;
}

const byId = (list: Array<{ id: string }>) => new Map(list.map((entry) => [entry.id, entry]));

function update(list: Map<string, { id: string }>, changed: Change["tabs"], order: string[] | undefined): typeof list {
  for (const entry of changed ?? []) list.set(entry.id, entry);
  if (!order) return list;
  return new Map(order.map((id) => {
    const entry = list.get(id);
    if (!entry) throw new Error("The journal names something the workspace doesn't have.");
    return [id, entry];
  }));
}

/**
 * `workspace`, parsed from the file whose SHA-256 is `base`, with the journal
 * added if it belongs to it. Throws when a line doesn't fit.
 */
export function replay(workspace: unknown, base: string, journal: Buffer): unknown {
  const [header, ...changes] = readLines(journal) as [Header | undefined, ...Change[]];
  if (header?.v !== 1 || header.base !== base) return workspace;
  const data = { ...(workspace as Record<string, unknown>) };
  const layout = data.layout as { tabs?: Array<{ id: string }> } | undefined;
  let tabs = byId(layout?.tabs ?? []);
  let chats = byId(data.chats as Array<{ id: string }>);
  for (const change of changes) {
    Object.assign(data, change.fields);
    for (const key of change.dropped ?? []) delete data[key];
    tabs = update(tabs, change.tabs, change.tabOrder);
    chats = update(chats, change.chats, change.chatOrder);
  }
  data.chats = [...chats.values()];
  data.layout = { ...(data.layout as object | undefined), tabs: [...tabs.values()] };
  return data;
}
