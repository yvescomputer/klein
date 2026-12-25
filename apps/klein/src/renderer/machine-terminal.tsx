import { Eraser, Maximize2, Minimize2, RotateCcw, Square } from "./icons/index.js";
import { useEffect, useState, type ReactNode } from "react";
import { Button, IconButton } from "./controls.js";
import { useTerminal } from "./terminal.js";

/** One interactive PTY per visited computer. Its destination and starting
 * directory stay fixed while the user browses files or changes project. */
export default function MachineTerminal({ connectionId, label, projectId, picker, visible, running, close }: {
  connectionId: string;
  label: string;
  projectId: string | undefined;
  picker: ReactNode;
  visible: boolean;
  running: (id: string, active: boolean) => void;
  close: () => void;
}) {
  const [startProject] = useState(projectId);
  const [expanded, setExpanded] = useState(false);
  const { shell, end, terminal, clear, viewport, events, retry } = useTerminal({
    connectionId, ...(startProject && { projectId: startProject }),
  }, { visible });
  useEffect(() => {
    if (end?.error) setExpanded(false);
  }, [end]);
  useEffect(() => {
    if (!shell || end) return;
    running(connectionId, true);
    return () => running(connectionId, false);
  }, [shell, end, connectionId, running]);

  useEffect(() => {
    const term = terminal.current;
    term?.textarea?.setAttribute("aria-label", "Terminal on " + label);
    if (visible && shell && !end && !document.activeElement?.matches(".settings-search-input:not(:placeholder-shown)")) term?.focus();
  }, [shell, label, visible, end]);

  const unavailable = !!end && !shell;
  return (
    <div className="mc-terminal" hidden={!visible} data-expanded={expanded || undefined}>
      <div className="mc-toolbar">
        {picker}
        {!unavailable && <>
          <span className="mc-shell" title={shell?.cwd}>{shell?.shell ?? "Connecting…"}</span>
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
          <IconButton aria-label="Close terminal" onClick={close}><Square size={14} /></IconButton>
        </>}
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
          <span>Sessions end when you leave Machines.</span>
          <span><kbd>Shift</kbd> <kbd>Esc</kbd> to focus controls</span>
        </div>
      )}
    </div>
  );
}
