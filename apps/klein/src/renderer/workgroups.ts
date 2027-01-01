import { getTimelineDiffIndex, type TimelineItem } from "./timeline.js";
import { isVizTool, vizArguments } from "../shared/visualizations.js";
import { isSiteTool } from "../shared/sites.js";
import { checkIn } from "../shared/checks.js";
import { kleinTool, kleinToolDetail } from "../shared/klein-tools.js";

export type ToolItem = Extract<TimelineItem, { kind: "tool" }>;
export type ReasoningItem = Extract<TimelineItem, { kind: "reasoning" }>;
export type WorkEntryItem = ToolItem | ReasoningItem;
export type SubagentItem = Extract<TimelineItem, { kind: "subagent" }>;
type AssistantItem = Extract<TimelineItem, { kind: "assistant" }>;

export interface WorkGroupRow {
  kind: "group";
  id: string;
  entries: WorkEntryItem[];
}

type NoticeItem = Extract<TimelineItem, { kind: "notice" }>;

/** A notice, standing for itself and the identical ones that came straight after it. */
export type NoticeRow = NoticeItem & { repeats?: number };

export type TimelineRow = WorkGroupRow | Exclude<TimelineItem, { kind: "notice" }> | NoticeRow;

/** A notice with nothing to act on: one of a run of them says no more than the first. */
function plainNotice(row: TimelineRow | undefined): row is NoticeRow {
  return (
    row?.kind === "notice" &&
    row.retryable !== true &&
    row.continuable !== true &&
    row.undoTurns === undefined &&
    row.setup === undefined
  );
}

/**
 * Fold runs of consecutive tool calls into workgroup rows. Reasoning that
 * follows a tool joins the open group (it streams inline while the group
 * works, and renders nothing once settled); reasoning before any tool stays
 * a top-level row so it never re-parents mid-stream. Anything else breaks
 * the run.
 */
export function groupTimeline(items: TimelineItem[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let group: WorkGroupRow | null = null;
  for (const item of items) {
    if (item.kind === "tool") {
      if (group === null) {
        group = { kind: "group", id: `group-${item.id}`, entries: [] };
        rows.push(group);
      }
      group.entries.push(item);
    } else if (item.kind === "reasoning" && group !== null) {
      group.entries.push(item);
    } else {
      group = null;
      // An agent that repeats a warning (a deprecation on every resume, say)
      // gets one row for it, counted, not a wall of copies.
      const last = rows[rows.length - 1];
      if (plainNotice(item) && plainNotice(last) && last.level === item.level && last.message === item.message) {
        rows[rows.length - 1] = { ...last, repeats: (last.repeats ?? 1) + 1 };
      } else {
        rows.push(item);
      }
    }
  }
  return rows;
}

/**
 * The new rows, with each workgroup whose calls are unchanged swapped for its
 * previous object, so a memoized row skips the render a streamed token would
 * otherwise give every group in the conversation.
 */
export function keepGroups(previous: readonly TimelineRow[], next: TimelineRow[]): TimelineRow[] {
  const before = new Map<string, WorkGroupRow>();
  for (const row of previous) if (row.kind === "group") before.set(row.id, row);
  if (before.size === 0) return next;
  return next.map((row) => {
    if (row.kind !== "group") return row;
    const old = before.get(row.id);
    return old !== undefined &&
      old.entries.length === row.entries.length &&
      old.entries.every((entry, index) => entry === row.entries[index])
      ? old
      : row;
  });
}

/**
 * The failure notice a retry would answer: the last retryable notice, when
 * nothing after it but other notices and changes cards.
 */
export function retryableNotice(rows: readonly TimelineRow[]): TimelineRow | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.kind === "changes" || (row.kind === "notice" && row.retryable !== true)) continue;
    return row.kind === "notice" ? row : undefined;
  }
  return undefined;
}

export type UserItem = Extract<TimelineItem, { kind: "user" }>;
export type SteerItem = Extract<TimelineItem, { kind: "steer" }>;

/**
 * Rows that may trail a turn's final reply without displacing it: notices,
 * reasoning, late checklist updates and the changes card that lands once the turn settles.
 */
export function trailsReply(row: TimelineRow): boolean {
  return row.kind === "notice" || row.kind === "reasoning" || row.kind === "changes" || row.kind === "plan";
}

/**
 * Whether a row in a turn's work draws anything. Reasoning with no text
 * draws nothing once it settles, and bare tool rows are drawn by their
 * workgroup.
 */
export function drawsWork(row: TimelineRow): boolean {
  if (row.kind === "tool") return false;
  if (row.kind === "reasoning") return row.streaming || row.text !== "";
  return true;
}

/** Notices that hold for the chat from here on, so they aren't folded away with the turn's work. */
function staysInSight(row: TimelineRow): boolean {
  return row.kind === "notice" && (row.mcp !== undefined || row.accountSwitch !== undefined);
}

