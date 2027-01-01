import { useEffect, useRef, useState } from "react";
import { Download, GitBranch, GitMerge, Loader2, RefreshCw, Square, Terminal, Undo2, X } from "./icons/index.js";
import type { CommandResult } from "@klein-kit/server";
import type { MachineCalls, MachineJob, MachineSnapshot, WorkspaceLink } from "../shared/machines.js";
import { Button, IconButton, ItemButton } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import { DiffStat, FileDiffRow, MAX_ROWS } from "./diff.js";
import { Facts } from "./facts.js";
import { setupMessage } from "../shared/worktree-setup.js";
import { answerSecrets, cleanMessage, elapsed, showRemoteJob, useMachines } from "./machine-status.js";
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
  return { busy, run, line, note, dismiss: () => setNote(undefined) };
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
      <pre className="mc-log" role="region" tabIndex={0} aria-label="Command output">{result.truncated && "… earlier output omitted\n"}{result.output || (result.status === "running" ? "No output yet" : "No output")}</pre>
      {result.status === "running" ?
        <Button variant="danger" disabled={busy !== ""} onClick={() => run("Stopping…", async () => {
          setResult(await call("job", { connectionId, id, cancel: true }));
        })}><Square size={12}/>Stop command</Button> :
        <div className="mc-row"><small role="status" className="mc-grow">{result.exitCode !== undefined ? "Exit " + result.exitCode : result.status}</small>
          {result.artifacts.map((name) => <Button key={name} disabled={busy !== ""} onClick={() => run("Saving artifact…", async () => {
            const path = await call("artifact", { connectionId, id, name });
            if (path) return "Saved " + path;
          })}><Download size={14}/>{name}</Button>)}
        </div>}
    </>}
    {line}
  </>;
}

/** What a chat or a command changed in its worktree, compared with the folder that was cut from, and bringing it back there. */
function Changes({ link, computer, refreshKey = 0, onDiscarded }: {
  link: WorkspaceLink;
  /** Where the worktree is. */
  computer: string;
  refreshKey?: number;
  /** Where the worktree can be thrown away: it is not the one a chat works in. */
  onDiscarded?: () => void;
}) {
  const { busy, run, note, dismiss } = useAction();
  const [discarding, setDiscarding] = useState(false);
  const [review, setReview] = useState<MachineCalls["review"]["result"]>();
  const [error, setError] = useState("");
  const [comparing, setComparing] = useState(true);
  const [tick, refresh] = useState(0);
  const { id, undo, checkpoint, checkpointError } = link;
  // Don't allow Undo to race a comparison against the previous file versions.
  const blocked = busy !== "" || comparing;
  useEffect(() => {
    let canceled = false;
    setComparing(true);
    void call("review", { id }).then((next) => { if (!canceled) { setReview(next); setError(""); } })
      .catch((e) => { if (!canceled) { setReview(undefined); setError(cleanMessage(e)); } })
      .finally(() => { if (!canceled) setComparing(false); });
    return () => { canceled = true; };
  }, [id, tick, refreshKey]);
  const compare = () => refresh((n) => n + 1);
  function apply(pair: { from: string; to: string }, reverse = false) {
    run(reverse ? "Undoing" : "Applying", async () => {
      const result = await call("apply", { id, from: pair.from, to: pair.to, undo: reverse });
      if (result.conflicts.length) throw new Error("Local changes overlap in " + result.conflicts.join(", "));
      compare();
      return reverse ? "Undone." : "Applied to " + link.originCwd + ".";
    });
  }
  const rows = review?.rows ?? [];
  const shown = rows.slice(0, MAX_ROWS);
  return <div className="review">
    <div className="review-branch">
      <GitBranch size={14}/>
      <span className="review-branch-name">{link.workspace.branch}</span>
      <span className="review-spacer"/>
      {blocked && <Loader2 className="spin" size={12}/>}
      <IconButton aria-label="Refresh" disabled={blocked} onClick={compare} title="Refresh"><RefreshCw size={14}/></IconButton>
    </div>
    <div className="review-worktree">
      <span title={"From " + link.originCwd}>Worktree on {computer}{checkpoint && `, as of ${new Date(checkpoint.savedAt).toLocaleString()}`}</span>
      {undo && <Button disabled={blocked} title={"Take the applied changes back out of " + link.originCwd} onClick={() => apply(undo, true)}><Undo2 size={12}/>Undo</Button>}
      {review && rows.length > 0 && <Button disabled={blocked || review.conflicts.length > 0} title={"To " + link.originCwd} onClick={() => apply(review)}>
        {busy === "Applying" ? <Loader2 className="spin" size={12}/> : <GitMerge size={12}/>}Apply here</Button>}
    </div>
    {[error, checkpointError && "Couldn’t bring over the latest changes: " + checkpointError,
      review?.conflicts.length && `${review.conflicts.join(", ")} changed in both places. Resolve ${review.conflicts.length === 1 ? "it" : "them"} before applying.`,
    ].filter(Boolean).map((text) => <div className="review-error" key={String(text)} role="alert"><span>{text}</span></div>)}
    {note && <div className={note.error ? "review-error" : "review-notice"} role={note.error ? "alert" : "status"}>
      <span>{note.text}</span>
      {note.error && <IconButton size="xs" aria-label="Dismiss" title="Dismiss" onClick={dismiss}><X size={12}/></IconButton>}
    </div>}
    <div className="review-summary">
      <span role="status">{!review ? comparing ? "Comparing files…" : "" : rows.length === 0 ? "No changes" : `${rows.length} changed ${rows.length === 1 ? "file" : "files"}`}</span>
      <DiffStat additions={rows.reduce((sum, row) => sum + row.additions, 0)} deletions={rows.reduce((sum, row) => sum + row.deletions, 0)}/>
      <span className="review-spacer"/>
      {onDiscarded && <Button size="sm" variant="danger-ghost" disabled={blocked} onClick={() => setDiscarding(true)}>Remove worktree…</Button>}
    </div>
    {rows.length > 0 && <div className="review-files">
      {shown.map((file) => <FileDiffRow file={file} key={file.path}/>)}
      {shown.length < rows.length && <div className="review-more">{rows.length - shown.length} more not listed. Applying includes them.</div>}
    </div>}
    {review?.commits && review.commits.length > 0 && <div className="review-more">{review.commits.map((commit, i) => <div key={i}>{commit}</div>)}</div>}
    {discarding && <ConfirmDialog title="Remove this worktree?" confirmLabel="Remove" danger
      body={"Deletes the files and any changes you didn’t apply in " + link.workspace.cwd + ". The original folder is untouched."}
      onClose={() => setDiscarding(false)} onConfirm={() => {
        setDiscarding(false);
        run("Removing", async () => { await call("discard", { id }); onDiscarded?.(); });
      }}/>}
  </div>;
}

