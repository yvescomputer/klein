import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { MachineHost, MachineTerminals, type MachineOptions, type WorkspaceChannel } from "@klein-kit/server";
import type { ConnectionInfo, Project } from "../shared/ipc.js";
import { LOCAL_CONNECTION_ID as LOCAL } from "../shared/ipc.js";
import type { MachineActivity, MachineCalls, MachineSettings, MachineSnapshot, MachineView } from "../shared/machines.js";
import type { ConnectionRegistry } from "./connections.js";
import { withDeadline } from "./deadline.js";
import { MachineState } from "./machine-state.js";
import { mayRoam, PressureWatch, rankMachines, sendWake, type RoutingRequest } from "./machine-routing.js";
import type { WorkspaceStore } from "./store.js";

export interface FleetOptions {
  profile: string;
  directory: string;
  registry: Pick<ConnectionRegistry, "list" | "get" | "require">;
  store: Pick<WorkspaceStore, "chat" | "project" | "chatProject" | "projects" | "activeChats">;
  active: () => MachineActivity[];
  workflows?: () => number;
  workflowUses?: (workspaceId: string) => boolean;
  incoming: () => MachineHost | undefined;
  power: NonNullable<MachineOptions["power"]>;
  counterpart: (projectId: string, connectionId: string) => Promise<Project | null>;
  emit: (snapshot: MachineSnapshot) => void;
  alert: (message: string, connectionId: string) => void;
  confirm: (message: string, detail: string, action: string) => Promise<boolean>;
  finished: (jobId: string, title: string, success: boolean) => void;
}
export const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const empty = (connection: ConnectionInfo): MachineView => ({ connection, history: [], agents: [], commands: [] });
const identityOf = (conn: ConnectionInfo) => conn.fingerprint || conn.url;

export class MachineFleet {
  readonly state: MachineState;
  readonly local: MachineHost;
  // A user's interactive shell must remain available when background jobs
  // fill the compute budget. Only dirFor-resolved local folders enter here.
  readonly panelTerminals = new MachineTerminals({
    enabled: () => true,
    resolve: async (cwd) => {
      if (!cwd) throw new Error("Choose a project folder.");
      return cwd;
    },
    reserve: async () => () => {},
  });
  readonly hostOptions: MachineOptions;
  readonly views = new Map<string, MachineView>();
  readonly reserved = new Map<string, number>();
  #watch = new Map<string, PressureWatch>();
  #checking = new Map<string, Promise<void>>();
  #identities = new Map<string, string | undefined>();
  #providers = new Map<string, number>();
  #tick: NodeJS.Timeout | undefined;
  #stopped = false;
  #waking = new Map<string, Promise<void>>();
  #error?: string;

  constructor(readonly options: FleetOptions) {
    this.state = new MachineState(options.profile);
    const shared: MachineOptions = {
      reservations: new Set(),
      ...(options.workflows && { otherAgents: options.workflows }),
      power: options.power,
      budget: () => this.settings.budget,
      specialties: () => this.settings.specialties,
      inUse: (cwd) => options.store.activeChats().some((chat) => chat.execution?.cwd === cwd),
    };
    this.local = new MachineHost({ ...shared, allowCompute: () => true, directory: join(options.directory, "local"),
      otherCommands: () => options.incoming()?.activeCommands ?? 0,
    }, () => options.active().length);
    this.hostOptions = {
      ...shared, allowCompute: () => this.settings.hostCompute, directory: join(options.directory, "received"),
      otherCommands: () => this.local.activeCommands,
    };
  }
  get settings() { return this.state.data.settings; }

  identity(id: string) {
    if (id === LOCAL) return undefined;
    const identity = identityOf(this.options.registry.require(id).info);
    if (!identity) throw new Error("This computer needs to be paired again.");
    return identity;
  }

  assertIdentity(id: string, identity: string | undefined) {
    if (identity && identity !== this.identity(id)) throw new Error("The paired computer was replaced. Reconnect to the original computer.");
  }

  assertSharing(projectId: string, origin: string, id: string) {
    if (id === LOCAL || id === origin) return;
    if (!this.settings.projects[projectId]?.shareWith.includes(id) || this.state.data.trusted[id] !== this.identity(id)) {
      throw new Error("Enable project sharing for this computer in Machines → More → Sharing.");
    }
  }