export interface TurnBlock {
  /**
   * The prompt heading the block: the turn's own, or one steered into it,
   * which heads the rest of that turn. Null only for rows that precede the
   * first prompt of the timeline.
   */
  user: UserItem | SteerItem | null;
  /** The prompt that started the turn: how it ended, and where fork and rewind go. */
  origin: UserItem | null;
  /** A prompt was steered in after this block, so its work ended then, not with the turn. */
  cutAt?: number;
  /** What the turn did before the prompt steered in here: its result covers all of it. */
  earlier?: TurnBlock[];
  /** Everything the turn did before its reply; folded behind "Worked for X". */
  work: TimelineRow[];
  /** The ids of those in `work` that came after the reply in `tail`. */
  late?: readonly string[];
  /** The final reply and anything after it, always visible. */
  tail: TimelineRow[];
  running: boolean;
}

/**
 * Cut the timeline into turns, one per prompt. Within a turn the final
 * assistant reply (trailing, past only notices and reasoning) plus trailing
 * notices stay in the tail; every earlier row — narration, workgroups,
 * subagents, background shells, plans — is work that collapses behind the
 * turn's duration head. Subagents and background commands NEVER appear after
 * the final reply and its action icons: anything still running after the turn
 * ends surfaces in the composer's background dock instead. An MCP server's
 * notice is told in one chat and no other, so once the turn is over it goes
 * under the reply rather than behind the head.
 */
export function splitTurns(rows: TimelineRow[], running: boolean): TurnBlock[] {
  const segments: {
    user: UserItem | SteerItem | null;
    origin: UserItem | null;
    cutAt?: number;
    rows: TimelineRow[];
  }[] = [];
  for (const row of rows) {
    if (row.kind === "user") {
      segments.push({ user: row, origin: row, rows: [] });
      continue;
    }
    const last = segments[segments.length - 1];
    if (row.kind === "steer") {
      if (last !== undefined) last.cutAt = row.at;
      segments.push({ user: row, origin: last?.origin ?? null, rows: [] });
      continue;
    }
    if (last === undefined) segments.push({ user: null, origin: null, rows: [row] });
    else last.rows.push(row);
  }
  const blocks: TurnBlock[] = [];
  segments.forEach(({ cutAt, ...segment }, index) => {
    const before = blocks[blocks.length - 1];
    const earlier = segment.user?.kind === "steer" && before !== undefined ? [...(before.earlier ?? []), before] : undefined;
    blocks.push(block({ ...segment, ...(cutAt !== undefined ? { cutAt } : {}) }, earlier, index));
  });
  return blocks;

  function block({ cutAt, ...segment }: (typeof segments)[number], earlier: TurnBlock[] | undefined, index: number): TurnBlock {
    const head = { user: segment.user, origin: segment.origin, ...(cutAt !== undefined ? { cutAt } : {}), ...(earlier !== undefined ? { earlier } : {}) };
    const turnRunning = running && index === segments.length - 1;
    let final = -1;
    for (let i = segment.rows.length - 1; i >= 0; i -= 1) {
      const row = segment.rows[i]!;
      if (row.kind === "assistant") {
        final = i;
        break;
      }
      if (!trailsReply(row) && row.kind !== "subagent") break;
    }
    let split = final;
    if (split < 0) {
      split = segment.rows.length;
      while (
        split > 0 &&
        (segment.rows[split - 1]?.kind === "notice" || segment.rows[split - 1]?.kind === "changes")
      ) {
        split -= 1;
      }
    }
    let before = segment.rows.slice(0, split);
    let after = segment.rows.slice(split);
    if (!turnRunning && before.some(staysInSight)) {
      after = [...after, ...before.filter(staysInSight)];
      before = before.filter((row) => !staysInSight(row));
    }
    // Background reports and checklist updates can arrive after the last
    // answer delta. Fold that work without hiding the completed answer.
    const lateWork = after.filter((row) => row.kind === "subagent" || row.kind === "plan");
    if (lateWork.length > 0) {
      return {
        ...head,
        work: [...before, ...lateWork],
        late: lateWork.map((row) => row.id),
        tail: after.filter((row) => row.kind !== "subagent" && row.kind !== "plan"),
        running: turnRunning,
      };
    }
    return { ...head, work: before, tail: after, running: turnRunning };
  }
}

export interface DerivedTurns {
  readonly items: readonly TimelineItem[];
  readonly running: boolean;
  readonly rows: TimelineRow[];
  readonly turns: TurnBlock[];
  /** Every turn before the final turn, keeping exact array identity while the active turn streams. */
  readonly settledTurns: readonly TurnBlock[];
  /** Start item index in `items` for each turn in `turns`. */
  readonly turnItemStarts: readonly number[];
  /** Start row index in `rows` for each turn in `turns`. */
  readonly turnRowStarts: readonly number[];
}

const EMPTY_TURNS: readonly TurnBlock[] = [];

function settledSlice(turns: readonly TurnBlock[]): readonly TurnBlock[] {
  return turns.length > 1 ? turns.slice(0, -1) : EMPTY_TURNS;
}

