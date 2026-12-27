import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentEvent, AgentSession } from "@klein-kit/core";
import { claudeProjectsDir, mayWakeLater, WAKE_TOOLS } from "@klein-kit/core";

/**
 * An agent keeps its process, and the MCP servers it started, for as long as
 * its chat has a tab: hundreds of megabytes each, for chats nobody has looked
 * at in days. This ends the ones that have been idle and off screen for a
 * while. Their chats go back to how a restart of Klein leaves them, and start
 * again when they are opened or sent to.
 *
 * Every rule here errs towards keeping the agent: one kept for nothing costs
 * memory, one ended wrongly costs the user's work.
 */

/** How long an agent has had nothing to do, and its chat has been off screen, before it ends. */
export const IDLE_AGENT_MS = 30 * 60_000;
const LOOK_EVERY_MS = 60_000;
/** One that has to stay for now is looked at again after this. */
const LOOK_AGAIN_MS = 10 * 60_000;
/** The window answers at once, or its answer no longer counts. */
const WINDOW_MS = 10_000;
/** A longer history takes the agent over a third of a second to read back in. */
export const MAX_HISTORY_BYTES = 64 * 1024 * 1024;

export interface IdleAgent {
  /** When it last did, or was asked, anything. */
  usedAt: number;
}

export interface IdleAgentsOptions<Agent extends IdleAgent> {
  agents(): Iterable<Agent>;
  /** Something known here and now needs the agent. Asked again right before it ends. */
  needed(agent: Agent): boolean;
  /** The slower look, at its processes and its saved history: nothing would be lost. */
  spare(agent: Agent): Promise<boolean>;
  /** Asks the window, which answers through `release`. */
  ask(agent: Agent): void;
  end(agent: Agent): void;
  idleMs?: number;
}

export class IdleAgents<Agent extends IdleAgent> {
  readonly #options: IdleAgentsOptions<Agent>;
  readonly #idleMs: number;
  readonly #lookAgain = new WeakMap<Agent, number>();
  #asked: { agent: Agent; usedAt: number; settle: () => void } | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #looking = false;

  constructor(options: IdleAgentsOptions<Agent>) {
    this.#options = options;
    this.#idleMs = options.idleMs ?? IDLE_AGENT_MS;
  }

  start(everyMs = LOOK_EVERY_MS): void {
    this.#timer ??= setInterval(() => void this.look(), everyMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#asked?.settle();
  }

