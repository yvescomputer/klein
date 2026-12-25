// Remote control of this computer's screen by its owner's own devices, and
// the handoffs agents ask for. RemoteControls decides who may open what and
// tells the person here; the server owns the wire, ScreenHost the screen.
//
// The setting is its own field in the workspace file, not one of Settings:
// nothing that writes settings (a paired phone, klein-ui, an import) reaches
// it, only the window's own remote:set-enabled.
//
// Nothing here looks inside a message. Keys, text and passwords pass through
// to the screen and are never logged, stored or put in an error.
import { createHash, randomUUID } from "node:crypto";
import type { ScreenHost, ScreenTarget } from "@klein-kit/computer";
import { OpError } from "@klein-kit/server";
import type { RemoteChannel, RemoteClient, RemoteControlHost, RemoteSink } from "@klein-kit/server";
import {
  REMOTE_SELF, type RemoteClientMessage, type RemoteComputer, type RemoteController, type RemoteControlOverview,
  type RemoteControlState, type RemoteEndReason, type RemoteHandoff, type RemoteLogEntry,
} from "../shared/remote.js";

/** The screens of computers this one is paired with (remote-peers.ts). */
export interface PeerScreens {
  /** Connected ones whose owner offers theirs, by connection id. Never what they relay in turn. */
  list(): Promise<RemoteComputer[]>;
  /** The same for a device's list: without waiting long, or going round in circles. */
  soon(): Promise<RemoteComputer[]>;
  /** What a paired computer is called here; undefined when it isn't connected. */
  name(id: string): string | undefined;
  open(id: string, options: { device: string; deviceId?: string; display?: string; viewOnly: boolean }): Promise<{
    computer: RemoteComputer;
    viewOnly: boolean;
    channel: RemoteChannel;
  }>;
}

/** The private desktop of a chat's agent, for a handoff that happens there. */
export interface AgentScreens {
  target(chatId: string): Promise<ScreenTarget | undefined>;
  /** The user has it now: the agent waits. */
  take(chatId: string): Promise<void>;
  release(chatId: string): void;
}

export interface RemoteControlsOptions {
  screen: ScreenHost | undefined;
  /** This computer's name, for devices and for the computers it relays to. */
  name: () => string;
  enabled: () => boolean;
  saveEnabled: (enabled: boolean) => void;
  /** Devices can reach this computer (Remote Access is on). */
  remoteAccess?: () => boolean;
  peers?: PeerScreens;
  agent?: AgentScreens;
  /** Something in state() changed. */
  onState?: (state: RemoteControlState) => void;
  /** A device got in: tell the person here. */
  onStarted?: (controller: RemoteController) => void;
  log?: { read: () => RemoteLogEntry[]; write: (entries: RemoteLogEntry[]) => void };
}

export type HandoffAnswer = "done" | "declined";

interface Handoff {
  info: RemoteHandoff;
  settle: (answer: HandoffAnswer, note?: string) => boolean;
  /** A device had the agent's desktop for it: settled once the agent was told to wait. */
  taken?: Promise<void> | undefined;
}

interface Session {
  id: string;
  /** What only one device controls at a time. */
  slot: string;
  viewOnly: boolean;
  started: boolean;
  handoff?: string;
  /** Undefined for this window's own viewer of another computer. */
  controller?: RemoteController;
  /** The same for a device that comes back: see #announce. */
  seen?: string;
  end: (reason: RemoteEndReason, message?: string) => void;
}

export const REMOTE_OFF = "Turn it on at that computer, in Klein: Settings → Machines → Screen.";
const LOG_SIZE = 50;
const NOTE_LIMIT = 500;
/** A device back within this long (it changed networks) isn't announced again. */
const QUIET_MS = 2 * 60_000;

const UNAVAILABLE: Record<NonNullable<RemoteComputer["unavailable"]>, string> = {
  off: REMOTE_OFF,
  permission: "Klein Computer needs Screen Recording and Accessibility there, in System Settings.",
  unsupported: "This computer's desktop can't be controlled remotely.",
  "no-screen": "Nobody is signed in on a screen there.",
  offline: "That computer isn't connected, or its Klein is too old.",
};

