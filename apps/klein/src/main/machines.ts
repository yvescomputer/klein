import { randomUUID } from "node:crypto";
import type { PermissionMode } from "@klein-kit/core";
import { copyWorkspace, receiveChanges, type CommandRequest, type CommandResult, type CommandSummary, type WorkspaceReview } from "@klein-kit/server";
import { LOCAL_CONNECTION_ID as LOCAL, NO_PROJECT, type Project, type StartSessionRequest } from "../shared/ipc.js";
import { pickedMachine, taskSlotLabel, type BrowseLocation, type MachineCalls, type MachineJob, type MachineResult, type MachineRun, type WorkspaceLink } from "../shared/machines.js";
import { familyMemberOn, projectFamilies } from "../shared/project-families.js";
import { MachineFleet, message } from "./machine-fleet.js";
import { observe, rankMachines, timingKey } from "./machine-routing.js";
import type { ChatRecord } from "./store.js";
import { withDeadline } from "./deadline.js";

export interface ExecutionSource {
  connectionId: string;
  cwd: string;
  projectId: string;
}
export interface PreparedExecution {
  connectionId: string;
  link?: WorkspaceLink;
  release: () => void;
}
function summary({ output, truncated, ...entry }: CommandResult): CommandSummary { return entry; }

export class Machines extends MachineFleet {
  #launching = new Map<string, { hash: string; work: Promise<MachineResult> }>();
  #reviews = new Map<string, { from: string; to: string }>();
  #applying = new Set<string>();
  #syncing = new Map<string, Promise<WorkspaceReview>>();

