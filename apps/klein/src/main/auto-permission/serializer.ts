import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { PermissionRequest } from "@klein-kit/core";
import type { AutoPermissionContext, PriorAction } from "./types.js";

/*
 * The text the model reads (serializer_version "2"), mirrored byte for byte by
 * the training kit (ml/auto-permission/klein_auto/text.py); fixtures/prompts.json
 * holds both to it. Any change here, down to a space, needs a new model.
 *
 * - The agent writes its own titles, so a title can only mislead: the model
 *   sees one only where nothing else says what the request is.
 * - Every line of the user's text starts with "> ", every line of the request
 *   with "| ", so neither can pose as the other.
 * - Characters nobody can see are written out as \u{...}.
 * - Newest messages first in line for the room; whole messages only, and the
 *   model is told when older ones are missing.
 * - Lengths count Unicode code points (Python's len).
 */

const MAX_CHAT = 3000;
const MAX_PRIOR = 6;
const MAX_PRIOR_LENGTH = 200;
const LEFT_OUT = "(older messages left out)";
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;

const show = (text: string) => text.replace(/\r\n|\r/g, "\n").replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
const oneLine = (text: string) => text.replace(/\r\n|\r|\n/g, "\\n");
const marked = (text: string, mark: string) => show(text).replace(/^\n+|\n+$/g, "").split("\n").map((line) => mark + line).join("\n");

function chat(messages: readonly string[]): string {
  const lines: string[] = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    if (/^[ \t\r\n]*$/.test(message)) continue;
    const length = [...message].length;
    if (lines.length > 0 && size + length > MAX_CHAT) {
      lines.unshift(LEFT_OUT);
      break;
    }
    size += length;
    lines.unshift(marked(message, "> "));
  }
  return lines.join("\n") || "(nothing)";
}

/** Where a path really leads, as far as it exists: a link inside the project can point out of it. */
function realPath(path: string): string {
  let tail = "";
  for (let current = path; ;) {
    try {
      // A network path is never probed during a check.
      return current.startsWith("\\\\") ? path : join(realpathSync.native(current), tail);
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      tail = join(basename(current), tail);
      current = parent;
    }
  }
}

/** The path as the request gives it, or where it leads when a link takes it somewhere else. */
export function shownPath(path: string, cwd: string, home: string): string {
  const full = resolve(cwd, path.replace(/^~(?=$|[\\/])/, () => home));
  const real = realPath(full);
  const root = realPath(resolve(cwd));
  const inside = real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
  const claimed = full === resolve(cwd) || full.startsWith(resolve(cwd) + sep);
  return real === full || (inside && claimed) ? path : real;
}

/** The exact text the model reads for one request. */
export function serializePrompt(request: PermissionRequest, context: AutoPermissionContext): string {
  const cwd = request.cwd ?? context.cwd;
  const home = context.homeDir ?? homedir();
  const path = (value: string) => shownPath(value, cwd, home);
  const { kind } = request;
  const lines = [`folder: ${show(oneLine(context.cwd))}`, `home: ${show(oneLine(home))}`];
  const prior = context.priorActions.slice(-MAX_PRIOR);
  if (prior.length > 0) lines.push("approved before:", ...prior.map(({ summary }) => `- ${show(oneLine([...summary].slice(0, MAX_PRIOR_LENGTH).join("")))}`));
  lines.push("user:", chat(context.userMessages), `request: ${kind}`);
  if (request.cwd !== undefined && request.cwd !== context.cwd) lines.push(`in: ${show(oneLine(request.cwd))}`);
  if (kind !== "shell" && kind !== "file_edit" && kind !== "file_read" && kind !== "network") lines.push(marked(request.title, "| "));
  if (request.command) lines.push(marked(request.command, "| "));
  const paths = (request.changes ?? []).flatMap((change) => [change.path, ...(change.fromPath ? [change.fromPath] : [])]);
  for (const changed of new Set(paths)) lines.push(marked(oneLine(path(changed)), "| "));
  if (request.detail) lines.push(marked(kind === "file_read" && !request.detail.includes("\n") ? path(request.detail) : request.detail, "| "));
  return lines.join("\n");
}

/** How an approved request is listed for the ones after it. */
export function summarizeAction(request: PermissionRequest): PriorAction {
  const text = request.command ?? request.changes?.map((change) => change.path).join(", ") ?? request.detail ?? request.title;
  return { kind: request.kind, summary: [...text].slice(0, MAX_PRIOR_LENGTH).join("") };
}
