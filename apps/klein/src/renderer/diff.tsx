import { memo, useContext, useMemo, useState } from "react";
import { useWhole } from "./bodies.js";
import {
  ChevronRight,
  ExternalLink,
  FileDiff as FileDiffIcon,
  FileMinus,
  FilePlus,
  FileSymlink,
  Loader2,
} from "./icons/index.js";
import { Button, IconButton, ItemButton } from "./controls.js";
import type { FileDiff } from "../shared/ipc.js";
import type { TimelineItem } from "./timeline.js";
import { revealId, ShowCallContext, useReveal } from "./find-reveal.js";
import { testFact, wantsTests, type TestFact, type TestRun } from "./turn-result.js";

/** Rows a list of changed files renders; a vendored tree with no .gitignore can change thousands. */
export const MAX_ROWS = 400;

/** Lines rendered per file before a "show more"; a huge diff shouldn't stall the thread. */
const LINE_BUDGET = 1_200;

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk" | "meta";
  text: string;
  oldNo?: number;
  newNo?: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;
const HUNK_POS = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/;
const OLD_MODE_RE = /^old mode (\S+)/m;
const NEW_MODE_RE = /^new mode (\S+)/m;
const RENAME_FROM_RE = /^rename from (.+)$/m;
const EMPTY_ADD_RE = /^(?:new file mode|--- \/dev\/null$)/m;
const EMPTY_DEL_RE = /^(?:deleted file mode|\+\+\+ \/dev\/null$)/m;
const DELETED_DEV_NULL_RE = /^\+\+\+ \/dev\/null$/m;

/** A unified patch as numbered rows, headers dropped; a git patch over several files reads as one run. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  const len = patch.length;
  if (len === 0) return lines;
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  let pos = 0;
  while (pos < len) {
    let end = patch.indexOf("\n", pos);
    if (end === -1) end = len;
    const ch = patch.charCodeAt(pos);
    // '@' (64): possible hunk header `@@ -old +new @@`
    if (ch === 64 && pos + 2 < end && patch.charCodeAt(pos + 1) === 64 && patch.charCodeAt(pos + 2) === 32) {
      const line = patch.slice(pos, end);
      const hunk = HUNK_HEADER.exec(line);
      if (hunk) {
        oldNo = Number(hunk[1]);
        newNo = Number(hunk[2]);
        inHunk = true;
        lines.push({ kind: "hunk", text: line });
        pos = end + 1;
        continue;
      }
    }
    // 'd' (100): next file's `diff ` header resets hunk state.
    if (ch === 100 && patch.startsWith("diff ", pos)) {
      inHunk = false;
      pos = end + 1;
      continue;
    }
    if (inHunk && end > pos) {
      if (ch === 43 /* '+' */) {
        lines.push({ kind: "add", text: patch.slice(pos + 1, end), newNo });
        newNo += 1;
      } else if (ch === 45 /* '-' */) {
        lines.push({ kind: "del", text: patch.slice(pos + 1, end), oldNo });
        oldNo += 1;
      } else if (ch === 32 /* ' ' */) {
        lines.push({ kind: "ctx", text: patch.slice(pos + 1, end), oldNo, newNo });
        oldNo += 1;
        newNo += 1;
      } else if (ch === 92 /* '\\' */) {
        lines.push({ kind: "meta", text: patch.slice(pos + 2, end) });
      }
    }
    pos = end + 1;
  }
  return lines;
}

/**
 * Whether a patch's hunks say where they are. One made from an edit's
 * before/after text claims line 1 (or 0) for every hunk; a real one that
 * starts at the top loses nothing by being read the same way. A whole new
 * file (or one the patch deletes) is the exception: its hunk truly spans
 * the file from line 1.
 */