export const unavailableText = (computer: Pick<RemoteComputer, "message" | "unavailable">) =>
  computer.message ?? UNAVAILABLE[computer.unavailable ?? "no-screen"];

/** What a device calls itself, short and on one line. */
function deviceName(value: unknown, address: string): string {
  const name = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 60) : "";
  return name || address || "A paired device";
}

export class RemoteControls implements RemoteControlHost {
  readonly #options: RemoteControlsOptions;
  readonly #sessions = new Map<string, Session>();
  readonly #handoffs = new Map<string, Handoff>();
  readonly #listeners = new Set<() => void>();
  /** When each device last left, by what it had open. */
  readonly #lastSeen = new Map<string, number>();
  /** Tells this Klein's own viewers from another's of the same name. */
  readonly #ownId = randomUUID();
  #log: RemoteLogEntry[] | undefined;

  constructor(options: RemoteControlsOptions) {
    this.#options = options;
  }

  // ---- the person at this computer ----------------------------------------------

  get enabled(): boolean {
    return this.#options.enabled();
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.#options.saveEnabled(enabled);
    if (!enabled) this.#endAll((session) => session.controller !== undefined, "off");
    this.#changed();
    // Devices see them only while it is on.
    this.#handoffsChanged();
  }

  /** Stop, in the window: one device, or all. */
  stop(id?: string): void {
    this.#endAll((session) => session.controller !== undefined && (id === undefined || session.id === id), "stopped");
  }

