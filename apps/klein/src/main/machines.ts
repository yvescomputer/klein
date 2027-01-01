import { createHash, randomUUID } from "node:crypto";
import type { PermissionMode } from "@klein-kit/core";
import { RemoteError } from "@klein-kit/client";
import { copyWorkspace, receiveChanges, type CommandRequest, type CommandResult, type CommandSummary, type WorkspaceChannel, type WorkspaceReview } from "@klein-kit/server";
import {
  DEFAULT_WORKTREE_SETUP, LOCAL_CONNECTION_ID as LOCAL, NO_PROJECT, WORKTREE_SETUP_FILE,
  type OrphanWorktree, type Project, type DirTarget, type FileMatch, type ProjectSetupInfo, type StartSessionRequest, type ToolImage, type WorktreeSetupReport,
} from "../shared/ipc.js";
import { imageInputPath } from "../shared/image-reads.js";
import { pickedMachine, type BrowseLocation, type MachineCalls, type MachineJob, type MachineResult, type MachineRun, type WorkspaceLink } from "../shared/machines.js";
import { familyMemberOn, projectFamilies } from "../shared/project-families.js";
import { MachineFleet, message } from "./machine-fleet.js";
import { machineChoices } from "./machine-routing.js";
import type { ChatRecord } from "./store.js";
import { withDeadline } from "./deadline.js";
import { RemoteFinder } from "./remote-finder.js";
import { remoteFile } from "./remote-media.js";
import { MAX_TOOL_IMAGE_BYTES, sniffImage } from "./tool-images.js";
import { filesToSend, projectSetupInfo, setupToRun, withinLimit } from "./worktree-setup.js";

/** Longer than a fresh install takes, so only one that hangs is stopped. */
const SETUP_TIMEOUT_MS = 10 * 60_000;

export interface ExecutionSource {
  connectionId: string;
  cwd: string;
  projectId: string;
}
export interface PreparedExecution {
  connectionId: string;
  isolated?: Isolated;
  release: () => void;
}
/** A new worktree, what was put into it, and the setup command that may run there. */
export interface Isolated {
  link: WorkspaceLink;
  report: WorktreeSetupReport;
  command: string;
}
const digest = (projectId: string, value: string) => createHash("sha256").update(projectId + "\0" + value.trim()).digest("hex");
const unknownOperation = (error: unknown) => /unknown op/i.test(message(error));
function summary({ output, truncated, ...entry }: CommandResult): CommandSummary { return entry; }

export class Machines extends MachineFleet {
  #launching = new Map<string, { hash: string; work: Promise<MachineResult> }>();
  #reviews = new Map<string, { from: string; to: string }>();
  #applying = new Set<string>();
  #syncing = new Map<string, Promise<WorkspaceReview>>();
  #finder = new RemoteFinder();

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
    if (link.connectionId !== chat.connectionId || link.workspace.cwd !== chat.execution.cwd) throw new Error("The chat’s worktree changed.");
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

  /** A project's worktree setup, wherever the project is. */
  async setupInfo(project: Project): Promise<ProjectSetupInfo> {
    if (project.connectionId === undefined) return projectSetupInfo(project);
    if (this.options.registry.get(project.connectionId).info.status !== "connected") return projectSetupInfo(project);
    const committed = await this.channel(project.connectionId)
      .then((host) => host.request("workspace.file", { cwd: project.path, path: WORKTREE_SETUP_FILE, offset: 0 }))
      .then(({ data }) => Buffer.from(data, "base64").toString(), () => undefined);
    return projectSetupInfo(project, committed);
  }

