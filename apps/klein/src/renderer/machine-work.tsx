import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Download, GitBranch, Play, RefreshCw, Square, Terminal, Trash2, Undo2 } from "./icons/index.js";
import type { CommandResult, CommandSummary, WorkspaceReview } from "@klein-kit/server";
import {
  Button,
  Checkbox,
  Disclosure,
  IconButton,
  ItemButton,
  LabeledField,
  SelectField,
  TextArea,
  TextField,
} from "./controls.js";
import type { MachineCalls, MachineMove, MachineSnapshot, MachineView, WorkspaceLink } from "../shared/machines.js";
import type { ChatSummary, Project } from "../shared/ipc.js";
import { ConfirmDialog } from "./menu.js";
import { bytes, cleanMessage, elapsed, machineBrief, machineLabel, splitList, type MachineLocation } from "./machine-status.js";
import { Target } from "./machine-settings.js";
import { Facts } from "./facts.js";

export type RunAction = (status: string, task: () => Promise<string | void>) => void;
interface WorkProps {
  data: MachineSnapshot;
  view: MachineView;
  go: (location: MachineLocation) => void;
  run: RunAction;
}
const call: typeof window.klein.machines.call = (...args) => window.klein.machines.call(...args);

function CommandLog({ command, connectionId, run }: {
  command: CommandSummary; connectionId: string; run: RunAction;
}) {
  const [result, setResult] = useState<CommandResult>();
  const [error, setError] = useState("");
  const id = command.id;
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    heading.current?.parentElement?.scrollIntoView?.({ block: "nearest" });
  }, [id, !!result]);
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
        if (command.status === "running") timer = window.setTimeout(() => void poll(0), 4000);
      }
    };
    void poll(0);
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [connectionId, id, command.status]);
  return <>
    <small ref={heading}>{command.cwd}</small>
    {error && <div className="mc-error" role="alert">{error}</div>}
    {result && <>
      <pre className="mc-log" role="region" tabIndex={0} aria-label="Command output">{result.truncated && "… earlier output omitted\n"}{result.output || "No output yet"}</pre>
      {result.status === "running" ?
        <Button variant="danger" onClick={() => run("Stopping…", async () => {
          setResult(await call("job", { connectionId, id, cancel: true }));
        })}><Square size={12}/>Stop command</Button> :
        <div className="mc-row"><small role="status" className="mc-grow">{result.exitCode !== undefined ? "Exit " + result.exitCode : result.status}</small>
          {result.artifacts.map((name) => <Button key={name} onClick={() => run("Saving artifact…", async () => {
            const path = await call("artifact", { connectionId, id, name });
            if (path) return "Saved " + path;
          })}><Download size={14}/>{name}</Button>)}
        </div>}
    </>}
  </>;
}