function collectTurnStarts(
  items: readonly TimelineItem[],
  rows: readonly TimelineRow[],
  itemOffset: number,
  rowOffset: number,
): { turnItemStarts: number[]; turnRowStarts: number[] } {
  const turnItemStarts: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const kind = items[i]!.kind;
    if (kind === "user" || kind === "steer" || turnItemStarts.length === 0) {
      turnItemStarts.push(itemOffset + i);
    }
  }
  const turnRowStarts: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const kind = rows[i]!.kind;
    if (kind === "user" || kind === "steer" || turnRowStarts.length === 0) {
      turnRowStarts.push(rowOffset + i);
    }
  }
  return { turnItemStarts, turnRowStarts };
}

/**
 * O(1) tail update for streaming frames in the active turn (token deltas,
 * tool output chunks, tool completions, appending a tool to the open workgroup,
 * or starting the final reply) without re-grouping or re-splitting the turn.
 */
function tryTailUpdate(
  previous: DerivedTurns,
  items: TimelineItem[],
  running: boolean,
  firstDiff: number,
): DerivedTurns | undefined {
  if (previous.running !== running || previous.turns.length === 0 || previous.rows.length === 0) {
    return undefined;
  }
  const prevItems = previous.items;
  const lastTurnIdx = previous.turns.length - 1;
  const prevTurn = previous.turns[lastTurnIdx]!;
  const lastRowIdx = previous.rows.length - 1;
  const lastRow = previous.rows[lastRowIdx]!;

  // Case 1: In-place update of the very last item (message.delta, tool.output, reasoning.delta, subagent update).
  if (items.length === prevItems.length && firstDiff === items.length - 1) {
    const prevLast = prevItems[firstDiff]!;
    const nextLast = items[firstDiff]!;
    if (prevLast.kind !== nextLast.kind) return undefined;

    if (
      nextLast.kind === "assistant" &&
      lastRow === prevLast &&
      prevTurn.tail.length === 1 &&
      prevTurn.tail[0] === prevLast
    ) {
      const nextRows = previous.rows.slice();
      nextRows[lastRowIdx] = nextLast;
      const nextTurns = previous.turns.slice();
      nextTurns[lastTurnIdx] = { ...prevTurn, tail: [nextLast] };
      return {
        items,
        running,
        rows: nextRows,
        turns: nextTurns,
        settledTurns: previous.settledTurns,
        turnItemStarts: previous.turnItemStarts,
        turnRowStarts: previous.turnRowStarts,
      };
    }

    if (
      (nextLast.kind === "tool" || nextLast.kind === "reasoning") &&
      lastRow.kind === "group" &&
      lastRow.entries[lastRow.entries.length - 1] === prevLast &&
      prevTurn.tail.length === 0 &&
      prevTurn.work[prevTurn.work.length - 1] === lastRow
    ) {
      const nextEntries = lastRow.entries.slice();
      nextEntries[nextEntries.length - 1] = nextLast;
      const nextGroup: WorkGroupRow = { kind: "group", id: lastRow.id, entries: nextEntries };
      const nextWork = prevTurn.work.slice();
      nextWork[nextWork.length - 1] = nextGroup;
      const nextRows = previous.rows.slice();
      nextRows[lastRowIdx] = nextGroup;
      const nextTurns = previous.turns.slice();
      nextTurns[lastTurnIdx] = { ...prevTurn, work: nextWork };
      return {
        items,
        running,
        rows: nextRows,
        turns: nextTurns,
        settledTurns: previous.settledTurns,
        turnItemStarts: previous.turnItemStarts,
        turnRowStarts: previous.turnRowStarts,
      };
    }

    if (nextLast.kind === "reasoning" && lastRow === prevLast) {
      if (prevTurn.tail.length > 0 && prevTurn.tail[prevTurn.tail.length - 1] === prevLast) {
        const nextTail = prevTurn.tail.slice();
        nextTail[nextTail.length - 1] = nextLast;
        const nextRows = previous.rows.slice();
        nextRows[lastRowIdx] = nextLast;
        const nextTurns = previous.turns.slice();
        nextTurns[lastTurnIdx] = { ...prevTurn, tail: nextTail };
        return {
          items,
          running,
          rows: nextRows,
          turns: nextTurns,
          settledTurns: previous.settledTurns,
          turnItemStarts: previous.turnItemStarts,
          turnRowStarts: previous.turnRowStarts,
        };
      }
      if (prevTurn.tail.length === 0 && prevTurn.work[prevTurn.work.length - 1] === prevLast) {
        const nextWork = prevTurn.work.slice();
        nextWork[nextWork.length - 1] = nextLast;
        const nextRows = previous.rows.slice();
        nextRows[lastRowIdx] = nextLast;
        const nextTurns = previous.turns.slice();
        nextTurns[lastTurnIdx] = { ...prevTurn, work: nextWork };
        return {
          items,
          running,
          rows: nextRows,
          turns: nextTurns,
          settledTurns: previous.settledTurns,
          turnItemStarts: previous.turnItemStarts,
          turnRowStarts: previous.turnRowStarts,
        };
      }
    }

    if (
      nextLast.kind === "subagent" &&
      lastRow === prevLast &&
      prevTurn.work[prevTurn.work.length - 1] === prevLast
    ) {
      const nextWork = prevTurn.work.slice();
      nextWork[nextWork.length - 1] = nextLast;
      const nextRows = previous.rows.slice();
      nextRows[lastRowIdx] = nextLast;
      const nextTurns = previous.turns.slice();
      nextTurns[lastTurnIdx] = { ...prevTurn, work: nextWork };
      return {
        items,
        running,
        rows: nextRows,
        turns: nextTurns,
        settledTurns: previous.settledTurns,
        turnItemStarts: previous.turnItemStarts,
        turnRowStarts: previous.turnRowStarts,
      };
    }

    return undefined;
  }

  // Case 2: Appending one new item at the end of the active turn.
  if (items.length === prevItems.length + 1 && firstDiff === prevItems.length) {
    const nextLast = items[firstDiff]!;
    if (
      (nextLast.kind === "tool" || nextLast.kind === "reasoning") &&
      lastRow.kind === "group" &&
      prevTurn.tail.length === 0 &&
      prevTurn.work[prevTurn.work.length - 1] === lastRow
    ) {
      const nextEntries = lastRow.entries.slice();
      nextEntries.push(nextLast);
      const nextGroup: WorkGroupRow = { kind: "group", id: lastRow.id, entries: nextEntries };
      const nextWork = prevTurn.work.slice();
      nextWork[nextWork.length - 1] = nextGroup;
      const nextRows = previous.rows.slice();
      nextRows[lastRowIdx] = nextGroup;
      const nextTurns = previous.turns.slice();
      nextTurns[lastTurnIdx] = { ...prevTurn, work: nextWork };
      return {
        items,
        running,
        rows: nextRows,
        turns: nextTurns,
        settledTurns: previous.settledTurns,
        turnItemStarts: previous.turnItemStarts,
        turnRowStarts: previous.turnRowStarts,
      };
    }

    if (nextLast.kind === "assistant" && prevTurn.tail.length === 0) {
      const nextRows = previous.rows.slice();
      nextRows.push(nextLast);
      const nextTurns = previous.turns.slice();
      nextTurns[lastTurnIdx] = { ...prevTurn, tail: [nextLast] };
      return {
        items,
        running,
        rows: nextRows,
        turns: nextTurns,
        settledTurns: previous.settledTurns,
        turnItemStarts: previous.turnItemStarts,
        turnRowStarts: previous.turnRowStarts,
      };
    }
  }

  return undefined;
}