  state(): RemoteControlState {
    return {
      enabled: this.enabled,
      controllers: [...this.#sessions.values()].flatMap(({ controller }) => controller?.since ? [controller] : []),
    };
  }

  async overview(): Promise<RemoteControlOverview> {
    return {
      enabled: this.enabled,
      screen: await this.#self(),
      remoteAccess: this.#options.remoteAccess?.() ?? true,
      log: [...this.#entries()].reverse(),
    };
  }

  async requestPermissions(): Promise<void> {
    await this.#options.screen?.requestPermissions();
  }

  async dispose(): Promise<void> {
    this.#endAll(() => true, "closed");
    await this.#options.screen?.dispose();
  }

  // ---- devices (RemoteControlHost) ------------------------------------------------

  async list(): ReturnType<RemoteControlHost["list"]> {
    if (!this.enabled) {
      return { computers: [{ id: REMOTE_SELF, name: this.#options.name(), available: false, unavailable: "off", message: REMOTE_OFF }], handoffs: [] };
    }
    const [self, peers] = await Promise.all([this.#self(), this.#options.peers?.soon().catch(() => []) ?? []]);
    return { computers: [self, ...peers], handoffs: this.handoffs() };
  }

  async open(client: RemoteClient, params: Parameters<RemoteControlHost["open"]>[1]): ReturnType<RemoteControlHost["open"]> {
    if (!this.enabled) throw new OpError("UNAUTHORIZED", "Remote control is off on this computer. " + REMOTE_OFF);
    const handoff = this.#handoff(params.handoff, params.computer);
    const device = deviceName(params.device, client.address);
    const viewOnly = params.viewOnly === true || client.readOnly();
    const allowed = () => {
      if (!this.enabled) throw new OpError("UNAUTHORIZED", "Remote control was turned off.");
      if (client.signal.aborted) throw new OpError("CONNECTION_LOST", "The connection closed.");
      if (handoff && !this.#handoffs.has(handoff.info.id)) throw new OpError("NOT_FOUND", "That step is already finished.");
    };
    const local = params.computer === REMOTE_SELF;
    const opened = local
      ? await this.#openHere(params.display, viewOnly, handoff, allowed)
      : await this.#openPeer(params.computer, params.display, viewOnly, device, params.deviceId, allowed);
    const controller: RemoteController = {
      id: opened.id, device, viewOnly: opened.viewOnly, since: 0,
      ...(local ? {} : { through: opened.computer.name }),
      ...(opened.agentChat !== undefined ? { agentDesktop: true } : {}),
    };
    // Many phones are just called "iPhone". One that doesn't say more is known by its address.
    const seen = [device, controller.through ?? "", controller.agentDesktop === true, params.deviceId ?? client.address].join("\0");
    const channel = this.#track({ id: opened.id, slot: opened.slot, controller, seen, ...(handoff ? { handoff: handoff.info.id } : {}) }, opened.channel, {
      viewOnly: () => opened.viewOnly || client.readOnly(),
      signal: client.signal,
      started: () => {
        controller.since = Date.now();
        if (opened.agentChat !== undefined && handoff) handoff.taken = this.#options.agent?.take(opened.agentChat).catch(() => undefined);
        this.#record({ at: controller.since, device, address: client.address, screen: opened.computer.name, ...(controller.viewOnly ? { viewOnly: true } : {}) });
        this.#announce(controller, seen);
      },
    });
    return { computer: opened.computer, viewOnly: opened.viewOnly, channel, ...(handoff ? { handoff: this.#wire(handoff) } : {}) };
  }

  answer(_client: RemoteClient, params: Parameters<RemoteControlHost["answer"]>[1]): ReturnType<RemoteControlHost["answer"]> {
    if (!this.enabled) throw new OpError("UNAUTHORIZED", "Remote control is off on this computer.");
    if (params?.answer !== "done" && params?.answer !== "declined") throw new OpError("BAD_REQUEST", "Answer done or declined.");
    const note = typeof params.note === "string" ? params.note.trim().slice(0, NOTE_LIMIT) : "";
    return { accepted: this.#handoffs.get(String(params.handoff))?.settle(params.answer, note || undefined) ?? false };
  }

  handoffs(): RemoteHandoff[] {
    if (!this.enabled) return [];
    // One step at a time in each chat; another one is only on its card until then.
    const chats = new Set<string>();
    return [...this.#handoffs.values()].filter(({ info: { sessionId } }) => {
      if (sessionId === undefined) return true;
      return !chats.has(sessionId) && chats.add(sessionId);
    }).map((handoff) => this.#wire(handoff));
  }

  onHandoffs(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // ---- agents' handoffs -----------------------------------------------------------

  /** Where a handoff on `machine` (a connection id; default here) would happen, or why it can't. */
  async destination(machine: string | undefined): Promise<{ computer: string; name: string } | { reason: string }> {
    if (machine === undefined || machine === REMOTE_SELF || machine === "local") {
      const name = this.#options.name();
      if (!this.enabled) return { reason: `Remote control is off on ${name}. The user turns it on there, in Klein: Settings → Machines → Screen.` };
      const screen = await this.#self();
      return screen.available ? { computer: REMOTE_SELF, name } : { reason: unavailableText(screen) };
    }
    const known = this.#options.peers?.name(machine);
    if (known === undefined) return { reason: "That computer isn't connected. Choose one by id from list_computers." };
    const peer = (await this.#options.peers!.list()).find((entry) => entry.id === machine);
    if (!peer) return { reason: `${known} doesn't offer its screen. The user turns remote control on at that computer, in Klein: Settings → Machines → Screen.` };
    return peer.available ? { computer: machine, name: peer.name } : { reason: `${peer.name}: ${unavailableText(peer)}` };
  }

  /**
   * Shows a handoff to the user's devices until the returned function takes
   * it back. `settle` hears an answer from one of them, and says whether it
   * still counted.
   */
  offer(
    info: Omit<RemoteHandoff, "active" | "createdAt" | "computerName"> & { computerName?: string },
    settle: Handoff["settle"],
  ): () => void {
    const handoff: Handoff = { info: { ...info, computerName: info.computerName ?? this.#options.name(), createdAt: Date.now() }, settle };
    this.#handoffs.set(info.id, handoff);
    this.#handoffsChanged();
    return () => {
      if (!this.#handoffs.delete(info.id)) return;
      this.#endAll((session) => session.handoff === info.id, "handoff-ended");
      this.#handoffsChanged();
      // However the step ended, and even if the device had left before: the card that is gone can't hand the desktop back any more.
      if (info.sessionId !== undefined) void handoff.taken?.then(() => this.#options.agent?.release(info.sessionId!));
    };
  }

  // ---- this window's viewer of a paired computer ------------------------------------

  peers(): Promise<RemoteComputer[]> {
    return this.#options.peers?.list() ?? Promise.resolve([]);
  }

  /** From Klein's own window, so it doesn't need this computer's setting; the other computer's counts. */
  async view(computer: string, options: { handoff?: string; viewOnly?: boolean }): Promise<RemoteChannel> {
    // Also when it opens again by itself: the screen for a step is gone once that is answered.
    const handoff = this.#handoff(options.handoff, computer);
    if (!this.#options.peers) throw new OpError("NOT_FOUND", UNAVAILABLE.offline);
    const opened = await this.#options.peers.open(computer, {
      device: `Klein on ${this.#options.name()}`, deviceId: this.#ownId, viewOnly: options.viewOnly === true,
    });
    if (handoff && !this.#handoffs.has(handoff.info.id)) {
      opened.channel.close("handoff-ended");
      throw new OpError("NOT_FOUND", "That step is already finished.");
    }
    const id = randomUUID();
    return this.#track({ id, slot: `view:${id}`, ...(handoff ? { handoff: handoff.info.id } : {}) }, opened.channel, { viewOnly: () => opened.viewOnly });
  }

  // ---- internals ----------------------------------------------------------------------

  async #self(): Promise<RemoteComputer> {
    const base = { id: REMOTE_SELF, name: this.#options.name() };
    const status = await this.#options.screen?.status().catch(() => undefined);
    if (!status) return { ...base, available: false, unavailable: "unsupported", message: UNAVAILABLE.unsupported };
    return {
      ...base, platform: status.platform, available: status.available,
      ...(status.unavailable !== undefined ? { unavailable: status.unavailable } : {}),
      ...(status.available ? {} : { message: unavailableText(status) }),
      ...(status.locked !== undefined ? { locked: status.locked } : {}),
    };
  }

  #handoff(id: string | undefined, computer: string): Handoff | undefined {
    if (id === undefined) return undefined;
    const handoff = this.#handoffs.get(String(id));
    if (!handoff) throw new OpError("NOT_FOUND", "That step is already finished.");
    if (handoff.info.computer !== computer) throw new OpError("BAD_REQUEST", "That step is on another computer.");
    return handoff;
  }

  #wire(handoff: Handoff): RemoteHandoff {
    const active = [...this.#sessions.values()].some((session) => session.handoff === handoff.info.id);
    return { ...handoff.info, ...(active ? { active: true } : {}) };
  }

  async #openHere(display: string | undefined, viewOnly: boolean, handoff: Handoff | undefined, allowed: () => void) {
    const screen = this.#options.screen;
    const agentChat = handoff?.info.target === "agent" ? handoff.info.sessionId : undefined;
    const target = agentChat !== undefined ? await this.#options.agent?.target(agentChat) : {};
    if (!target) throw new OpError("NOT_FOUND", "The agent's desktop has closed.");
    const status = await screen?.status(target);
    if (!screen || !status?.available) throw new OpError("CAPABILITY_UNSUPPORTED", unavailableText(status ?? { unavailable: "unsupported" }));
    allowed();
    const id = randomUUID();
    const slot = agentChat !== undefined ? `agent:${agentChat}` : REMOTE_SELF;
    const session = await screen.open({ ...target, session: id, viewOnly, ...(display !== undefined ? { display } : {}) });
    try {
      allowed();
    } catch (error) {
      session.close();
      throw error;
    }
    const computer: RemoteComputer = {
      id: REMOTE_SELF, name: this.#options.name(), platform: status.platform, available: true,
      ...(status.locked !== undefined ? { locked: status.locked } : {}),
    };
    return { id, slot, computer, viewOnly, channel: session as RemoteChannel, agentChat };
  }

  async #openPeer(id: string, display: string | undefined, viewOnly: boolean, device: string, deviceId: string | undefined, allowed: () => void) {
    if (!this.#options.peers) throw new OpError("NOT_FOUND", UNAVAILABLE.offline);
    const slot = `peer:${id}`;
    const opened = await this.#options.peers.open(id, {
      device: `${device} via ${this.#options.name()}`, viewOnly, ...(display !== undefined ? { display } : {}),
      // Its own there, too, but not the one it goes by here.
      ...(deviceId !== undefined ? { deviceId: createHash("sha256").update(`${id}\0${deviceId}`).digest("hex") } : {}),
    });
    try {
      allowed();
    } catch (error) {
      opened.channel.close();
      throw error;
    }
    return { id: randomUUID(), slot, ...opened, viewOnly: viewOnly || opened.viewOnly, agentChat: undefined };
  }

  /** The channel handed out: ends once, however it ends, and is gone from here when it does. */
  #track(info: Pick<Session, "id" | "slot" | "handoff" | "controller" | "seen">, inner: RemoteChannel, hooks: {
    viewOnly: () => boolean; signal?: AbortSignal; started?: () => void;
  }): RemoteChannel {
    let sink: RemoteSink | undefined;
    let ended: { reason: RemoteEndReason; message?: string } | undefined;
    const finish = (reason: RemoteEndReason, message: string | undefined, tell: boolean) => {
      if (ended) return;
      ended = { reason, ...(message !== undefined ? { message } : {}) };
      hooks.signal?.removeEventListener("abort", aborted);
      this.#sessions.delete(info.id);
      // First let go of the keys, then say goodbye.
      inner.close(reason);
      if (tell) sink?.end(reason, message);
      if (info.controller?.since) {
        for (const [seen, at] of this.#lastSeen) if (Date.now() - at > QUIET_MS) this.#lastSeen.delete(seen);
        if (info.seen !== undefined) this.#lastSeen.set(info.seen, Date.now());
        this.#recordEnd(info.controller.since);
      }
      this.#changed();
      if (info.handoff !== undefined) this.#handoffsChanged();
    };
    const aborted = () => finish("closed", undefined, true);
    const session: Session = { ...info, viewOnly: hooks.viewOnly(), started: false, end: (reason, message) => finish(reason, message, true) };
    this.#sessions.set(info.id, session);
    hooks.signal?.addEventListener("abort", aborted, { once: true });
    if (info.handoff !== undefined) this.#handoffsChanged();
    return {
      start: (out) => {
        if (ended) return out.end(ended.reason, ended.message);
        sink = out;
        session.started = true;
        // The newest device wins, so one that changed networks gets straight
        // back in. The one before lets go before this one takes hold; those
        // that only watch may stay.
        if (!session.viewOnly) {
          this.#endAll((other) => other !== session && other.started && !other.viewOnly && other.slot === session.slot, "replaced");
        }
        hooks.started?.();
        this.#changed();
        inner.start({
          video: (frame) => { if (!ended) out.video(frame); },
          message: (message) => {
            if (!ended) out.message(message.t === "hello" && hooks.viewOnly() ? { ...message, viewOnly: true } : message);
          },
          end: (reason, message) => finish(reason, message, true),
          buffered: () => out.buffered(),
        });
      },
      message: (message) => {
        if (!ended && (!hooks.viewOnly() || looksOnly(message))) inner.message(message);
      },
      close: (reason = "closed") => finish(reason, undefined, false),
    };
  }

  #endAll(which: (session: Session) => boolean, reason: RemoteEndReason): void {
    for (const session of [...this.#sessions.values()]) if (which(session)) session.end(reason);
  }

  #changed(): void {
    this.#options.onState?.(this.state());
  }

  #handoffsChanged(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  #announce(controller: RemoteController, seen: string): void {
    const last = this.#lastSeen.get(seen);
    if (last === undefined || Date.now() - last > QUIET_MS) this.#options.onStarted?.(controller);
  }

  #entries(): RemoteLogEntry[] {
    return this.#log ??= this.#options.log?.read() ?? [];
  }

  #record(entry: RemoteLogEntry): void {
    this.#log = [...this.#entries(), entry].slice(-LOG_SIZE);
    this.#options.log?.write(this.#log);
  }

  #recordEnd(at: number): void {
    const entry = this.#entries().findLast((item) => item.at === at && item.endedAt === undefined);
    if (!entry) return;
    entry.endedAt = Date.now();
    this.#options.log?.write(this.#entries());
  }
}

/**
 * protocol's isRemoteViewMessage, plus letting go, which a session that turned
 * view-only midway still has to do. The server filters too; a relay or a mode
 * change must not depend on it.
 */
function looksOnly(message: RemoteClientMessage): boolean {
  switch (message.t) {
    case "release":
    case "ack": case "ping": case "view": case "display": case "pause": case "resume": case "refresh":
      return true;
    default:
      return false;
  }
}
