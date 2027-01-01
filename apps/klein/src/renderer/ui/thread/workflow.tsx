import { createContext, memo, useContext, useState, type ReactNode } from "react";
import { agentBrand, BrandIcon } from "../../brand-icons.js";
import { IconButton, ItemButton } from "../../controls.js";
import { Collapse } from "../../collapse.js";
import { revealId, useReveal } from "../../find-reveal.js";
import { Check, ChevronDown, Circle, CircleStop, PanelRight, X } from "../../icons/index.js";
import { countTools, currentActivity, formatDuration, subagentLabel } from "../../items.js";
import { OrbIcon, REASONING_ORB_STATE, TOOL_ORB_STATE } from "../../orb.js";
import {
  STANDING_WORDS,
  standing,
  WORKFLOW_PROVIDERS,
  WORKFLOW_WORDS,
  workflowAgents,
  workflowGroups,
  workflowMarks,
  workflowProgress,
  workflowSummary,
  type WorkflowItem,
} from "../../workflows.js";
import { subagentSummary, type SubagentItem } from "../../workgroups.js";
import { useSecondClock } from "./meta.js";

/** Shows a run, and one of its agents, in the side panel. Absent where there is no side panel. */
export const OpenWorkflowContext = createContext<((run: string, agent?: string) => void) | undefined>(undefined);

/** Agents at work that are listed under a folded run; the rest are counted. */
const MAX_AT_WORK = 5;

export function StandingGlyph({ agent }: { agent: SubagentItem }) {
  const now = standing(agent);
  if (now === "running") {
    const kind = currentActivity(agent)?.toolKind;
    return <OrbIcon state={kind !== undefined ? TOOL_ORB_STATE[kind] : REASONING_ORB_STATE} />;
  }
  const Icon = now === "done" ? Check : now === "failed" ? X : now === "stopped" ? CircleStop : Circle;
  return <Icon aria-hidden="true" className="workflow-glyph" data-standing={now} size={now === "waiting" || now === "queued" ? 10 : 14} />;
}

/** How long an agent has been at it, or took; nothing for one that never began. */
export function agentTime(agent: SubagentItem, now: number): string | undefined {
  if (agent.status === "running" && agent.state === "queued") return undefined;
  const end = agent.endedAt ?? (agent.status === "running" ? now : undefined);
  return end === undefined ? undefined : formatDuration(Math.max(0, end - agent.startedAt));
}

export function agentTools(agent: SubagentItem): number {
  return Math.max(agent.usage?.toolCalls ?? 0, countTools(agent.items));
}

