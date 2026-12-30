// Remote control as the window sees it: whether this computer may be
// controlled, who is controlling it, and the viewer for a paired computer's
// screen. The wire itself is @klein-kit/protocol's remote.ts.
import type { RemoteControlHost, RemoteChannel, RemoteSink } from "@klein-kit/server";
import type { AccessLevel, PairedAccess } from "./machines.js";

export type RemoteList = Awaited<ReturnType<RemoteControlHost["list"]>>;
export type RemoteComputer = RemoteList["computers"][number];
export type RemoteHandoff = ReturnType<RemoteControlHost["handoffs"]>[number];
export type RemoteClientMessage = Parameters<RemoteChannel["message"]>[0];
export type RemoteHostMessage = Parameters<RemoteSink["message"]>[0];
export type RemoteEndReason = Parameters<RemoteSink["end"]>[0];
export type RemoteHello = Extract<RemoteHostMessage, { t: "hello" }>;
export type RemoteDisplay = RemoteHello["displays"][number];

/** protocol's REMOTE_SELF: the computer that answers, as opposed to one it relays to. */
export const REMOTE_SELF = "self";

/** A device with this computer's screen, or another's through it, open now. */
export interface RemoteController {
  id: string;
  /** "Ada's iPhone", as it calls itself, or its address. */
  device: string;
  /** Set when it is another computer's screen, relayed through this one. */
  through?: string;
  /** The agent's private desktop rather than the real screen. */
  agentDesktop?: boolean;
  viewOnly: boolean;
  since: number;
}

export interface RemoteControlState {
  /** Turned on here, by the person at this computer. */
  enabled: boolean;
  controllers: RemoteController[];
}

/** One line of this computer's log: when and which device, never what. */
export interface RemoteLogEntry {
  at: number;
  /** Absent while it lasts, or when Klein was killed meanwhile. */
  endedAt?: number;
  device: string;
  address: string;
  screen: string;
  viewOnly?: boolean;
}

/** What paired devices may do here, and what they did with the screen. */
export interface RemoteControlOverview {
  access: PairedAccess;
  /** Whether this computer's own screen can be shown, whatever the setting says. */
  screen: RemoteComputer;
  /** Devices can reach this computer at all (Remote Access). */
  remoteAccess: boolean;
  log: RemoteLogEntry[];
}

/** What main tells the window, on "klein:remote". */
export type RemoteEvent =
  | { type: "state"; state: RemoteControlState }
  /** For a viewer this window has open. */
  | { type: "message"; viewer: string; message: RemoteHostMessage };

/** One H.264 access unit for a viewer, on "klein:remote-frame". Sent as is, never as base64. */
export interface RemoteFrame {
  viewer: string;
  seq: number;
  keyframe: boolean;
  data: Uint8Array;
}

export interface RemoteOpenRequest {
  /** Made up by the window, so events that overtake the reply find their viewer. */
  viewer: string;
  /** A paired computer, by connection id. */
  computer: string;
  handoff?: string;
  viewOnly?: boolean;
}

/** window.klein.remote */
export interface RemoteApi {
  overview(): Promise<RemoteControlOverview>;
  /** Only this window can, and more access is asked for first: nothing remote and no agent tool reaches it. */
  setAccess(level: AccessLevel): Promise<RemoteControlOverview>;
  /** macOS: shows the system's prompts for the permissions that are missing. */
  requestPermissions(): Promise<RemoteControlOverview>;
  /** Ends one device's session, or all of them. */
  stop(id?: string): Promise<void>;
  /** The screens of paired computers that offer theirs. */
  computers(): Promise<RemoteComputer[]>;
  open(request: RemoteOpenRequest): Promise<void>;
  close(viewer: string): void;
  send(viewer: string, message: RemoteClientMessage): void;
  onEvent(listener: (event: RemoteEvent) => void): () => void;
  onFrame(listener: (frame: RemoteFrame) => void): () => void;
}

/** The card for a step an agent hands to the person, on some computer's real screen. */
export interface ScreenPrompt {
  id: string;
  chatId: string;
  kind: "screen";
  reason: string;
  /** {@link REMOTE_SELF}, or the paired computer's connection id. */
  computer: string;
  computerName: string;
}

/** protocol's decodeRemoteVideo, for the window. A copy: it leaves without the socket's whole buffer. */
export function decodeFrame(viewer: string, bytes: Uint8Array): RemoteFrame | undefined {
  if (bytes.byteLength <= 16 || bytes[0] !== 1 || bytes[2] !== 0) return undefined;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { viewer, seq: header.getUint32(4), keyframe: (bytes[1]! & 1) !== 0, data: new Uint8Array(bytes.subarray(16)) };
}