  /** One round, an agent at a time: ending dozens at once would be felt. */
  async look(): Promise<void> {
    if (this.#looking) return;
    this.#looking = true;
    try {
      for (const agent of [...this.#options.agents()]) {
        if ((this.#lookAgain.get(agent) ?? 0) > Date.now() || !this.#idle(agent)) continue;
        const { usedAt } = agent;
        const spare = await this.#options.spare(agent).catch(() => false);
        if (spare && this.#idle(agent, usedAt)) await this.#ask(agent, usedAt);
        this.#lookAgain.set(agent, Date.now() + Math.min(LOOK_AGAIN_MS, this.#idleMs));
      }
    } finally {
      this.#looking = false;
    }
  }

  /**
   * The window let go of the chat, or wants to keep it. Everything is checked
   * once more, in one go with ending the agent: a prompt that arrived since
   * makes this false, and it goes on as if nothing had been asked.
   */
  release(agent: Agent, agreed: boolean): boolean {
    const asked = this.#asked;
    if (asked?.agent !== agent) return false;
    const idle = agreed && this.#idle(agent, asked.usedAt);
    asked.settle();
    if (idle) this.#options.end(agent);
    return idle;
  }

  #idle(agent: Agent, usedAt = agent.usedAt): boolean {
    return agent.usedAt === usedAt && Date.now() - usedAt >= this.#idleMs && !this.#options.needed(agent);
  }

  #ask(agent: Agent, usedAt: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(), WINDOW_MS);
      const settle = () => {
        clearTimeout(timer);
        this.#asked = undefined;
        resolve();
      };
      this.#asked = { agent, usedAt, settle };
      this.#options.ask(agent);
    });
  }
}

/** Events that say nothing about the agent having worked: limits, for one, reach every chat of an account. */
const NOISE = new Set<AgentEvent["type"]>(["unknown", "limits.updated", "usage.updated", "notice", "session.started"]);

export function countsAsUse(event: AgentEvent): boolean {
  return !NOISE.has(event.type);
}

/**
 * The agent holds something a new process would not have: a wake-up it set,
 * the worktree it moved to, a permission the user gave for the session.
 * Codex's own sub-agents stay loaded, and can be asked again, after they finish.
 */
export function holdsSomething(event: AgentEvent): boolean {
  return mayWakeLater(event)
    || (event.type === "tool.started" && (event.tool.name === "EnterWorktree" || event.tool.name === "TeamCreate"))
    || (event.type === "subagent.started" && event.provider === "codex")
    || (event.type === "permission.resolved" && event.scope === "session");
}

/** Agents whose processes and saved history the checks below understand. The rest stay. */
export function releasable(provider: string): boolean {
  return process.platform !== "win32" && (provider === "claude" || provider === "codex");
}

/** Nothing the agent started still runs, and its history is there to start again from, soon enough. */
export async function nothingToLose(session: AgentSession, nativeSessionId: string): Promise<boolean> {
  if (session.provider === "claude") {
    const { child } = session.raw() as { child?: { pid?: number } };
    if (child?.pid === undefined || (await startedProcesses(child.pid, nativeSessionId))) return false;
    const history = await claudeHistory(nativeSessionId);
    return history !== undefined && !(await setWakeUp(history));
  }
  if (session.provider === "codex") {
    const server = session.raw() as { request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> };
    const about = { threadId: nativeSessionId };
    const [{ thread }, { data }, { goal }] = await Promise.all([
      server.request("thread/read", { ...about, includeTurns: false }, 10_000),
      server.request("thread/backgroundTerminals/list", about, 10_000),
      server.request("thread/goal/get", about, 10_000),
    ]) as [
      { thread: { path?: string | null; ephemeral?: boolean; status?: { type?: string } } },
      { data: unknown[] },
      { goal?: { status?: string } | null },
    ];
    if (thread.ephemeral === true || thread.status?.type !== "idle" || data.length > 0) return false;
    if (goal && goal.status !== "complete") return false;
    if (!thread.path || (await small(thread.path)) === undefined) return false;
    return !(await startedProcesses(undefined, nativeSessionId));
  }
  return false;
}

interface Process { pid: number; parent: number; group: number }

/**
 * Whether anything the agent ran is still going: a dev server, a shell left
 * in the background, the browser of an MCP server. An agent leads a process
 * group of its own, which its MCP servers share. What its tools run gets
 * another group, and carries the session's id even after its shell is gone.
 */
export async function startedProcesses(agent: number | undefined, nativeSessionId: string): Promise<boolean> {
  const processes = process.platform === "linux" ? await linuxProcesses() : await posixProcesses();
  if (agent !== undefined) {
    const known = new Map(processes.map((process) => [process.pid, process]));
    // Not the leader of its group, or gone: which processes are its own can't be told.
    if (known.get(agent)?.group !== agent) return true;
    const below = ({ parent }: Process): boolean => {
      for (let pid = parent, depth = 0; depth < 100; depth++) {
        if (pid === agent) return true;
        const above = known.get(pid);
        if (above === undefined) return false;
        pid = above.parent;
      }
      return false;
    };
    if (processes.some((process) => process.group !== agent && below(process))) return true;
  }
  // Only Linux shows what a process was started with. Elsewhere one that outlived its shell isn't
  // seen; ending the agent leaves it running, as it has its own group.
  if (process.platform !== "linux") return false;
  const others = processes.filter(({ pid, group }) => pid !== process.pid && (agent === undefined || group !== agent));
  const marked = await Promise.all(
    others.map(({ pid }) => readFile(`/proc/${pid}/environ`, "latin1").then((env) => env.includes(`=${nativeSessionId}\0`), () => false)),
  );
  return marked.includes(true);
}

async function linuxProcesses(): Promise<Process[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const read = await Promise.all(
    pids.map(async (pid) => {
      const line = await readFile(`/proc/${pid}/stat`, "latin1").catch(() => undefined);
      if (line === undefined) return [];
      // "pid (name) state parent group …", where the name may hold anything.
      const [, parent, group] = line.slice(line.lastIndexOf(")") + 2).split(" ");
      return [{ pid: Number(pid), parent: Number(parent), group: Number(group) }];
    }),
  );
  return read.flat();
}

async function posixProcesses(): Promise<Process[]> {
  const { stdout } = await promisify(execFile)("ps", ["-axo", "pid=,ppid=,pgid="], { maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim().split("\n").map((line) => {
    const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
    return { pid: pid!, parent: parent!, group: group! };
  });
}

/** The file, unless it is missing, empty or too long to read back in quickly. */
async function small(path: string): Promise<string | undefined> {
  const { size } = await stat(path).catch(() => ({ size: 0 }));
  return size > 0 && size <= MAX_HISTORY_BYTES ? path : undefined;
}

async function claudeHistory(nativeSessionId: string): Promise<string | undefined> {
  const root = claudeProjectsDir();
  const found = await Promise.all((await readdir(root)).map((folder) => small(join(root, folder, `${nativeSessionId}.jsonl`))));
  return found.find((path) => path !== undefined);
}

/**
 * Claude Code sets its schedules again when it resumes, so one may date from
 * before this process. The history also holds the tools' own definitions,
 * where a description follows the name.
 */
async function setWakeUp(history: string): Promise<boolean> {
  const defined = ',"description"';
  const call = new RegExp(`"name":"(?:${[...WAKE_TOOLS].join("|")})"([^]{${defined.length}})`, "g");
  let tail = "";
  for await (const chunk of createReadStream(history, { encoding: "latin1", highWaterMark: 1024 * 1024 })) {
    const text = tail + (chunk as string);
    for (const [, next] of text.matchAll(call)) if (next !== defined) return true;
    tail = text.slice(-100);
  }
  return false;
}