/**
 * Incrementally derive grouped `rows` and `turns` from `items` and `running`,
 * reusing unchanged prefix `TurnBlock` and `TimelineRow` object identities so
 * streaming tokens in the active turn do O(1) work over historical turns and
 * allow `memo(TurnSection)` to skip every settled turn.
 */
export function deriveTurns(
  previous: DerivedTurns | null,
  items: TimelineItem[],
  running: boolean,
): DerivedTurns {
  if (previous !== null && previous.items === items && previous.running === running) {
    return previous;
  }

  if (previous !== null && previous.turns.length > 0 && items.length > 0) {
    const prevItems = previous.items;
    const minLen = Math.min(prevItems.length, items.length);
    const hinted = getTimelineDiffIndex(items, prevItems);
    let firstDiff: number;
    if (hinted !== undefined) {
      firstDiff = Math.min(hinted, minLen);
    } else {
      firstDiff = 0;
      while (firstDiff < minLen && prevItems[firstDiff] === items[firstDiff]) firstDiff += 1;
    }

    const tailFast = tryTailUpdate(previous, items, running, firstDiff);
    if (tailFast !== undefined) return tailFast;

    // A prefix turn `k` is completely invariant when `k + 1` exists and the first item of
    // turn `k + 1` is also unchanged (`turnItemStarts[k + 1] < firstDiff`), guaranteeing
    // `cutAt`, `work`, `tail`, and `running` (always false for non-final turns) cannot change.
    const prevStarts = previous.turnItemStarts;
    let keepCount = 0;
    while (keepCount + 1 < prevStarts.length && prevStarts[keepCount + 1]! < firstDiff) {
      keepCount += 1;
    }
    // If the suffix begins at a `steer` block, step back to its originating `user` turn
    // so `origin` and `cutAt` are computed identically to a full pass.
    while (keepCount > 0 && items[prevStarts[keepCount]!]?.kind === "steer") {
      keepCount -= 1;
    }

    if (keepCount > 0) {
      const suffixItemStart = prevStarts[keepCount]!;
      const suffixRowStart = previous.turnRowStarts[keepCount]!;
      const suffixItems = items.slice(suffixItemStart);
      const prevSuffixRows = previous.rows.slice(suffixRowStart);
      const suffixRows = keepGroups(prevSuffixRows, groupTimeline(suffixItems));
      const suffixTurns = splitTurns(suffixRows, running);
      const { turnItemStarts: suffixItemStarts, turnRowStarts: suffixRowStarts } = collectTurnStarts(
        suffixItems,
        suffixRows,
        suffixItemStart,
        suffixRowStart,
      );

      const rows = previous.rows.slice(0, suffixRowStart);
      for (const row of suffixRows) rows.push(row);

      const turns = previous.turns.slice(0, keepCount);
      for (const turn of suffixTurns) turns.push(turn);

      const turnItemStarts = previous.turnItemStarts.slice(0, keepCount);
      for (const s of suffixItemStarts) turnItemStarts.push(s);

      const turnRowStarts = previous.turnRowStarts.slice(0, keepCount);
      for (const s of suffixRowStarts) turnRowStarts.push(s);

      const settledTurns =
        keepCount === previous.turns.length - 1 && suffixTurns.length === 1
          ? previous.settledTurns
          : settledSlice(turns);

      return { items, running, rows, turns, settledTurns, turnItemStarts, turnRowStarts };
    }
  }

  const rows = keepGroups(previous?.rows ?? [], groupTimeline(items));
  const turns = splitTurns(rows, running);
  const { turnItemStarts, turnRowStarts } = collectTurnStarts(items, rows, 0, 0);
  return { items, running, rows, turns, settledTurns: settledSlice(turns), turnItemStarts, turnRowStarts };
}