const STATUS: Record<string, string> = { running: "Running", completed: "Done", failed: "Failed", canceled: "Stopped" };
const jobStatus = (job: MachineJob) => job.error && !job.summary ? "Failed" : STATUS[job.summary?.status ?? "running"] ?? job.summary?.status ?? "";
const machineName = (data: MachineSnapshot, id: string) => {
  const connection = data.machines.find((m) => m.connection.id === id)?.connection;
  return connection?.kind === "local" ? "this computer" : connection?.label ?? "a removed computer";
};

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

/** The question a chat asks too, for a command whose worktree went without files. */
function Secrets({ link: { id }, files, computer }: { link: WorkspaceLink; files: string[]; computer: string }) {
  const answer = (send: boolean) => answerSecrets({ workspaceId: id, computer, send });
  return <>
    <p>{setupMessage({ copied: [], computer, withheld: { files } }, { state: "none" }).message}</p>
    <div className="mc-row"><Button onClick={() => answer(true)}>Send</Button><Button variant="ghost" onClick={() => answer(false)}>Don’t send</Button></div>
  </>;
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
          {link?.withheld && <Secrets link={link} files={link.withheld.files} computer={machineName(data, link.connectionId)} />}
          {link && !job.setup && (changes
            ? <Changes link={link} computer={machineName(data, link.connectionId)} onDiscarded={() => setChanges(false)} />
            : <Button onClick={() => setChanges(true)}>Review its changes</Button>)}
        </>}
      </div>
    </Dialog>
  );
}

/** The Changes of a chat whose worktree isn't in the project's own repository: `id` is that worktree's. */
export function WorktreeChanges({ id, refreshKey }: { id: string; refreshKey: number }) {
  const data = useMachines();
  const link = data?.workspaces.find((entry) => entry.id === id);
  if (!data) return <div className="side-empty" role="status">Loading…</div>;
  return link ? <Changes link={link} computer={machineName(data, link.connectionId)} refreshKey={refreshKey} />
    : <div className="side-empty">Klein no longer has this worktree.</div>;
}