export function patchHasPositions(patch: string): boolean {
  let deleted: boolean | undefined;
  let searchFrom = 0;
  while (searchFrom < patch.length) {
    const at = patch.indexOf("@@ -", searchFrom);
    if (at < 0) return false;
    if (at === 0 || patch.charCodeAt(at - 1) === 10) {
      let end = patch.indexOf("\n", at);
      if (end < 0) end = patch.length;
      const hunk = HUNK_POS.exec(patch.slice(at, end));
      if (hunk) {
        if (Number(hunk[1]) > 1 || Number(hunk[3]) > 1) return true;
        if (hunk[1] === "0" && hunk[2] === "0" && hunk[3] === "1") return true;
        if (hunk[3] === "0" && hunk[4] === "0") {
          deleted ??= DELETED_DEV_NULL_RE.test(patch);
          if (deleted) return true;
        }
      }
      searchFrom = end + 1;
    } else {
      searchFrom = at + 4;
    }
  }
  return false;
}

/**
 * What a patch's header says that no hunk shows: a mode change, a rename
 * with nothing else to it, an empty file coming or going.
 */
export function patchNote(patch: string): string | undefined {
  const hunkAt = patch.startsWith("@@") ? 0 : patch.indexOf("\n@@");
  const hunks = hunkAt >= 0;
  const header = hunkAt === 0 ? "" : hunkAt > 0 ? patch.slice(0, hunkAt + 1) : patch;
  const oldMode = OLD_MODE_RE.exec(header)?.[1];
  const newMode = NEW_MODE_RE.exec(header)?.[1];
  if (oldMode !== undefined && newMode !== undefined) {
    const executable = (mode: string) => (Number.parseInt(mode, 8) & 0o111) !== 0;
    const change =
      executable(newMode) && !executable(oldMode)
        ? " (now executable)"
        : executable(oldMode) && !executable(newMode)
          ? " (no longer executable)"
          : "";
    return `Mode changed ${oldMode} → ${newMode}${change}.`;
  }
  if (hunks) return undefined;
  const from = RENAME_FROM_RE.exec(header)?.[1];
  if (from !== undefined) return `Renamed from ${from}; contents unchanged.`;
  if (EMPTY_ADD_RE.test(header)) return "Empty file added.";
  if (EMPTY_DEL_RE.test(header)) return "Empty file deleted.";
  return undefined;
}

export const DiffView = memo(function DiffView({
  patch,
  numbered = true,
  findId,
}: {
  patch: string;
  /** False for hunks made from before/after text: no made-up line numbers, and no headers. */
  numbered?: boolean;
  /** The diff's segment for find in chat (its lines, as `patchSearchText` reads them). */
  findId?: string | undefined;
}) {
  const lines = useMemo(() => parsePatch(patch), [patch]);
  const note = useMemo(() => patchNote(patch), [patch]);
  const [limit, setLimit] = useState(LINE_BUDGET);
  // A match past the lines drawn so far draws on, a budget at a time, to the one it's on.
  useReveal(findId !== undefined ? revealId.diff(findId) : undefined, (request) => {
    if (request.segment !== findId) return;
    let at = 0;
    let row = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.kind === "hunk") continue;
      row = index;
      at += (line.text || " ").length + 1;
      if (at > request.start) break;
    }
    setLimit((current) => (row < current ? current : (Math.floor(row / LINE_BUDGET) + 1) * LINE_BUDGET));
  });
  // A hunk header with no lines under it (an empty file) shows nothing either.
  if (!lines.some((line) => line.kind !== "hunk")) {
    return <div className="diff-empty">{note ?? "No textual changes."}</div>;
  }
  const remaining = Math.min(LINE_BUDGET, lines.length - limit);
  return (
    <div className="diff" data-find={findId} data-numbered={numbered ? "true" : "false"} role="table">
      {note !== undefined && <div className="diff-note">{note}</div>}
      {lines.slice(0, limit).map((line, index) =>
        line.kind === "hunk" ? (
          numbered ? (
            <div className="diff-hunk" key={index} role="row">
              {line.text}
            </div>
          ) : index > 0 ? (
            <div className="diff-gap" key={index} role="separator" />
          ) : null
        ) : (
          <div className="diff-line" data-kind={line.kind} key={index} role="row">
            {numbered && <span className="diff-no">{line.oldNo ?? ""}</span>}
            {numbered && <span className="diff-no">{line.newNo ?? ""}</span>}
            <span className="diff-sign">
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
            </span>
            <span className="diff-text">{line.text || " "}</span>
          </div>
        ),
      )}
      {lines.length > limit && (
        <ItemButton kind="trigger" className="diff-more" onClick={() => setLimit((current) => current + LINE_BUDGET)}>
          Show {remaining} more {remaining === 1 ? "line" : "lines"}
        </ItemButton>
      )}
    </div>
  );
});

