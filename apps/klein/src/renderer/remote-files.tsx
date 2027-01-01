import { ArrowUp, Download, File, Folder, RefreshCw } from "./icons/index.js";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, ItemButton } from "./controls.js";
import { Facts } from "./facts.js";
import type { MachineCalls } from "../shared/machines.js";
import { bytes, cleanMessage } from "./machine-status.js";

/** A file to show, asked for by a link in the chat. */
export interface RemoteFileRequest { path: string }

const isElsewhere = (file: string) => /^(?:~?\/|[a-z]:\/|\.\.\/)/i.test(file);
const folderOf = (file: string) => (isElsewhere(file) ? "" : file.split("/").slice(0, -1).join("/"));

/**
 * The folder of a chat that runs on another computer: browse it, read a file,
 * save a copy here. `open` is the file to start with, and each new one shows.
 */
export function RemoteFiles({ chatId, refreshKey, open, onOpened }: {
  chatId: string; refreshKey: number; open?: RemoteFileRequest | undefined; onOpened?: () => void;
}) {
  const [path, navigate] = useState(open ? folderOf(open.path) : "");
  const [file, setFile] = useState(open?.path ?? "");
  useEffect(() => {
    if (open === undefined) return;
    navigate(folderOf(open.path));
    setFile(open.path);
    onOpened?.();
  }, [open, onOpened]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [tick, refresh] = useState(0);
  const [cursor, setCursor] = useState(0);
  const upButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const fileList = useRef<HTMLDivElement>(null);
  const returning = useRef<string>();
  const [list, setList] = useState<MachineCalls["files"]["result"]>();
  const [preview, setPreview] = useState<MachineCalls["file"]["result"]>();
  useEffect(() => {
    let canceled = false;
    setError("");
    setList(undefined);
    setPreview(undefined);
    setSaved("");
    // The other computer gives out only what is in the chat's folder.
    if (isElsewhere(file)) {
      setError("This file is outside the chat's folder, so it can't be shown from here. Ask the agent what it says.");
      return;
    }
    const task = file ? window.klein.machines.call("file", { chatId, path: file })
      .then((result) => { if (!canceled) setPreview(result); }) :
      window.klein.machines.call("files", { chatId, path }).then((result) => { if (!canceled) setList(result); });
    void task.catch((e) => { if (!canceled) setError(cleanMessage(e)); });
    return () => { canceled = true; };
  }, [chatId, file, path, tick, refreshKey]);
  const active = Math.max(0, Math.min(cursor, (list?.entries.length ?? 0) - 1));
  const goUp = () => {
    returning.current = (file || path).split("/").at(-1);
    if (file) setFile("");
    else navigate(path.split("/").slice(0, -1).join("/"));
    refreshButton.current?.focus();
  };
  // A closed preview or folder takes focus back to the row it came from.
  useEffect(() => {
    if (!list || returning.current === undefined) return;
    const index = list.entries.findIndex((entry) => entry.name === returning.current);
    returning.current = undefined;
    if (index < 0 || document.activeElement !== refreshButton.current) return;
    fileList.current?.querySelectorAll("button")[index]?.focus();
  }, [list]);
  return <div className="remote-pane mc-content">
    <div className="mc-row">
      <IconButton
        ref={upButton}
        aria-label={file ? "Close file preview" : "Go up a folder"}
        disabled={!file && !path} onClick={goUp}><ArrowUp size={14}/></IconButton>
      <span role="status" className="mc-grow">{isElsewhere(file) ? file : `/${file || path}`}</span>
      <IconButton ref={refreshButton} aria-label="Refresh files" onClick={() => refresh((n) => n + 1)}><RefreshCw size={14}/></IconButton>
    </div>
    {error && <div className="mc-error" role="alert">{error}</div>}
    {!error && !preview && !list && <p role="status">{file ? "Loading file…" : "Listing files…"}</p>}
    {preview && file && <>
      <div className="mc-row"><small className="mc-grow">{bytes(preview.size)}{preview.truncated && <Facts text=" · partial preview" />}</small>
        <Button size="sm" onClick={() => void window.klein.machines.call("download", { chatId, path: file })
          .then((to) => { if (to) setSaved("Saved " + to); }, (e) => setError(cleanMessage(e)))}><Download size={14}/>Save as…</Button>
      </div>
      {saved && <small role="status">{saved}</small>}
      <pre className="mc-log" role="region" aria-label={file} tabIndex={0}>{preview.text ?? "Binary file"}</pre>
    </>}
    {list && <>
      <small>Symbolic links and common credential files are hidden.{list.truncated && " Showing the first 1,500 items."}</small>
      {list.entries.length === 0 ? <p role="status">No visible files in this folder.</p> : (
        <div role="listbox" aria-label={`Files in /${path}`} ref={fileList} onKeyDown={(event) => {
          const next = event.key === "ArrowUp" ? active - 1 : event.key === "ArrowDown" ? active + 1
            : event.key === "Home" ? 0 : event.key === "End" ? list.entries.length - 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          event.currentTarget.querySelectorAll("button")[next]?.focus();
        }}>
          {list.entries.map((entry, index) => (
            <ItemButton
              kind="row"
              className="mc-row mc-expand mc-file"
              key={entry.name}
              role="option" aria-selected={index === active} tabIndex={index === active ? 0 : -1}
              aria-label={`${entry.name}, ${entry.folder ? "folder" : "file"}`}
              onFocus={() => setCursor(index)}
              onClick={() => {
                const next = path ? path + "/" + entry.name : entry.name;
                setCursor(0);
                if (entry.folder) navigate(next);
                else setFile(next);
                // Place focus on the back action while the next request is in flight.
                requestAnimationFrame(() => {
                  if (document.activeElement === document.body) upButton.current?.focus();
                });
              }}
            >
              {entry.folder ? <Folder size={16}/> : <File size={16}/>}
              <span className="mc-grow">{entry.name}</span>
            </ItemButton>
          ))}
        </div>
      )}
    </>}
  </div>;
}
