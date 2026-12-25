import { ArrowUp, Download, File, Folder, RefreshCw } from "./icons/index.js";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, ItemButton, LabeledField, SelectField } from "./controls.js";
import { Facts } from "./facts.js";
import type { MachineCalls, MachineSnapshot, MachineView } from "../shared/machines.js";
import type { RunAction } from "./machine-work.js";
import { bytes, cleanMessage, machineLabel } from "./machine-status.js";

export function MachineFiles({ view, data, workspace, run }: {
  view: MachineView; data: MachineSnapshot; workspace: string | undefined; run: RunAction;
}) {
  const connectionId = view.connection.id;
  const [cwd, choose] = useState(data.workspaces.find((w) => w.id === workspace && w.connectionId === connectionId)?.workspace.cwd ?? "");
  const [folders, setFolders] = useState<{ name: string; path: string }[]>();
  const [path, navigate] = useState("");
  const [file, setFile] = useState("");
  const [error, setError] = useState("");
  const [tick, refresh] = useState(0);
  const [cursor, setCursor] = useState(0);
  const upButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const fileList = useRef<HTMLDivElement>(null);
  const returning = useRef<string>();
  const [list, setList] = useState<MachineCalls["files"]["result"]>();
  const [preview, setPreview] = useState<MachineCalls["file"]["result"]>();
  const disabled = connectionId !== "local" && !view.health?.compute;
  useEffect(() => {
    if (disabled) return;
    let canceled = false;
    void window.klein.machines.call("inspect", { connectionId }).then(({ projects, workspaces }) => {
      if (canceled) return;
      const roots = [...projects, ...workspaces.map((w) => ({ name: w.branch, path: w.cwd }))];
      setFolders(roots);
      choose((prev) => prev || roots[0]?.path || "");
    }).catch((e) => { if (!canceled) setError(cleanMessage(e)); });
    return () => { canceled = true; };
  }, [connectionId, disabled, tick]);
  useEffect(() => {
    if (!cwd || disabled) return;
    let canceled = false;
    setError("");
    setList(undefined);
    setPreview(undefined);
    const task = file ? window.klein.machines.call("file", { connectionId, cwd, path: file })
      .then((result) => { if (!canceled) setPreview(result); }) :
      window.klein.machines.call("files", { connectionId, cwd, path }).then((result) => { if (!canceled) setList(result); });
    void task.catch((e) => { if (!canceled) setError(cleanMessage(e)); });
    return () => { canceled = true; };
  }, [connectionId, cwd, file, path, tick, disabled]);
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
  if (disabled) return <p>Connect to {machineLabel(view)} and enable background compute there to browse files.</p>;
  return <>
    <LabeledField label="Project or isolated copy">
      <SelectField value={cwd} disabled={!folders?.length} onChange={(e) => {
        returning.current = undefined;
        setCursor(0);
        choose(e.target.value);
        navigate("");
        setFile("");
      }}>
        {folders?.map((folder) => <option key={folder.path} value={folder.path}>{folder.name} · {folder.path}</option>)}
      </SelectField>
    </LabeledField>
    <div className="mc-row">
      <IconButton
        ref={upButton}
        aria-label={file ? "Close file preview" : "Go up a folder"}
        disabled={!file && !path} onClick={goUp}><ArrowUp size={14}/></IconButton>
      <span role="status" className="mc-grow">/{file || path}</span>
      <IconButton ref={refreshButton} aria-label="Refresh files" onClick={() => refresh((n) => n + 1)}><RefreshCw size={14}/></IconButton>
    </div>
    {error && <div className="mc-error" role="alert">{error}</div>}
    {!error && (!cwd ? (
      <p role="status">{folders ? "No projects or isolated copies found." : "Loading projects…"}</p>
    ) : !preview && !list && <p role="status">{file ? "Loading file…" : "Listing files…"}</p>)}
    {preview && file && <>
      <div className="mc-row"><small className="mc-grow">{bytes(preview.size)}{preview.truncated && <Facts text=" · partial preview" />}</small>
        <Button onClick={() => run("Saving…", async () => {
          const saved = await window.klein.machines.call("download", { connectionId, cwd, path: file });
          if (saved) return "Saved " + saved;
        })}><Download size={14}/>Save as…</Button>
      </div>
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
  </>;
}
