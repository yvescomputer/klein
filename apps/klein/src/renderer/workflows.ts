// A run of many agents (a Claude workflow, an Antigravity swarm, Codex at
// Ultra) is one subagent item whose own items are its agents. What the chat
// and the side panel both say about one is worked out here.
import type { ProviderId } from "@klein-kit/core";
import type { TimelineItem } from "./timeline.js";
import type { SubagentItem } from "./workgroups.js";

export type WorkflowItem = SubagentItem & { workflow: NonNullable<SubagentItem["workflow"]> };
export type AgentStanding = "done" | "failed" | "stopped" | "running" | "waiting" | "queued";

export const WORKFLOW_WORDS = { workflow: "Workflow", swarm: "Swarm", ultra: "Ultra" } as const;
export const WORKFLOW_PROVIDERS: Record<WorkflowItem["workflow"]["type"], ProviderId> = {
  workflow: "claude",
  swarm: "antigravity",
  ultra: "codex",
};
export const STANDING_WORDS: Record<AgentStanding, string> = {
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  running: "Running",
  waiting: "Waiting",
  queued: "Not started",
};

export function isWorkflow(item: TimelineItem | SubagentItem): item is WorkflowItem {
  return item.kind === "subagent" && item.workflow !== undefined;
}

export function workflowAgents(run: SubagentItem): SubagentItem[] {
  return run.items.filter((item): item is SubagentItem => item.kind === "subagent");
}

/** Every run in the chat, oldest first. Only the chat's own agent starts them. */
export function listWorkflows(items: readonly TimelineItem[]): WorkflowItem[] {
  return items.filter(isWorkflow);
}

export function standing(agent: SubagentItem): AgentStanding {
  switch (agent.status) {
    case "success":
      return "done";
    case "error":
      return "failed";
    case "canceled":
      return "stopped";
    default:
      return agent.state ?? "running";
  }
}

const settled = (agent: SubagentItem) => agent.status !== "running";

/** "5 of 8 finished", or how many there were once it is over. */
export function workflowProgress(run: SubagentItem): string {
  const agents = workflowAgents(run);
  if (agents.length === 0) return run.status === "running" ? "Starting" : "";
  const failed = agents.filter((agent) => agent.status === "error").length;
  if (run.status !== "running") {
    const count = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`;
    return failed > 0 ? `${count}, ${failed} failed` : count;
  }
  return `${agents.filter(settled).length} of ${agents.length} finished`;
}

export interface WorkflowGroup {
  /** Absent where the run has no phases. */
  title?: string;
  /** How far the phase is, in words. */
  progress?: string;
  agents: SubagentItem[];
}

/** The agents by phase, in the script's order; agents of no phase come first. Phases nothing was started in yet are listed too. */
export function workflowGroups(run: WorkflowItem): WorkflowGroup[] {
  const agents = workflowAgents(run);
  const phases = run.workflow.phases ?? [];
  if (phases.length === 0) return agents.length > 0 ? [{ agents }] : [];
  const loose = agents.filter((agent) => agent.phase === undefined || agent.phase >= phases.length);
  return [
    ...(loose.length > 0 ? [{ agents: loose }] : []),
    ...phases.map((phase, index) => {
      const own = agents.filter((agent) => agent.phase === index);
      return { title: phase.title, progress: phaseProgress(own, run.status === "running"), agents: own };
    }),
  ];
}

function phaseProgress(agents: readonly SubagentItem[], running: boolean): string {
  const over = agents.filter(settled).length;
  if (agents.every((agent) => agent.state === "queued" && !settled(agent))) return running ? "Not started" : "Didn't run";
  if (over < agents.length) return `${over} of ${agents.length} finished`;
  const failed = agents.filter((agent) => agent.status === "error").length;
  return failed > 0 ? `${failed} failed` : "Done";
}

/** Past this many, a mark for each agent would be too thin to see. */
const MAX_MARKS = 48;
const ORDER: AgentStanding[] = ["done", "failed", "stopped", "running", "waiting", "queued"];

/** The bar: a mark per agent, or for a large run one per standing, as wide as its share. */
export function workflowMarks(run: SubagentItem): { key: string; standing: AgentStanding; weight: number }[] {
  const agents = workflowAgents(run);
  if (agents.length <= MAX_MARKS) return agents.map((agent) => ({ key: agent.id, standing: standing(agent), weight: 1 }));
  return ORDER.flatMap((name) => {
    const weight = agents.filter((agent) => standing(agent) === name).length;
    return weight > 0 ? [{ key: name, standing: name, weight }] : [];
  });
}

/** The bar for someone who can't see it. */
export function workflowSummary(run: SubagentItem): string {
  const agents = workflowAgents(run);
  return ORDER.flatMap((name) => {
    const count = agents.filter((agent) => standing(agent) === name).length;
    return count > 0 ? [`${count} ${STANDING_WORDS[name].toLowerCase()}`] : [];
  }).join(", ");
}

/** The agent to show when none was picked: the first one at work, else the first. */
export function shownAgent(run: SubagentItem, picked: string | undefined): SubagentItem | undefined {
  const agents = workflowAgents(run);
  return agents.find((agent) => agent.subId === picked) ?? agents.find((agent) => standing(agent) === "running") ?? agents[0];
}
