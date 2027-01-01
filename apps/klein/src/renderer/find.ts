import {
  changePaths,
  editDiffs,
  extraInput,
  groupTimeline,
  pluralize,
  shortPath,
  subagentSummary,
  toolCommand,
  toolDetail,
  toolPlan,
  type PathBase,
  type ReasoningItem,
  type SubagentItem,
  type TimelineRow,
  type ToolItem,
  type TurnBlock,
  type WorkGroupRow,
} from "./workgroups.js";
import { isWorkflow, WORKFLOW_WORDS, workflowGroups } from "./workflows.js";
import type { ChatSearchHit } from "../shared/ipc.js";
import { drawnPrompt } from "../shared/passages.js";
import { searchSnippet } from "../shared/search-snippet.js";
import { MAX_ROWS, parsePatch } from "./diff.js";
import { revealId } from "./find-reveal.js";
import type { TimelineItem } from "./timeline.js";

/**
 * A stretch of a chat that find searches: one piece of text the thread draws
 * in one element, marked `data-find={id}`. `reveal` lists the disclosures it
 * sits behind, outermost first, so a match in it can be brought out.
 */
export interface FindSegment {
  id: string;
  text: string;
  reveal: readonly string[];
  /**
   * The element shows `text` character for character, so a match's offset
   * finds it on screen. Markdown is drawn from its source, which isn't.
   */
  exact: boolean;
}

/** One occurrence of the query: in which segment, where, and its place among that segment's matches. */
export interface FindMatch {
  segment: number;
  start: number;
  occurrence: number;
}

export { revealId };

/**
 * Markdown as it reads once drawn, near enough to count matches the way the
 * reader sees them: link targets, fences and emphasis marks drop out. Offsets
 * don't survive this; a match in markdown is found on screen by its place
 * among the segment's matches instead.
 */
export function markdownSearchText(text: string): string {
  return text
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm, "")
    .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, "")
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1")
    .replace(/<\/?[a-zA-Z][^<>]*>/g, "")
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^ {0,3}>[ \t]?/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
      name === "amp" ? "&" : name === "lt" ? "<" : name === "gt" ? ">" : name === "quot" ? '"' : "'",
    );
}

/** A patch's lines as the diff view draws them, one per row: no headers, no +/- column. */
export function patchSearchText(patch: string): string {
  return parsePatch(patch)
    .filter((line) => line.kind !== "hunk")
    .map((line) => line.text || " ")
    .join("\n");
}

const segmentCache = new WeakMap<object, { key: string; segments: FindSegment[] }>();

/** An item's segments, kept with the item: a streamed token rebuilds only the row it lands in. */
function cached(item: object, key: string, build: () => FindSegment[]): FindSegment[] {
  const hit = segmentCache.get(item);
  if (hit !== undefined && hit.key === key) return hit.segments;
  const segments = build();
  segmentCache.set(item, { key, segments });
  return segments;
}

/** Where a row sits and the paths it's shown against: a row cached under another key is built again. */
function cacheKey(reveal: readonly string[], base: PathBase): string {
  return `${reveal.join("\n")}\0${base.cwd ?? ""}\0${base.home ?? ""}`;
}

function segment(id: string, text: string, reveal: readonly string[], exact: boolean): FindSegment[] {
  return text.trim() === "" ? [] : [{ id, text, reveal, exact }];
}

function toolSegments(item: ToolItem, reveal: readonly string[], base: PathBase): FindSegment[] {
  const files = changePaths(item);
  const detail = files.length > 1 ? pluralize(files.length, "file") : toolDetail(item, base);
  const inside = [...reveal, revealId.tool(item.id)];
  const out = segment(`${item.id}:detail`, detail, reveal, true);
  const plan = toolPlan(item);
  if (plan !== undefined) return [...out, ...segment(`${item.id}:plan`, markdownSearchText(plan), inside, false)];
  const diffs = item.toolKind === "file_edit" ? editDiffs(item.input) : undefined;
  const command = item.toolKind === "shell" ? toolCommand(item) : "";
  const body = item.output || (command !== "" || diffs !== undefined ? "" : extraInput(item));
  if (diffs === undefined || (item.status === "error" && body !== "")) {
    out.push(...segment(`${item.id}:command`, command, inside, true));
    out.push(...segment(`${item.id}:output`, body, inside, true));
  }
  if (diffs !== undefined) {
    diffs.forEach((diff, index) => {
      const id = `${item.id}:diff:${index}`;
      if (diffs.length > 1 && diff.path !== undefined) {
        out.push(...segment(`${id}:path`, shortPath(diff.path, base), inside, true));
      }
      out.push(...segment(id, patchSearchText(diff.patch), [...inside, revealId.diff(id)], false));
    });
  }
  return out;
}

