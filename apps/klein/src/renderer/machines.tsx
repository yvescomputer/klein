import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Bot, Check, Cpu, Loader2, MemoryStick, RefreshCw, Terminal, Zap } from "./icons/index.js";
import type { ChatSummary, Project } from "../shared/ipc.js";
import type { MachineCalls, MachineSettings, MachineView } from "../shared/machines.js";
import { Facts } from "./facts.js";
import { Button, Disclosure, IconButton, ItemButton, Row, SelectField } from "./controls.js";
import { useMediaQuery } from "./hooks.js";
import { navigateSections } from "./dialog.js";
import { MenuButton } from "./menu.js";
import { Select } from "./select.js";
import {
  MACHINE_PAGES, cleanMessage, machineBrief, machineLabel, machineState, showMachines, useMachines,
  type MachineLocation, type MachineSection,
} from "./machine-status.js";
import { Hosting, Sharing, Wake } from "./machine-settings.js";
import { BackgroundJobs, Changes, Transfer, type RunAction } from "./machine-work.js";
import { MachineFiles } from "./machine-files.js";
import { CrashNotice, ErrorBoundary } from "./error-boundary.js";
import { PeerScreen, ThisScreen } from "./remote-settings.js";

const RemoteScreen = lazy(() => import("./remote-screen.js"));
const MachineTerminal = lazy(() => import("./machine-terminal.js"));

function healthColor(view: MachineView) {
  if (view.connection.status !== "connected" || view.error || !view.health) return "unavailable";
  return view.health.blocked ? "busy" : view.health.pressure;
}

