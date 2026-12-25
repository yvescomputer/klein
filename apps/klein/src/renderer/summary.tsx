import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, X } from "./icons/index.js";
import { IconButton } from "./controls.js";
import type { ReplySummary } from "../shared/ipc.js";
import { textModelLabel } from "../shared/text-model.js";

/** Replies shorter than this read faster than their summary would arrive. */
export const SUMMARY_MIN_CHARS = 600;

/** What the TL;DR button is doing for one reply: nothing, asking, or a failure to show. */
export type SummaryRequest = { state: "idle" } | { state: "asking" } | { state: "failed"; error: string };

/**
 * Asks for a reply's summary and hands it to `onSummary` (which keeps it on
 * the timeline). The request outlives nothing: a reply that unmounts while
 * the text model reads it drops the answer.
 */
export function useReplySummary(
  text: string,
  onSummary: ((summary: ReplySummary | undefined) => void) | undefined,
): { request: SummaryRequest; summarize: () => void; dismiss: () => void } {
  const [request, setRequest] = useState<SummaryRequest>({ state: "idle" });
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const summarize = useCallback(() => {
    if (onSummary === undefined) return;
    setRequest({ state: "asking" });
    window.klein.summarizeReply(text).then(
      (summary) => {
        if (!mounted.current) return;
        setRequest({ state: "idle" });
        onSummary(summary);
      },
      (error: unknown) => {
        if (!mounted.current) return;
        const message = error instanceof Error ? error.message : String(error);
        // Electron prefixes what crosses IPC with where it came from.
        setRequest({ state: "failed", error: message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") });
      },
    );
  }, [text, onSummary]);
  const dismiss = useCallback(() => {
    setRequest({ state: "idle" });
    onSummary?.(undefined);
  }, [onSummary]);
  return { request, summarize, dismiss };
}

/**
 * A reply boiled down, under it: the one sentence first and largest, then
 * whichever of the key numbers, takeaways or a small table the model found
 * worth adding. While it's asked for, a shimmer holds its place.
 */
export function SummaryCard({
  summary,
  request,
  onRegenerate,
  onDismiss,
}: {
  summary: ReplySummary | undefined;
  request: SummaryRequest;
  onRegenerate: () => void;
  onDismiss: () => void;
}) {
  const asking = request.state === "asking";
  return (
    <section aria-busy={asking} aria-label="Summary" className="reply-summary" data-state={asking ? "asking" : request.state === "failed" ? "failed" : "ready"}>
      <header className="reply-summary-head">
        <span className="reply-summary-label">TL;DR</span>
        <span className="reply-summary-by">
          {asking ? "Reading the reply…" : summary !== undefined ? textModelLabel(summary.model) : ""}
        </span>
        <span className="reply-summary-actions">
          {!asking && (
            <IconButton size="xs" aria-label="Summarize again" onClick={onRegenerate} title="Summarize again">
              <RotateCcw size={12} />
            </IconButton>
          )}
          <IconButton size="xs" aria-label="Close summary" onClick={onDismiss} title="Close">
            <X size={14} />
          </IconButton>
        </span>
      </header>
      {asking ? (
        <div aria-hidden="true" className="reply-summary-shimmer">
          <span />
          <span />
        </div>
      ) : request.state === "failed" ? (
        <p className="reply-summary-error" role="alert">{request.error}</p>
      ) : summary !== undefined ? (
        <SummaryBody summary={summary} />
      ) : null}
    </section>
  );
}

function SummaryBody({ summary }: { summary: ReplySummary }) {
  return (
    <>
      <p className="reply-summary-tldr">{summary.tldr}</p>
      {summary.stats !== undefined && (
        <div className="reply-summary-stats">
          {summary.stats.map((stat, index) => (
            <div className="reply-summary-stat" data-tone={stat.tone} key={index}>
              <span className="reply-summary-value">{stat.value}</span>
              <span className="reply-summary-stat-label">{stat.label}</span>
            </div>
          ))}
        </div>
      )}
      {summary.points !== undefined && (
        <ul className="reply-summary-points">
          {summary.points.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ul>
      )}
      {summary.table !== undefined && (
        <div className="reply-summary-table">
          <table>
            <thead>
              <tr>
                {summary.table.columns.map((column, index) => (
                  <th key={index}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {summary.table.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td key={column}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
