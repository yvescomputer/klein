import { useState } from "react";
import { GitMerge, Loader2 } from "./icons/index.js";
import { Button, ItemButton } from "./controls.js";
import type { MergePreview } from "../shared/ipc.js";
import { DiffView } from "./diff.js";
import { focusComposer } from "./hooks.js";
import {
  MERGE_RAIL,
  PREFILL_EVENT,
  mergeCopy,
  mergePaths,
  mergeRows,
  mergeSignature,
  resolvePrompt,
  type PrefillDetail,
} from "./merge-graph.js";

/** Hand the composer a draft and move focus to it. */
export function requestPrefill(text: string): void {
  const detail: PrefillDetail = { text };
  window.dispatchEvent(new CustomEvent<PrefillDetail>(PREFILL_EVENT, { detail }));
  focusComposer();
}

/**
 * The worktree's branch as a graph: this chat's commits on the trunk, commits
 * that landed on the base beside it, and the conflicts between them. The
 * second lane draws up into the tip once the merge is clean.
 */
export function MergeCard({
  preview,
  busy = false,
  canAsk = false,
  compact = false,
  onMerge,
}: {
  preview: MergePreview;
  busy?: boolean;
  /** A chat can be asked to resolve; a workflow run has no composer. */
  canAsk?: boolean;
  /** The details popover: the graph and the status, without the diffs or the buttons. */
  compact?: boolean;
  onMerge?: () => void;
}) {
  const shown = compact && preview.commits.length > 5
    ? { ...preview, commits: preview.commits.slice(0, 5), omitted: preview.omitted + preview.commits.length - 5 }
    : preview;
  const copy = mergeCopy(shown);
  const rows = mergeRows(shown, Date.now());
  const join = shown.state === "clean" && !shown.dirty && shown.behind > 0;
  const paths = mergePaths(rows, join);
  // undefined: the first conflict. null: the reader closed it.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const stillThere = typeof chosen === "string" && shown.conflicts.some((conflict) => conflict.path === chosen);
  const openPath = chosen === null ? null : stillThere ? chosen : (shown.conflicts[0]?.path ?? null);
  const canMerge = onMerge !== undefined && !shown.dirty && shown.ahead > 0 && (shown.state === "clean" || shown.state === "unknown");
  const canResolve = canAsk && !shown.dirty && shown.state === "conflict";

  if (rows.length === 0) {
    return (
      <div className="merge-card merge-card-quiet">
        <p className="merge-status" data-tone={copy.tone}>
          <span className="merge-status-dot" />
          {copy.status}
        </p>
      </div>
    );
  }

  return (
    <div className="merge-card" data-compact={compact ? "true" : "false"} data-state={shown.state} data-dirty={shown.dirty ? "true" : "false"}>
      <div className="merge-graph">
        <svg
          aria-hidden="true"
          className="merge-rail"
          height={paths.height}
          key={mergeSignature(shown)}
          viewBox={`0 0 ${paths.width} ${paths.height}`}
          width={MERGE_RAIL}
        >
          {paths.trunk !== "" && <path className="merge-draw" d={paths.trunk} pathLength={1} />}
          {paths.branches.map((d, index) => (
            <path className="merge-draw merge-spur" d={d} key={index} pathLength={1} />
          ))}
          {paths.dots.map((dot, index) => (
            <circle
              className="merge-node"
              cx={dot.x}
              cy={dot.y}
              data-live={dot.tip && (copy.tone === "conflict" || copy.tone === "dirty") ? "true" : "false"}
              data-tone={dot.tone}
              key={dot.key}
              r={dot.tip ? 4 : 3.25}
              style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
            />
          ))}
        </svg>
        <ol className="merge-rows">
          {rows.map((row) => (
            <li className="merge-row" data-tone={row.tone} key={row.key}>
              <span className="merge-main">
                <span className="merge-title">{row.title}</span>
                {row.pill !== undefined && (
                  <span className="merge-pill" data-lane={row.lane}>
                    {row.pill}
                  </span>
                )}
              </span>
              {row.hash !== undefined && <span className="merge-hash">{row.hash}</span>}
              {row.age !== undefined && <span className="merge-age">{row.age}</span>}
            </li>
          ))}
        </ol>
      </div>
      <p className="merge-status" data-tone={copy.tone}>
        <span className="merge-status-dot" />
        {copy.status}
      </p>
      {copy.aside !== undefined && <p className="merge-aside">{copy.aside}</p>}
      {!compact && shown.conflicts.length > 0 && (
        <ul className="merge-conflicts">
          {shown.conflicts.map((conflict) => {
            const open = openPath === conflict.path;
            const slash = conflict.path.lastIndexOf("/");
            return (
              <li className="merge-conflict" data-open={open ? "true" : "false"} key={conflict.path}>
                <ItemButton
                  kind="disclosure"
                  aria-expanded={open}
                  className="merge-conflict-toggle"
                  onClick={() => setChosen(open ? null : conflict.path)}
                >
                  <span className="merge-conflict-name">{conflict.path.slice(slash + 1)}</span>
                  {slash > 0 && <span className="merge-conflict-dir">{conflict.path.slice(0, slash)}</span>}
                  {conflict.author !== undefined && <span className="merge-conflict-who">{conflict.author}</span>}
                </ItemButton>
                {open && conflict.patch !== "" && (
                  <>
                    <p className="merge-conflict-note">Against {shown.base}: added lines are from this branch.</p>
                    <div className="merge-conflict-diff">
                      <DiffView numbered={false} patch={conflict.patch} />
                    </div>
                  </>
                )}
                {open && conflict.patch === "" && <p className="merge-conflict-note">No text to compare in this file.</p>}
              </li>
            );
          })}
        </ul>
      )}
      {!compact && shown.conflictCount > shown.conflicts.length && (
        <p className="merge-omitted">
          {shown.conflictCount - shown.conflicts.length} more conflicting{" "}
          {shown.conflictCount - shown.conflicts.length === 1 ? "file" : "files"}.
        </p>
      )}
      {(canMerge || canResolve) && (
        <div className="merge-actions">
          {canResolve && (
            <Button onClick={() => requestPrefill(resolvePrompt(shown))}>
              Resolve conflicts
            </Button>
          )}
          {canMerge && (
            <Button disabled={busy} onClick={() => onMerge?.()}>
              {busy ? <Loader2 className="spin" size={12} /> : <GitMerge size={12} />}
              Merge into {shown.base}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
