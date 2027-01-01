import { revealId } from "./find-reveal.js";
import type { TimelineItem } from "./timeline.js";
import { workflowAgents } from "./workflows.js";
import type { SubagentItem, TimelineRow, TurnBlock } from "./workgroups.js";

/** One subagent (or background shell, or workflow) the chat started, wherever it sits in the thread. */
export interface AgentEntry {
  item: SubagentItem;
  /** The card it was started from, for one started by another agent. */
  parent?: SubagentItem;
  /** Reveal ids of the folds it sits behind, outermost first, to open before scrolling to it. */
  chain: string[];
}

function collect(
  items: readonly (TimelineItem | TimelineRow)[],
  chain: string[],
  parent: SubagentItem | undefined,
  out: AgentEntry[],
): void {
  for (const item of items) {
    if (item.kind !== "subagent") continue;
    out.push({ item, chain, ...(parent !== undefined ? { parent } : {}) });
    collect(item.items, [...chain, revealId.agent(item.id)], item, out);
  }
}

/** Asks the chat showing `tabId` to bring an agent's card into view. */
export const SHOW_AGENT_EVENT = "klein:show-agent";

export interface ShowAgentDetail {
  tabId: string;
  agentId: string;
}

/** Every agent in the chat, in the order the thread draws them. */
export function listAgents(turns: readonly TurnBlock[]): AgentEntry[] {
  const out: AgentEntry[] = [];
  for (const turn of turns) {
    collect(turn.work, turn.user !== null ? [revealId.turn(turn.user.id)] : [], undefined, out);
    collect(turn.tail, [], undefined, out);
  }
  return out;
}

/** The entries without the agents inside a workflow, which its own entry stands for. */
export function withoutWorkflowAgents(entries: readonly AgentEntry[]): AgentEntry[] {
  return entries.filter((entry) => entry.parent?.workflow === undefined);
}

/** Running first (oldest on top, as they started), then the rest newest first. */
export function sortAgents(entries: readonly AgentEntry[]): AgentEntry[] {
  const running = entries.filter((entry) => entry.item.status === "running");
  const settled = entries
    .filter((entry) => entry.item.status !== "running")
    .sort((a, b) => (b.item.endedAt ?? b.item.startedAt) - (a.item.endedAt ?? a.item.startedAt));
  return [...running, ...settled];
}

/**
 * Running agents and background shells that belong in the composer's dock:
 * anything still running in turns whose work is folded (all turns once the
 * chat is idle, or earlier turns while a newer turn runs). A nested agent
 * whose parent is already running stays inside its parent's entry.
 */
export function backgroundAgents(turns: readonly TurnBlock[], turnRunning: boolean): AgentEntry[] {
  const scoped = turnRunning ? turns.slice(0, -1) : turns;
  return listAgents(scoped).filter(
    (entry) => entry.item.status === "running" && entry.parent?.status !== "running",
  );
}

function countKinds(items: readonly SubagentItem[]): string {
  let shells = 0;
  let agents = 0;
  for (const item of items) {
    if (item.agentKind === "shell") shells += 1;
    else agents += 1;
  }
  const parts: string[] = [];
  if (agents > 0) parts.push(`${agents} ${agents === 1 ? "agent" : "agents"}`);
  if (shells > 0) parts.push(`${shells} ${shells === 1 ? "command" : "commands"}`);
  return parts.join(", ");
}

/** Quiet suffix on a settled turn's "Worked for X" head when it spawned agents. Background shells are ordinary steps, not counted. */
export function turnAgentSummary(work: readonly TimelineRow[]): string | undefined {
  const agents = work
    .filter((row): row is SubagentItem => row.kind === "subagent" && row.agentKind !== "shell")
    .flatMap((row) => {
      const inside = row.workflow !== undefined ? workflowAgents(row) : [];
      return inside.length > 0 ? inside : [row];
    });
  if (agents.length === 0) return undefined;
  const base = countKinds(agents);
  const running = agents.filter((item) => item.status === "running").length;
  if (running === 0) return base;
  return agents.length === 1 ? `${base} · running` : `${base} · ${running} running`;
}

/** Header copy for the composer's background dock when it holds more than one task. */
export function dockSummary(entries: readonly AgentEntry[]): string {
  const running = entries.filter((entry) => entry.item.status === "running");
  const settled = entries.filter((entry) => entry.item.status !== "running");
  if (running.length > 0 && settled.length === 0) {
    return `${countKinds(running.map((entry) => entry.item))} running`;
  }
  if (running.length > 0) {
    return `${countKinds(entries.map((entry) => entry.item))} · ${running.length} running`;
  }
  const failed = settled.filter((entry) => entry.item.status === "error").length;
  const ok = settled.length - failed;
  if (failed > 0 && ok > 0) return `${failed} failed · ${ok} finished`;
  const kindLabel = countKinds(settled.map((entry) => entry.item));
  return failed > 0 ? `${kindLabel} failed` : `${kindLabel} finished`;
}