  /** A worktree of the project on computer `id`, with the files its setup names. Its command is the caller's to run. */
  async isolate(source: ExecutionSource, id: string, label: string, signal?: AbortSignal): Promise<Isolated> {
    const { connectionId: origin, cwd, projectId } = source;
    const identity = this.identity(id);
    const originIdentity = this.identity(origin);
    const project = this.options.store.project(projectId);
    const [src, dst, target, info] = await Promise.all([
      this.channel(origin), this.channel(id), this.counterpart(projectId, id), project && this.setupInfo(project),
    ]);
    signal?.throwIfAborted();
    const { setup, untrusted } = info ? setupToRun(info) : { setup: DEFAULT_WORKTREE_SETUP, untrusted: undefined };
    const computer = id === LOCAL ? undefined : this.options.registry.require(id).info.label;
    const configError = info?.custom === undefined ? info?.repoError : undefined;
    const report: WorktreeSetupReport = {
      copied: [], ...(computer !== undefined && { computer }), ...(untrusted !== undefined && { untrusted }), ...(configError !== undefined && { configError }),
    };
    const failed: string[] = [];
    let extras: string[] = [];
    let withheld: string[] = [];
    // Files a project ignores, or that look like secrets, cross to another computer from this one only.
    if (origin === LOCAL && id !== LOCAL) {
      const left = await this.local.workspaces.leftOut(cwd, setup.copy);
      const found = await filesToSend(cwd, [...left.secrets, ...left.ignored]);
      const allowed = this.settings.secrets[projectId]?.[identity ?? id];
      const { fits, failed: over } = await withinLimit(cwd, allowed === true ? [...found.secrets, ...found.files] : found.files);
      extras = fits;
      failed.push(...found.failed, ...over);
      if (allowed === undefined) withheld = found.secrets;
    }
    this.assertIdentity(origin, originIdentity);
    this.assertIdentity(id, identity);
    const cached = this.state.data.workspaces.find((w) => w.projectId === projectId && w.connectionId === id &&
      w.identity === identity && w.workspace.project === target?.path && w.origin === origin && w.originCwd === cwd);
    const { workspace, bytes, omitted } = await copyWorkspace(src, dst, cwd, target?.path, extras, cached?.workspace);
    const link: WorkspaceLink = {
      id: workspace.id, projectId, origin, originCwd: cwd, workspace, bytes, omitted, label, connectionId: id,
      ...(identity && { identity }), ...(originIdentity && { originIdentity }), ...(withheld.length && { withheld: { cwd, files: withheld } }),
    };
    this.state.data.workspaces.unshift(link);
    await this.state.save();
    this.emit();
    signal?.throwIfAborted();
    this.assertIdentity(id, identity);
    if (origin === id) {
      try {
        const result = await dst.request("workspace.copy", { id: workspace.id, cwd, patterns: setup.copy });
        report.copied = result.copied;
        failed.push(...result.failed);
      } catch (error) {
        failed.push(unknownOperation(error) ? `the project’s ignored files: Klein on ${computer} is too old for it` : message(error));
      }
    } else {
      report.copied = extras;
      if (origin !== LOCAL && omitted > 0) failed.push(omitted === 1 ? "a file that looks like a secret" : `${omitted} files that look like secrets`);
    }
    if (failed.length) report.failed = failed;
    if (withheld.length) report.withheld = { files: withheld };
    report.workspaceId = link.id;
    return { link, report, command: setup.command };
  }

  /** The user's answer about the files a worktree went without, kept for the project's next ones on that computer. */
  async answerSecrets(id: string, send: boolean): Promise<{ files: string[]; error?: string }> {
    const link = this.getLink(id);
    const { withheld, identity, connectionId, projectId } = link;
    if (!withheld) throw new Error("You already answered this.");
    this.assertIdentity(connectionId, identity);
    let sent: { files: string[]; error?: string } = { files: [] };
    if (send) {
      const client = await this.client(connectionId);
      const { fits, failed } = await withinLimit(withheld.cwd, withheld.files);
      const files = await this.local.workspaces.pick(withheld.cwd, fits);
      this.assertIdentity(connectionId, identity);
      try {
        await client.request("workspace.add", { id, files });
        sent = { files: fits, ...(failed.length && { error: failed.join(" ") }) };
      } catch (error) {
        if (!unknownOperation(error)) throw error;
        sent.error = `Klein on ${this.options.registry.require(connectionId).info.label} is too old to add files to this worktree. Update it there. New worktrees get them.`;
      }
    }
    const { secrets } = this.settings;
    await this.configure({ secrets: { ...secrets, [projectId]: { ...secrets[projectId], [identity ?? connectionId]: send } } });
    delete link.withheld;
    // The project's other worktrees there: the same answer, as far as it still reaches them.
    for (const other of this.state.data.workspaces) {
      if (!other.withheld || other.projectId !== projectId || other.connectionId !== connectionId || other.identity !== identity) continue;
      const { cwd, files } = other.withheld;
      delete other.withheld;
      if (!send) continue;
      void withinLimit(cwd, files).then(({ fits }) => this.local.workspaces.pick(cwd, fits))
        .then(async (picked) => (await this.client(connectionId)).request("workspace.add", { id: other.id, files: picked })).catch(() => {});
    }
    await this.state.save();
    this.emit();
    return sent;
  }

