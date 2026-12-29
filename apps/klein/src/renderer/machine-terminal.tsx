import { Eraser, Maximize2, Minimize2, RotateCcw, Square } from "./icons/index.js";
import { useEffect, useState } from "react";
import { Button, IconButton } from "./controls.js";
import { useTerminal } from "./terminal.js";

/** A shell on a computer, in the place of the list. It ends when it is closed or the page is left. */
export default function MachineTerminal({ connectionId, label, close }: {
  connectionId: string;
  label: string;
  close: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { shell, end, terminal, clear, viewport, events, retry } = useTerminal({ connectionId }, {});
  useEffect(() => {
    if (end?.error) setExpanded(false);
  }, [end]);
  useEffect(() => {
    const term = terminal.current;
    term?.textarea?.setAttribute("aria-label", "Terminal on " + label);
    if (shell && !end && !document.activeElement?.matches(".settings-search-input:not(:placeholder-shown)")) term?.focus();
  }, [shell, label, end]);

  const unavailable = !!end && !shell;
  return (
    <div className="mc-terminal" data-expanded={expanded || undefined}>
      <div className="mc-toolbar">
        <strong>{label}</strong>
        <span className="mc-shell" title={shell?.cwd}>{shell?.shell ?? (unavailable ? "" : "Connecting…")}</span>
        {!unavailable && <>
          <IconButton
            ref={clear}
            aria-label="Clear terminal"
            onClick={() => { terminal.current?.clear(); terminal.current?.focus(); }}
          >
            <Eraser size={16} />
          </IconButton>
          <IconButton
            aria-label={expanded ? "Restore terminal size" : "Expand terminal"}
            onClick={() => { setExpanded(!expanded); terminal.current?.focus(); }}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </IconButton>
        </>}
        <IconButton aria-label="Close terminal" onClick={close}><Square size={14} /></IconButton>
      </div>
      <div className="mc-console" hidden={unavailable} {...events}>
        <div className="mc-viewport" ref={viewport} />
      </div>
      {end ? (
        <div className="mc-row">
          <div className="mc-grow" role={end.error ? "alert" : "status"}>
            {end.error ? (
              <>
                <strong>{unavailable ? "Can’t open a terminal on " : "Terminal disconnected from "}{connectionId === "local" ? "this computer" : label}</strong>
                <p>{end.error}</p>
              </>
            ) : end.code ? "Shell exited with code " + end.code : "Shell exited"}
          </div>
          <Button variant="primary" onClick={retry}>
            <RotateCcw size={14} />{end.error ? "Retry" : "Restart"}
          </Button>
        </div>
      ) : (
        <div className="mc-terminal-hint">
          <span>The shell ends when you close it or leave this page.</span>
          <span><kbd>Shift</kbd> <kbd>Esc</kbd> to focus controls</span>
        </div>
      )}
    </div>
  );
}
