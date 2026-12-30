// One channel per originating chat and destination. The host grants access
// locally, on its own screen. Nothing here accepts shell commands, another
// machine's MCP configuration, a full-access bit or a caller-supplied chat id.
import { randomUUID } from "node:crypto";
import type { KleinClient } from "@klein-kit/client";
import type { PairedComputerHost } from "@klein-kit/server";
import {
  errorResult, instructionsFor, isRefusal, resultError, textResult, toolsFor,
  type ComputerAction, type ComputerChat, type ComputerPrompt, type ComputerService, type ComputerState,
  type ComputerPlatform, type PromptAnswer, type ToolDefinition, type ToolResult,
} from "@klein-kit/computer";
import { PairedComputerView } from "./paired-computer-view.js";
import { isSecureServerUrl } from "../shared/ipc.js";
import type { ConnectionRegistry } from "./connections.js";

type Platform = ComputerPlatform | "browser";
type Peer = ReturnType<PairedComputerHost>;
type Confirm = (message: string, detail: string, accept: string) => Promise<boolean>;
export interface PairingOptions {
  connections: () => Pick<ConnectionRegistry, "require" | "list">;
  confirm: Confirm;
  /** The user lets agents on paired computers ask to use this one. */
  allowed: () => boolean;
}

interface Options extends PairingOptions {
  platform: Platform;
  service: ComputerService;
  enabled: () => boolean;
  sharing: () => boolean;
  changed: () => void;
  action: (event: ComputerAction) => void;
  showDesktop: (chatId: string) => Promise<number>;
  forget: (chatId: string) => void;
}

export const PAIRED_INSTRUCTIONS =
  "Paired: list_computers() -> list_computers(machine) -> remote_computer(machine,tool,arguments) -> release_computer(machine). Never transfer secrets across machines; keep approvals/confirm_action/request_handoff on target.";