export function BackgroundJobs({ data, view, go, run, project, chat, selected, historyPicker }: WorkProps & {
  historyPicker: ReactNode;
  project?: Project | undefined; chat?: ChatSummary | undefined; selected?: string | undefined;
}) {
  const [command, setCommand] = useState("");
  const [tools, setTools] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [platform, setPlatform] = useState("");
  const [gpuMB, setGPU] = useState("");
  const [timeout, setTimeoutMinutes] = useState(30);
  const [isolate, setIsolate] = useState(true);
  const [files, setFiles] = useState("");
  const [open, setOpen] = useState(selected ?? "");
  const [preview, setPreview] = useState<MachineCalls["preview"]["result"]>([]);
  const [error, setError] = useState("");
  const id = view.connection.id;
  const source = chat?.connectionId ?? project?.connectionId ?? "local";
  const preference = (chat && data.settings.chats[chat.id]) || (project && data.settings.projects[project.id]?.target) || data.settings.target || source;
  // Browsing a different machine's history must not redirect a pending command.
  const [machine, setMachine] = useState(id === "local" ? preference : id);
  const destination = data.machines.find((m) => m.connection.id === machine);
  const needsSharing = !!project && destination?.connection.kind === "remote" && machine !== source &&
    !data.settings.projects[project.id]?.shareWith.includes(machine);
  const params = {
    projectId: project?.id ?? "", ...(chat && { chatId: chat.id }), command, machine, tools: splitList(tools),
    specialty, platform, ...(gpuMB && { gpuMB: Number(gpuMB) }), artifacts: splitList(files), timeoutMs: timeout * 60_000, isolate,
  };
  const query = JSON.stringify(params);
  const [lastQuery, setLastQuery] = useState("");
  useEffect(() => {
    if (!project) return;
    let canceled = false;
    const timer = window.setTimeout(() => {
      void call("preview", JSON.parse(query)).then((choices) => {
        if (!canceled) { setPreview(choices); setLastQuery(query); setError(""); }
      }).catch((e) => { if (!canceled) { setLastQuery(""); setError(cleanMessage(e)); } });
    }, 220);
    return () => { window.clearTimeout(timer); canceled = true; };
  }, [data, project, query]);
  const first = query === lastQuery ? preview.find((p) => !p.blocked) : undefined;
  const suggested = data.machines.find((m) => m.connection.id === first?.id);
  const jobs = data.jobs.filter((job) => job.connectionId === id);
  const entries = new Map(view.commands.map((entry) => [entry.id, entry]));
  for (const job of jobs) if (job.summary) entries.set(job.id, job.summary);
  return <>
    {project ? <form onSubmit={(e) => {
      e.preventDefault();
      if (!first || !command.trim() || needsSharing) return;
      run("Preparing command…", async () => {
        const { job } = await call("run", params);
        setOpen(job.id);
        go({ section: "Jobs", id: job.connectionId });
        setCommand("");
        return "Command started";
      });
    }}>
      <LabeledField label={chat ? `Command in “${chat.title}”` : "Command"}>
        <TextArea mono aria-label="Command" rows={3} placeholder="pnpm test" spellCheck={false} value={command} required onChange={(e) => setCommand(e.target.value)} />
      </LabeledField>
      <div className="field-grid">
        <Target data={data} value={machine} onChange={setMachine} project={project.id} source={source} label="Run on"/>
        <LabeledField label="Timeout (minutes)">
          <TextField type="number" min={1} max={1440} required value={timeout} onChange={(e) => setTimeoutMinutes(Number(e.target.value))} />
        </LabeledField>
      </div>
      {needsSharing && <div className="mc-notice">Allow this project on {machineLabel(destination)} before running a command there.
        <Button onClick={() => go({ section: "Sharing" })}>Project sharing</Button>
      </div>}
      <Disclosure title="Requirements and artifacts">
        <div className="field-grid">
          <LabeledField label="Operating system">
            <SelectField value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option value="">Any</option>
              <option value="darwin">macOS</option>
              <option value="linux">Linux</option>
              <option value="win32">Windows</option>
            </SelectField>
          </LabeledField>
          <LabeledField label="Preferred specialty">
            <TextField placeholder="iOS" value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
          </LabeledField>
          <LabeledField label="Required tools">
            <TextField placeholder="node, git" value={tools} onChange={(e) => setTools(e.target.value)} />
          </LabeledField>
          <LabeledField label="Free GPU memory (MB)">
            <TextField placeholder="Any" value={gpuMB} min={0} type="number" onChange={(e) => setGPU(e.target.value)} />
          </LabeledField>
        </div>
        <LabeledField label="Artifact files to download">
          <TextField placeholder="reports/result.xml, dist/app.zip" value={files} onChange={(e) => setFiles(e.target.value)} />
        </LabeledField>
      </Disclosure>
      <label className="mc-check"><Checkbox checked={isolate || (!!first && first.id !== source)}
        disabled={!!first && first.id !== source} onChange={(e) => setIsolate(e.target.checked)} />Run in an isolated copy</label>
      {error && <div className="mc-error" role="alert">{error}</div>}
      {query === lastQuery && preview.length > 0 && !needsSharing && (
        <Disclosure className="mc-preview" title={first && suggested
          ? <>Ready<Facts text={` · ${machineLabel(suggested)}${first.estimateMs !== undefined ? ` · about ${elapsed(first.estimateMs)}` : ""}`} /></>
          : "No eligible machine"}
        >
        {preview.filter((p) => !p.blocked?.endsWith("Not selected")).map((p) => <small key={p.id}>
          {p.blocked ?? <Facts text={data.machines.find((m) => m.connection.id === p.id)?.connection.label + " · " + p.reason} />}
        </small>)}
        </Disclosure>
      )}
      <Button variant="primary" disabled={!command.trim() || !first || needsSharing} type="submit"><Play size={14}/>Run command</Button>
    </form> : <p>Choose a project first.</p>}
    <div className="mc-toolbar mc-history">
      <h3 className="mc-grow">Recent commands</h3>
      {historyPicker}
    </div>
    {jobs.filter((j) => j.error && !j.summary).map((job) => <div className="mc-error" role="alert" key={job.id}>{job.error}</div>)}
    {!entries.size && <p>No commands here yet.</p>}
    {[...entries.values()].sort((a,b) => Number(b.id === selected) - Number(a.id === selected) || b.startedAt - a.startedAt).slice(0, 60).map((entry) => {
      const job = jobs.find((j) => j.id === entry.id);
      return <div className="mc-card" key={entry.id}>
        <ItemButton kind="row" className="mc-row mc-expand" onClick={() => setOpen((old) => old === entry.id ? "" : entry.id)} aria-expanded={open === entry.id}>
          <Terminal size={16}/><span className="mc-grow">{entry.executable} <small>{new Date(entry.startedAt).toLocaleString()}</small></span>
          <span data-health={entry.status}>{entry.status}</span><small>{elapsed((entry.endedAt ?? Date.now()) - entry.startedAt)}</small>
        </ItemButton>
        {open === entry.id && <>
          <CommandLog connectionId={id} command={entry} run={run}/>
          {job?.workspaceId && <Button onClick={() => go({ section: "Changes", workspace: job.workspaceId! })}>Review changes <ArrowRight size={12}/></Button>}
        </>}
      </div>;
    })}
  </>;
}

