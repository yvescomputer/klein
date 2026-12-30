import { createHash, randomUUID } from "node:crypto";
import type { PermissionMode } from "@klein-kit/core";
import { copyWorkspace, receiveChanges, type CommandRequest, type CommandResult, type CommandSummary, type WorkspaceReview } from "@klein-kit/server";
import { LOCAL_CONNECTION_ID as LOCAL, NO_PROJECT, type Project, type StartSessionRequest } from "../shared/ipc.js";
import { pickedMachine, type BrowseLocation, type MachineCalls, type MachineJob, type MachineResult, type MachineRun, type WorkspaceLink } from "../shared/machines.js";
import { familyMemberOn, projectFamilies } from "../shared/project-families.js";
import { MachineFleet, message } from "./machine-fleet.js";
import { machineChoices } from "./machine-routing.js";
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
const digest = (projectId: string, value: string) => createHash("sha256").update(projectId + "\0" + value.trim()).digest("hex");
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

  /** The computers a chat could move to. */
  preview(chatId: string) {
    const chat = this.options.store.chat(chatId);
    if (!chat) throw new Error("Chat no longer available.");
    return machineChoices(this.snapshot().machines, {
      origin: chat.connectionId, provider: chat.provider, ...(chat.mode && { mode: chat.mode }),
      anywhere: true, background: true, compute: true, reserved: this.reserved,
    }).filter(({ id }) => id !== chat.connectionId);
  }

  async isolate(source: ExecutionSource, id: string, label: string, signal?: AbortSignal) {
    const { connectionId: origin, cwd, projectId } = source;
    const identity = this.identity(id);
    const originIdentity = this.identity(origin);
    const [src, dst, target] = await Promise.all([this.channel(origin), this.channel(id), this.counterpart(projectId, id)]);
    signal?.throwIfAborted();
    this.assertIdentity(origin, originIdentity);
    this.assertIdentity(id, identity);
    const project = this.settings.projects[projectId];
    const extras = origin === LOCAL && id !== LOCAL ? project?.extras : undefined;
    const cached = this.state.data.workspaces.find((w) => w.projectId === projectId && w.connectionId === id &&
      w.identity === identity && w.workspace.project === target?.path && w.origin === origin && w.originCwd === cwd);
    const { workspace, bytes, omitted } = await copyWorkspace(src, dst, cwd, target?.path, extras, cached?.workspace);
    const link: WorkspaceLink = {
      id: workspace.id, projectId, origin, originCwd: cwd, workspace, bytes, omitted, label, connectionId: id,
      ...(identity && { identity }), ...(originIdentity && { originIdentity }),
    };
    this.state.data.workspaces.unshift(link);
    await this.state.save();
    this.emit();
    signal?.throwIfAborted();
    this.assertIdentity(id, identity);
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
    const machine = pickedMachine(hint?.machine);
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
      origin: source.connectionId, provider: request.provider, mode,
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
    if (!link) throw new Error("Klein no longer has this copy.");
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

  async job({ connectionId, id, cancel, waitMs }: MachineCalls["job"]["params"]): Promise<CommandResult> {
    this.assertIdentity(connectionId, this.state.data.jobs.find((j) => j.id === id && j.connectionId === connectionId)?.identity);
    let result: CommandResult;
    if (connectionId === LOCAL) {
      result = cancel ? await this.local.jobs.cancel(id) : await this.local.jobs.get(id, waitMs);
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
    const file = connectionId === LOCAL ? await this.local.jobs.artifact(id, name) :
      await (await this.client(connectionId)).request("command.artifact", { id, name });
    if (file.name !== name || file.data.length > 24 * 1024 ** 2) throw new Error("Invalid artifact.");
    return Buffer.from(file.data, "base64");
  }

  /** The folder a chat works in, wherever that is. */
  async #folder(chatId: string) {
    const chat = this.options.store.chat(chatId);
    if (!chat) throw new Error("Chat no longer available.");
    this.assertChat(chat);
    const { connectionId, cwd } = this.source(chat.projectId, chatId);
    return { channel: await this.channel(connectionId), cwd };
  }

  async files(params: BrowseLocation) {
    const { channel, cwd } = await this.#folder(params.chatId);
    return channel.request("workspace.files", { cwd, path: params.path });
  }

  async previewFile(params: BrowseLocation) {
    const { channel, cwd } = await this.#folder(params.chatId);
    const { size, data } = await channel.request("workspace.file", { cwd, path: params.path, offset: 0 });
    if (data.length > 360_000) throw new Error("Invalid file preview.");
    const bytes = Buffer.from(data, "base64");
    return { size, truncated: bytes.length < size, ...(!bytes.includes(0) && { text: bytes.toString() }) };
  }

  async download(params: BrowseLocation) {
    const { path } = params;
    const { channel, cwd } = await this.#folder(params.chatId);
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
        this.options.finished(job.id, entry.executable + " · " + this.options.registry.get(id).info.label, entry.status === "completed");
      }
    }
    if (changed) { void this.state.save().catch(() => {}); this.emit(); }
  }

  async run(request: MachineRun, caller?: { chatId: string; mode: PermissionMode }, signal?: AbortSignal): Promise<MachineResult> {
    if (!request.command?.trim() || request.command.length > 64_000) throw new Error("Enter a command of up to 64,000 characters.");
    if (caller && (caller.mode === "read-only" || caller.chatId !== request.chatId)) throw new Error("This chat cannot run commands.");
    const id = request.requestId && request.chatId ? digest(request.chatId, request.requestId) : randomUUID();
    const hash = digest(request.projectId, JSON.stringify([
      request.command, request.machine, request.remoteOnly, request.artifacts, request.timeoutMs,
      request.platform, request.tools, request.gpuMB,
    ]));
    const pending = this.#launching.get(id);
    if (pending) {
      if (pending.hash !== hash) throw new Error("Use a fresh request id for a different command.");
      return pending.work;
    }
    const existing = this.state.data.jobs.find((job) => job.id === id);
    if (existing) {
      if (existing.requestHash !== hash) throw new Error("Use a fresh request id for a different command.");
      return { job: existing, result: await this.job({ connectionId: existing.connectionId, id }) };
    }
    const work = this.#startJob(id, hash, request, caller, signal);
    this.#launching.set(id, { hash, work });
    try { return await work; } finally { this.#launching.delete(id); }
  }

  async #startJob(id: string, requestHash: string, request: MachineRun, caller?: { chatId: string; mode: PermissionMode }, signal?: AbortSignal) {
    if (request.chatId) this.assertChat(this.options.store.chat(request.chatId));
    const source = this.source(request.projectId, request.chatId);
    const originIdentity = this.identity(source.connectionId);
    const startedAt = Date.now();
    const choice = await this.place({ ...request, origin: source.connectionId, compute: true, background: true }, signal);
    try {
      const connectionId = choice.id;
      const identity = this.identity(connectionId);
      const host = this.options.registry.require(connectionId).info;
      if (caller && connectionId === LOCAL && request.remoteOnly) throw new Error("No paired computer is available for this task.");
      if (caller && caller.mode !== "full-auto" && !await this.options.confirm("Run command on " + host.label + "?",
        "This runs a shell command as the account on that machine.\n\n" + request.command, "Run command")) throw new Error("The command was declined.");
      signal?.throwIfAborted();
      if (caller?.mode === "read-only") throw new Error("This chat is now read-only.");
      this.assertIdentity(connectionId, identity);
      this.assertIdentity(source.connectionId, originIdentity);
      const link = await this.isolate(source, connectionId, "Command", signal);
      signal?.throwIfAborted();
      const job: MachineJob = {
        id, connectionId, projectId: request.projectId, startedAt, requestHash, workspaceId: link.id,
        ...(identity && { identity }),
        ...(request.chatId && { chatId: request.chatId }),
      };
      this.state.data.jobs.unshift(job);
      this.state.data.jobs = this.state.data.jobs.filter((j, i) => i < 100 || j.summary?.status === "running");
      await this.state.save();
      try {
        this.assertIdentity(connectionId, identity);
        signal?.throwIfAborted();
        const result = await this.dispatch(connectionId, { id, cwd: link.workspace.cwd, command: request.command,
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
