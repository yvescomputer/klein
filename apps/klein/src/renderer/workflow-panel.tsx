import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { SelectField } from "./controls.js";
import { Folded, Markdown, StepTimeline, subagentLabel } from "./items.js";
import { AgentList, agentTime, agentTools, WorkflowBar } from "./ui/thread/workflow.js";
import { useSecondClock } from "./ui/thread/meta.js";
import type { TimelineItem } from "./timeline.js";
import { listWorkflows, shownAgent, standing, STANDING_WORDS, WORKFLOW_WORDS, workflowProgress, type WorkflowItem } from "./workflows.js";
import { subagentSummary, type SubagentItem } from "./workgroups.js";

/** What was picked to look at: a run, and one of its agents. */
export interface WorkflowPick {
  run: string;
  agent?: string | undefined;
}

/** The run the panel shows: the picked one, else the chat's latest. */
export function shownRun(runs: readonly WorkflowItem[], pick: WorkflowPick | undefined): WorkflowItem | undefined {
  return runs.find((run) => run.subId === pick?.run) ?? runs[runs.length - 1];
}

/**
 * What was picked, how the chat opens the panel on a run, and how the panel
 * picks. A run is named by its own id, so a pick never applies to another chat.
 * Apart from `useWorkflowPanel`, and both apart from App: these callbacks live
 * as long as the window and would keep every chat's timeline their scope sees.
 */
export function useWorkflowPick(show: (kind: "workflow") => void): [
  WorkflowPick | undefined,
  (run: string, agent?: string) => void,
  (pick: WorkflowPick) => void,
] {
  const [pick, setPick] = useState<WorkflowPick | undefined>();
  const open = useCallback((run: string, agent?: string) => {
    setPick({ run, agent });
    show("workflow");
  }, [show]);
  return [pick, open, setPick];
}

/** The panel on the chat in front, and what its tab says; undefined for a chat without a run. */
export function useWorkflowPanel(
  items: readonly TimelineItem[] | undefined,
  tabId: string | null | undefined,
  pick: WorkflowPick | undefined,
  onPick: (pick: WorkflowPick) => void,
): { panel: ReactNode; label: string; running: boolean } | undefined {
  const kept = useRef<WorkflowItem[]>([]);
  const next = useMemo(() => (items === undefined ? [] : listWorkflows(items)), [items]);
  // The same runs keep the same array, so a streamed token doesn't redraw the panel.
  if (next.length !== kept.current.length || next.some((run, index) => run !== kept.current[index])) kept.current = next;
  const runs = kept.current;
  const panel = useMemo(() => <WorkflowPanel key={tabId} onPick={onPick} pick={pick} runs={runs} />, [onPick, pick, runs, tabId]);
  const run = shownRun(runs, pick);
  if (run === undefined) return undefined;
  return { panel, label: WORKFLOW_WORDS[run.workflow.type], running: run.status === "running" };
}

/**
 * A run of agents beside the chat: everyone in it, and under them the one
 * picked, with its task and what it does. A swarm's board comes last.
 */
export function WorkflowPanel({
  runs,
  pick,
  onPick,
}: {
  runs: readonly WorkflowItem[];
  pick: WorkflowPick | undefined;
  onPick: (pick: WorkflowPick) => void;
}) {
  const run = shownRun(runs, pick);
  const now = useSecondClock(run?.status === "running");
  // With none picked it stays on the agent it began with: that one ending must not swap what is being read.
  const held = useRef<WorkflowPick | undefined>(undefined);
  const detail = useRef<HTMLElement>(null);
  if (run === undefined) return <div className="side-empty">No workflow in this chat yet.</div>;
  const picked = pick?.run === run.subId ? pick.agent : undefined;
  const agent = shownAgent(run, picked ?? (held.current?.run === run.subId ? held.current.agent : undefined));
  held.current = { run: run.subId, agent: agent?.subId };

  const word = WORKFLOW_WORDS[run.workflow.type];
  const title = (entry: WorkflowItem) => entry.name ?? WORKFLOW_WORDS[entry.workflow.type];
  return (
    <div className="workflow-panel">
      <div className="workflow-top">
        {runs.length > 1 ? (
          <SelectField aria-label="Run" onChange={(event) => onPick({ run: event.target.value })} value={run.subId}>
            {runs.map((entry, index) => <option key={entry.subId} value={entry.subId}>{`${index + 1}. ${title(entry)}`}</option>)}
          </SelectField>
        ) : title(run) !== word && <h2 className="workflow-title">{title(run)}</h2>}
        <span className="subagent-meta">
          <span>{workflowProgress(run)}</span>
          <span>{agentTime(run, now)}</span>
        </span>
      </div>
      <WorkflowBar run={run} />
      <AgentList
        now={now}
        onSelect={(chosen) => {
          onPick({ run: run.subId, agent: chosen.subId });
          requestAnimationFrame(() => detail.current?.scrollIntoView({ block: "nearest" }));
        }}
        run={run}
        selected={agent?.subId ?? ""}
      />
      {agent !== undefined && <AgentDetail agent={agent} innerRef={detail} key={agent.subId} now={now} />}
      <Board run={run} />
    </div>
  );
}

function AgentDetail({ agent, now, innerRef }: { agent: SubagentItem; now: number; innerRef: React.Ref<HTMLElement> }) {
  const at = standing(agent);
  const running = agent.status === "running";
  const summary = running ? undefined : subagentSummary(agent);
  const steps = useMemo(
    () => (summary?.from !== undefined ? agent.items.filter((child) => child.id !== summary.from) : agent.items),
    [agent.items, summary?.from],
  );
  const tools = agentTools(agent);
  return (
    <section aria-label={subagentLabel(agent)} className="workflow-detail" ref={innerRef}>
      <div className="workflow-top">
        <h3 className="workflow-title">{subagentLabel(agent)}</h3>
        <span className="subagent-meta">
          {at !== "done" && at !== "running" && <span data-standing={at}>{STANDING_WORDS[at]}</span>}
          {tools > 0 && <span>{`${tools} ${tools === 1 ? "tool" : "tools"}`}</span>}
          {agentTime(agent, now) !== undefined && <span>{agentTime(agent, now)}</span>}
          {agent.model !== undefined && <span>{agent.model}</span>}
        </span>
      </div>
      {agent.task !== undefined && agent.task !== "" && (
        <Folded className="workflow-brief" lines={6}>{agent.task}</Folded>
      )}
      {steps.length > 0 && <div className="subagent-steps"><StepTimeline items={steps} listed running={running} /></div>}
      {summary !== undefined && (
        <Folded className="subagent-summary workflow-result" lines={16}><Markdown text={summary.text} /></Folded>
      )}
      {steps.length === 0 && summary === undefined && (
        <div className="workflow-none">{at === "queued" ? "It hasn't started yet." : running ? "Nothing to show yet." : "It left no steps."}</div>
      )}
    </section>
  );
}

/** What a swarm's agents told each other. The briefs are each agent's task already. */
function Board({ run }: { run: WorkflowItem }) {
  const posts = run.posts?.filter((post) => post.brief !== true) ?? [];
  if (posts.length === 0) return null;
  return (
    <section aria-label="Board" className="workflow-detail">
      <h3 className="workflow-title">Board</h3>
      {posts.map((post, index) => (
        <div className="workflow-post" key={index}>
          <span className="workflow-post-author">{post.author}</span>
          <Markdown text={post.text} />
        </div>
      ))}
    </section>
  );
}