const machine = { type: "string" };
export const PAIRED_TOOLS: ToolDefinition<string>[] = [
  {
    name: "list_computers", title: "Paired computers",
    description: "List paired machines, or pass `machine` for platform/rules/schemas.",
    inputSchema: { type: "object", properties: { machine } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "remote_computer", title: "Use paired computer",
    description: "Run one Computer tool on paired `machine` (inspect via `list_computers(machine)` first).",
    inputSchema: { type: "object", properties: {
      machine, tool: { type: "string" }, arguments: { type: "object", additionalProperties: true },
    }, required: ["machine", "tool"] },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: "release_computer", title: "Release paired computer",
    description: "Disconnect paired `machine` and close its private desktop.",
    inputSchema: { type: "object", properties: { machine }, required: ["machine"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

function allowedTools(platform: Platform) {
  // File selection for upload requires a local user and local paths.
  return toolsFor(platform).filter((tool) => tool.name !== "browser_upload").map((tool) =>
    tool.name === "browser_tabs" ? {
      ...tool, description: "Extension status and this connection's own browser tabs.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    } : tool,
  );
}

interface Incoming {
  id: string;
  address: string;
  view: PairedComputerView;
  readOnly: boolean;
  controller: AbortController;
  approved: boolean;
  busy: boolean;
  timer?: NodeJS.Timeout;
  end: () => void;
}

interface Outgoing {
  binding: ComputerChat;
  machine: string;
  label: string;
  channel: string;
  controller: AbortController;
  client?: KleinClient;
  platform?: Platform;
  readOnly?: boolean;
  off?: () => void;
  busy: boolean;
  approved: boolean;
  tool: string;
  preview?: string;
  previewAt?: number;
  waiting?: boolean;
  desktop?: boolean;
  activityTimer?: NodeJS.Timeout;
  resume?: () => void;
  timer?: NodeJS.Timeout;
}

const IDLE_MS = 15 * 60_000;
const MAX_CALL_MS = 30 * 60_000;
const endReason = () => errorResult("STOPPED_BY_USER", "Computer access ended. Check what happened before repeating any action.");
const readOnlyRefusal = () => errorResult("READ_ONLY", "This Computer session permits observations only.");
const active = (platform: unknown): platform is Platform => platform === "linux" || platform === "macos" || platform === "browser";

/** Native dialogs cannot always be dismissed during shutdown. An answer
 * received after cancellation must neither grant access nor keep a call alive. */
function untilClosed<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("Computer access ended."));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function detail(prompt: ComputerPrompt): string {
  switch (prompt.kind) {
    case "enable": return "";
    case "access": return [prompt.scope === "user" ? "Use your own app" : "Open a private copy", prompt.app.name, prompt.warning, prompt.detail].filter(Boolean).join("\n");
    case "site": return `Use your signed-in browser on ${prompt.site}\n${prompt.url}`;
    case "action": return [prompt.summary, prompt.app?.name, prompt.tab?.url].filter(Boolean).join("\n");
    case "handoff": return [prompt.reason, prompt.app?.name, prompt.tab?.url].filter(Boolean).join("\n");
  }
}

export class PairedComputers {
  readonly #incoming = new Map<string, Incoming>();
  readonly #outgoing = new Set<Outgoing>();
  readonly #options: Options;
  #asking = false;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Host-side access prompts must stay on this computer. They are never
   * answered by the initiating agent, the remote settings API, or auto mode. */
  async ask(prompt: ComputerPrompt, signal: AbortSignal): Promise<PromptAnswer> {
    const entry = this.#incoming.get(prompt.chatId);
    if (!entry?.approved || signal.aborted || prompt.kind === "enable" || !this.#options.sharing()) return "deny";
    entry.view.suspend();
    const handoff = prompt.kind === "handoff";
    const access = prompt.kind === "access" || prompt.kind === "site";
    const desktopStep = handoff && !prompt.tab && this.#options.platform === "linux" &&
      !!this.#options.service.state().chats.find((chat) => chat.chatId === entry.id)?.desktop;
    if (handoff && (prompt.tab || desktopStep)) {
      const show = await untilClosed(this.#options.confirm(
        `Paired computer ${entry.address} needs your help`, detail(prompt),
        prompt.tab ? "Show tab" : "Show private desktop",
      ), signal).catch(() => false);
      if (!show || signal.aborted || entry.controller.signal.aborted) return "deny";
      if (prompt.tab) await this.#options.service.showBrowserTab(entry.id, Number(prompt.tab.id.slice(1)));
      else await this.#options.showDesktop(entry.id);
      if (signal.aborted || entry.controller.signal.aborted) {
        if (desktopStep) await this.#options.service.sendBack(entry.id);
        return "deny";
      }
    }
    const approved = await untilClosed(this.#options.confirm(
      `Paired computer ${entry.address} · ${handoff ? "Your turn" : "Allow this request?"}`,
      detail(prompt), handoff ? "Hand back" : access ? "Allow for this connection" : "Allow once",
    ), signal).catch(() => false);
    if (desktopStep) await this.#options.service.sendBack(entry.id);
    return approved && this.#incoming.has(entry.id) && !signal.aborted ? handoff ? "done" : access ? "chat" : "allow" : "deny";
  }

  readonly host: PairedComputerHost = (address, signal, restricted): Peer => {
    const channels = new Map<string, Incoming>();
    signal.addEventListener("abort", () => {
      for (const channel of channels.values()) channel.end();
    }, { once: true });
    const available = () => !signal.aborted && this.#options.sharing() && !this.#options.service.paused;
    return {
      "computer.describe": () => available() ? { enabled: true, platform: this.#options.platform } : { enabled: false },
      "computer.open": async ({ channel, readOnly }) => {
        if (!available()) throw new Error("Paired Computer access is off on this machine.");
        if (channels.has(channel) || this.#incoming.size >= 8 || this.#asking) throw new Error("This computer is busy. Try again later.");
        const id = randomUUID();
        const controller = new AbortController();
        const entry: Incoming = {
          id, address, readOnly, controller, busy: false, approved: false,
          view: new PairedComputerView(id, this.#options.service, () => this.#options.confirm(
            `Share a live view with ${address}?`,
            "The paired operator can watch the private desktop or approved Mac window for this session. The view pauses during approvals and handoffs. End access in Settings → Computer use.",
            "Share live view",
          ), this.#options.changed),
          end: () => {
            if (!this.#incoming.delete(id)) return;
            channels.delete(channel);
            clearTimeout(entry.timer);
            controller.abort();
            entry.view.end();
            void this.#options.service.closeChat(id, { forget: true }).catch(() => undefined)
              .finally(() => this.#options.forget(id));
            this.#options.changed();
          },
        };
        this.#incoming.set(id, entry);
        channels.set(channel, entry);
        this.#asking = true;
        entry.timer = setTimeout(entry.end, 120_000).unref();
        try {
          const allow = await untilClosed(this.#options.confirm(
            `Allow Computer Use from ${address}?`,
            `A paired Klein client wants to ${readOnly ? "inspect" : "inspect and control"} apps and browser tabs here. It may see screenshots and signed-in content. Each app or website needs separate approval. Your blocked apps and websites stay blocked. Stop access in Settings → Computer use. Access ends on disconnect or after 15 minutes idle.`,
            readOnly ? "Allow viewing" : "Allow control",
          ), controller.signal);
          if (!allow || controller.signal.aborted || !available()) throw new Error("This computer declined access.");
          entry.approved = true;
          clearTimeout(entry.timer);
          entry.timer = setTimeout(entry.end, IDLE_MS).unref();
          this.#options.changed();
          return { readOnly: entry.readOnly };
        } catch (error) {
          entry.end();
          throw error;
        } finally {
          this.#asking = false;
        }
      },
      "computer.call": async ({ channel, tool, args }) => {
        const entry = channels.get(channel);
        if (!entry?.approved || !available()) return errorResult("UNAUTHORIZED", "Computer access ended. Request a new session.");
        if (entry.busy) return errorResult("FAILED", "A Computer tool is already running on this channel.");
        if (!allowedTools(this.#options.platform).some((candidate) => candidate.name === tool)) return errorResult("UNKNOWN_TOOL", "This tool is unavailable remotely.");
        if (this.#options.platform === "browser" && (tool === "observe_ui" || tool === "act_and_observe") && args.window !== undefined) {
          return errorResult("UNKNOWN_TOOL", "Only browser tabs are supported on this computer.");
        }
        if (tool === "browser_tabs" && args.all === true) return errorResult("UNAUTHORIZED", "Only the agent's own tabs are listed remotely.");
        entry.busy = true;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(entry.end, MAX_CALL_MS).unref();
        try {
          const result = await this.#options.service.call(
            { chatId: entry.id, paired: true, get readOnly() { return entry.readOnly || restricted(); }, fullAccess: false },
            tool, args, entry.controller.signal,
          );
          return entry.controller.signal.aborted || !available() ? endReason() : result;
        } finally {
          entry.busy = false;
          clearTimeout(entry.timer);
          if (!entry.controller.signal.aborted) entry.timer = setTimeout(entry.end, IDLE_MS).unref();
        }
      },
      "computer.view": (params) => {
        const entry = channels.get(params.channel);
        if (!entry?.approved || !available()) return { state: "ended" };
        return entry.view.request(params);
      },
      "computer.activity": ({ channel }) => {
        const entry = channels.get(channel);
        if (!entry?.approved || !available()) return { active: false };
        const chat = this.#options.service.state().chats.find((item) => item.chatId === entry.id);
        return { active: true, waiting: !!chat?.waiting, desktop: !!chat?.desktop };
      },
      "computer.release": ({ channel }) => {
        channels.get(channel)?.end();
        return {};
      },
    };
  };

  title(id: string): string | undefined {
    const entry = this.#incoming.get(id);
    return entry ? `Paired computer ${entry.address}` : undefined;
  }

  incoming(id: string): boolean {
    return this.#incoming.has(id);
  }

  endIncoming(chatId?: string): void {
    for (const entry of this.#incoming.values()) if (chatId === undefined || chatId === entry.id) entry.end();
  }

  /** The chat has a paired computer's desktop. */
  holds(chatId: string): boolean {
    for (const entry of this.#outgoing) if (entry.binding.chatId === chatId) return true;
    return false;
  }

  endOutgoing(chatId?: string, machineId?: string): void {
    for (const entry of this.#outgoing) {
      if ((chatId === undefined || chatId === entry.binding.chatId) && (machineId === undefined || machineId === entry.machine)) this.#end(entry);
    }
  }

  #end(entry: Outgoing): void {
    if (!this.#outgoing.delete(entry)) return;
    clearTimeout(entry.timer);
    clearTimeout(entry.activityTimer);
    entry.controller.abort();
    entry.off?.();
    void entry.client?.request("computer.release", { channel: entry.channel }, { wait: false }).catch(() => undefined);
    this.#options.changed();
  }

  resume(chatId?: string): void {
    for (const entry of this.#outgoing) if (chatId === undefined || chatId === entry.binding.chatId) entry.resume?.();
  }

  // Keep the originating UI in sync when the host ends access or is
  // waiting for user input. This check neither captures nor extends access.
  #watch(entry: Outgoing): void {
    entry.activityTimer = setTimeout(async () => {
      if (!entry.client || entry.controller.signal.aborted) return;
      const status = await entry.client.request("computer.activity", { channel: entry.channel }, { wait: false }).catch(() => undefined);
      if (!status?.active || entry.controller.signal.aborted) return this.#end(entry);
      if (!!status.waiting !== !!entry.waiting || !!status.desktop !== !!entry.desktop) {
        entry.waiting = !!status.waiting;
        entry.desktop = !!status.desktop;
        this.#options.changed();
      }
      this.#watch(entry);
    }, 3000).unref();
  }

  async view(chatId: string, machineId: string, viewer: string, action: string) {
    const entry = [...this.#outgoing].find((item) => item.binding.chatId === chatId && item.machine === machineId);
    if (!entry?.client || !entry.approved || !["begin", "frame", "end"].includes(action)) return { state: "ended" } as const;
    const result = await entry.client.request("computer.view", {
      channel: entry.channel, viewer, action: action as "begin" | "frame" | "end",
    }, { wait: false });
    if (entry.controller.signal.aborted || (result.image !== undefined &&
        (typeof result.image !== "string" || result.image.length > 4_000_000 || !/^[a-zA-Z0-9+/=]+$/.test(result.image)))) {
      return { state: "ended" } as const;
    }
    return result;
  }

  preview(chatId: string, machineId: string): string | undefined {
    return [...this.#outgoing].find((entry) => entry.binding.chatId === chatId && entry.machine === machineId)?.preview;
  }

  state(base: ComputerState): ComputerState {
    if (!this.#incoming.size && !this.#outgoing.size) return base;
    const chats = new Map(base.chats.map((chat) => [chat.chatId, { ...chat }]));
    function ensure(chatId: string) {
      if (!chats.has(chatId)) chats.set(chatId, { chatId, stopped: base.paused, paused: false, control: "agent", busy: false, waiting: false });
      return chats.get(chatId)!;
    }
    for (const entry of this.#incoming.values()) {
      if (entry.approved) {
        const chat = ensure(entry.id);
        chat.pairedFrom = entry.address;
        chat.pairedReadOnly = entry.readOnly;
        if (entry.view.active) chat.pairedViewing = true;
      }
    }
    for (const entry of this.#outgoing) {
      const chat = ensure(entry.binding.chatId);
      chat.busy ||= entry.busy;
      chat.waiting ||= !!entry.waiting || !entry.approved;
      chat.pairedTargets ??= [];
      chat.pairedTargets.push({
        id: entry.machine, label: entry.label, tool: entry.tool, busy: entry.busy, approved: entry.approved,
        ...(entry.desktop ? { desktop: true } : {}),
        ...(entry.previewAt !== undefined ? { previewAt: entry.previewAt } : {}),
      });
    }
    return { ...base, chats: [...chats.values()] };
  }

  async #describe(id: string) {
    const connection = this.#options.connections().require(id);
    if (!connection.client || connection.info.status !== "connected" || !isSecureServerUrl(connection.info.url ?? "")) return;
    const client = await connection.client();
    if (!client.serverCapabilities.has("paired-computer")) return;
    const description = await untilClosed(client.request("computer.describe", {}, { wait: false }), AbortSignal.timeout(5000));
    if (description.enabled && active(description.platform)) return { client, platform: description.platform };
    return;
  }

  async call(binding: ComputerChat, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    try {
      const peers = this.#options.connections().list().filter(({ kind, status }) => kind === "remote" && status === "connected");
      const id = args.machine;
      if (name === "list_computers" && id === undefined) {
        const computers = await Promise.all(peers.map(async ({ id, label }) => {
          const info = await this.#describe(id).catch(() => undefined);
          return { id, label, available: !!info, platform: info?.platform };
        }));
        return textResult({ computers });
      }
      const target = peers.find((peer) => peer.id === id);
      if (!target || typeof id !== "string") return errorResult("INVALID_ARGUMENT", "Choose a connected machine by id from list_computers.");
      const previous = [...this.#outgoing].find((entry) => entry.binding === binding && entry.machine === id);
      if (name === "release_computer") {
        if (previous) this.#end(previous);
        return textResult({ released: !!previous });
      }
      if (name === "list_computers") {
        const info = await this.#describe(id);
        if (!info) return errorResult("DISABLED", "This desktop does not offer paired Computer access.");
        return textResult({
          platform: info.platform,
          instructions: instructionsFor(info.platform) + "\nPaired sessions cannot upload host files, list personal browser tabs or chain to another machine.",
          tools: allowedTools(info.platform),
        });
      }
      if (name !== "remote_computer" || typeof args.tool !== "string" || !/^[a-z_]{1,64}$/.test(args.tool) ||
          (args.arguments !== undefined && (!args.arguments || typeof args.arguments !== "object" || Array.isArray(args.arguments)))) {
        return errorResult("INVALID_ARGUMENT", "Give one tool and its arguments object.");
      }
      if (previous?.busy) return errorResult("FAILED", "Wait until the current Computer step finishes.");
      if (signal.aborted) return endReason();
      if (!this.#options.enabled()) return errorResult("DISABLED", "Turn on Computer Use on this computer before using a paired desktop.");
      const state = this.#options.service.state();
      const here = state.chats.find((chat) => chat.chatId === binding.chatId);
      if (state.paused || here?.stopped || here?.control === "user") return endReason();
      if (!previous && this.#outgoing.size >= 16) return errorResult("DESKTOP_LIMIT", "Release an unused paired computer first.");
      const entry = previous ?? {
        machine: id, binding, label: target.label, channel: randomUUID(), controller: new AbortController(),
        busy: false, approved: false, tool: args.tool,
      } as Outgoing;
      this.#outgoing.add(entry);
      const cancel = () => this.#end(entry);
      signal.addEventListener("abort", cancel, { once: true });
      entry.busy = true;
      entry.tool = args.tool;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(cancel, MAX_CALL_MS).unref();
      const at = Date.now();
      this.#options.changed();
      try {
        const result = await untilClosed(this.#run(entry, args.tool, (args.arguments ?? {}) as Record<string, unknown>), entry.controller.signal);
        if (entry.controller.signal.aborted) return endReason();
        const code = resultError(result);
        this.#options.action({
          chatId: binding.chatId, tool: args.tool, text: `${target.label} · ${args.tool.replaceAll("_", " ")}`,
          at, ms: Date.now() - at, ok: !result.isError, ...(code ? { error: code } : {}), ...(isRefusal(code) ? { refused: true } : {}),
        });
        if (!result.isError && (args.tool === "get_window_state" || args.tool === "launch_app" ||
            (args.tool === "observe_ui" && typeof (args.arguments as Record<string, unknown>)?.window === "string"))) entry.desktop = true;
        const image = result.content.find((item) => item.type === "image");
        if (image && image.mimeType === "image/jpeg" && typeof image.data === "string" && image.data.length <= 4_000_000 && /^[a-zA-Z0-9+/=]+$/.test(image.data)) {
          entry.preview = image.data;
          entry.previewAt = Date.now();
        }
        if (!entry.approved || code === "UNAUTHORIZED" || code === "STOPPED_BY_USER" || code === "DISABLED") cancel();
        return result;
      } catch (error) {
        const stopped = signal.aborted || entry.controller.signal.aborted;
        cancel();
        if (stopped) return endReason();
        throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
        clearTimeout(entry.timer);
        entry.busy = false;
        entry.waiting = false;
        if (!entry.controller.signal.aborted) entry.timer = setTimeout(cancel, IDLE_MS).unref();
        this.#options.changed();
      }
    } catch (error) {
      return errorResult("FAILED", `${error instanceof Error ? error.message : "Connection failed."} Check the desktop before repeating an action.`);
    }
  }

  async #run(entry: Outgoing, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
    const { channel, controller, binding } = entry;
    await this.#whenReady(entry);
    if (controller.signal.aborted) return endReason();
    if (!entry.client) {
      const info = await this.#describe(entry.machine);
      if (!info) return errorResult("DISABLED", "The owner allows it at that computer, in Klein: Settings → Machines, with “Let agents use this computer” on under Computer use.");
      const definition = allowedTools(info.platform).find((candidate) => candidate.name === tool);
      if (!definition) return errorResult("UNKNOWN_TOOL", "Call list_computers with this machine id for its tools.");
      if (binding.readOnly && definition.annotations.readOnlyHint === false) return readOnlyRefusal();
      if (controller.signal.aborted) return endReason();
      entry.client = info.client;
      entry.platform = info.platform;
      entry.off = info.client.onStateChange((state) => { if (state !== "connected") this.#end(entry); });
      const allowed = await this.#options.confirm(
        `Use Computer tools on ${entry.label}?`,
        `This chat wants to ${binding.readOnly ? "inspect" : "inspect and control"} apps on a paired desktop. Tool arguments go there and observations come back here. The other desktop must also approve.`,
        "Allow for this connection",
      );
      if (!allowed || controller.signal.aborted) return endReason();
      const result = await entry.client.request("computer.open", { channel, readOnly: !!binding.readOnly }, { wait: false });
      if (controller.signal.aborted) return endReason();
      entry.approved = true;
      entry.readOnly = result.readOnly;
      this.#watch(entry);
      this.#options.changed();
    }
    await this.#whenReady(entry);
    if (controller.signal.aborted) return endReason();
    const definition = entry.platform && allowedTools(entry.platform).find((candidate) => candidate.name === tool);
    if (!definition) return errorResult("UNKNOWN_TOOL", "Call list_computers with this machine id for its tools.");
    if ((binding.readOnly || entry.readOnly) && definition.annotations.readOnlyHint !== true) return readOnlyRefusal();
    return entry.client.request("computer.call", { channel, tool, args }, { wait: false });
  }

  async #whenReady(entry: Outgoing): Promise<void> {
    while (this.#options.service.state().chats.find((chat) => chat.chatId === entry.binding.chatId)?.paused) {
      try {
        await untilClosed(new Promise<void>((resolve) => { entry.resume = resolve; }), entry.controller.signal);
      } finally {
        delete entry.resume;
      }
    }
  }
}