type ChangesRow = Extract<TimelineRow, { kind: "changes" }>;

/** A turn's changes card: each listed file's path, and its diff once that file is opened. */
function changesSegments(row: ChangesRow, reveal: readonly string[]): FindSegment[] {
  const card = [...reveal, revealId.changes(row.id)];
  const shown = row.files.length > MAX_ROWS ? row.files.slice(0, MAX_ROWS) : row.files;
  return shown.flatMap((file) => {
    const id = `${row.id}:${file.path}`;
    const out = segment(id, file.path, card, true);
    if (file.binary !== true && file.patch !== "") {
      const diff = `${id}:diff`;
      const inside = [...card, revealId.changeFile(row.id, file.path), revealId.diff(diff)];
      out.push(...segment(diff, patchSearchText(file.patch), inside, false));
    }
    return out;
  });
}

function reasoningSegments(item: ReasoningItem, reveal: readonly string[]): FindSegment[] {
  return segment(item.id, markdownSearchText(item.text), [...reveal, revealId.thought(item.id)], false);
}

function groupSegments(row: WorkGroupRow, reveal: readonly string[], base: PathBase): FindSegment[] {
  const inside = [...reveal, revealId.group(row.id)];
  const key = cacheKey(inside, base);
  return row.entries.flatMap((entry) =>
    entry.kind === "tool"
      ? cached(entry, key, () => toolSegments(entry, inside, base))
      : cached(entry, key, () => reasoningSegments(entry, inside)),
  );
}

function subagentSegments(item: SubagentItem, reveal: readonly string[], base: PathBase): FindSegment[] {
  // The thread names a run and its agents; what they did is in the side panel.
  if (isWorkflow(item)) {
    const inside = [...reveal, revealId.agent(item.id)];
    return [
      ...segment(`${item.id}:task`, item.name ?? WORKFLOW_WORDS[item.workflow.type], reveal, true),
      ...workflowGroups(item).flatMap((group) => group.agents.flatMap((agent) => segment(`${agent.id}:task`, agent.name ?? "Subagent", inside, true))),
    ];
  }
  const out = segment(`${item.id}:task`, item.task ?? "", reveal, true);
  const inside = [...reveal, revealId.agent(item.id)];
  const summary = item.status === "running" ? undefined : subagentSummary(item);
  if (summary !== undefined) out.push(...segment(`${item.id}:summary`, markdownSearchText(summary.text), inside, false));
  const steps = summary?.from !== undefined ? item.items.filter((child) => child.id !== summary.from) : item.items;
  for (const child of groupTimeline(steps)) out.push(...rowSegments(child, inside, base, true, false));
  return out;
}

type MessageItem = Extract<TimelineItem, { kind: "user" | "steer" | "assistant" }>;

/** What a message says once drawn: a prompt with its quotes, a reply without its markdown. */
function messageText(item: MessageItem): string {
  return item.kind === "assistant" ? markdownSearchText(item.text) : drawnPrompt(item.text, item.references ?? []);
}

/**
 * What one row of the thread draws, as segments. `kept` is whether reasoning
 * stays once it settles (inside a turn's work or a subagent) rather than
 * fading out; `answerable` whether an approval card is drawn at all.
 */