/** What an agent is doing, or what came of it, in a line. */
function agentLine(agent: SubagentItem): string | undefined {
  const now = standing(agent);
  if (now === "running") {
    const activity = currentActivity(agent);
    return activity === undefined ? undefined : [activity.label, activity.detail].filter(Boolean).join(" ");
  }
  if (now !== "done" && now !== "failed") return undefined;
  return subagentSummary(agent)?.text.split("\n").find((line) => line.trim() !== "")?.replace(/[*_`#]+/g, "").trim();
}

/** What the end of a row says: how long, or why there is no time to tell. */
function RowEnd({ agent, now }: { agent: SubagentItem; now: number }) {
  const at = standing(agent);
  const word = at === "failed" || at === "stopped" || at === "waiting" || at === "queued" ? STANDING_WORDS[at] : undefined;
  return (
    <span className="workflow-end" data-standing={at}>
      {word ?? agentTime(agent, now)}
    </span>
  );
}

/** One agent of a run. Clicking shows it in the side panel. */
export function AgentRow({
  agent,
  now,
  line = false,
  selected,
  onSelect,
}: {
  agent: SubagentItem;
  now: number;
  /** Say what it is doing, or what came of it, too. */
  line?: boolean;
  selected?: boolean;
  onSelect: (() => void) | undefined;
}) {
  const at = standing(agent);
  const text = line ? agentLine(agent) : undefined;
  const body: ReactNode = (
    <>
      <span className="workflow-mark"><StandingGlyph agent={agent} /></span>
      <span className="workflow-name" data-find={line ? `${agent.id}:task` : undefined} data-standing={at}>{subagentLabel(agent)}</span>
      <span className="workflow-now">{text}</span>
      <RowEnd agent={agent} now={now} />
      {(at === "done" || at === "running") && <span className="visually-hidden">{STANDING_WORDS[at]}</span>}
    </>
  );
  return onSelect === undefined ? (
    <div className="workflow-row">{body}</div>
  ) : (
    <ItemButton
      kind="row"
      className="workflow-row"
      data-selected={selected === true ? "true" : undefined}
      {...(selected !== undefined ? { "aria-pressed": selected } : {})}
      onClick={onSelect}
      title={text !== undefined ? `${subagentLabel(agent)}\n${text}` : subagentLabel(agent)}
    >
      {body}
    </ItemButton>
  );
}

/** Every agent of a run, by phase where it has phases. */
export function AgentList({
  run,
  now,
  line = false,
  selected,
  onSelect,
}: {
  run: WorkflowItem;
  now: number;
  line?: boolean;
  /** The picked agent, where the list picks one. */
  selected?: string | undefined;
  onSelect: ((agent: SubagentItem) => void) | undefined;
}) {
  return (
    <div className="workflow-list">
      {workflowGroups(run).map((group, index) => (
        <div aria-label={group.title ?? "Agents"} className="workflow-group" key={index} role="group">
          {group.title !== undefined && (
            <div className="workflow-phase">
              <span className="workflow-phase-name">{group.title}</span>
              <span>{group.progress}</span>
            </div>
          )}
          {group.agents.map((agent) => (
            <AgentRow
              agent={agent}
              key={agent.id}
              line={line}
              now={now}
              {...(selected !== undefined ? { selected: agent.subId === selected } : {})}
              onSelect={onSelect && (() => onSelect(agent))}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The agents of a run that is listed outside the thread, each opening in the side panel. */
export function WorkflowAgents({ run }: { run: WorkflowItem }) {
  const show = useContext(OpenWorkflowContext);
  const now = useSecondClock(run.status === "running");
  return <AgentList line now={now} onSelect={show && ((agent) => show(run.subId, agent.subId))} run={run} />;
}

/** A mark per agent, in the order they were started. */
export function WorkflowBar({ run }: { run: WorkflowItem }) {
  const marks = workflowMarks(run);
  if (marks.length === 0) return null;
  return (
    <div aria-label={workflowSummary(run)} className="workflow-bar" role="img">
      {marks.map((mark) => <span data-standing={mark.standing} key={mark.key} style={{ flexGrow: mark.weight }} />)}
    </div>
  );
}

/** A run in the chat: how far it is, and who is at work. Opened, it lists every agent; what each does is in the side panel. */
export const WorkflowRun = memo(function WorkflowRun({ run }: { run: WorkflowItem }) {
  const [open, setOpen] = useState(false);
  const show = useContext(OpenWorkflowContext);
  const running = run.status === "running";
  const now = useSecondClock(running);
  useReveal(revealId.agent(run.id), () => setOpen(true));

  const agents = workflowAgents(run);
  const atWork = running ? agents.filter((agent) => standing(agent) === "running") : [];
  const word = WORKFLOW_WORDS[run.workflow.type];
  const title = run.name ?? word;
  const provider = WORKFLOW_PROVIDERS[run.workflow.type];
  const select = show && ((agent: SubagentItem) => show(run.subId, agent.subId));
  const over = run.status === "error" ? "Failed" : run.status === "canceled" ? "Stopped" : undefined;

  return (
    <div className="subagent workflow" data-agent={run.id} data-kind="workflow" data-open={open ? "true" : "false"} data-status={run.status}>
      <div className="subagent-header">
        <ItemButton
          aria-expanded={open}
          className="workgroup-head subagent-head"
          disabled={agents.length === 0}
          kind="disclosure"
          onClick={() => setOpen((value) => !value)}
          title={run.task}
        >
          <BrandIcon brand={agentBrand(provider)} className="workgroup-icon subagent-icon" size={14} />
          <span className="subagent-line">
            <span className="subagent-name workflow-title" data-find={`${run.id}:task`}>{title}</span>
            <span className="subagent-meta">
              {title !== word && <span>{word}</span>}
              <span>{workflowProgress(run)}</span>
              <span>{agentTime(run, now)}</span>
            </span>
          </span>
          {over !== undefined && <span className="subagent-state" data-tone={run.status === "error" ? "error" : "muted"}>{over}</span>}
          <ChevronDown
            aria-hidden="true"
            className="workgroup-caret"
            data-hidden={agents.length > 0 ? undefined : "true"}
            data-open={open ? "true" : "false"}
            size={12}
          />
        </ItemButton>
        {show !== undefined && (
          <IconButton
            aria-description={title}
            aria-label="Open in the side panel"
            className="subagent-open"
            onClick={() => show(run.subId)}
            size="sm"
            title="Open in the side panel"
          >
            <PanelRight size={14} />
          </IconButton>
        )}
      </div>
      <WorkflowBar run={run} />
      {!open && atWork.length > 0 && (
        <div className="workflow-list">
          {atWork.slice(0, MAX_AT_WORK).map((agent) => (
            <AgentRow agent={agent} key={agent.id} line now={now} onSelect={select && (() => select(agent))} />
          ))}
          {atWork.length > MAX_AT_WORK && <div className="workflow-more">{atWork.length - MAX_AT_WORK} more at work</div>}
        </div>
      )}
      <Collapse open={open}>
        <AgentList line now={now} onSelect={select} run={run} />
      </Collapse>
    </div>
  );
});
