import { join } from "node:path";
import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { MachineHost, MachineTerminals, type CommandSummary, type MachineLimit, type MachineOptions, type WorkingCopyInfo, type WorkspaceChannel } from "@klein-kit/server";
import type { ConnectionInfo, Project, RunEnd, WorktreeSetupReport } from "../shared/ipc.js";
import { LOCAL_CONNECTION_ID as LOCAL } from "../shared/ipc.js";
import type { MachineSettings, MachineSnapshot, MachineView } from "../shared/machines.js";
import type { ConnectionRegistry } from "./connections.js";
import { withDeadline } from "./deadline.js";
import { MachineState } from "./machine-state.js";
import { machineChoices, mayRoam, type RoutingRequest } from "./machine-routing.js";
import type { WorkspaceStore } from "./store.js";

export interface FleetOptions {
  profile: string;
  directory: string;
  registry: Pick<ConnectionRegistry, "list" | "get" | "require">;
  store: Pick<WorkspaceStore, "chat" | "project" | "chatProject" | "projects" | "projectFolders" | "activeChats" | "chatExecutions">;
  /** Agents at work on this computer. */
  active: () => number;
  incoming: () => MachineHost | undefined;
  power: NonNullable<MachineOptions["power"]>;
  counterpart: (projectId: string, connectionId: string) => Promise<Project | null>;
  emit: (snapshot: MachineSnapshot) => void;
  confirm: (message: string, detail: string, action: string) => Promise<boolean>;
  finished: (jobId: string, title: string, success: boolean) => void;
  /** A command in a chat made a worktree that went without files the user has to decide about. */
  asks: (chatId: string, report: WorktreeSetupReport) => void;
  /** A new worktree's setup command ended. */
  setupEnded: (jobId: string, end: RunEnd) => void;
}
export const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const empty = (connection: ConnectionInfo): MachineView => ({ connection });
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
  #checking = new Map<string, Promise<void>>();
  #identities = new Map<string, string | undefined>();
  #providers = new Map<string, number>();
  #tick: NodeJS.Timeout | undefined;
  #stopped = false;
  #error?: string;

  constructor(readonly options: FleetOptions) {
    this.state = new MachineState(options.profile);
    const shared: MachineOptions = {
      reservations: new Set(),
      power: options.power,
      inUse: (cwd) => options.store.activeChats().some((chat) => chat.execution?.cwd === cwd),
    };
    this.local = new MachineHost({ ...shared, allowCompute: () => true, directory: join(options.directory, "local"),
      otherCommands: () => options.incoming()?.activeCommands ?? 0,
    }, () => options.active());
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
    if (identity && identity !== this.identity(id)) throw new Error("This is no longer the computer you paired. Pair with the original one again.");
  }

  start() {
    const poll = async () => {
      try { await this.refresh(); } catch (error) { this.#error = message(error); }
      if (!this.#stopped) {
        const working = this.busy || [...this.views.values()].some(({ health }) =>
          !!health && (health.agents > 0 || health.commands > 0));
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
    await this.state.configure(patch);
    this.emit();
    return this.refresh();
  }

  /** Paired devices may open terminals, run commands and reach files here. Off ends what they have running. */
  async allowWork(hostCompute: boolean) {
    await this.configure({ hostCompute });
    const incoming = this.options.incoming();
    if (hostCompute || !incoming) return;
    incoming.terminals.closeAll();
    const running = (await incoming.jobs.list()).filter((job) => job.status === "running");
    await Promise.all(running.map((job) => incoming.jobs.cancel(job.id).catch(() => {})));
  }

  async refresh(force = false): Promise<MachineSnapshot> {
    const connections = this.options.registry.list();
    for (const id of this.views.keys()) if (!connections.some((entry) => entry.id === id && identityOf(entry) === this.#identities.get(id))) {
      this.views.delete(id);
      this.#identities.delete(id);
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
      this.#providers.delete(conn.id);
    }
    this.#identities.set(conn.id, identity);
    const check = this.#measure(conn, force).catch((error) => {
      if (this.#identities.get(conn.id) !== identity) return;
      const view = this.views.get(conn.id) ?? empty(conn);
      view.error = message(error);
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
      this.#providers.delete(conn.id);
      delete view.health;
      delete view.sampledAt;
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
    if (this.state.data.jobs.some((job) => job.connectionId === conn.id && (!job.summary || job.summary.status === "running")) && (!client || health.compute)) {
      tasks.push(withDeadline(client ? client.request("command.list", {}) : this.local.jobs.list(), 5000, "Job list timed out.")
        .then((commands) => { if (!this.#stopped && this.views.get(conn.id) === view) this.recordJobs(conn.id, commands); }));
    }
    await Promise.allSettled(tasks);
  }

  protected recordJobs(_id: string, _commands: CommandSummary[]) {}

  async client(id: string) {
    const remote = await this.options.registry.require(id).client?.();
    if (!remote) throw new Error("Choose a remote computer.");
    return remote;
  }

  async channel(id: string): Promise<WorkspaceChannel> {
    return id === LOCAL ? this.local.workspaces : this.client(id);
  }

  /** A computer's folders, and its plan limits when asked for. */
  async inspect(id: string, limits: boolean): Promise<{ projects: { name: string; path: string; state?: WorkingCopyInfo }[]; limits?: MachineLimit[] }> {
    const local = id === LOCAL;
    const projects = local ? this.options.store.projects().filter((p) => p.connectionId === undefined).map(({ name, path }) => ({ name, path }))
      : await this.options.registry.require(id).listProjects();
    const client = local ? undefined : await this.client(id);
    if (!local && !this.views.get(id)?.health?.compute) return { projects };
    const channel: WorkspaceChannel = client ?? this.local.workspaces;
    const [plans, folders] = await Promise.all([
      limits ? (client ? client.request("machine.limits", {}) : this.local.monitor.limits()).catch(() => undefined) : undefined,
      Promise.all(projects.slice(0, 15).map(async (folder) => {
        const state = await channel.request("workspace.info", { cwd: folder.path }).catch(() => undefined);
        return { ...folder, ...(state && { state }) };
      })),
    ]);
    return { projects: folders, ...(plans && { limits: plans }) };
  }

  resolveName(name: string): string {
    if (name === LOCAL) return name;
    const connections = this.options.registry.list();
    if (connections.some((c) => c.id === name)) return name;
    const matches = connections.filter((c) => c.label.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) throw new Error("Unknown or ambiguous machine. Choose an id from list_machines.");
    return matches[0]!.id;
  }

  async place(request: RoutingRequest, signal?: AbortSignal) {
    const machine = request.machine ? this.resolveName(request.machine) : mayRoam(request) ? undefined : request.origin;
    const candidates = this.options.registry.list().filter((c) => !machine || c.id === machine || c.id === request.origin);
    const identities = new Map(candidates.map((c) => [c.id, identityOf(c)]));
    await Promise.all(candidates.map((c) => {
      const view = this.views.get(c.id);
      if (view?.sampledAt && this.#identities.get(c.id) === identityOf(c) && Date.now() - view.sampledAt < 8000 && (!request.provider || view.providers)) return;
      return this.#sample(c, false);
    }));
    const { machine: _named, ...rest } = request;
    const choices = machineChoices(this.snapshot().machines, { ...rest, ...(machine && { machine }), reserved: this.reserved });
    const id = choices.find((c) => !c.blocked)?.id;
    if (!id) {
      const reasons = choices.filter((c) => !machine || c.id === machine).map((c) => c.blocked).filter(Boolean);
      throw new Error(reasons.join("\n") || "No eligible computer is connected.");
    }
    signal?.throwIfAborted();
    // Nothing goes to a computer that took this one's place while it was being checked.
    if (id !== LOCAL && !identities.get(id)) throw new Error("This computer needs to be paired again.");
    this.assertIdentity(id, identities.get(id));
    return { id, release: this.reserve(id) };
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