function Graph({ view, kind }: { view: MachineView; kind: "cpu" | "ram" }) {
  const series = view.history.map((n) => n[kind]).filter((v) => v !== undefined);
  if (series.length < 2) return null;
  const points = series.map((n, i) => [120 * i / Math.max(1, series.length - 1), Math.max(1, 30 - 0.29 * n)].join(",")).join(" ");
  return <svg className="mc-graph" aria-hidden="true" data-series={kind} viewBox="0 0 120 32" preserveAspectRatio="none">
    <polygon points={"0,32 " + points + " 120,32"} fill="currentColor" fillOpacity=".08"/>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

const gb = (n: number) => (n / 1024 ** 3).toFixed(1) + " GB";
const platform = (name: string) => name === "darwin" ? "macOS" : name === "win32" ? "Windows" : name === "linux" ? "Linux" : name;

function Resources({ view }: { view: MachineView }) {
  const h = view.health;
  if (!h) return null;
  const used = Math.max(0, h.memoryTotal - h.memoryAvailable);
  return (
    <>
      <p className="mc-spec">
        <Facts text={[
          platform(h.platform), h.arch, `${h.cpus} cores`,
          h.onBattery ? "On battery" : undefined,
          h.batteryPercent !== undefined ? `${h.batteryPercent}% battery` : undefined,
          h.thermal && h.thermal !== "unknown" ? `${h.thermal} temperature` : undefined,
          view.latencyMs !== undefined ? `${view.latencyMs} ms` : undefined,
          view.throughputMBs !== undefined ? `${view.throughputMBs.toFixed(1)} MB/s` : undefined,
        ].filter(Boolean).join(" · ")} />
      </p>
      <dl className="mc-stats">
        <div className="mc-stat">
          <dt><Cpu size={16} /> CPU</dt>
          <dd>
            <strong>{h.cpuPercent === undefined ? "—" : `${Math.round(h.cpuPercent)}%`}</strong>
            <Graph view={view} kind="cpu" />
            {h.load1 !== undefined && <small><Facts text={`1 min load · ${h.load1.toFixed(1)}`} /></small>}
          </dd>
        </div>
        <div className="mc-stat">
          <dt><MemoryStick size={16} /> Memory used</dt>
          <dd>
            <strong>{gb(used)}</strong>
            <Graph view={view} kind="ram" />
            <small>{gb(h.memoryAvailable)} free of {gb(h.memoryTotal)}{h.swapUsed !== undefined && <Facts text={` · ${gb(h.swapUsed)} swap`} />}</small>
          </dd>
        </div>
      </dl>
      {h.gpus?.map((gpu, index) => (
        <div className="mc-row" key={index}>
          <strong className="mc-grow">{gpu.name}</strong>
          <small>{gpu.freeMB !== undefined && <span>{gpu.freeMB} MB free</span>} {gpu.utilization !== undefined && <span>{gpu.utilization}% busy</span>}</small>
        </div>
      ))}
    </>
  );
}

function Overview({ view, go, run, agent, chat, reconnect, wake, suggestion, hasTerminal }: {
  hasTerminal: boolean;
  view: MachineView;
  go: (loc: MachineLocation) => void;
  run: RunAction;
  chat?: ChatSummary | undefined;
  agent: (id: string, session: string, chat?: string) => void;
  reconnect: () => void;
  wake: (() => void) | undefined;
  suggestion?: MachineView | undefined;
}) {
  const [details, setDetails] = useState<MachineCalls["inspect"]["result"]>();
  const { health: h, connection: c } = view;
  const local = c.kind === "local";
  const offline = c.status !== "connected";
  const commands = view.commands.filter((job) => job.status === "running");
  // CPU is already the first reading in Resources. Keep independent warnings
  // such as a pause, thermal pressure or low battery visible alongside it.
  const reasons = [...new Set([h?.blocked, ...(h?.reasons ?? [])])].filter(
    (reason) => reason && reason !== `CPU ${h?.cpuPercent}%`,
  );
  const currentChat = chat?.connectionId === c.id && (h?.pressure === "overloaded" || reasons.length > 0);
  return (
    <>
      {view.error && <p className="mc-error" role="alert">{view.error}</p>}
      {offline ? (
        <div className="mc-notice">
          {c.error !== view.error && c.error ? c.error : "Activity will refresh when this computer reconnects."}
          <div className="mc-row">
            <Button variant="primary" onClick={reconnect}>Reconnect</Button>
            {wake && <Button onClick={wake}><Zap size={14} /> Wake</Button>}
          </div>
        </div>
      ) : (
        <Resources view={view} />
      )}
      {!offline && (reasons.length > 0 || currentChat) && (
        <div className="mc-notice">
          {reasons.length > 0 && <strong><Facts text={reasons.join(" · ")} /></strong>}
          {currentChat && (suggestion ? (
            <>
              <div className="mc-row">
                <strong className="mc-grow">
                  Continue on {suggestion.connection.kind === "local" ? "this computer" : machineLabel(suggestion)}
                </strong>
                <small><Facts text={machineBrief(suggestion)} /></small>
              </div>
              <p>The new session keeps your chat history and uses a separate copy of the project.</p>
              <Button variant="primary" onClick={() => run("Preparing transfer…", async () => {
                const moved = await window.klein.machines.call("move", { action: "after", connectionId: suggestion.connection.id, chatId: chat.id });
                go({ section: "Transfer" });
                return moved.result ? "Chat moved" : "Queued for the end of the turn";
              })}>
                Move chat after this turn <ArrowRight size={14} />
              </Button>
            </>
          ) : (
            <Button onClick={() => go({ section: "Transfer" })}>Transfer options <ArrowRight size={14} /></Button>
          ))}
        </div>
      )}
      {!offline && (
        <section className="mc-activity">
          <div className="mc-row">
            <h3 className="mc-grow">Activity</h3>
            {h && (local || h.compute) && <small>{h.slots} task {h.slots === 1 ? "slot" : "slots"} free</small>}
          </div>
          {hasTerminal && (
            <ItemButton kind="row" className="mc-row mc-expand" onClick={() => go({ section: "Terminal" })}>
              <Terminal size={16} />
              <span className="mc-grow">Return to terminal</span>
              <ArrowRight size={14} />
            </ItemButton>
          )}
          {!hasTerminal && !view.agents.length && !commands.length && (
            <p>{h?.commands ? "A task is running on this computer." : "No active agents or commands."}</p>
          )}
          {view.agents.map((item) => (
            <ItemButton kind="row" key={item.id} className="mc-row mc-expand" onClick={() => agent(c.id, item.id, item.chatId)}>
              <Bot size={16} />
              <span className="mc-grow">{item.title}<small>{item.provider}{item.approvals ? <Facts text={` · ${item.approvals} waiting for approval`} /> : ""}</small></span>
              <ArrowRight size={14} />
            </ItemButton>
          ))}
          {commands.map((job) => (
            <ItemButton kind="row" key={job.id} className="mc-row mc-expand" onClick={() => go({ section: "Jobs", job: job.id })}>
              <Terminal size={16} />
              <span className="mc-grow">{job.executable}<small>{job.cwd}</small></span>
              <ArrowRight size={14} />
            </ItemButton>
          ))}
        </section>
      )}
      {!offline && h && !h.compute && (
        <Row
          title="Background compute is off"
          hint={local ? "Let trusted devices open terminals, run jobs and sync projects." : "Enable it on the host computer to use terminals, jobs and project copies."}
        >
          {() => local && <Button onClick={() => go({ section: "Compute" })}>Set up…</Button>}
        </Row>
      )}
      {!offline && h && (
        <Disclosure title="Capabilities" hint={<Facts text={h.specialties.join(" · ")} />}>
          {view.providers?.map((provider) => (
            <div className="mc-row" key={provider.provider}>
              <strong>{provider.provider}</strong>
              <small>{provider.version}{provider.authenticated === false && <Facts text=" · Sign in required" />}</small>
            </div>
          ))}
          {h.tools.length > 0 && <p><Facts text={h.tools.join(" · ")} /></p>}
          <Button onClick={() => run("Reading projects and plan limits…", async () => {
            setDetails(await window.klein.machines.call("inspect", { connectionId: c.id, limits: true }));
          })}>
            {details ? "Refresh" : "Show"} projects and plan limits
          </Button>
          {details?.limits?.map((plan) => (
            <div key={plan.provider} className="mc-card">
              <strong><Facts text={`${plan.provider} · ${plan.state}`} /></strong>
              {plan.windows.map((w) => (
                <small key={w.id}><Facts text={`${w.label} · ${Math.round(w.usedPercent)}% used${w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString()}` : ""}`} /></small>
              ))}
            </div>
          ))}
          {details?.projects.map((folder) => (
            <div key={folder.path} className="mc-card">
              <strong>{folder.name} {folder.state && <Facts text={` · ${folder.state.branch || folder.state.head?.slice(0, 8) || "Git"} · ${folder.state.dirty} changes`} />}</strong>
              <small>{folder.path}</small>
            </div>
          ))}
        </Disclosure>
      )}
    </>
  );
}

const mainPages = MACHINE_PAGES.slice(0, 5);
const otherPages = MACHINE_PAGES.slice(5);

function MachineNavigation({ section, onChange }: { section: MachineSection; onChange: (value: MachineSection) => void }) {
  const compact = useMediaQuery("(max-width: 765px)");
  const other = otherPages.find((entry) => entry.value === section);
  if (compact) {
    return <Select<MachineSection>
      aria-label="Machine view"
      className="mc-pages"
      value={section}
      options={[...MACHINE_PAGES]}
      onChange={onChange}
    />;
  }
  return (
    <nav aria-label="Machine views" className="mc-pages page-links" onKeyDown={navigateSections}>
      {mainPages.map(({ label, value }) => (
        <ItemButton
          kind="trigger"
          className="page-link"
          key={value}
          aria-current={section === value ? "page" : undefined}
          onClick={() => onChange(value)}
        >{label}</ItemButton>
      ))}
      <MenuButton
        label={other ? other.label + ", more machine views" : "More machine views"}
        page={{ title: other?.label ?? "More", current: !!other }}
        items={otherPages.map(({ label, value }) => ({
          label, checked: section === value, radio: true, onSelect: () => onChange(value),
        }))}
      />
    </nav>
  );
}

/** Settings owns the dialog, search field and focus stack. Machine deep links
 * choose a view in this section and keep the originating chat and project. */
export function MachinesSection({
  initial, searchPage, projects, chats, close, connections, sites, reconnect, agent,
}: {
  initial: MachineLocation;
  searchPage: MachineSection | undefined;
  projects: readonly Project[];
  chats: readonly ChatSummary[];
  close: () => void;
  connections: (onTerminal: (id: string) => void) => ReactNode;
  /** Pages this computer's agents published. */
  sites: ReactNode;
  reconnect: (id: string) => void;
  agent: (id: string, sessionId: string, chatId?: string) => void;
}) {
  const data = useMachines();
  const panel = useRef<HTMLElement>(null);
  const [section, setSection] = useState<MachineSection>(searchPage ?? initial.section ?? "Overview");
  const [id, select] = useState(initial.id ?? "local");
  // Choosing Terminal is an explicit action. A Settings search or moving
  // keyboard focus over the page must never spawn a shell on another host.
  const [terminals, setTerminals] = useState<string[]>(() => initial.section === "Terminal" && !searchPage ? [id] : []);
  const [running, setRunning] = useState<string[]>([]);
  // The one screen open, by computer. Only a click opens it, like a terminal.
  const [screen, setScreen] = useState(initial.section === "Screen" && initial.handoff && !searchPage ? id : undefined);
  const trackTerminal = useCallback((id: string, active: boolean) => {
    setRunning((ids) => active ? [...ids, id] : ids.filter((key) => key !== id));
  }, []);
  const [projectId, setProject] = useState(initial.projectId ?? projects[0]?.id);
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [job, setJob] = useState(initial.job);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const view = data?.machines.find((m) => m.connection.id === id);
  const project = projects.find((p) => p.id === projectId);
  const chat = chats.find((c) => c.id === initial.chatId && (section === "Transfer" || c.projectId === projectId));
  const [routes, setRoutes] = useState<MachineCalls["preview"]["result"]>([]);
  const checkRoutes = section === "Transfer" || (section === "Overview" && view?.health?.pressure === "overloaded");
  useEffect(() => {
    if (!chat || !checkRoutes) { setRoutes([]); return; }
    let active = true;
    void window.klein.machines.call("preview", {
      projectId: chat.projectId, chatId: chat.id, provider: chat.provider, anywhere: true, isolate: true,
    }).then((next) => { if (active) setRoutes(next); }).catch(() => { if (active) setRoutes([]); });
    return () => { active = false; };
  }, [data, chat?.id, chat?.projectId, chat?.provider, chat?.connectionId, checkRoutes]);
  const suggested = routes.find((entry) => !entry.blocked && entry.id !== chat?.connectionId);
  const suggestion = chat && !data?.pending.some((p) => p.chatId === chat.id) && view?.health?.pressure === "overloaded"
    ? data?.machines.find((m) => m.connection.id === suggested?.id && m.health?.pressure !== "overloaded") : undefined;
  const go = (next: MachineLocation) => {
    if (next.section === "Terminal" || (!next.section && section === "Terminal" && terminals.includes(id))) {
      const target = next.id ?? id;
      setTerminals((open) => open.includes(target) ? open : [...open, target]);
    }
    setWorkspace(next.workspace);
    setJob(next.job);
    const linked = next.workspace && data?.workspaces.find((w) => w.id === next.workspace);
    if (linked) setProject(linked.projectId);
    if (next.section === "Transfer" && initial.chatId) setProject(chats.find((c) => c.id === initial.chatId)?.projectId);
    if (next.section) setSection(next.section);
    if (next.id) select(next.id);
    setError("");
    setNotice("");
  };
  const run: RunAction = (status, action) => {
    if (busy) return;
    setBusy(status);
    setError("");
    setNotice("");
    void action().then((message) => { if (message) setNotice(message); }).catch((e) => setError(cleanMessage(e))).finally(() => setBusy(""));
  };
  const save = (patch: Partial<MachineSettings>) => run("Saving…", async () => {
    await window.klein.machines.call("configure", patch);
    return "Saved";
  });
  const wake = () => run("Waiting for this computer to wake…", async () => {
    await window.klein.machines.call("wake", { connectionId: view?.connection.id ?? id });
    return "Connected";
  });
  useEffect(() => {
    void window.klein.machines?.call("refresh", {}).catch((e) => setError(cleanMessage(e)));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    if (searchPage) {
      setSection(searchPage);
      setError("");
      setNotice("");
    }
  }, [searchPage]);
  useLayoutEffect(() => {
    const scroll = panel.current?.closest(".workspace-scroll");
    if (scroll) scroll.scrollTop = 0;
  }, [section]);
  const showProject = (section === "Changes" || section === "Jobs" || section === "Sharing") && projects.length > 0;
  const showMachine = section !== "Sharing" && section !== "Transfer" && section !== "Jobs";
  const machinePicker = data && view && (data.machines.length === 1 ? <strong>{machineLabel(view)}</strong> : (
    <Select
      aria-label={section === "Jobs" ? "Command history on" : "Choose a machine"}
      className="mc-machine"
      options={data.machines.map((machine) => ({ value: machine.connection.id, label: machineLabel(machine) }))}
      value={id}
      onChange={(id) => go({ id })}
    />
  ));
  const chooseView = (next: MachineSection) => {
    if (next !== section || next === "Terminal") go({ section: next });
  };
  return (
    <section className="mc-panel" aria-label="Machines" ref={panel}>
      <MachineNavigation section={section} onChange={chooseView} />
      {terminals.map((machineId) => {
        const machine = data?.machines.find((m) => m.connection.id === machineId);
        if (!machine) return null;
        const visible = section === "Terminal" && machineId === id;
        return (
          <Suspense key={machineId} fallback={visible && <p role="status">Loading terminal…</p>}>
            <MachineTerminal
              connectionId={machineId}
              label={machineLabel(machine)}
              projectId={(project?.connectionId ?? "local") === machineId ? project?.id : undefined}
              visible={visible}
              running={trackTerminal}
              picker={visible && machinePicker}
              close={() => setTerminals((open) => open.filter((key) => key !== machineId))}
            />
          </Suspense>
        );
      })}
      {screen !== undefined && data?.machines.some((m) => m.connection.id === screen) && (
        <Suspense key={"screen:" + screen} fallback={section === "Screen" && <p role="status">Opening the screen…</p>}>
          {/* It shows what another computer sends: whatever that is, Klein's window stays. */}
          <ErrorBoundary fallback={(error) => section === "Screen" && (
            <CrashNotice title="Klein couldn’t show this screen." error={error} retryLabel="Close" onRetry={() => setScreen(undefined)} />
          )}>
            <RemoteScreen
              computer={screen}
              label={machineLabel(data.machines.find((m) => m.connection.id === screen)!)}
              visible={section === "Screen" && screen === id}
              picker={section === "Screen" && screen === id && machinePicker}
              close={() => {
                setScreen(undefined);
                // The step is over: back to the chat that asked.
                if (initial.handoff) close();
              }}
              {...(initial.handoff && screen === initial.id && { handoff: initial.handoff })}
            />
          </ErrorBoundary>
        </Suspense>
      )}
      {section === "Connections" ? connections((id) => go({ id, section: "Terminal" })) : section === "Sites" ? (
        <>
          <p className="settings-blurb">Pages your agents published. Each one asks before anything is uploaded.</p>
          {sites}
        </>
      ) : !data ? (
        <p role={error ? "alert" : "status"}>{error || "Loading machines…"}</p>
      ) : !view ? (
        <div className="mc-row">
          This computer is no longer available.
          <Button onClick={() => go({ section: "Overview", id: "local" })}>Use this computer</Button>
          <Button onClick={() => go({ section: "Connections" })}>Connections</Button>
        </div>
      ) : section === "Terminal" ? (
        !terminals.includes(id) && (
          <div className="mc-toolbar">
            {machinePicker}
            <Button variant="primary" onClick={() => go({ section: "Terminal" })}>
              <Terminal size={16} />Open terminal
            </Button>
          </div>
        )
      ) : section === "Screen" ? (
        screen !== id && (
          <>
            <div className="mc-toolbar">{machinePicker}</div>
            {view.connection.kind === "local"
              ? <ThisScreen onConnections={() => go({ section: "Connections" })} />
              : <PeerScreen key={id} id={id} label={machineLabel(view)} online={view.connection.status === "connected"} open={() => setScreen(id)} />}
          </>
        )
      ) : (
        <>
          {(showMachine || showProject) && (
            <div className="mc-toolbar">
              {showMachine && machinePicker}
              {showProject && (
                <>
                  <span className="mc-filter-label">Project</span>
                  <SelectField
                    aria-label="Project"
                    className="mc-project"
                    value={project?.id ?? ""}
                    onChange={(event) => setProject(event.target.value)}
                  >
                    {section === "Changes" ? <option value="">All projects</option> : !project && <option value="">Choose a project</option>}
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}{p.connectionId && ` · ${data.machines.find((m) => m.connection.id === p.connectionId)?.connection.label ?? "Remote"}`}
                      </option>
                    ))}
                  </SelectField>
                </>
              )}
              {section === "Overview" && (
                <>
                  <span className="mc-state" data-health={healthColor(view)}>{machineState(view)}</span>
                  <IconButton
                    aria-label="Refresh machines"
                    disabled={!!busy}
                    onClick={() => run("Refreshing…", async () => { await window.klein.machines.call("refresh", {}); })}
                  >
                    <RefreshCw size={16} />
                  </IconButton>
                </>
              )}
            </div>
          )}
          <fieldset className="mc-content" disabled={!!busy} aria-label={section} aria-busy={!!busy}>
            {section === "Overview" && (
              <Overview
                key={id}
                hasTerminal={running.includes(id)}
                {...{ view, go, run, agent, chat, suggestion }}
                reconnect={() => reconnect(id)}
                wake={data.settings.wake[id] ? wake : undefined}
              />
            )}
            {section === "Jobs" && <BackgroundJobs historyPicker={machinePicker} key={projectId} selected={job} {...{ view, run, data, go, project, chat }} />}
            {section === "Files" && <MachineFiles key={id} {...{ view, run, data, workspace }} />}
            {section === "Changes" && <Changes key={id + projectId} {...{ view, run, data, go, project }} selected={workspace} />}
            {section === "Transfer" && (chat ? (
              <Transfer {...{ chat, run, data, go, close, routes }} />
            ) : <p>Open a saved project chat to move or fork it.</p>)}
            {section === "Sharing" && (project ? (
              <Sharing key={project.id} data={data} project={project} chatId={chat?.id} save={save} pair={() => go({ section: "Connections" })} />
            ) : <p>Choose a project to share its files.</p>)}
            {section === "Compute" && (view.connection.kind === "local" ? (
              <Hosting save={save} data={data} onConnections={() => go({ section: "Connections" })} />
            ) : (
              <>
                <Wake {...{ save, data, wake }} key={id} machine={view} />
                <p>Set resource limits on the computer accepting work.</p>
                <Button variant="link" onClick={() => go({ id: "local", section: "Compute" })}>Default routing and this computer’s limits…</Button>
              </>
            ))}
          </fieldset>
          {(busy || notice || error || data.warning) && (
            <div className="mc-message" role={error ? "alert" : "status"}>
              {busy ? <><Loader2 size={14} className="spin" />{busy}</> : error || data.warning ?
                <span className="mc-error">{error || data.warning}</span> : <><Check size={14} />{notice}</>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