function rowSegments(
  row: TimelineRow,
  reveal: readonly string[],
  base: PathBase,
  kept: boolean,
  answerable: boolean,
): FindSegment[] {
  const key = cacheKey(reveal, base);
  switch (row.kind) {
    case "user":
    case "steer":
      return cached(row, key, () => segment(row.id, messageText(row), reveal, true));
    case "assistant":
      return cached(row, key, () => segment(row.id, messageText(row), reveal, false));
    case "reasoning":
      return kept ? cached(row, key, () => reasoningSegments(row, reveal)) : [];
    case "group":
      return groupSegments(row, reveal, base);
    case "subagent":
      return cached(row, key, () => subagentSegments(row, reveal, base));
    case "plan":
      return cached(row, key, () => row.steps.flatMap((step, index) => segment(`${row.id}:${index}`, step.text, reveal, true)));
    case "notice":
      return cached(row, key, () => segment(row.id, row.message, [...reveal, revealId.details(row.id)], true));
    case "changes":
      return cached(row, key, () => changesSegments(row, reveal));
    case "permission": {
      const { request } = row;
      // A question draws its own card; its prompts are read there, not searched.
      if (!answerable || (request.kind === "question" && (request.questions?.length ?? 0) > 0)) return [];
      return cached(row, key, () => [
        ...segment(`${row.id}:title`, request.title, reveal, true),
        ...segment(`${row.id}:command`, request.command || request.detail || "", reveal, true),
      ]);
    }
    default:
      return [];
  }
}

/**
 * Every segment of a conversation, in the order the thread draws them. It
 * follows the thread's own layout: a turn's work sits behind its head, tool
 * rows behind their group, a call's output behind its row.
 */
export function findSegments(turns: readonly TurnBlock[], base: PathBase): FindSegment[] {
  const out: FindSegment[] = [];
  for (const turn of turns) {
    if (turn.user !== null) out.push(...rowSegments(turn.user, [], base, false, true));
    const work = turn.user !== null ? [revealId.turn(turn.user.id)] : [];
    for (const row of turn.work) out.push(...rowSegments(row, work, base, turn.user !== null, true));
    for (const row of turn.tail) out.push(...rowSegments(row, [], base, false, true));
  }
  return out;
}

const lowered = new WeakMap<FindSegment, string>();

function lower(segment: FindSegment): string {
  let text = lowered.get(segment);
  if (text === undefined) {
    text = segment.text.toLowerCase();
    lowered.set(segment, text);
  }
  return text;
}

/** How a query is compared: case folded, as typed otherwise. */
export function normalizeQuery(query: string): string {
  return query.toLowerCase();
}

/**
 * Every match of `query` across the segments, in reading order, case folded.
 * Not capped: a common letter in a long chat is tens of thousands of matches,
 * a millisecond or two, and stopping early would leave the newest out of
 * reach. Only highlighting them, which walks the page, is limited.
 */
export function findMatches(segments: readonly FindSegment[], query: string): FindMatch[] {
  const needle = normalizeQuery(query);
  const matches: FindMatch[] = [];
  if (needle === "") return matches;
  for (let index = 0; index < segments.length; index += 1) {
    const text = lower(segments[index]!);
    let occurrence = 0;
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      matches.push({ segment: index, start: at, occurrence });
      occurrence += 1;
    }
  }
  return matches;
}

/** The next or previous match from `index`, wrapping around either end. */
export function stepMatch(index: number, count: number, direction: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return direction === 1 ? 0 : count - 1;
  return (index + direction + count) % count;
}

/** Where a search resumes from: a match's place, or the end of the chat. */
export type FindOrigin = { segment: string; start: number } | "end";

/**
 * The match to show for a new query: the first one at or after `origin`,
 * wrapping to the top, or the newest one when reading from the end.
 */
export function matchFrom(
  matches: readonly FindMatch[],
  segments: readonly FindSegment[],
  origin: FindOrigin,
): number {
  if (matches.length === 0) return -1;
  if (origin === "end") return matches.length - 1;
  const at = segments.findIndex((segment) => segment.id === origin.segment);
  if (at < 0) return 0;
  const index = matches.findIndex((match) => match.segment > at || (match.segment === at && match.start >= origin.start));
  return index < 0 ? 0 : index;
}

/** A result of searching all chats: what was looked for, and the message it was found in. */
export interface FoundMessage extends Pick<ChatSearchHit, "role" | "snippet"> {
  query: string;
}

/**
 * The message a search result stands for, by the id of its row. Search reads
 * the stored transcript, whose messages carry no ids the thread shares, so
 * it is told by its snippet; failing that (a reply the thread holds in
 * parts), it is the first message of that side with the text. Undefined when
 * the thread doesn't show the match: it is only in a link's address, say.
 */