  override async close() {
    const closing = super.close();
    await withDeadline(Promise.allSettled(this.#syncing.values()), 2500, "Checkpoints still in progress.").catch(() => {});
    await closing;
    await this.state.flush();
  }

  assertChat(chat: ChatRecord | undefined) {
    if (!chat?.execution || chat.connectionId === LOCAL) return;
    const link = this.getLink(chat.execution.id);
    this.assertIdentity(chat.connectionId, link.identity);
    if (link.connectionId !== chat.connectionId || link.workspace.cwd !== chat.execution.cwd) throw new Error("The chat’s workspace changed.");
  }

  source(projectId: string, chatId?: string): ExecutionSource {
    const chat = chatId !== undefined ? this.options.store.chat(chatId) : undefined;
    if (chatId && chat?.projectId !== projectId) throw new Error("That chat doesn’t belong to this project.");
    const project = chat ? this.options.store.chatProject(chat) : this.options.store.project(projectId);
    if (!project || projectId === NO_PROJECT) throw new Error("Choose a project to delegate its work.");
    return { projectId, connectionId: chat?.connectionId ?? project.connectionId ?? LOCAL, cwd: chat?.worktree?.path ?? project.path };
  }

  async counterpart(projectId: string, id: string): Promise<Project | undefined> {
    const project = this.options.store.project(projectId);
    if (project && (project.connectionId ?? LOCAL) === id) return project;
    const all = this.options.store.projects();
    const match = familyMemberOn(all, projectFamilies(all), projectId, id === LOCAL ? undefined : id);
    if (match) return match;
    return await this.options.counterpart(projectId, id).catch(() => null) ?? undefined;
  }

  preview(params: MachineCalls["preview"]["params"]) {
    const { projectId, chatId, command } = params;
    const source = this.source(projectId, chatId);
    const timing = command ? this.state.data.history[timingKey(projectId, command)] : undefined;
    const mode = params.provider && chatId ? this.options.store.chat(chatId)?.mode : undefined;
    const origin = this.views.get(source.connectionId)?.health;
    const picked = params.machine || (params.anywhere ? undefined : this.preference(projectId, chatId));
    return rankMachines(this.snapshot().machines, this.settings, {
      ...params, origin: source.connectionId, ...(picked && { machine: picked }),
      background: true, compute: true, reserved: this.reserved, ...(mode && { mode }), ...(timing && { timing }),
    }).map(({ id, estimateMs, blocked }) => {
      const view = this.views.get(id);
      const health = view?.health;
      const reasons = [
        ...(id !== source.connectionId && origin?.pressure === "overloaded" ? ["Source under load"] : []),
        ...(id !== source.connectionId && origin?.onBattery ? ["Source on battery"] : []),
        ...(id === source.connectionId && !params.isolate ? ["No transfer"] : []),
        ...(health ? [health.pressure, taskSlotLabel(health.slots), ...health.specialties] : []),
        ...(view?.latencyMs !== undefined ? [view.latencyMs + " ms"] : []),
      ];
      return { id, reason: reasons.join(" · "), ...(blocked && { blocked }), ...(estimateMs !== undefined && { estimateMs }) };
    });
  }

  async isolate(source: ExecutionSource, id: string, label: string, signal?: AbortSignal) {
    const { connectionId: origin, cwd, projectId } = source;
    const identity = this.identity(id);
    const originIdentity = this.identity(origin);
    this.assertSharing(projectId, origin, id);
    const [src, dst, target] = await Promise.all([this.channel(origin), this.channel(id), this.counterpart(projectId, id)]);
    signal?.throwIfAborted();
    this.assertSharing(projectId, origin, id);
    this.assertIdentity(origin, originIdentity);
    this.assertIdentity(id, identity);
    const project = this.settings.projects[projectId];
    const start = performance.now();
    const extras = origin === LOCAL && id !== LOCAL ? project?.extras : undefined;
    const cached = this.state.data.workspaces.find((w) => w.projectId === projectId && w.connectionId === id &&
      w.identity === identity && w.workspace.project === target?.path && w.origin === origin && w.originCwd === cwd);
    const { workspace, bytes, omitted } = await copyWorkspace(src, dst, cwd, target?.path, extras, cached?.workspace);
    const view = this.views.get(id);
    if (view && bytes >= 65536) view.throughputMBs = bytes / 1024 ** 2 * 1000 / Math.max(1, performance.now() - start);
    const link: WorkspaceLink = {
      id: workspace.id, projectId, origin, originCwd: cwd, workspace, bytes, omitted, label, connectionId: id,
      ...(identity && { identity }), ...(originIdentity && { originIdentity }),
    };
    this.state.data.workspaces.unshift(link);
    await this.state.save();
    this.emit();
    signal?.throwIfAborted();
    this.assertIdentity(id, identity);
    this.assertSharing(projectId, origin, id);
    if (project?.setup && id !== LOCAL) {
      const setup = await this.dispatch(id, { id: randomUUID(), cwd: workspace.cwd, command: project.setup, timeoutMs: 10 * 60_000 });
      const done = await this.wait(id, setup, signal);
      if (done.status !== "completed") throw new Error("Workspace setup failed. " + done.output.slice(-2000));
    }
    return link;
  }

  /** Keep the sidebar project constant. Only the execution directory changes. */
  async prepare(request: StartSessionRequest, mode: PermissionMode): Promise<PreparedExecution | undefined> {
    if (request.chatId || request.petStudio || request.projectId === NO_PROJECT) return undefined;
    const parentId = request.startedBy ?? request.spawnedFrom;
    const parent = parentId && this.options.store.chat(parentId);
    const here = this.options.store.project(request.projectId);
    if (!here || (here.connectionId ?? LOCAL) !== request.connectionId) throw new Error("Choose a project on the selected computer.");
    const sameParent = parent && parent.projectId === here.id ? parent : undefined;
    this.assertChat(sameParent);
    const hint = request.execution;
    const machine = pickedMachine(hint?.machine) ?? this.preference(here.id, parentId);
    const remoteWorktree = request.connectionId !== LOCAL && request.worktree === true;
    const canUseSource = !remoteWorktree && !sameParent?.execution && !sameParent?.worktree;
    // A chat the user starts runs on the computer picked for it in the composer.
    // No monitors or provider probes on that path.
    if (!parent && !hint && !remoteWorktree) return undefined;
    const source = this.source(here.id, sameParent?.id);
    const target = remoteWorktree && !hint ? request.connectionId : machine;
    const { machine: _named, ...needs } = hint ?? {};
    const choice = await this.place({
      ...needs, ...(target && { machine: target }),
      projectId: here.id, origin: source.connectionId, provider: request.provider, mode,
      compute: remoteWorktree, background: !!parent,
    });
    try {
      const id = choice.id;
      if (id === source.connectionId && canUseSource) {
        return { connectionId: id, release: choice.release };
      }
      const link = await this.isolate(source, id, parent ? "Delegated thread" : "Isolated chat");
      return { connectionId: id, link, release: choice.release };
    } catch (error) {
      choice.release();
      throw error;
    }
  }

  bind(link: WorkspaceLink, chatId: string) {
    link.chatId = chatId;
    void this.state.save().catch(() => {});
    this.emit();
  }

  getLink(id: string) {
    const link = this.state.data.workspaces.find((w) => w.id === id);
    if (!link) throw new Error("This checkout is no longer in Machines.");
    return link;
  }

  async recover(chat: ChatRecord): Promise<WorkspaceLink> {
    const link = chat.execution && this.getLink(chat.execution.id);
    if (!link || link.origin !== LOCAL || link.connectionId === LOCAL || link.chatId !== chat.id) {
      throw new Error("No local snapshot for this chat.");
    }
    const tree = link.checkpoint?.tree ?? link.workspace.tree;
    const workspace = await this.local.workspaces.restoreTree(link.originCwd, tree);
    const copy: WorkspaceLink = {
      ...link, workspace, id: workspace.id, connectionId: LOCAL, bytes: 0,
      label: "Recovered · " + chat.title, base: link.base ?? link.workspace.tree,
    };
    delete copy.chatId;
    delete copy.identity;
    delete copy.undo;
    delete copy.checkpoint;
    delete copy.checkpointError;
    this.state.data.workspaces.unshift(copy);
    await this.state.save();
    this.emit();
    return copy;
  }

  /** Pull the worker's files into the origin object store. Never edit its working directory. */
  async checkpoint(id: string) {
    const link = this.state.data.workspaces.find((w) => w.id === id);
    if (!link || link.origin !== LOCAL || link.connectionId === LOCAL) return;
    try {
      await this.#syncing.get(id)?.catch(() => {});
      await this.#receive(link);
    } catch (error) {
      link.checkpointError = message(error);
      await this.state.save().catch(() => {});
      this.emit();
    }
  }

  #receive(link: WorkspaceLink) {
    const pending = this.#syncing.get(link.id);
    if (pending) return pending;
    const work = (async () => {
      this.assertIdentity(link.connectionId, link.identity);
      this.assertIdentity(link.origin, link.originIdentity);
      const [src, dst] = await Promise.all([this.channel(link.connectionId), this.channel(link.origin)]);
      this.assertIdentity(link.connectionId, link.identity);
      this.assertIdentity(link.origin, link.originIdentity);
      const version = await receiveChanges(src, dst, link.workspace, link.originCwd, link.base);
      if (link.origin === LOCAL && link.connectionId !== LOCAL) {
        link.checkpoint = { tree: version.to, savedAt: Date.now() };
        delete link.checkpointError;
        await this.state.save();
        this.emit();
      }
      return version;
    })().finally(() => this.#syncing.delete(link.id));
    this.#syncing.set(link.id, work);
    return work;
  }

  async review(id: string): Promise<WorkspaceReview> {
    const link = this.getLink(id);
    const from = link.base ?? link.workspace.tree;
    if (link.origin === LOCAL && link.checkpoint && this.options.registry.get(link.connectionId).info.status !== "connected") {
      const to = link.checkpoint.tree;
      const result = await this.local.workspaces.request("workspace.import", {
        cwd: link.originCwd, snapshot: { tree: to, basis: to, bytes: 0, omitted: 0 }, from,
      });
      this.#reviews.set(id, { from, to });
      return result;
    }
    this.assertIdentity(link.connectionId, link.identity);
    const src = await this.channel(link.connectionId);
    const [result, metadata] = await Promise.all([
      this.#receive(link),
      src.request("workspace.review", { id }).catch(() => undefined),
    ]);
    this.#reviews.set(id, { from: result.from, to: result.to });
    return { ...result, ...(metadata?.commits && { commits: metadata.commits }) };
  }

  async apply({ id, from, to, undo }: MachineCalls["apply"]["params"]) {
    if (this.#applying.has(id)) throw new Error("This result is being applied.");
    const link = this.getLink(id);
    const checked = undo ? link.undo : this.#reviews.get(id);
    if (!checked || from !== checked.from || to !== checked.to) throw new Error("Review the changes again before applying.");
    this.#applying.add(id);
    try {
      this.assertIdentity(link.origin, link.originIdentity);
      const dst = await this.channel(link.origin);
      this.assertIdentity(link.origin, link.originIdentity);
      const result = await dst.request("workspace.apply", { cwd: link.originCwd, from, to });
      if (!result.conflicts.length && result.files.length) {
        link.base = to;
        if (undo) delete link.undo;
        else link.undo = { from: to, to: from };
        this.#reviews.delete(id);
        await this.state.save();
        this.emit();
      }
      return result;
    } finally { this.#applying.delete(id); }
  }

  async discard(id: string, connectionId?: string) {
    if (this.#syncing.has(id) || this.#applying.has(id)) throw new Error("Wait for synchronization to finish.");
    const link = this.state.data.workspaces.find((w) => w.id === id);
    const host = link?.connectionId ?? connectionId;
    if (!host) throw new Error("Choose the computer that owns this checkout.");
    this.assertIdentity(host, link?.identity);
    if (this.options.workflowUses?.(id)) throw new Error("Stop the workflow before removing its copy.");
    if (this.options.store.activeChats().some((chat) => chat.execution?.id === id)) throw new Error("A saved chat still needs this workspace.");
    if (link && this.state.data.workspaces.some((w) => w.origin === host && w.originCwd === link.workspace.cwd)) throw new Error("Another workspace still points to this one.");
    const src = await this.channel(host);
    await src.request("workspace.discard", { id });
    this.state.data.workspaces = this.state.data.workspaces.filter((w) => w.id !== id);
    this.#reviews.delete(id);
    await this.state.save();
    this.emit();
  }

  async dispatch(id: string, request: CommandRequest) {
    if (id === LOCAL) return this.local.jobs.run(request);
    const client = await this.client(id);
    try {
      return await client.request("command.run", request);
    } catch (error) {
      // Only re-read the id after an ambiguous disconnect. Never repeat side effects.
      if ((error as { code?: string })?.code !== "CONNECTION_LOST") throw error;
      return client.request("command.get", { id: request.id });
    }
  }

  async wait(connectionId: string, job: CommandResult, signal?: AbortSignal) {
    const cancel = () => { void this.job({ connectionId, id: job.id, cancel: true }).catch(() => {}); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) { cancel(); signal.throwIfAborted(); }
      while (job.status === "running") {
        signal?.throwIfAborted();
        job = await this.job({ connectionId, id: job.id, waitMs: 5000 });
      }
      return job;
    } finally { signal?.removeEventListener("abort", cancel); }
  }

  #runner(id: string) {
    if (!id.startsWith("incoming:")) return { jobs: this.local.jobs, id };
    const incoming = this.options.incoming();
    if (!incoming) throw new Error("Remote Access is off.");
    return { jobs: incoming.jobs, id: id.slice("incoming:".length) };
  }

  async job({ connectionId, id, cancel, waitMs }: MachineCalls["job"]["params"]): Promise<CommandResult> {
    this.assertIdentity(connectionId, this.state.data.jobs.find((j) => j.id === id && j.connectionId === connectionId)?.identity);
    let result: CommandResult;
    if (connectionId === LOCAL) {
      const local = this.#runner(id);
      result = cancel ? await local.jobs.cancel(local.id) : await local.jobs.get(local.id, waitMs);
      result.id = id;
    } else {
      const client = await this.client(connectionId);
      result = cancel ? await client.request("command.cancel", { id }) :
        await client.request("command.get", { id, ...(waitMs !== undefined && { waitMs }) });
    }
    this.recordJobs(connectionId, [summary(result)]);
    return result;
  }

  async artifact({ connectionId, id, name }: MachineCalls["artifact"]["params"]) {
    this.assertIdentity(connectionId, this.state.data.jobs.find((j) => j.id === id && j.connectionId === connectionId)?.identity);
    const local = this.#runner(id);
    const file = connectionId === LOCAL ? await local.jobs.artifact(local.id, name) :
      await (await this.client(connectionId)).request("command.artifact", { id, name });
    if (file.name !== name || file.data.length > 24 * 1024 ** 2) throw new Error("Invalid artifact.");
    return Buffer.from(file.data, "base64");
  }

  async #browser({ connectionId, cwd }: BrowseLocation) {
    this.assertIdentity(connectionId, this.state.data.workspaces.find((w) => w.connectionId === connectionId && w.workspace.cwd === cwd)?.identity);
    const channel = await this.channel(connectionId);
    if (connectionId === LOCAL && !this.options.store.projects().some((p) => !p.connectionId && p.path === cwd) &&
      !(await channel.request("workspace.list", {})).some((w) => w.cwd === cwd)) throw new Error("Choose a project or isolated copy.");
    return channel;
  }

  async files(params: BrowseLocation) {
    const { cwd, path } = params;
    return (await this.#browser(params)).request("workspace.files", { cwd, path });
  }

  async previewFile(params: BrowseLocation) {
    const { cwd, path } = params;
    const { size, data } = await (await this.#browser(params)).request("workspace.file", { cwd, path, offset: 0 });
    if (data.length > 360_000) throw new Error("Invalid file preview.");
    const bytes = Buffer.from(data, "base64");
    return { size, truncated: bytes.length < size, ...(!bytes.includes(0) && { text: bytes.toString() }) };
  }

  async download(params: BrowseLocation) {
    const { cwd, path } = params;
    const channel = await this.#browser(params);
    const maxBytes = 64 * 1024 ** 2;
    const maxBase64 = 360_000;
    const window = 16;
    const decode = (chunk: { size: number; modified: number; data: string }) => {
      if (!Number.isSafeInteger(chunk.size) || chunk.size < 0 || chunk.size > maxBytes || chunk.data.length > maxBase64) {
        throw new Error("Choose a file up to 64 MB.");
      }
      return Buffer.from(chunk.data, "base64");
    };
    const first = await channel.request("workspace.file", { cwd, path, offset: 0 });
    const head = decode(first);
    const { size, modified } = first;
    if ((!head.length && size > 0) || head.length > size) throw new Error("Incomplete download.");
    if (head.length === size) return head;
    const step = head.length;
    const count = Math.ceil(size / step);
    const parts = new Array<Buffer>(count);
    parts[0] = head;
    let next = 1;
    let failure: unknown;
    const workers = Array.from({ length: Math.min(window, count - 1) }, async () => {
      while (failure === undefined) {
        const index = next++;
        if (index >= count) return;
        const offset = index * step;
        try {
          const chunk = await channel.request("workspace.file", { cwd, path, offset });
          const data = decode(chunk);
          if (chunk.size !== size || chunk.modified !== modified) throw new Error("File changed. Try again.");
          if (data.length !== Math.min(step, size - offset)) throw new Error("Incomplete download.");
          parts[index] = data;
        } catch (error) {
          failure ??= error;
          return;
        }
      }
    });
    await Promise.allSettled(workers);
    if (failure !== undefined) throw failure;
    return Buffer.concat(parts, size);
  }

  protected override recordJobs(id: string, commands: CommandSummary[]) {
    let changed = false;
    for (const entry of commands) {
      const job = this.state.data.jobs.find((j) => j.connectionId === id && j.id === entry.id);
      if (!job || job.summary?.status === entry.status || (job.identity && job.identity !== this.identity(id))) continue;
      job.summary = entry;
      delete job.error;
      changed = true;
      if (entry.status !== "running") {
        if (job.workspaceId) void this.checkpoint(job.workspaceId);
        // Elapsed host time plus the setup and transfer measured at dispatch.
        if (entry.status === "completed" && entry.endedAt) {
          observe(this.state.data.history, job.timingKey, id, entry.endedAt - entry.startedAt + (job.setupMs ?? 0));
        }
        this.options.finished(job.id, entry.executable + " · " + this.options.registry.get(id).info.label, entry.status === "completed");
      }
    }
    if (changed) { void this.state.save().catch(() => {}); this.emit(); }
  }

  async run(request: MachineRun, caller?: { chatId: string; mode: PermissionMode }, signal?: AbortSignal): Promise<MachineResult> {
    if (!request.command?.trim() || request.command.length > 64_000) throw new Error("Enter a command of up to 64,000 characters.");
    if (caller && (caller.mode === "read-only" || caller.chatId !== request.chatId)) throw new Error("This chat cannot run commands.");
    const id = request.requestId && request.chatId ? timingKey(request.chatId, request.requestId) : randomUUID();
    const key = timingKey(request.projectId, request.command);
    const hash = timingKey(request.projectId, JSON.stringify([
      request.command, request.machine, request.isolate, request.remoteOnly, request.artifacts, request.timeoutMs,
      request.platform, request.tools, request.specialty, request.gpuMB,
    ]));
    const pending = this.#launching.get(id);
    if (pending) {
      if (pending.hash !== hash) throw new Error("Use a fresh request id for a different command.");
      return pending.work;
    }
    const existing = this.state.data.jobs.find((job) => job.id === id);
    if (existing) {
      if (existing.requestHash ? existing.requestHash !== hash : existing.timingKey !== key) throw new Error("Use a fresh request id for a different command.");
      return { job: existing, result: await this.job({ connectionId: existing.connectionId, id }) };
    }
    const work = this.#startJob(id, key, hash, request, caller, signal);
    this.#launching.set(id, { hash, work });
    try { return await work; } finally { this.#launching.delete(id); }
  }

  async #startJob(id: string, timing: string, requestHash: string, request: MachineRun, caller?: { chatId: string; mode: PermissionMode }, signal?: AbortSignal) {
    if (request.chatId) this.assertChat(this.options.store.chat(request.chatId));
    const source = this.source(request.projectId, request.chatId);
    const originIdentity = this.identity(source.connectionId);
    const machine = request.machine || this.preference(request.projectId, request.chatId);
    const history = this.state.data.history[timing];
    const startedAt = Date.now();
    const choice = await this.place({ ...request, ...(machine && { machine }), origin: source.connectionId, compute: true, background: true,
      ...(history && { timing: history }) }, signal);
    try {
      const connectionId = choice.id;
      const identity = this.identity(connectionId);
      const host = this.options.registry.require(connectionId).info;
      if (caller && connectionId === LOCAL && request.remoteOnly) throw new Error("No authorized remote computer is available for this task.");
      if (caller && caller.mode !== "full-auto" && !await this.options.confirm("Run command on " + host.label + "?",
        "This runs a shell command as the account on that machine.\n\n" + request.command, "Run command")) throw new Error("The command was declined.");
      signal?.throwIfAborted();
      if (caller?.mode === "read-only") throw new Error("This chat is now read-only.");
      this.assertIdentity(connectionId, identity);
      this.assertIdentity(source.connectionId, originIdentity);
      const isolate = connectionId !== source.connectionId || request.isolate;
      const link = isolate ? await this.isolate(source, connectionId, "Command", signal) : undefined;
      const cwd = link?.workspace.cwd ?? source.cwd;
      signal?.throwIfAborted();
      const job: MachineJob = {
        id, connectionId, projectId: request.projectId, startedAt, setupMs: Date.now() - startedAt, timingKey: timing, requestHash,
        ...(identity && { identity }),
        ...(request.chatId && { chatId: request.chatId }), ...(link && { workspaceId: link.id }),
        ...(choice.estimatedMs !== undefined && { estimatedMs: choice.estimatedMs }),
      };
      this.state.data.jobs.unshift(job);
      this.state.data.jobs = this.state.data.jobs.filter((j, i) => i < 100 || j.summary?.status === "running");
      await this.state.save();
      try {
        this.assertIdentity(connectionId, identity);
        this.assertSharing(request.projectId, source.connectionId, connectionId);
        signal?.throwIfAborted();
        const result = await this.dispatch(connectionId, { id, cwd, command: request.command,
          ...(request.artifacts && { artifacts: request.artifacts }), ...(request.timeoutMs && { timeoutMs: request.timeoutMs }) });
        this.recordJobs(connectionId, [summary(result)]);
        return { job, result };
      } catch (error) {
        job.error = message(error);
        await this.state.save();
        this.emit();
        throw error;
      }
    } finally { choice.release(); }
  }
}