export function inputString(input: unknown, keys: string[]): string | undefined {
  if (typeof input !== "string" || input === "") {
    if (input === null || typeof input !== "object") return undefined;
    const record = input as Record<string, unknown>;
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value) return value;
      if (Array.isArray(value) && value.length > 0) return value.join(" ");
    }
    return undefined;
  }
  return input;
}

/** Where the chat runs, so tool rows can show paths relative to it. */
export interface PathBase {
  cwd?: string;
  home?: string;
}

/** A path as the user would say it: relative to the project, else under ~. */
export function shortPath(path: string, base: PathBase): string {
  const cwd = base.cwd?.replace(/[\\/]+$/, "");
  if (cwd && (path.startsWith(`${cwd}/`) || path.startsWith(`${cwd}\\`))) return path.slice(cwd.length + 1);
  const home = base.home?.replace(/[\\/]+$/, "");
  if (home && (path.startsWith(`${home}/`) || path.startsWith(`${home}\\`))) return `~${path.slice(home.length)}`;
  return path;
}

/** An MCP tool's server and tool, from Claude's `mcp__server__tool` names. */
function mcpParts(name: string): { server: string; tool: string } | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { server: match[1]!, tool: match[2]!.replace(/_/g, " ") } : undefined;
}

/**
 * One-line detail for a tool row: command, path, pattern, or whatever fits.
 * Paths are shortened against `base` when one is given.
 */
export function toolDetail(item: ToolItem, base: PathBase = {}): string {
  // A patch is named by the files it touches, over any title it came with.
  const changed = changePaths(item);
  if (changed.length > 0) return changed.map((path) => shortPath(path, base)).join(", ");
  // A visualization by its title, not its server and tool.
  if (isVizTool(item.name)) return inputString(vizArguments(item.input), ["title"]) ?? "";
  if (isSiteTool(item.name)) return inputString(vizArguments(item.input), ["title"]) ?? "";
  const klein = kleinTool(item.name, item.title);
  if (klein !== undefined) return kleinToolDetail(klein, vizArguments(item.input));
  if (item.title !== undefined && item.title !== "") return shortPath(item.title, base);
  // An MCP call is best named by its server and tool; its input is anyone's guess.
  const mcp = item.toolKind === "mcp" ? mcpParts(item.name) : undefined;
  if (mcp !== undefined) return `${mcp.server} · ${mcp.tool}`;
  const command = inputString(item.input, ["command", "cmd"]);
  if (command !== undefined) return command;
  const path = inputString(item.input, ["path", "file_path", "notebook_path"]);
  if (path !== undefined) return shortPath(path, base);
  return inputString(item.input, ["pattern", "query", "url", "skill", "description"]) ?? "";
}

const CHECKING = { test: "Running tests", lint: "Running lint", typecheck: "Checking types" } as const;

/** The last part of a path: the row beneath has the rest. */
function fileName(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== "") ?? path;
}

