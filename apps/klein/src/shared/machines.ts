import type { CommandResult, CommandSummary, IsolatedWorkspace, MachineBudget, MachineHealth, MachineLimit, TerminalOps, TerminalSize, WorkspaceReview, WorkingCopyInfo } from "@klein-kit/server";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import type { ConnectionInfo, DirTarget, StartSessionResult } from "./ipc.js";

export function taskSlotLabel(slots: number) {
  if (slots === Number.MAX_SAFE_INTEGER) return "No task limit";
  return slots + (slots === 1 ? " task slot free" : " task slots free");
}

/** "local" or a saved connection id. Work without one stays on the computer it started on. */
export type ExecutionTarget = string;
/** Klein once placed work by load under these names. Saved ones now mean no pick. */
export const pickedMachine = (name: string | undefined): ExecutionTarget | undefined =>
  name === "auto" || name === "prefer-remote" ? undefined : name || undefined;
export interface ExecutionHint {
  machine?: ExecutionTarget;
  platform?: string;
  tools?: string[];
  specialty?: string;
  gpuMB?: number;
}
export interface ProjectRouting {
  target?: ExecutionTarget;
  /** Explicit per-project consent to send files and task prompts to these computers. */
  shareWith: string[];
  extras: string[];
  /** Per-project setup command typed by the owner. Never read from an incoming checkout. */
  setup?: string;
}
export interface WakeSettings { mac: string; automatic: boolean }
export interface MachineSettings {
  target?: ExecutionTarget;
  hostCompute: boolean;
  budget: MachineBudget;
  specialties: string[];
  notifyPressure: boolean;
  projects: Record<string, ProjectRouting>;
  chats: Record<string, ExecutionTarget>;
  wake: Record<string, WakeSettings>;
}
export const DEFAULT_MACHINE_SETTINGS: MachineSettings = {
  hostCompute: false, budget: {}, specialties: [],
  notifyPressure: true, projects: {}, chats: {}, wake: {},
};
export interface MachineActivity {
  id: string;
  title: string;
  provider: ProviderId;
  chatId?: string;
  approvals?: number;
}
export interface MachineView {
  connection: ConnectionInfo;
  health?: MachineHealth;
  sampledAt?: number;
  latencyMs?: number;
  throughputMBs?: number;
  providers?: Pick<ProviderStatus, "provider" | "authenticated" | "version">[];
  limits?: MachineLimit[];
  history: { at: number; cpu?: number; ram: number }[];
  agents: MachineActivity[];
  commands: CommandSummary[];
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
  /** Hash only. Never persist the command line as a scheduling key. */
  timingKey: string;
  setupMs?: number;
  estimatedMs?: number;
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
  isolate?: boolean;
}
export interface MachineResult { job: MachineJob; result: CommandResult }
export interface MachineMove {
  chatId: string;
  connectionId: string;
  action: "move" | "fork" | "after" | "cancel" | "recover";
  resume?: boolean;
}
export interface BrowseLocation { connectionId: string; cwd: string; path: string }
/** Chat folders are resolved by the desktop. Other machines receive only their own project paths. */
export type TerminalDestination = { connectionId: string; projectId?: string } | { target: DirTarget };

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
  preview: { params: Omit<MachineRun, "command"> & { command?: string; provider?: ProviderId; anywhere?: boolean }; result: { id: string; reason: string; blocked?: string; estimateMs?: number }[] };
  configure: { params: Partial<MachineSettings>; result: MachineSnapshot };
  wake: { params: { connectionId: string }; result: void };
  inspect: { params: { connectionId: string; projectId?: string; limits?: boolean }; result: { projects: { name: string; path: string; state?: WorkingCopyInfo }[]; workspaces: IsolatedWorkspace[]; limits?: MachineLimit[] } };
  run: { params: MachineRun; result: MachineResult };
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
