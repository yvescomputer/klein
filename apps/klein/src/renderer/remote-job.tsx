import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, Square, Terminal, Trash2, Undo2 } from "./icons/index.js";
import type { CommandResult, WorkspaceReview } from "@klein-kit/server";
import type { MachineJob, MachineSnapshot, WorkspaceLink } from "../shared/machines.js";
import { Button, ItemButton } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import { Facts } from "./facts.js";
import { cleanMessage, elapsed, showRemoteJob, useMachines } from "./machine-status.js";
import { ConfirmDialog } from "./menu.js";

const call: typeof window.klein.machines.call = (...args) => window.klein.machines.call(...args);

/** One action at a time, and what came of it. */
function useAction() {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const run = (status: string, task: () => Promise<string | void>) => {
    if (busy) return;
    setBusy(status);
    setNote(undefined);
    void task().then((text) => { if (text) setNote({ text }); }, (e: unknown) => setNote({ text: cleanMessage(e), error: true })).finally(() => setBusy(""));
  };
  const line = (busy || note) && <p className={note?.error ? "mc-error" : undefined} role={note?.error ? "alert" : "status"}>{busy || note?.text}</p>;
  return { busy: busy !== "", run, line };
}

function CommandLog({ job, cwd }: { job: MachineJob; cwd: string | undefined }) {
  const { id, connectionId } = job;
  const { busy, run, line } = useAction();
  const [result, setResult] = useState<CommandResult>();
  const [error, setError] = useState("");
  const settled = job.summary !== undefined && job.summary.status !== "running";
  useEffect(() => {
    let canceled = false;
    let timer: number;
    const poll = async (waitMs: number) => {
      try {
        const response = await call("job", { connectionId, id, waitMs });
        if (canceled) return;
        setError("");
        setResult(response);
        if (response.status === "running") timer = window.setTimeout(() => void poll(1200), 250);
      } catch (e) {
        if (canceled) return;
        setError(cleanMessage(e));
        if (!settled) timer = window.setTimeout(() => void poll(0), 4000);
      }
    };
    void poll(0);
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [connectionId, id, settled]);
  return <>
    {cwd && <small>{cwd}</small>}
    {error && <div className="mc-error" role="alert">{error}</div>}
    {result && <>
      <pre className="mc-log" role="region" tabIndex={0} aria-label="Command output">{result.truncated && "… earlier output omitted\n"}{result.output || "No output yet"}</pre>
      {result.status === "running" ?
        <Button variant="danger" disabled={busy} onClick={() => run("Stopping…", async () => {
          setResult(await call("job", { connectionId, id, cancel: true }));
        })}><Square size={12}/>Stop command</Button> :
        <div className="mc-row"><small role="status" className="mc-grow">{result.exitCode !== undefined ? "Exit " + result.exitCode : result.status}</small>
          {result.artifacts.map((name) => <Button key={name} disabled={busy} onClick={() => run("Saving artifact…", async () => {
            const path = await call("artifact", { connectionId, id, name });
            if (path) return "Saved " + path;
          })}><Download size={14}/>{name}</Button>)}
        </div>}
    </>}
    {line}
  </>;
}

/** What a copy on another computer changed, and bringing it back to the files it came from. */
function RemoteChanges({ link, refreshKey = 0, onDiscarded }: {
  link: WorkspaceLink;
  refreshKey?: number;
  /** Where the copy can be thrown away: it is not the one a chat works in. */
  onDiscarded?: () => void;
}) {
  const { busy, run, line } = useAction();
  const [discarding, setDiscarding] = useState(false);
  const [review, setReview] = useState<WorkspaceReview>();
  const [error, setError] = useState("");
  const [tick, refresh] = useState(0);
  const { id, undo } = link;
  const comparing = (!review && !error) || busy;
  useEffect(() => {
    let canceled = false;
    void call("review", { id }).then((next) => { if (!canceled) setReview(next); })
      .catch((e) => { if (!canceled) setError(cleanMessage(e)); });
    return () => { canceled = true; };
  }, [id, tick, refreshKey]);
  // Don't allow Undo to race a comparison against the previous file versions.
  function compare() {
    setReview(undefined);
    setError("");
    refresh((n) => n + 1);
  }
  function apply(pair: { from: string; to: string }, reverse = false) {
    run(reverse ? "Undoing…" : "Applying…", async () => {
      const result = await call("apply", { id, from: pair.from, to: pair.to, undo: reverse });
      if (result.conflicts.length) throw new Error("Local changes overlap in " + result.conflicts.join(", "));
      compare();
      return reverse ? "Undone" : "Applied to " + link.originCwd;
    });
  }
  return <div className="remote-pane mc-content">
    <small>{link.checkpointError ? <span className="mc-error">Couldn’t bring over the latest changes: {link.checkpointError}</span>
      : link.checkpoint ? `As of ${new Date(link.checkpoint.savedAt).toLocaleString()}` : `Changes since the copy was made`}</small>
    {error && <div className="mc-error" role="alert">{error}</div>}
    {comparing && <p role="status">Comparing files…</p>}
    {review && <>
      {review.commits?.map((commit, i) => <small key={i}>{commit}</small>)}
      {!review.files.length && <p>No changes to bring back.</p>}
      {!!review.conflicts.length && <div className="mc-error" role="alert">Both copies changed {review.conflicts.join(", ")}. Resolve these files before applying.</div>}
      {review.files.length > 0 && <>
        <p><Facts text={`${review.files.length} changed · ${review.files.join(", ")}`} /></p>
        <pre className="mc-log mc-diff" role="region" tabIndex={0} aria-label="File differences">{review.patch.split("\n").map((line, i) =>
          <span key={i} data-change={line[0]}>{line}{"\n"}</span>)}</pre>
        {review.truncated && <p>Preview truncated. Applying brings back the full change.</p>}
      </>}
    </>}
    <div className="mc-row">
      {review && review.files.length > 0 && <Button variant="primary" disabled={busy || !!review.conflicts.length} title={"To " + link.originCwd} onClick={() => apply(review)}>Apply here</Button>}
      {undo && <Button disabled={comparing} onClick={() => apply(undo, true)}><Undo2 size={14}/>Undo</Button>}
      <Button disabled={comparing} onClick={compare}><RefreshCw size={12}/>Compare again</Button>
      {onDiscarded && <Button variant="danger-ghost" disabled={busy} onClick={() => setDiscarding(true)}><Trash2 size={14}/>Discard copy…</Button>}
    </div>
    {line}
    {discarding && <ConfirmDialog title="Discard this copy?" confirmLabel="Discard" danger
      body={"Deletes the files and any changes you didn’t apply in " + link.workspace.cwd + ". The original folder is untouched."}
      onClose={() => setDiscarding(false)} onConfirm={() => {
        setDiscarding(false);
        run("Discarding…", async () => { await call("discard", { id }); onDiscarded?.(); });
      }}/>}
  </div>;
}

const STATUS: Record<string, string> = { running: "Running", completed: "Done", failed: "Failed", canceled: "Stopped" };
const jobStatus = (job: MachineJob) => job.error && !job.summary ? "Failed" : STATUS[job.summary?.status ?? "running"] ?? job.summary?.status ?? "";
const machineName = (data: MachineSnapshot, id: string) => data.machines.find((m) => m.connection.id === id)?.connection.label ?? "a removed computer";

/** Commands this chat's agent ran on other computers, in the chat's context. A click opens the output. */
export function RemoteJobs({ chatId, onOpen }: { chatId: string | undefined; onOpen: () => void }) {
  const data = useMachines(chatId !== undefined);
  const jobs = data?.jobs.filter((job) => job.chatId === chatId).slice(0, 12) ?? [];
  if (!data || jobs.length === 0) return null;
  return (
    <div className="context-group" role="region" aria-label="Commands on other computers">
      <div className="context-head">On other computers</div>
      {jobs.map((job) => (
        <ItemButton
          kind="row"
          className="context-row"
          key={job.id}
          title={new Date(job.startedAt).toLocaleString()}
          onClick={() => { onOpen(); showRemoteJob(job.id); }}
        >
          <Terminal size={14} />
          <span className="context-name">{job.summary?.executable ?? "Command"}<span className="context-dir">{machineName(data, job.connectionId)}</span></span>
          <span className="context-value" data-tone={jobStatus(job) === "Failed" ? "error" : undefined}>{jobStatus(job)}</span>
        </ItemButton>
      ))}
    </div>
  );
}

/** One of those commands: its output, its files, and what it changed. */
export function RemoteJobDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const data = useMachines();
  const [changes, setChanges] = useState(false);
  const job = data?.jobs.find((entry) => entry.id === id);
  const link = data?.workspaces.find((entry) => entry.id === job?.workspaceId);
  const { summary } = job ?? {};
  return (
    <Dialog aria-labelledby="remote-job-title" className="remote-job" onClose={onClose}>
      <DialogHeader id="remote-job-title" icon={<Terminal size={16} />} onClose={onClose}>
        {summary?.executable ?? "Command"}{data && job && ` on ${machineName(data, job.connectionId)}`}
      </DialogHeader>
      <div className="mc-content">
        {!data ? <p role="status">Loading…</p> : !job ? <p>Klein no longer has this command.</p> : <>
          <small><Facts text={[new Date(job.startedAt).toLocaleString(),
            summary?.endedAt !== undefined && `took ${elapsed(summary.endedAt - summary.startedAt)}`].filter(Boolean).join(" · ")} /></small>
          {job.error && !summary ? <p className="mc-error" role="alert">{job.error}</p> : <CommandLog job={job} cwd={summary?.cwd} />}
          {link && (changes
            ? <RemoteChanges link={link} onDiscarded={() => setChanges(false)} />
            : <Button onClick={() => setChanges(true)}>Review its changes</Button>)}
        </>}
      </div>
    </Dialog>
  );
}

/** The Changes of a chat that works in a copy: `id` is that copy's. */
export function CopyChanges({ id, refreshKey }: { id: string; refreshKey: number }) {
  const data = useMachines();
  const link = data?.workspaces.find((entry) => entry.id === id);
  if (!data) return <div className="side-empty" role="status">Loading…</div>;
  return link ? <RemoteChanges link={link} refreshKey={refreshKey} /> : <div className="side-empty">Klein no longer has this copy.</div>;
}