/** What a running turn is doing right now, in plain words for its one line: "Running tests", "Editing total.ts". */
export function currentStep(rows: readonly TimelineRow[], base: PathBase = {}): string | undefined {
  const row = rows[rows.length - 1];
  // Calls made side by side finish in any order: one still going is the step.
  const entry = row?.kind === "group"
    ? row.entries.findLast((call) => call.kind === "tool" && call.status === "running") ?? row.entries[row.entries.length - 1]
    : row;
  if (entry?.kind === "reasoning" && entry.streaming) return "Thinking";
  if (entry?.kind === "assistant" && entry.streaming) return "Writing";
  if (entry?.kind === "subagent" && entry.status === "running") {
    const type = entry.workflow?.type;
    return type === "swarm" ? "Running a swarm" : type === "workflow" ? "Running a workflow" : type === "ultra" ? "Running agents" : "Running an agent";
  }
  if (entry?.kind !== "tool" || entry.status !== "running") return undefined;
  // "Using the Browser" is the whole step; the row beneath says what for.
  if (kleinTool(entry.name, entry.title) !== undefined) return entryAction(entry);
  if (entry.toolKind === "shell") {
    const check = checkIn(toolCommand(entry));
    if (check !== undefined) return CHECKING[check];
    // Claude says what a command is for.
    const purpose = inputString(entry.input, ["description"]);
    if (typeof entry.input === "object" && purpose !== undefined) return purpose.split("\n", 1)[0];
  }
  const files = changePaths(entry);
  const detail = files.length > 1 ? `${files.length} files` : toolDetail(entry, base);
  const named = files.length <= 1 && (entry.toolKind === "file_edit" || entry.toolKind === "file_read") ? fileName(detail) : detail;
  // The line is one step, not the whole script: the row beneath has the rest.
  return [entryAction(entry), named.split("\n", 1)[0]].filter(Boolean).join(" ");
}

/** The agent's latest finished words in a turn's work: they stay in view while the steps after them are folded. */
export function latestWords(work: readonly TimelineRow[]): AssistantItem | undefined {
  return work.findLast((row): row is AssistantItem => row.kind === "assistant" && row.text.trim() !== "");
}

/** Every file a multi-file patch touches (Codex's fileChange `changes`), in order. */
export function changePaths(item: ToolItem): string[] {
  if (item.toolKind !== "file_edit" || item.input === null || typeof item.input !== "object") return [];
  const changes = (item.input as Record<string, unknown>)["changes"];
  if (!Array.isArray(changes)) return [];
  return changes.flatMap((change) => {
    const path = change !== null && typeof change === "object" ? (change as Record<string, unknown>)["path"] : undefined;
    return typeof path === "string" && path !== "" ? [path] : [];
  });
}

/** A shell call's command, from its input first: a title may only describe it (OpenCode's bash). */
export function toolCommand(item: ToolItem): string {
  return inputString(item.input, ["command", "cmd"]) ?? toolDetail(item);
}

/** A plan the agent proposed for approval (Claude's ExitPlanMode), as written. */
export function toolPlan(item: ToolItem): string | undefined {
  return item.name === "ExitPlanMode" ? inputString(item.input, ["plan"]) : undefined;
}

/**
 * O(1) check mirroring `extraInput(item) !== ""` without calling `JSON.stringify`
 * so collapsed tool rows never serialize large payloads just to know if they expand.
 */
export function hasExtraInput(item: ToolItem): boolean {
  if (item.input === undefined || item.input === null) return false;
  if (typeof item.input === "object" && !Array.isArray(item.input)) {
    const detail = toolDetail(item);
    const title = item.title;
    for (const value of Object.values(item.input)) {
      if (!(typeof value === "string" && (value === detail || value === title))) return true;
    }
    return false;
  }
  return true;
}

/**
 * A call's input as JSON, unless all it holds is what the row already says
 * (a Read's path, a search's pattern): then there's nothing more to show.
 */
export function extraInput(item: ToolItem): string {
  if (!hasExtraInput(item)) return "";
  return JSON.stringify(item.input, null, 2);
}

/**
 * O(1) check mirroring `editDiffs(input) !== undefined` without running
 * `wholeHunk()` / line-splitting huge files while a tool row is collapsed.
 */
export function hasEditDiffs(input: unknown): boolean {
  if (input === null || typeof input !== "object") return false;
  const record = input as Record<string, unknown>;
  if (typeof record["diff"] === "string" && isPatch(record["diff"])) return true;
  if (typeof record["old_string"] === "string" && typeof record["new_string"] === "string") return true;
  if (Array.isArray(record["edits"])) {
    for (const edit of record["edits"]) {
      if (edit === null || typeof edit !== "object") continue;
      const { old_string: before, new_string: after } = edit as Record<string, unknown>;
      if (typeof before === "string" && typeof after === "string") return true;
    }
    return false;
  }
  if (typeof record["content"] === "string" && typeof record["file_path"] === "string") return true;
  if (Array.isArray(record["changes"])) {
    for (const change of record["changes"]) {
      if (change === null || typeof change !== "object") continue;
      const { diff, kind } = change as Record<string, unknown>;
      if (typeof diff !== "string" || diff === "") continue;
      if (isPatch(diff)) return true;
      const type = kind !== null && typeof kind === "object" ? (kind as Record<string, unknown>)["type"] : undefined;
      if (type === "add" || type === "delete") return true;
    }
    return false;
  }
  return false;
}

export interface EditDiff {
  /** The file, for a patch that touches several. */
  path?: string;
  patch: string;
  /** False when the hunks were made from before/after text and their line numbers would be made up. */
  numbered: boolean;
}

/**
 * A file-edit tool's own before/after, as patches: Claude's Edit and
 * MultiEdit (old_string → new_string), Write (all new), and providers that
 * put unified diffs on the call, one per file. Undefined when the input has
 * none of these.
 */