export function foundMessage(items: readonly TimelineItem[], found: FoundMessage): string | undefined {
  const needle = normalizeQuery(found.query);
  if (needle === "") return undefined;
  const shows = (item: MessageItem) => messageText(item).toLowerCase().includes(needle);
  let first: MessageItem | undefined;
  for (const item of items) {
    if (item.kind !== "user" && item.kind !== "steer" && item.kind !== "assistant") continue;
    if ((item.kind === "assistant") !== (found.role === "assistant")) continue;
    const at = item.text.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    if (searchSnippet(item.text, at, needle.length) === found.snippet) return shows(item) ? item.id : undefined;
    if (first === undefined && shows(item)) first = item;
  }
  return first?.id;
}

/** A run of text on screen: what it says, and where it starts in its segment's `text` (exact segments). */
export interface TextChunk {
  text: string;
  /** The offset of this chunk's first character in the segment's text. */
  at: number;
  /** A line or block break sits before this chunk: a match can't run across it. */
  breakBefore: boolean;
}

/** One match on screen, from a character in one chunk to a character in another. */
export interface ChunkMatch {
  startChunk: number;
  startOffset: number;
  endChunk: number;
  endOffset: number;
  /** Where it starts in the segment's text. */
  at: number;
}

/**
 * The query's matches across chunks of drawn text, which may cut a word
 * anywhere (highlighted code, inline formatting) but not across a break.
 */
export function locateInChunks(chunks: readonly TextChunk[], query: string): ChunkMatch[] {
  const needle = normalizeQuery(query);
  if (needle === "" || chunks.length === 0) return [];
  // One string with a newline for each break, and where each chunk starts in it.
  let joined = "";
  const starts: number[] = [];
  for (const chunk of chunks) {
    if (chunk.breakBefore && joined !== "") joined += "\n";
    starts.push(joined.length);
    // Folding case must not move offsets; a character that would grow keeps its case.
    const folded = chunk.text.toLowerCase();
    joined += folded.length === chunk.text.length ? folded : chunk.text;
  }
  const chunkAt = (position: number, end: boolean): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! < position || (!end && starts[mid] === position)) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const out: ChunkMatch[] = [];
  for (let at = joined.indexOf(needle); at >= 0; at = joined.indexOf(needle, at + needle.length)) {
    const end = at + needle.length;
    const startChunk = chunkAt(at, false);
    const endChunk = chunkAt(end, true);
    const startOffset = at - starts[startChunk]!;
    out.push({
      startChunk,
      startOffset,
      endChunk,
      endOffset: end - starts[endChunk]!,
      at: chunks[startChunk]!.at + startOffset,
    });
  }
  return out;
}

/**
 * Which of a segment's on-screen matches is `match`: the one at the same
 * offset where the element shows its text as is (none while that part isn't
 * drawn yet), else the one in the same place in the order.
 */
export function pickOnScreen(onScreen: readonly ChunkMatch[], match: FindMatch, exact: boolean): number {
  if (onScreen.length === 0) return -1;
  if (exact) return onScreen.findIndex((candidate) => candidate.at === match.start);
  return Math.min(match.occurrence, onScreen.length - 1);
}

/** A match by place rather than index, so new output above or below it doesn't move it. */
export interface FindPlace {
  segment: string;
  start: number;
}

/**
 * The index of the match at `place` among `matches`, or of the next one
 * after it when its text is gone; -1 with nothing to point at.
 */
export function placeIndex(
  place: FindPlace | null,
  matches: readonly FindMatch[],
  positions: ReadonlyMap<string, number>,
): number {
  if (place === null || matches.length === 0) return -1;
  const at = positions.get(place.segment);
  if (at === undefined) return 0;
  const same = matches.findIndex((match) => match.segment > at || (match.segment === at && match.start >= place.start));
  return same < 0 ? matches.length - 1 : same;
}

/**
 * Whether the bar should show a new query's first match: once the deferred
 * search has caught up with what's typed (a stale one, kept from before the
 * bar closed, would open folds for text no longer wanted), and only once per
 * query, so output arriving under it doesn't move the view.
 */
export function freshQuery(open: boolean, query: string, search: string, searched: string): boolean {
  return open && search === query && search !== searched;
}

/** "3 of 12", "12 matches" before one is picked, or "No matches". */
export function matchLabel(index: number, count: number): string {
  if (count === 0) return "No matches";
  return index < 0 ? `${count} ${count === 1 ? "match" : "matches"}` : `${index + 1} of ${count}`;
}
