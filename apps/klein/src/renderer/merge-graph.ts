import type { MergePreview, MergeState } from "../shared/ipc.js";

/** The composer listens for this and takes the text as its draft. */
export const PREFILL_EVENT = "klein:prefill";

export interface PrefillDetail {
  text: string;
}

/** A row of the merge graph, top to bottom. */
export type MergeTone = "branch" | "base" | "clean" | "conflict" | "dirty" | "quiet";

export interface MergeRow {
  key: string;
  /** Tip and fork sit on the trunk; a base commit sits on the other lane. */
  rail: 0 | 1;
  lane: "tip" | "fork" | "more" | "branch" | "base";
  title: string;
  /** A commit's short hash and age, each in its own column so they line up. */
  hash?: string;
  age?: string;
  pill?: string;
  tone: MergeTone;
}

export interface MergeCopy {
  status: string;
  aside?: string;
  tone: "dirty" | "conflict" | "clean" | "quiet";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(atSeconds: number, now: number): string {
  const elapsed = now - atSeconds * 1000;
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  if (elapsed < 14 * DAY) return `${Math.floor(elapsed / DAY)}d`;
  return new Date(atSeconds * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
}

function conflictsWith(preview: MergePreview): string {
  const count = preview.conflictCount;
  return `${count === 1 ? "1 conflict" : `${count} conflicts`} with ${preview.base}`;
}

/** The line under the graph, and a second one when committing still leaves a conflict. */
export function mergeCopy(preview: MergePreview): MergeCopy {
  const conflict = preview.state === "conflict" ? conflictsWith(preview) : undefined;
  if (preview.dirty) {
    return {
      status: "Commit the last changes",
      ...(conflict !== undefined ? { aside: conflict } : {}),
      tone: conflict !== undefined ? "conflict" : "dirty",
    };
  }
  if (conflict !== undefined) return { status: conflict, tone: "conflict" };
  if (preview.state === "unknown") return { status: "Couldn't check whether this merges cleanly", tone: "quiet" };
  if (preview.ahead === 0 && preview.behind > 0) {
    const count = preview.behind;
    return {
      status: `${preview.base} has this branch, and ${count} ${count === 1 ? "commit" : "commits"} since`,
      tone: "quiet",
    };
  }
  if (preview.ahead === 0) return { status: `${preview.base} already has everything on this branch`, tone: "quiet" };
  if (preview.behind > 0) return { status: `Merges cleanly into ${preview.base}`, tone: "clean" };
  return { status: `Ready to merge into ${preview.base}`, tone: "clean" };
}

function tipTitle(preview: MergePreview): string {
  if (preview.dirty) return "Uncommitted changes";
  if (preview.state === "conflict") return `Conflicts with ${preview.base}`;
  if (preview.ahead === 0) return `${preview.base} moved`;
  return `Merge into ${preview.base}`;
}

function tipTone(state: MergeState, dirty: boolean): MergeTone {
  if (state === "conflict") return "conflict";
  if (dirty) return "dirty";
  if (state === "clean") return "clean";
  return "quiet";
}

/**
 * Rows for the graph. Empty when the branch is already contained and there's
 * nothing uncommitted and nothing new on the base: the status line is enough.
 */
export function mergeRows(preview: MergePreview, now: number): MergeRow[] {
  const quiet = preview.ahead === 0 && preview.behind === 0 && !preview.dirty && preview.state !== "unknown";
  if (quiet) return [];
  const seen = { branch: false, base: false };
  // The branch's name is the panel's heading; a pill only tells the lanes apart.
  const twoLanes = preview.commits.some((commit) => commit.lane === "base");
  const commits: MergeRow[] = preview.commits.map((commit) => {
    const first = !seen[commit.lane];
    seen[commit.lane] = true;
    return {
      key: commit.hash,
      rail: commit.lane === "base" ? 1 : 0,
      lane: commit.lane,
      title: commit.subject,
      hash: commit.hash,
      age: ago(commit.at, now),
      ...(first && twoLanes ? { pill: commit.lane === "base" ? preview.base : preview.branch } : {}),
      tone: commit.lane === "base" ? "base" : "branch",
    };
  });
  return [
    {
      key: "tip",
      rail: 0,
      lane: "tip",
      title: tipTitle(preview),
      tone: tipTone(preview.state, preview.dirty),
    },
    ...commits,
    // Older than everything shown, so they sit between the last commit and the fork.
    ...(preview.omitted > 0
      ? [
          {
            key: "more",
            rail: 0 as const,
            lane: "more" as const,
            title: `${preview.omitted} earlier ${preview.omitted === 1 ? "commit" : "commits"}`,
            tone: "quiet" as const,
          },
        ]
      : []),
    { key: "fork", rail: 0, lane: "fork", title: `Cut from ${preview.base}`, tone: "quiet" },
  ];
}

/** What to ask the agent: merge the base into this branch and keep both sides. */
export function resolvePrompt(preview: MergePreview): string {
  const paths = preview.conflicts.map((conflict) => conflict.path);
  const where = paths.length === 0 ? "the conflicting files" : paths.join(", ");
  const authors = [...new Set(preview.conflicts.flatMap((conflict) => (conflict.author !== undefined ? [conflict.author] : [])))];
  const who = authors.length === 1 ? `${authors[0]} changed the same lines on ${preview.base}` : `${preview.base} changed the same lines`;
  return `Merge \`${preview.base}\` into \`${preview.branch}\` and resolve the conflicts in ${where}. ${who} while this branch was out. Keep both sides' intent.`;
}

export const MERGE_ROW = 28;
export const MERGE_RAIL = 36;
const TRUNK = 10;
const SPUR = 24;

export interface MergeDot {
  key: string;
  x: number;
  y: number;
  tone: MergeTone;
  tip: boolean;
}

export interface MergePaths {
  width: number;
  height: number;
  trunk: string;
  /** The other lane, and the curve that joins it to the tip once the merge is clean. */
  branches: string[];
  dots: MergeDot[];
}

function yOf(index: number): number {
  return index * MERGE_ROW + MERGE_ROW / 2;
}

function curve(fromX: number, toX: number, y: number): string {
  const mid = (fromX + toX) / 2;
  return `M ${fromX} ${y} C ${mid} ${y}, ${mid} ${y}, ${toX} ${y}`;
}

/**
 * The trunk, and a second lane for commits that landed on the base. `join`
 * draws that lane up into the tip: the merge is clean, so the lines meet.
 */
export function mergePaths(rows: readonly MergeRow[], join: boolean): MergePaths {
  const height = Math.max(rows.length, 1) * MERGE_ROW;
  const trunk = rows.length > 1 ? `M ${TRUNK} ${yOf(0)} L ${TRUNK} ${yOf(rows.length - 1)}` : "";
  const branches: string[] = [];
  let runStart: number | null = null;
  const flush = (end: number) => {
    if (runStart === null) return;
    const top = yOf(runStart);
    const bottom = yOf(end);
    if (end === runStart) branches.push(curve(TRUNK, SPUR, top));
    else {
      branches.push(`M ${SPUR} ${top} L ${SPUR} ${bottom}`);
      branches.push(curve(TRUNK, SPUR, bottom));
    }
    if (join) {
      const tip = yOf(0);
      const midY = (top + tip) / 2;
      branches.push(`M ${SPUR} ${top} C ${SPUR} ${midY}, ${TRUNK} ${midY}, ${TRUNK} ${tip}`);
    }
    runStart = null;
  };
  rows.forEach((row, index) => {
    if (row.rail === 1) {
      if (runStart === null) runStart = index;
      return;
    }
    if (runStart !== null) flush(index - 1);
  });
  if (runStart !== null) flush(rows.length - 1);
  return {
    width: MERGE_RAIL,
    height,
    trunk,
    branches,
    // The elided commits get no dot: the bare stretch of line stands for them.
    dots: rows.flatMap((row, index) =>
      row.lane === "more"
        ? []
        : [{ key: row.key, x: row.rail === 1 ? SPUR : TRUNK, y: yOf(index), tone: row.tone, tip: row.lane === "tip" }],
    ),
  };
}

/** Changes when the picture does, so the line draws again only then. */
export function mergeSignature(preview: MergePreview): string {
  return `${preview.state}:${preview.dirty ? "d" : ""}:${preview.commits.map((commit) => commit.hash).join(",")}`;
}