export function editDiffs(input: unknown): EditDiff[] | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  if (typeof record["diff"] === "string" && isPatch(record["diff"])) {
    return [{ patch: record["diff"], numbered: true }];
  }
  if (typeof record["old_string"] === "string" && typeof record["new_string"] === "string") {
    return [{ patch: wholeHunk(record["old_string"], record["new_string"]).join("\n"), numbered: false }];
  }
  if (Array.isArray(record["edits"])) {
    const out: string[] = [];
    for (const edit of record["edits"]) {
      if (edit === null || typeof edit !== "object") continue;
      const { old_string: before, new_string: after } = edit as Record<string, unknown>;
      if (typeof before === "string" && typeof after === "string") out.push(...wholeHunk(before, after));
    }
    return out.length > 0 ? [{ patch: out.join("\n"), numbered: false }] : undefined;
  }
  if (typeof record["content"] === "string" && typeof record["file_path"] === "string") {
    return [{ patch: wholeHunk("", record["content"]).join("\n"), numbered: false }];
  }
  if (Array.isArray(record["changes"])) {
    const diffs = record["changes"].flatMap((change): EditDiff[] => {
      if (change === null || typeof change !== "object") return [];
      const { path, diff, kind } = change as Record<string, unknown>;
      if (typeof diff !== "string" || diff === "") return [];
      const file = typeof path === "string" ? { path } : {};
      if (isPatch(diff)) return [{ ...file, patch: diff, numbered: true }];
      // Codex gives an added or deleted file's content, not a diff of it. The
      // whole file's hunk does start at line 1, so its numbers are real.
      const type = kind !== null && typeof kind === "object" ? (kind as Record<string, unknown>)["type"] : undefined;
      if (type === "add") return [{ ...file, patch: wholeHunk("", diff).join("\n"), numbered: true }];
      if (type === "delete") return [{ ...file, patch: wholeHunk(diff, "").join("\n"), numbered: true }];
      return [];
    });
    return diffs.length > 0 ? diffs : undefined;
  }
  return undefined;
}

/** Whether text is a unified diff, rather than a file's content. */
export function isPatch(text: string): boolean {
  return /^@@ -\d/m.test(text);
}

/**
 * One hunk replacing `before` with `after`, every line prefixed. An empty
 * side counts from line 0, as in a real patch, so a whole new or deleted
 * file's hunk carries true numbers.
 */
export function wholeHunk(before: string, after: string): string[] {
  const lines = (text: string, sign: string) =>
    text === "" ? [] : text.replace(/\n$/, "").split("\n").map((line) => `${sign}${line}`);
  const removed = lines(before, "-");
  const added = lines(after, "+");
  const start = (count: number) => (count > 0 ? 1 : 0);
  return [`@@ -${start(removed.length)},${removed.length} +${start(added.length)},${added.length} @@`, ...removed, ...added];
}

/**
 * Prefer the protocol's report; fall back to the subagent's last message.
 * `from` is the message the report repeats, which the steps then leave out.
 */
export function subagentSummary(item: SubagentItem): { text: string; from?: string } | undefined {
  let last: AssistantItem | undefined;
  for (let i = item.items.length - 1; i >= 0 && last === undefined; i -= 1) {
    const child = item.items[i];
    if (child !== undefined && child.kind === "assistant" && child.text) last = child;
  }
  const text = item.summary !== undefined && item.summary !== "" ? item.summary : last?.text;
  if (text === undefined) return undefined;
  return last !== undefined && last.text.trim() === text.trim() ? { text, from: last.id } : { text };
}

