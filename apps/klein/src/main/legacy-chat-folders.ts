import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { LOCAL_CONNECTION_ID, NO_PROJECT, type ChatSummary, type Project, type StartSessionRequest } from "../shared/ipc.js";
import type { WorkspaceLink } from "./session-service.js";

/** Only folders created by the compatibility path, never normal user projects. */
export function legacyScratchId(root: string, project: Project): string | undefined {
  if (project.connectionId !== undefined || typeof project.path !== "string" || dirname(project.path) !== root) return undefined;
  const name = basename(project.path);
  return /^compat-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name) ? name : undefined;
}

/**
 * On Linux an older service can still own active turns after the window updates.
 * It only starts agents in registered folders. Give it a separate working folder
 * per chat, keeping its temporary project IDs on the service side of IPC.
 * The new service folds these registrations into normal scratch IDs at startup.
 */
export class LegacyChatFolders {
  readonly #byPath = new Map<string, string>();
  readonly #ids = new Set<string>();
  readonly #byChat = new Map<string, string>();

  constructor(private readonly root: string, private readonly link: Pick<WorkspaceLink, "call">) {}

  #visible = (project: Project): boolean => {
    if (!legacyScratchId(this.root, project)) return true;
    this.#byPath.set(project.path, project.id);
    this.#ids.add(project.id);
    return false;
  };

  #chat = (chat: ChatSummary): void => {
    if (!this.#ids.has(chat.projectId)) return;
    this.#byChat.set(chat.id, chat.projectId);
    chat.projectId = NO_PROJECT;
  };

  #workspace(data: { projects: Project[]; chats: ChatSummary[] }): void {
    data.projects = data.projects.filter(this.#visible);
    if (this.#ids.size) data.chats.forEach(this.#chat);
  }

  // These are private copies deserialized from the service. Do not send
  // a folder-open event for an internal registration to the user's window.
  event(channel: string, payload: any): boolean {
    switch (channel) {
      case "klein:open-projects": {
        const visible = (payload as Project[]).filter(this.#visible);
        payload.splice(0, payload.length, ...visible);
        return visible.length > 0;
      }
      case "klein:workspace":
        this.#workspace(payload);
        break;
      case "klein:open-chat":
        if (!this.#visible(payload.project)) {
          this.#chat(payload.chat);
          payload.project.id = NO_PROJECT;
        }
        break;
      case "klein:thread-request":
        if (this.#ids.has(payload.request.projectId)) payload.request.projectId = NO_PROJECT;
        break;
      case "klein:chat-changed":
        if (this.#ids.has(payload.handoff?.result.projectId)) payload.handoff.result.projectId = NO_PROJECT;
        break;
    }
    return true;
  }

  async #startProject(start: StartSessionRequest): Promise<string> {
    if (start.connectionId !== LOCAL_CONNECTION_ID || start.worktree) {
      throw new Error("Choose a project to use a server or a worktree.");
    }
    // Never allocate a new directory on resume. Some intermediate builds
    // already support NO_PROJECT but don't advertise the capability.
    if (start.chatId) return this.#byChat.get(start.chatId) ?? NO_PROJECT;
    const parent = start.startedBy && this.#byChat.get(start.startedBy);
    if (parent) return parent;

    const path = join(this.root, `compat-${randomUUID()}`);
    await mkdir(path, { recursive: true, mode: 0o700 });
    // The ordered link delivers klein:open-projects before the launch reply.
    await this.link.call("launch", { argv: [], links: [], folders: [path] });
    const id = this.#byPath.get(path);
    if (!id) throw new Error("Klein couldn't prepare the chat folder. Try sending again.");
    return id;
  }

  async invoke(channel: string, args: any[]): Promise<unknown> {
    const start: StartSessionRequest | undefined = channel === "session:start-and-prompt"
      ? args[0].start
      : channel === "session:start" ? args[0] : undefined;
    if (start?.projectId === NO_PROJECT) start.projectId = await this.#startProject(start);
    const target = args[0]?.target;
    if (target?.projectId === NO_PROJECT) target.projectId = this.#byChat.get(target.chatId) ?? NO_PROJECT;

    const reply = await this.link.call<any>("invoke", { channel, args });
    if (channel === "app:bootstrap") this.#workspace(reply);
    else if (channel === "chats:list") reply.forEach(this.#chat);
    else if (channel === "chats:fork") this.#chat(reply);
    else if (start && this.#ids.has(start.projectId)) {
      const result = channel === "session:start" ? reply : reply.result;
      this.#byChat.set(result.chatId, start.projectId);
      result.projectId = NO_PROJECT;
    }
    return reply;
  }
}