  /** Run a project's setup command in a chat's worktree on another computer. The chat goes on meanwhile; `setupEnded` says how it went. */
  async startSetup(link: WorkspaceLink, chatId: string, command: string): Promise<string> {
    const id = randomUUID();
    const { connectionId, identity } = link;
    this.assertIdentity(connectionId, identity);
    const job: MachineJob = { id, connectionId, projectId: link.projectId, chatId, workspaceId: link.id, setup: true, startedAt: Date.now(), ...(identity && { identity }) };
    this.state.data.jobs.unshift(job);
    await this.state.save();
    this.emit();
    void this.dispatch(connectionId, { id, cwd: link.workspace.cwd, command, timeoutMs: SETUP_TIMEOUT_MS }).then((result) => {
      this.recordJobs(connectionId, [summary(result)]);
      // Out of reach meanwhile: the computer's next answer says how it went.
      return this.wait(connectionId, result).catch(() => {});
    }, (error: unknown) => {
      job.error = message(error);
      void this.state.save().catch(() => {});
      this.emit();
      this.options.setupEnded(id, { exitCode: null, failed: true });
    });
    return id;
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
      return { connectionId: id, isolated: await this.isolate(source, id, parent ? "Delegated thread" : "Chat"), release: choice.release };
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
    if (!link) throw new Error("Klein no longer has this worktree.");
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

  /** Whether a chat works in this worktree, or a project was opened inside it. */
  #inUse({ id, connectionId, workspace }: WorkspaceLink): boolean {
    const { store } = this.options;
    return store.chatExecutions().has(id) ||
      store.projectFolders(connectionId === LOCAL ? undefined : connectionId)
        .some((path) => path === workspace.cwd || path.startsWith(workspace.cwd + "/") || path.startsWith(workspace.cwd + "\\"));
  }

  /** The worktrees outside a project's own repository that no chat uses any more, on the computers that answer now. */
  async unused(): Promise<OrphanWorktree[]> {
    const { workspaces, jobs } = this.state.data;
    const idle = workspaces.filter((link) => !this.#inUse(link) &&
      !jobs.some((job) => job.workspaceId === link.id && !job.error && (!job.summary || job.summary.status === "running")) &&
      !workspaces.some((other) => other.origin === link.connectionId && other.originCwd === link.workspace.cwd) &&
      this.options.registry.get(link.connectionId).info.status === "connected");
    const clean = new Set<string>();
    const check = async (link: WorkspaceLink) => {
      const basis = link.base ?? link.workspace.tree;
      this.assertIdentity(link.connectionId, link.identity);
      const host = await this.channel(link.connectionId);
      const { tree, transfer } = await host.request("workspace.capture", { cwd: link.workspace.cwd, basis });
      if (transfer) void host.request("workspace.drop", { transfer }).catch(() => {});
      if (tree === basis) clean.add(link.id);
    };
    // One at a time per computer. What isn't known in time counts as having changes.
    await withDeadline(Promise.all([...new Set(idle.map((link) => link.connectionId))].map(async (host) => {
      for (const link of idle) if (link.connectionId === host) await check(link).catch(() => {});
    })), 8_000, "").catch(() => {});
    return idle.map(({ id, connectionId, projectId, workspace }): OrphanWorktree => ({
      path: workspace.cwd, workspaceId: id, projectId, branch: workspace.branch, dirty: !clean.has(id), unmerged: 0, modifiedAt: workspace.createdAt,
      ...(connectionId !== LOCAL && { computer: this.options.registry.get(connectionId).info.label }),
    }));
  }