/** A thought's one-line gist: its leading **heading** where it has one (Codex summaries), else its first line. */
export function thoughtHeadline(text: string): string {
  const first = text.trim().split("\n", 1)[0] ?? "";
  const heading = /^\*\*(.+?)\*\*/.exec(first)?.[1] ?? first.replace(/^#+\s*/, "");
  return heading.trim();
}

function isWebQuery(item: ToolItem): boolean {
  if (item.input === null || typeof item.input !== "object") return false;
  const query = (item.input as Record<string, unknown>).query;
  return typeof query === "string" && query !== "";
}

/** Leading verb for a single tool row, tensed by whether it is still running. */
export function entryAction(item: ToolItem): string {
  const running = item.status === "running";
  if (isVizTool(item.name)) return running ? (item.name.endsWith("show_media") ? "Showing" : "Drawing") : item.status === "error" ? "Couldn't show" : "Showed";
  if (isSiteTool(item.name)) return running ? "Publishing" : item.status === "error" ? "Couldn't publish" : "Published";
  const klein = kleinTool(item.name, item.title);
  if (klein !== undefined) return `${running ? "Using" : "Used"} ${klein.place}`;
  switch (item.toolKind) {
    case "shell":
      return running ? "Running" : "Ran";
    case "file_read":
      return running ? "Reading" : "Read";
    case "file_edit":
      // A failed edit changed nothing; its error says why.
      return running ? "Editing" : item.status === "error" ? "Couldn't edit" : "Edited";
    case "search":
      return running ? "Searching for" : "Searched for";
    case "web":
      if (isWebQuery(item)) return running ? "Searching the web for" : "Searched the web for";
      return running ? "Fetching" : "Fetched";
    case "mcp":
      return running ? "Using" : "Used";
    case "task":
      return running ? "Running agent" : "Ran agent";
    default: {
      const label = TOOL_LABELS[item.name];
      return label !== undefined ? label[running ? 0 : 1] : item.name;
    }
  }
}

/** Readable verbs for agent bookkeeping tools that would otherwise show their raw names. */
const TOOL_LABELS: Record<string, [running: string, done: string]> = {
  TodoWrite: ["Updating todos", "Updated todos"],
  TaskCreate: ["Adding a task", "Added a task"],
  TaskUpdate: ["Updating a task", "Updated a task"],
  TaskList: ["Checking tasks", "Checked tasks"],
  TaskGet: ["Checking a task", "Checked a task"],
  ExitPlanMode: ["Proposing a plan", "Proposed a plan"],
  ToolSearch: ["Loading tools", "Loaded tools"],
  Skill: ["Using skill", "Used skill"],
};

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export interface GroupSummary {
  verb: string;
  rest: string;
  /** True when `rest` is a path/command that reads better in monospace. */
  mono: boolean;
}

interface Segment {
  verb: string;
  rest: string;
}

/**
 * Aggregate header for a workgroup: "Edited 2 files, explored 3 files,
 * 1 search" while settled, present-tense verbs while any entry still runs.
 * A single-tool group falls back to that tool's own action and detail.
 */
export function summarizeGroup(
  entries: WorkEntryItem[],
  running: boolean,
  base: PathBase = {},
): GroupSummary {
  const tools = entries.filter((entry): entry is ToolItem => entry.kind === "tool");

  const editedPaths = new Set<string>();
  const readPaths = new Set<string>();
  let editCount = 0;
  let readCount = 0;
  let searchCount = 0;
  let webCount = 0;
  let commandCount = 0;
  let genericCount = 0;
  /** Calls to Klein's own tools, by what they used. */
  const places = new Map<string, number>();

  for (const tool of tools) {
    const klein = kleinTool(tool.name, tool.title);
    if (klein !== undefined) {
      places.set(klein.place, (places.get(klein.place) ?? 0) + 1);
      continue;
    }
    switch (tool.toolKind) {
      case "file_edit": {
        const changed = changePaths(tool);
        if (changed.length > 0) for (const path of changed) editedPaths.add(path);
        else {
          const detail = toolDetail(tool);
          if (detail) editedPaths.add(detail);
          else editCount += 1;
        }
        break;
      }
      case "file_read": {
        const detail = toolDetail(tool);
        if (detail) readPaths.add(detail);
        else readCount += 1;
        break;
      }
      case "search":
        searchCount += 1;
        break;
      case "web":
        webCount += 1;
        break;
      case "shell":
        commandCount += 1;
        break;
      default:
        genericCount += 1;
        break;
    }
  }

  const segments: Segment[] = [];

  const edits = editedPaths.size + editCount;
  if (edits > 0) {
    segments.push({ verb: running ? "Editing" : "Edited", rest: pluralize(edits, "file") });
  }

  const explorationParts: string[] = [];
  const reads = readPaths.size + readCount;
  if (reads > 0) explorationParts.push(pluralize(reads, "file"));
  if (searchCount > 0) explorationParts.push(pluralize(searchCount, "search", "searches"));
  if (webCount > 0) explorationParts.push(pluralize(webCount, "web lookup"));
  if (explorationParts.length > 0) {
    segments.push({ verb: running ? "Exploring" : "Explored", rest: explorationParts.join(", ") });
  }

  if (commandCount > 0) {
    segments.push({ verb: running ? "Running" : "Ran", rest: pluralize(commandCount, "command") });
  }

  for (const [place, count] of places) {
    segments.push(
      running
        ? { verb: "Using", rest: place }
        : { verb: "Used", rest: count === 1 ? place : `${place} ${count} times` },
    );
  }

  if (genericCount > 0) {
    segments.push({ verb: running ? "Calling" : "Called", rest: pluralize(genericCount, "tool") });
  }

  // One call that touched several files reads as a count, like several calls.
  if (tools.length === 1 && segments.length <= 1 && changePaths(tools[0]!).length <= 1) {
    const tool = tools[0]!;
    const detail = toolDetail(tool, base);
    return {
      verb: entryAction(tool),
      rest: detail,
      mono: detail !== "" && (tool.toolKind === "shell" || tool.toolKind === "file_read" || tool.toolKind === "file_edit"),
    };
  }

  const [first, ...tail] = segments;
  if (first === undefined) return { verb: running ? "Working" : "Worked", rest: "", mono: false };
  const restParts = first.rest === "" ? [] : [first.rest];
  for (const segment of tail) {
    restParts.push(`${segment.verb.toLowerCase()} ${segment.rest}`.trim());
  }
  return { verb: first.verb, rest: restParts.join(", "), mono: false };
}
