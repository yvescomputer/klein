import { Component, type ReactNode } from "react";
import { RotateCcw, TriangleAlert } from "./icons/index.js";
import { Button } from "./controls.js";
import { CopyButton } from "./copy-button.js";

/**
 * Keeps a render error inside the part of the window that threw. Without
 * one, React unmounts the whole tree and leaves a blank window — and a
 * packaged build has no Reload to get out of it.
 */
export class ErrorBoundary extends Component<
  { fallback: (error: Error, retry: () => void) => ReactNode; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render(): ReactNode {
    const { error } = this.state;
    return error !== null ? this.props.fallback(error, () => this.setState({ error: null })) : this.props.children;
  }
}

/** What a broken pane (or window) shows: what went wrong, a way to retry, and the error to report. */
export function CrashNotice({
  title,
  error,
  retryLabel = "Try again",
  onRetry,
}: {
  title: string;
  error: Error | string;
  retryLabel?: string;
  onRetry: () => void;
}) {
  const kind = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError" : error instanceof SyntaxError ? "SyntaxError" : "Error";
  // Keep the explanation visible locally, but never put raw stacks or
  // provider-supplied error messages on the clipboard for a bug report.
  const text = `${title} (${kind})`;
  return (
    <div className="pane-status">
      {/* Frosted, so the message reads over the backdrop like other dense text. */}
      <div className="pane-crash-card" data-scrim>
        <TriangleAlert size={16} />
        <span className="pane-error">{title}</span>
        <code className="pane-crash">{typeof error === "string" ? error : error.message}</code>
        <span className="pane-actions">
          <Button size="sm" onClick={onRetry}>
            <RotateCcw size={14} /> {retryLabel}
          </Button>
          <CopyButton label="Copy summary" text={text} size="sm" appearance="both" />
        </span>
      </div>
    </div>
  );
}