  async discard(id: string, connectionId?: string) {
    if (this.#syncing.has(id) || this.#applying.has(id)) throw new Error("Wait for synchronization to finish.");
    const link = this.state.data.workspaces.find((w) => w.id === id);
    const host = link?.connectionId ?? connectionId;
    if (!host) throw new Error("Choose the computer this worktree is on.");
    this.assertIdentity(host, link?.identity);
    if (link ? this.#inUse(link) : this.options.store.chatExecutions().has(id)) throw new Error("A chat or project still works in this worktree.");
    if (link && this.state.data.workspaces.some((w) => w.origin === host && w.originCwd === link.workspace.cwd)) throw new Error("Another worktree still builds on this one.");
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

  /** Files matching an `@` in a chat or project on another computer; undefined when it is on this one. */
  async findFiles({ projectId, chatId }: DirTarget, query: string): Promise<FileMatch[] | undefined> {
    if (projectId === NO_PROJECT) return undefined;
    const { connectionId, cwd } = this.source(projectId, chatId);
    if (connectionId === LOCAL) return undefined;
    if (chatId !== undefined) this.assertChat(this.options.store.chat(chatId));
    // Typing in the composer is no reason to dial it.
    const { status, label } = this.options.registry.require(connectionId).info;
    if (status !== "connected") throw new Error(`${label} isn't connected.`);
    const channel = await this.channel(connectionId);
    return this.#finder.find(`${connectionId}\0${cwd}`, (path) => channel.request("workspace.files", { cwd, path }), query);
  }

  async previewFile(params: BrowseLocation) {
    const { channel, cwd } = await this.#folder(params.chatId);
    const { size, data } = await channel.request("workspace.file", { cwd, path: params.path, offset: 0 });
    if (data.length > 360_000) throw new Error("Invalid file preview.");
    const bytes = Buffer.from(data, "base64");
    return { size, truncated: bytes.length < size, ...(!bytes.includes(0) && { text: bytes.toString() }) };
  }

  async download(params: BrowseLocation) {
    const { channel, cwd } = await this.#folder(params.chatId);
    return this.#read(channel, cwd, params.path);
  }

  /**
   * An image a chat's agent read on the paired computer the chat runs on,
   * wherever on it that is. Null when that computer has no such image, or
   * doesn't let this one read its files.
   */
  async image(chatId: string, path: string): Promise<ToolImage | null> {
    const chat = this.options.store.chat(chatId);
    const project = chat && this.options.store.chatProject(chat);
    if (!chat || !project) throw new Error("Chat no longer available.");
    this.assertChat(chat);
    const file = imageInputPath(path) && remoteFile(chat.execution?.cwd ?? chat.worktree?.path ?? project.path, path);
    if (!file) return null;
    const release = await this.#imageSlot();
    try {
      const bytes = await this.#read(await this.client(chat.connectionId), file.cwd, file.path, MAX_TOOL_IMAGE_BYTES);
      const mime = sniffImage(bytes.subarray(0, 16));
      return mime === undefined ? null : { bytes, mime };
    } catch (error) {
      // Out of reach for now is not the same as not there: that is asked again.
      if (error instanceof RemoteError && (error.code === "CONNECTION_LOST" || error.code === "TIMEOUT")) throw error;
      if (error instanceof RemoteError) return null;
      throw error;
    } finally {
      release();
    }
  }

  #images = 0;
  #imageQueue: (() => void)[] = [];
  /** A long chat can show dozens at once: a few at a time leave room on the link for what its agent says. */
  async #imageSlot(): Promise<() => void> {
    if (this.#images < 3) this.#images++;
    else await new Promise<void>((resolve) => this.#imageQueue.push(resolve));
    return () => {
      const next = this.#imageQueue.shift();
      if (next) next();
      else this.#images--;
    };
  }

  async #read(channel: WorkspaceChannel, cwd: string, path: string, max = 64 * 1024 ** 2) {
    const parts: Buffer[] = [];
    let size = 0;
    let modified = 0;
    let offset = 0;
    do {
      const chunk = await channel.request("workspace.file", { cwd, path, offset });
      if (!Number.isSafeInteger(chunk.size) || chunk.size < 0 || chunk.size > max || chunk.data.length > 360_000) {
        throw new Error(`Choose a file up to ${max / 1024 ** 2} MB.`);
      }
      if (offset > 0 && (chunk.size !== size || chunk.modified !== modified)) throw new Error("File changed. Try again.");
      size = chunk.size;
      modified = chunk.modified;
      const data = Buffer.from(chunk.data, "base64");
      if ((!data.length && size > 0) || offset + data.length > size) throw new Error("Incomplete download.");
      parts.push(data);
      offset += data.length;
    } while (offset < size);
    return Buffer.concat(parts);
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
        if (job.setup) this.options.setupEnded(job.id, { exitCode: entry.exitCode ?? null, ...(entry.status === "canceled" && { stopped: true }) });
        else this.options.finished(job.id, entry.executable + " · " + this.options.registry.get(id).info.label, entry.status === "completed");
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
      const { link, command, report } = await this.isolate(source, connectionId, "Command", signal);
      if (request.chatId && report.withheld) this.options.asks(request.chatId, report);
      signal?.throwIfAborted();
      if (command) {
        const setup = await this.dispatch(connectionId, { id: randomUUID(), cwd: link.workspace.cwd, command, timeoutMs: SETUP_TIMEOUT_MS });
        const done = await this.wait(connectionId, setup, signal);
        if (done.status !== "completed") throw new Error("The worktree’s setup command failed. " + done.output.slice(-2000));
      }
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
        return { job, result, report };
      } catch (error) {
        job.error = message(error);
        await this.state.save();
        this.emit();
        throw error;
      }
    } finally { choice.release(); }
  }
}
