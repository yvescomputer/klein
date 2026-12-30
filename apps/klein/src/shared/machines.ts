import type { CommandResult, CommandSummary, IsolatedWorkspace, MachineHealth, TerminalOps, TerminalSize, WorkspaceReview } from "@klein-kit/server";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import type { ConnectionInfo, DirTarget, StartSessionResult } from "./ipc.js";

/** "local" or a saved connection id. Work without one stays on the computer it started on. */
export type ExecutionTarget = string;
/** Klein once placed work by load under these names. An agent that still uses them names no computer. */
export const pickedMachine = (name: string | undefined): ExecutionTarget | undefined =>
  name === "auto" || name === "prefer-remote" ? undefined : name || undefined;
export interface ExecutionHint {
  machine?: ExecutionTarget;
  platform?: string;
  tools?: string[];
  gpuMB?: number;
}

/**
 * What devices paired with this computer may do here. They share one token,
 * so it holds for all of them. Chatting is always possible while Remote
 * Access is on.
 */
export interface PairedAccess {
  /** Terminals, commands and project files. */
  work: boolean;
  /** This computer's own screen. */
  screen: boolean;
  /** Their agents may ask to use apps here. Each one is still approved at this computer. */
  agents: boolean;
}
export type AccessLevel = "chat" | "work" | "screen";
export const ACCESS_LEVELS: Record<AccessLevel, PairedAccess> = {
  chat: { work: false, screen: false, agents: false },
  work: { work: true, screen: false, agents: false },
  screen: { work: true, screen: true, agents: true },
};
/** Undefined for a mix from before there was one choice, which stays as it was. */
export const accessLevel = (access: PairedAccess) => (Object.keys(ACCESS_LEVELS) as AccessLevel[]).find((level) => {
  const { work, screen, agents } = ACCESS_LEVELS[level];
  return work === access.work && screen === access.screen && agents === access.agents;
});

/** How this project's copies on other computers are prepared. */
export interface ProjectCopies {
  /** Ignored files that go along, by path. */
  extras: string[];
  /** Runs in each new copy. Typed by the owner, never read from an incoming checkout. */
  setup?: string;
}
export interface MachineSettings {
  hostCompute: boolean;
  projects: Record<string, ProjectCopies>;
}
export const DEFAULT_MACHINE_SETTINGS: MachineSettings = { hostCompute: false, projects: {} };
export interface MachineView {
  connection: ConnectionInfo;
  health?: MachineHealth;
  sampledAt?: number;
  providers?: Pick<ProviderStatus, "provider" | "authenticated" | "version">[];
  latencyMs?: number;
  error?: string;
}

/** Links an isolated checkout to the working directory its patch belongs to. */
export interface WorkspaceLink {
  id: string;
  connectionId: string;
  identity?: string;
  originIdentity?: string;
  projectId: string;
  origin: string;
  originCwd: string;
  workspace: IsolatedWorkspace;
  bytes: number;
  omitted: number;
  label: string;
  chatId?: string;
  base?: string;
  undo?: { from: string; to: string };
  checkpoint?: { tree: string; savedAt: number };
  checkpointError?: string;
}
export interface MachineJob {
  id: string;
  connectionId: string;
  identity?: string;
  /** Binds idempotent requests to the exact command and dispatch options. */
  requestHash?: string;
  projectId: string;
  chatId?: string;
  workspaceId?: string;
  startedAt: number;
  summary?: CommandSummary;
  error?: string;
}

export interface MachineSnapshot {
  machines: MachineView[];
  settings: MachineSettings;
  jobs: MachineJob[];
  workspaces: WorkspaceLink[];
  pending: { chatId: string; connectionId: string; identity?: string; error?: string; resume?: boolean }[];
  warning?: string;
}
export interface MachineRun extends ExecutionHint {
  remoteOnly?: boolean;
  projectId: string;
  chatId?: string;
  command: string;
  artifacts?: string[];
  timeoutMs?: number;
  requestId?: string;
}
export interface MachineResult { job: MachineJob; result: CommandResult }
export interface MachineMove {
  chatId: string;
  connectionId: string;
  action: "move" | "fork" | "after" | "cancel" | "recover";
  resume?: boolean;
}
/** A path in the folder a chat works in. */
export interface BrowseLocation { chatId: string; path: string }
/** Chat folders are resolved by the desktop. Other computers receive only their own project or chat folder. */
export type TerminalDestination = { connectionId: string; chatId?: string } | { target: DirTarget };

export interface MachineCalls extends Omit<TerminalOps, "terminal.open"> {
  "terminal.open": {
    params: TerminalSize & TerminalDestination;
    result: TerminalOps["terminal.open"]["result"];
  };
  files: { params: BrowseLocation; result: { entries: { name: string; folder: boolean }[]; truncated: boolean } };
  file: { params: BrowseLocation; result: { size: number; text?: string; truncated: boolean } };
  download: { params: BrowseLocation; result: string | undefined };
  snapshot: { params: {}; result: MachineSnapshot };
  refresh: { params: {}; result: MachineSnapshot };
  /** Where a chat's work could go, and why it couldn't. */
  preview: { params: { chatId: string }; result: { id: string; blocked?: string }[] };
  /** How this project's copies are prepared. */
  configure: { params: { projectId: string; copies: ProjectCopies }; result: MachineSnapshot };
  job: { params: { connectionId: string; id: string; cancel?: boolean; waitMs?: number }; result: CommandResult };
  artifact: { params: { connectionId: string; id: string; name: string }; result: string | undefined };
  review: { params: { id: string }; result: WorkspaceReview };
  apply: { params: { id: string; from: string; to: string; undo?: boolean }; result: WorkspaceReview };
  discard: { params: { id: string; connectionId?: string }; result: void };
  move: { params: MachineMove; result: { chatId: string; result?: StartSessionResult } };
}
export type MachineCall = <K extends keyof MachineCalls>(action: K, params: MachineCalls[K]["params"]) => Promise<MachineCalls[K]["result"]>;
export interface MachinesApi {
  call: MachineCall;
  subscribe(listener: (snapshot: MachineSnapshot) => void): () => void;
}