function Review({ link, run }: { link: WorkspaceLink; run: RunAction }) {
  const [review, setReview] = useState<WorkspaceReview>();
  const [error, setError] = useState("");
  const [tick, refresh] = useState(0);
  const { id, undo } = link;
  const comparing = !review && !error;
  useEffect(() => {
    let canceled = false;
    void call("review", { id }).then((next) => { if (!canceled) setReview(next); })
      .catch((e) => { if (!canceled) setError(cleanMessage(e)); });
    return () => { canceled = true; };
  }, [id, tick]);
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
      return reverse ? "Last patch undone" : "Changes applied to " + link.originCwd;
    });
  }
  return <>
    <small>Return to {link.originCwd}</small>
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
      {review && review.files.length > 0 && <Button variant="primary" disabled={!!review.conflicts.length} onClick={() => apply(review)}>Apply changes</Button>}
      {undo && <Button disabled={comparing} onClick={() => apply(undo, true)}><Undo2 size={14}/>Undo last patch</Button>}
      <Button disabled={comparing} onClick={compare}><RefreshCw size={12}/>Compare again</Button>
    </div>
  </>;
}

export function Changes({ data, view, run, selected, go, project }: WorkProps & { selected?: string | undefined; project?: Project | undefined }) {
  const [open, setOpen] = useState(selected);
  const [remove, setRemove] = useState<WorkspaceLink>();
  const links = data.workspaces.filter((w) => w.connectionId === view.connection.id && (!project || w.projectId === project.id));
  return <>
    {links.length > 0 && <p>Compare each isolated copy with the source folder. Klein checks for conflicts before applying changes.</p>}
    {!links.length && <p>No copies{project && " of " + project.name} on this computer yet.</p>}
    {links.map((link) => <div className="mc-card" key={link.id}>
      <div className="mc-row">
        <ItemButton kind="row" className="mc-row mc-grow mc-expand" aria-expanded={open === link.id} onClick={() => setOpen(open === link.id ? undefined : link.id)}>
          <GitBranch size={16}/><span className="mc-grow"><Facts text={`${link.label} · ${link.workspace.branch}`} />
            <small><Facts text={`${new Date(link.workspace.createdAt).toLocaleString()} · ${bytes(link.bytes)} sent${link.omitted ? " · " + link.omitted + " excluded" : ""}`} /></small>
          </span>
          <span className="mc-review-label">{open === link.id ? "Close" : "Review"}</span>
        </ItemButton>
        <IconButton danger title="Discard isolated copy" aria-label="Discard isolated copy" onClick={() => setRemove(link)}><Trash2 size={14}/></IconButton>
      </div>
      {link.checkpoint && <small>{view.connection.status === "connected" ? "Last sync" : <Facts text="Offline · reviewing snapshot from" />} {new Date(link.checkpoint.savedAt).toLocaleString()}</small>}
      {link.checkpointError && <small className="mc-error"><Facts text={"Sync failed · " + link.checkpointError} /></small>}
      {open === link.id && <><small>{link.workspace.cwd}</small>
        <Button onClick={() => go({ section: "Files", workspace: link.id })}>Browse files <ArrowUpRight size={14}/></Button>
        <Review link={link} run={run}/></>}
    </div>)}
    {remove && <ConfirmDialog title="Discard this isolated copy?" confirmLabel="Discard" danger
      body={"Deletes the files and any unreturned changes in " + remove.workspace.cwd + ". The source folder is untouched."}
      onClose={() => setRemove(undefined)} onConfirm={() => {
        setRemove(undefined);
        run("Discarding…", async () => { await call("discard", { id: remove.id }); return "Copy discarded"; });
      }}/>}
  </>;
}