  start() {
    const poll = async () => {
      try { await this.refresh(); } catch (error) { this.#error = message(error); }
      if (!this.#stopped) {
        const working = this.busy || [...this.views.values()].some(({ health }) =>
          !!health && (health.agents > 0 || health.commands > 0 || health.pressure === "overloaded"));
        this.#tick = setTimeout(poll, working ? 4_000 : 10_000);
        this.#tick.unref();
      }
    };
    void poll();
  }

  get busy() { return this.panelTerminals.active > 0 || this.local.activeCommands > 0 || !!this.options.incoming()?.activeCommands || this.reserved.size > 0; }

  async close() {
    this.#stopped = true;
    clearTimeout(this.#tick);
    this.local.workspaces.transfers.clear();
    this.local.terminals.shutdown();
    this.panelTerminals.shutdown();
    await this.local.jobs.close();
    await this.state.flush();
  }

  snapshot(): MachineSnapshot {
    const { jobs, workspaces, pending, settings } = this.state.data;
    const warning = this.#error || this.state.error;
    return { machines: this.options.registry.list().map((connection) => ({ ...(this.views.get(connection.id) ?? empty(connection)), connection })),
      jobs, workspaces, settings, pending, ...(warning && { warning }) };
  }

  emit() { if (!this.#stopped) this.options.emit(this.snapshot()); }

  async configure(patch: Partial<MachineSettings>) {
    if (patch.hostCompute === true && !this.settings.hostCompute && !await this.options.confirm("Allow paired devices to run commands?",
      "Every device with this computer’s pairing token and full-auto access can open a terminal, run commands as you and transfer files. Only enable this for trusted devices.", "Allow compute")) throw new Error("Compute remains off.");
    if (patch.hostCompute === false && this.settings.hostCompute && this.options.incoming()?.jobs.active) {
      throw new Error("Stop the incoming commands before turning off background compute.");
    }
    await this.state.configure(patch, this.options.registry.list());
    if (!this.settings.hostCompute) this.options.incoming()?.terminals.closeAll();
    this.emit();
    return this.refresh();
  }

  async refresh(force = false): Promise<MachineSnapshot> {
    const connections = this.options.registry.list();
    if (this.state.reconcile(connections)) await this.state.save();
    for (const id of this.views.keys()) if (!connections.some((entry) => entry.id === id && identityOf(entry) === this.#identities.get(id))) {
      this.views.delete(id);
      this.#identities.delete(id);
      this.#watch.delete(id);
      this.#providers.delete(id);
    }
    await Promise.all(connections.map((connection) => this.#sample(connection, force)));
    this.emit();
    return this.snapshot();
  }

  #sample(conn: ConnectionInfo, force: boolean) {
    const pending = this.#checking.get(conn.id);
    const identity = identityOf(conn);
    if (pending && this.#identities.get(conn.id) === identity) return pending;
    if (this.#identities.get(conn.id) !== identity) {
      this.views.delete(conn.id);
      this.#watch.delete(conn.id);
      this.#providers.delete(conn.id);
    }
    this.#identities.set(conn.id, identity);
    const check = this.#measure(conn, force).catch((error) => {
      if (this.#identities.get(conn.id) !== identity) return;
      const view = this.views.get(conn.id) ?? empty(conn);
      view.error = message(error);
      view.agents = [];
      this.#watch.delete(conn.id);
      delete view.sampledAt;
      delete view.health;
      this.views.set(conn.id, view);
    }).finally(() => {
      if (this.#checking.get(conn.id) === check) this.#checking.delete(conn.id);
    });
    this.#checking.set(conn.id, check);
    return check;
  }

  async #measure(conn: ConnectionInfo, force: boolean) {
    const view = this.views.get(conn.id) ?? empty(conn);
    const connection = this.options.registry.require(conn.id);
    view.connection = conn;
    this.views.set(conn.id, view);
    if (conn.kind === "remote" && conn.status !== "connected") {
      view.agents = [];
      this.#watch.delete(conn.id);
      this.#providers.delete(conn.id);
      delete view.health;
      delete view.sampledAt;
      delete view.limits;
      delete view.providers;
      delete view.error;
      return;
    }
    const client = await connection.client?.(false);
    if (client && !client.serverCapabilities.has("machines")) throw new Error("Update Klein on this machine for resource monitoring.");
    const started = performance.now();
    const health = await withDeadline(client ? client.request("machine.status", {}, { wait: false }) :
      this.local.status(), 7500, "Machine health request timed out.");
    if (this.#stopped || this.views.get(conn.id) !== view) return;
    if (!Array.isArray(health.tools) || !Array.isArray(health.reasons) || !Array.isArray(health.specialties) ||
        !Number.isFinite(health.slots) || !Number.isFinite(health.memoryAvailable)) throw new Error("Incomplete machine information.");
    if (client) view.latencyMs = Math.round(client.latencyMs ?? (performance.now() - started));
    if (!client) health.compute = this.settings.hostCompute;
    view.health = health;
    delete view.error;
    view.sampledAt = Date.now();
    const history = view.history;
    if (view.sampledAt - (history.at(-1)?.at ?? 0) > 2500) {
      history.push({ at: view.sampledAt, ...(health.cpuPercent !== undefined && { cpu: health.cpuPercent }),
        ram: Math.round(100 * (1 - health.memoryAvailable / Math.max(health.memoryTotal, 1))) });
      if (history.length > 60) history.shift();
      const watch = this.#watch.get(conn.id) ?? new PressureWatch();
      this.#watch.set(conn.id, watch);
      if (watch.observe(health.pressure === "overloaded", view.sampledAt) && this.settings.notifyPressure) {
        this.options.alert(health.reasons.join(", "), conn.id);
      }
    }
    const detect = force || view.sampledAt - (this.#providers.get(conn.id) ?? 0) > 5 * 60_000;
    const tasks: Promise<unknown>[] = [];
    if (detect) {
      this.#providers.set(conn.id, view.sampledAt);
      tasks.push(withDeadline(connection.detect(), 5500, "Provider discovery timed out.").then((statuses) => {
        view.providers = statuses.filter((s) => s.installed).map(({ provider, authenticated, version }) => ({
          provider, ...(authenticated !== undefined && { authenticated }), ...(version && { version }),
        }));
      }).catch(() => { this.#providers.delete(conn.id); }));
    }
    if (client && health.agents) {
      tasks.push(withDeadline(connection.listSessions(), 5000, "Session list timed out.").then((sessions) => {
        view.agents = sessions.filter((s) => s.busy).map((s) => ({
          id: s.sessionId, provider: s.provider, title: s.title || s.provider, ...(s.pendingPermissions && { approvals: s.pendingPermissions }),
        }));
      }));
    } else view.agents = client ? [] : this.options.active();
    const incoming = this.options.incoming();
    const needResults = this.state.data.jobs.some((job) => job.connectionId === conn.id && (!job.summary || job.summary.status === "running"));
    if (!client || (health.compute && (health.commands || needResults || force || view.commands.some((c) => c.status === "running")))) {
      tasks.push(withDeadline(client ? client.request("command.list", {}) :
        Promise.all([this.local.jobs.list(), ...(incoming?.enabled ? [incoming.jobs.list()] : [])]).then(([own, others]) =>
          [...(own ?? []), ...(others ?? []).map((job) => ({ ...job, id: "incoming:" + job.id }))]), 5000, "Job list timed out.").then((commands) => {
        if (this.#stopped || this.views.get(conn.id) !== view) return;
        this.recordJobs(conn.id, commands);
        view.commands = commands.slice(0, 40);
      }));
    } else if (!health.compute) view.commands = [];
    await Promise.allSettled(tasks);
  }

  protected recordJobs(_id: string, _commands: MachineView["commands"]) {}

  async client(id: string) {
    const remote = await this.options.registry.require(id).client?.();
    if (!remote) throw new Error("Choose a remote computer.");
    return remote;
  }

  async channel(id: string): Promise<WorkspaceChannel> {
    return id === LOCAL ? this.local.workspaces : this.client(id);
  }

  async inspect(params: MachineCalls["inspect"]["params"], { includeWorkspaces = true } = {}): Promise<MachineCalls["inspect"]["result"]> {
    const { connectionId: id, limits } = params;
    const view = this.views.get(id);
    const local = id === LOCAL;
    const conn = this.options.registry.require(id);
    const projects = local ? this.options.store.projects().filter((p) => p.connectionId === undefined).map(({ name, path }) => ({ name, path })) : await conn.listProjects();
    const client = local ? undefined : await this.client(id);
    if (!local && !view?.health?.compute) return { projects, workspaces: [] };
    const channel: WorkspaceChannel = client ?? this.local.workspaces;
    const [workspaces, plans, folders] = await Promise.all([
      includeWorkspaces ? channel.request("workspace.list", {}) : [],
      limits ? (client ? client.request("machine.limits", {}) : this.local.monitor.limits()).catch(() => undefined) : undefined,
      Promise.all(projects.slice(0, 15).map(async (folder) => {
        const state = await channel.request("workspace.info", { cwd: folder.path }).catch(() => undefined);
        return { ...folder, ...(state && { state }) };
      })),
    ]);
    if (plans && view) { view.limits = plans; this.emit(); }
    return { projects: folders, workspaces, ...(plans && { limits: plans }) };
  }

  async wake(id: string) {
    const task = this.#waking.get(id);
    if (task) return task;
    const settings = this.settings.wake[id];
    const connection = this.options.registry.require(id);
    if (!settings || id === LOCAL) throw new Error("Configure Wake-on-LAN for this remote computer first.");
    if (connection.info.status === "connected") return;
    const work = (async () => {
      await sendWake(settings);
      const end = Date.now() + 90_000;
      while (!this.#stopped && Date.now() < end) {
        await delay(3000);
        if (connection.info.status === "closed") await connection.reconnect().catch(() => {});
        if (connection.info.status === "connected") { await this.#sample(connection.info, true); this.emit(); return; }
        if (connection.info.status === "blocked") throw new Error("Check pairing on the remote computer.");
      }
      throw new Error("Sent a magic packet. No connection after 90 seconds. Check that this is the same LAN.");
    })().finally(() => this.#waking.delete(id));
    this.#waking.set(id, work);
    return work;
  }

  resolveName(name: string): string {
    if (name === LOCAL) return name;
    const connections = this.options.registry.list();
    if (connections.some((c) => c.id === name)) return name;
    const matches = connections.filter((c) => c.label.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) throw new Error("Unknown or ambiguous machine. Choose an id from list_machines.");
    return matches[0]!.id;
  }

  /** The computer the user picked for this work, if any. */
  preference(projectId: string, chatId?: string) {
    return (chatId && this.settings.chats[chatId]) || this.settings.projects[projectId]?.target || this.settings.target;
  }

  async place(request: RoutingRequest, signal?: AbortSignal) {
    const named = request.machine || (request.anywhere ? undefined : this.preference(request.projectId));
    const machine = named ? this.resolveName(named) : mayRoam(request) ? undefined : request.origin;
    const config = this.settings.projects[request.projectId];
    const connections = this.options.registry.list();
    if (this.state.reconcile(connections)) await this.state.save();
    if (machine) this.assertSharing(request.projectId, request.origin, machine);
    const candidates = connections.filter((c) => machine ? c.id === machine || c.id === request.origin :
      c.id === request.origin || c.id === LOCAL || config?.shareWith.includes(c.id));
    if (machine && this.settings.wake[machine]?.automatic) await this.wake(machine);
    await Promise.all(candidates.map((c) => {
      const view = this.views.get(c.id);
      if (view?.sampledAt && this.#identities.get(c.id) === identityOf(c) && Date.now() - view.sampledAt < 8000 && (!request.provider || view.providers)) return;
      return this.#sample(c, false);
    }));
    const { machine: _named, ...rest } = request;
    const ranked = () => rankMachines(this.snapshot().machines, this.settings, { ...rest, ...(machine && { machine }), reserved: this.reserved });
    let choices = ranked();
    let first = choices.find((c) => !c.blocked);
    if (!machine && !first) {
      const sleeping = candidates.find((c) => c.status === "closed" && this.settings.wake[c.id]?.automatic);
      if (sleeping) {
        await this.wake(sleeping.id).catch(() => {});
        choices = ranked();
        first = choices.find((c) => !c.blocked);
      }
    }
    if (!first) {
      const reasons = choices.filter((c) => !machine || c.id === machine).map((c) => c.blocked).filter(Boolean);
      throw new Error(reasons.join("\n") || "No eligible computer is connected.");
    }
    signal?.throwIfAborted();
    const id = first.id;
    this.assertSharing(request.projectId, request.origin, id);
    this.assertIdentity(id, this.#identities.get(id));
    return { id, release: this.reserve(id), ...(first.estimateMs !== undefined && { estimatedMs: first.estimateMs }) };
  }

  protected reserve(id: string) {
    this.reserved.set(id, (this.reserved.get(id) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const count = this.reserved.get(id) ?? 1;
      if (count === 1) this.reserved.delete(id); else this.reserved.set(id, count - 1);
    };
  }

  async validateAgent(id: string, provider: ProviderId, mode: PermissionMode) {
    const conn = this.options.registry.require(id);
    const allowed = await conn.permissionModes();
    const modes: PermissionMode[] = ["read-only", "ask", "accept-edits", "full-auto"];
    if (allowed && !allowed.some((v) => modes.indexOf(v) <= modes.indexOf(mode))) throw new Error("No compatible permission mode on " + conn.info.label);
    const available = this.views.get(id)?.providers ?? (await conn.detect()).filter((s) => s.installed);
    if (!available.some((s) => s.provider === provider && s.authenticated !== false)) throw new Error(provider + " is unavailable on " + conn.info.label);
  }
}