const STATUS_ICONS = {
  added: FilePlus,
  deleted: FileMinus,
  renamed: FileSymlink,
  modified: FileDiffIcon,
};

export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="diff-stat">
      {additions > 0 && <span className="diff-stat-add">+{additions}</span>}
      {deletions > 0 && <span className="diff-stat-del">−{deletions}</span>}
    </span>
  );
}

/** One file: a header row that opens its diff, plus whatever actions the host adds. */
export const FileDiffRow = memo(function FileDiffRow({
  file,
  defaultOpen = false,
  numbered = true,
  onOpenFile,
  actions,
  changesId,
}: {
  file: FileDiff;
  defaultOpen?: boolean;
  /** False when the patch came from the agent's before/after text rather than the files. */
  numbered?: boolean;
  onOpenFile?: (path: string) => void;
  actions?: React.ReactNode;
  /** The turn's changes card this row is in: find in chat searches its path and diff, and opens it to a match. */
  changesId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useReveal(changesId !== undefined ? revealId.changeFile(changesId, file.path) : undefined, () => setOpen(true));
  const findId = changesId !== undefined ? `${changesId}:${file.path}` : undefined;
  const Icon = STATUS_ICONS[file.status];
  const slash = file.path.lastIndexOf("/");
  const name = file.path.slice(slash + 1);
  const folder = slash >= 0 ? file.path.slice(0, slash + 1) : "";
  // A saved diff past its size budget may keep no patch at all, only the note that it was cut.
  const canOpen = file.patch !== "" || file.binary === true || file.truncated === true;
  return (
    <div className="file-diff" data-open={open ? "true" : "false"} data-status={file.status}>
      <div className="file-diff-head">
        <ItemButton
          kind="disclosure"
          aria-expanded={open}
          className="file-diff-toggle"
          disabled={!canOpen}
          onClick={() => setOpen((value) => !value)}
          title={file.oldPath !== undefined ? `${file.oldPath} → ${file.path}` : file.path}
        >
          <ChevronRight className="file-diff-caret" size={12} />
          <Icon className="file-diff-icon" size={14} />
          <span className="file-diff-path" data-find={findId}>
            <span className="file-diff-folder">{folder}</span>
            <span className="file-diff-name">{name}</span>
          </span>
          <DiffStat additions={file.additions} deletions={file.deletions} />
        </ItemButton>
        {actions}
        {onOpenFile !== undefined && file.status !== "deleted" && (
          <IconButton
            size="xs"
            aria-label={`Open ${file.path}`}
            onClick={() => onOpenFile(file.path)}
            title="Open in editor"
          >
            <ExternalLink size={12} />
          </IconButton>
        )}
      </div>
      {open && (
        <div className="file-diff-body">
          {file.binary === true ? (
            <div className="diff-empty">Binary file changed.</div>
          ) : file.patch !== "" || file.truncated !== true ? (
            <DiffView findId={findId !== undefined ? `${findId}:diff` : undefined} numbered={numbered} patch={file.patch} />
          ) : null}
          {file.truncated === true && (
            <div className="diff-empty">This diff was cut short; open the file to see all of it.</div>
          )}
        </div>
      )}
    </div>
  );
});

type ChangesItem = Extract<TimelineItem, { kind: "changes" }>;

const NO_TESTS: TestFact = { text: "No test run seen", tone: "unknown", why: "Klein saw no command in this turn that it knows as a test run." };

/**
 * A turn's result under its reply: which files it touched, each expandable
 * to its diff, how the last test run on them went, the turn's undo and a door
 * into the full review.
 */
export const ChangesCard = memo(function ChangesCard({
  item: card,
  latest,
  tests,
  restoring,
  onOpenFile,
  onReview,
  onRestore,
}: {
  item: ChangesItem;
  /** The newest turn's card: its undo is a plain undo, not a rewind past later turns. */
  latest: boolean;
  /** The turn's last test run; null when it is known to have run none. */
  tests?: TestRun | null;
  /** The chat's files are being put back right now: to before this card's turn, or another's. */
  restoring?: "this" | "other";
  onOpenFile?: (path: string) => void;
  onReview?: () => void;
  onRestore?: (turnId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState(false);
  const { item, ready } = useWhole(card, open || near);
  useReveal(revealId.changes(item.id), () => setOpen(true));
  const { additions, deletions, shown, numberedByFile } = useMemo(() => {
    let add = 0;
    let del = 0;
    for (const file of item.files) {
      add += file.additions;
      del += file.deletions;
    }
    const list = item.files.length > MAX_ROWS ? item.files.slice(0, MAX_ROWS) : item.files;
    const numbered = list.map((file) => item.source === "git" || patchHasPositions(file.patch));
    return { additions: add, deletions: del, shown: list, numberedByFile: numbered };
  }, [item.files, item.source]);
  const count = item.files.length + (item.more ?? 0);
  const unlisted = count - shown.length;
  const showCall = useContext(ShowCallContext);
  // Once the files are back as they were, a run on the changed ones says nothing.
  const fact = item.reverted === true || tests === undefined ? undefined
    : tests !== null ? testFact(tests)
      : wantsTests(item.files.map((file) => file.path)) ? NO_TESTS : undefined;
  return (
    <div className="changes changes-inline" data-reverted={item.reverted ? "true" : "false"}>
      <div className="changes-head">
        <ItemButton kind="disclosure" aria-expanded={open} className="changes-toggle" onClick={() => setOpen((value) => !value)} onFocus={() => setNear(true)} onPointerEnter={() => setNear(true)}>
          <ChevronRight className="changes-caret" data-open={open ? "true" : "false"} size={12} />
          <span className="changes-title">
            {item.reverted ? "Reverted " : ""}{count} {count === 1 ? "file" : "files"}{item.reverted ? "" : " changed"}
          </span>
          <DiffStat additions={additions} deletions={deletions} />
        </ItemButton>
        {fact !== undefined && (tests && showCall !== undefined ? (
          <ItemButton
            kind="inline"
            aria-description={fact.why}
            className="changes-tests"
            data-tone={fact.tone}
            onClick={() => showCall(tests.chain, tests.itemId)}
            title={`${fact.why} Click to see the run.`}
          >
            {fact.text}
          </ItemButton>
        ) : (
          <span className="changes-tests" data-tone={fact.tone} title={fact.why}>{fact.text}</span>
        ))}
        <span className="changes-actions">
          {onReview !== undefined && (
            <Button size="sm" variant="ghost" onClick={onReview} title="See every change in this project">
              Review changes
            </Button>
          )}
          {item.restorable && !item.reverted && onRestore !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              aria-busy={restoring === "this"}
              disabled={restoring !== undefined}
              onClick={() => onRestore(item.turnId)}
              title={
                latest
                  ? "Put the files back as they were before this turn"
                  : "Put the files back as they were before this turn — later turns' changes are undone too"
              }
            >
              {restoring === "this" && <Loader2 className="spin" size={12} />}
              {restoring === "this" ? "Restoring…" : latest ? "Undo" : "Restore to before"}
            </Button>
          )}
        </span>
      </div>
      {open && ready && (
        <div className="changes-files">
          {shown.map((file, index) => (
            <FileDiffRow
              changesId={item.id}
              file={file}
              key={file.path}
              numbered={numberedByFile[index]!}
              {...(onOpenFile !== undefined ? { onOpenFile } : {})}
            />
          ))}
          {unlisted > 0 && (
            <div className="changes-note">
              {unlisted} more {unlisted === 1 ? "file" : "files"} not listed.
            </div>
          )}
          {item.source === "agent" && (
            <div className="changes-note">As reported by the agent. There was no checkpoint to compare against, so Klein can’t undo these.</div>
          )}
        </div>
      )}
    </div>
  );
});