export function Transfer({ data, chat, run, go, close, routes }: Omit<WorkProps, "view"> & {
  chat: ChatSummary; close: () => void; routes: MachineCalls["preview"]["result"];
}) {
  const [resume, setResume] = useState(false);
  const pending = data.pending.find((p) => p.chatId === chat.id);
  const offline = !data.machines.some((m) => m.connection.id === chat.connectionId && m.connection.status === "connected");
  const cached = offline && data.workspaces.find((w) => w.origin === "local" && w.id === chat.execution?.id);
  const rank = (view: MachineView) => routes.findIndex((route) => route.id === view.connection.id);
  const candidates = data.machines.filter(({ connection: c }) => c.id !== chat.connectionId &&
    (c.kind === "local" || data.settings.projects[chat.projectId]?.shareWith.includes(c.id))).sort((a, b) => rank(a) - rank(b));
  const move = (connectionId: string, action: MachineMove["action"]) => run(action === "cancel" ? "Canceling…" : "Preparing transfer…", async () => {
    const outcome = await call("move", { chatId: chat.id, connectionId, action, resume: action === "recover" ? false : resume });
    if (outcome.result) close();
    else if (action !== "cancel") return "Queued for the end of the turn";
  });
  return <>
    <h3>Continue “{chat.title}”</h3>
    <p>Start a fresh session with the chat history, checklist and current project files. A move keeps this chat in the same project. A fork creates another chat with its own copy.</p>
    {pending && <div className="mc-card">
      <p>{pending.error ?? "Waiting for the turn and its subthreads to finish. Keep Klein open until the transfer completes."}</p>
      <Button onClick={() => move(pending.connectionId, "cancel")}>Cancel transfer</Button>
    </div>}
    {offline && <div className="mc-notice">The original computer is offline and may still be working. Reconnect for the latest changes.
      {cached && <>
        <p>A local fork will use {cached.checkpoint ? "files saved " + new Date(cached.checkpoint.savedAt).toLocaleString() : "the original project snapshot"} and the messages available here. It waits for your next prompt.</p>
        <Button onClick={() => move("local", "recover")}>Recover as a local fork</Button>
      </>}
    </div>}
    {!offline && !!candidates.length && <label className="mc-check"><Checkbox checked={resume} onChange={(e) => setResume(e.target.checked)} />Ask the agent to continue work immediately after transfer</label>}
    {!offline && candidates.map((m, index) => {
      const id = m.connection.id;
      const route = routes[rank(m)];
      const blocked = !!route?.blocked || !m.health || (id !== "local" && !m.health.compute) || !m.health.slots;
      return <div key={id} className="mc-card">
        <strong>{machineLabel(m)}{route && index === 0 && !blocked && m.health?.pressure !== "overloaded" && <Facts text=" · Suggested" />}</strong>
        <small>{route?.blocked ?? m.health?.blocked ?? (m.health && id !== "local" && !m.health.compute ? "Enable background compute here first" : <Facts text={machineBrief(m)} />)}</small>
        <div className="mc-row">
          <Button variant={index === 0 ? "primary" : "secondary"} disabled={blocked} onClick={() => move(id, "move")}>Move now</Button>
          <Button disabled={blocked} onClick={() => move(id, "after")}>Move after turn</Button>
          <Button disabled={blocked} onClick={() => move(id, "fork")}>Fork here</Button>
        </div>
      </div>;
    })}
    <Button variant="link" onClick={() => go({ section: "Sharing" })}>Choose trusted computers…</Button>
  </>;
}
