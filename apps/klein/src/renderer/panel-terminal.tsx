import { Eraser, ExternalLink, RotateCcw, SquareTerminal } from "./icons/index.js";
import { useEffect, useRef } from "react";
import type { TerminalDestination } from "../shared/machines.js";
import { Button, IconButton } from "./controls.js";
import { cleanMessage } from "./machine-status.js";
import { useTerminal, type TerminalCache } from "./terminal.js";

export default function PanelTerminal({ destination, cache, autoFocus, onError }: {
  destination: TerminalDestination;
  cache: TerminalCache;
  autoFocus: boolean;
  onError: (message: string) => void;
}) {
  const { shell, end, terminal, clear, viewport, events, retry } = useTerminal(destination, { cache });
  const focus = useRef(autoFocus);
  useEffect(() => {
    const term = terminal.current;
    term?.textarea?.setAttribute("aria-label", "Terminal");
    if (focus.current && shell && !end) {
      focus.current = false;
      term?.focus();
    }
  }, [shell, end]);

  return (
    <>
      <div className="panel-terminal" {...events} onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          terminal.current?.focus();
        }
      }}>
        <div className="panel-terminal-viewport" ref={viewport} />
      </div>
      <div className="terminal-bar">
        <SquareTerminal size={14} />
        <span role={end?.error ? "alert" : "status"} title={shell?.cwd}>
          {end ? end.error ?? (end.code ? "Shell exited with code " + end.code : "Shell exited") : shell?.shell ?? "Connecting…"}
        </span>
        {end && (
          <Button size="sm" onClick={() => { focus.current = true; retry(); }}>
            <RotateCcw size={14} />{end.error ? "Retry" : "Restart"}
          </Button>
        )}
        <IconButton size="sm" ref={clear} aria-label="Clear terminal" onClick={() => {
          terminal.current?.clear();
          terminal.current?.focus();
        }}>
          <Eraser size={14} />
        </IconButton>
        {"target" in destination && (
          <IconButton size="sm" aria-label="Open in external terminal" onClick={() => {
            void window.klein.openTerminal(destination.target).catch((error: unknown) => onError(cleanMessage(error)));
          }}>
            <ExternalLink size={14} />
          </IconButton>
        )}
      </div>
    </>
  );
}
