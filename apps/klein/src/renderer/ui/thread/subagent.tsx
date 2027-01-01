import { memo, useContext, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, MessageCircleQuestion, ShieldQuestion } from "../../icons/index.js";
import { PROVIDER_LABELS } from "../../../shared/ipc.js";
import { BrandIcon, modelBrand } from "../../brand-icons.js";
import { IconButton, ItemButton } from "../../controls.js";
import { revealId, useReveal } from "../../find-reveal.js";
import { Collapse } from "../../collapse.js";
import { currentActivity, Folded, Markdown, StepTimeline, subagentIcon, subagentLabel, subagentState, ThreadChatsContext, useTruncated } from "../../items.js";
import { OrbIcon, REASONING_ORB_STATE, TOOL_ORB_STATE } from "../../orb.js";
import { subagentSummary, type SubagentItem } from "../../workgroups.js";
import { isWorkflow } from "../../workflows.js";
import { Meta } from "./meta.js";
import { WorkflowRun } from "./workflow.js";

/** A subagent, background command or started thread, drawn exactly like the tool rows around it. */
export const Subagent = memo(function Subagent({ item }: { item: SubagentItem }) {
  return isWorkflow(item) ? <WorkflowRun run={item} /> : <SubagentRow item={item} />;
});

function SubagentRow({ item }: { item: SubagentItem }) {
  const [open, setOpen] = useState(false);
  const taskRef = useRef<HTMLSpanElement>(null);
  const threadChats = useContext(ThreadChatsContext);
  // A Klein thread this chat's agent started: a chat of its own, which the row opens.
  const chat = item.agentKind === "thread" ? item.chat : undefined;
  const needs = chat !== undefined && item.status === "running" ? threadChats?.attention(chat.id) : undefined;
  const waiting = needs === "approval" || needs === "question";
  useReveal(revealId.agent(item.id), () => setOpen(true));
  const running = item.status === "running";

  const task = item.task !== undefined && item.task !== "" ? item.task : undefined;
  const truncated = useTruncated(taskRef, task);
  const activity = running ? currentActivity(item) : undefined;
  const summary = running ? undefined : subagentSummary(item);
  const steps = summary?.from !== undefined ? item.items.filter((child) => child.id !== summary.from) : item.items;
  const hasBody = steps.length > 0 || summary !== undefined || truncated;
  const Icon = subagentIcon(item);
  const state = subagentState(item, needs);
  const modelLabel = chat !== undefined ? chat.model ?? PROVIDER_LABELS[chat.provider] : undefined;
  const isShell = item.agentKind === "shell";

  return (
    <div
      className="subagent"
      data-agent={item.id}
      data-kind={item.agentKind ?? "agent"}
      data-open={open ? "true" : "false"}
      data-status={item.status}
      data-waiting={waiting ? "true" : undefined}
    >
      <div className="subagent-header">
        <ItemButton
          kind="disclosure"
          {...(hasBody ? { "aria-expanded": open } : {})}
          className="workgroup-head subagent-head"
          disabled={!hasBody}
          onClick={() => setOpen((value) => !value)}
          title={task}
        >
          {running && !waiting ? (
            <OrbIcon
              state={activity?.toolKind !== undefined ? TOOL_ORB_STATE[activity.toolKind] : REASONING_ORB_STATE}
            />
          ) : waiting ? (
            needs === "question" ? (
              <MessageCircleQuestion className="workgroup-icon subagent-icon" size={14} />
            ) : (
              <ShieldQuestion className="workgroup-icon subagent-icon" size={14} />
            )
          ) : chat !== undefined ? (
            <BrandIcon
              brand={modelBrand(chat.provider, chat.model ?? null)}
              className="workgroup-icon subagent-icon"
              size={14}
              title={PROVIDER_LABELS[chat.provider]}
            />
          ) : (
            <Icon className="workgroup-icon subagent-icon" size={14} />
          )}
          <span className="subagent-line">
            <span className={`subagent-name${running && !waiting ? " shimmer-text" : ""}`}>{subagentLabel(item)}</span>
            {task !== undefined && (
              <span className="subagent-task" data-find={`${item.id}:task`} ref={taskRef}>
                {task}
              </span>
            )}
            <Meta item={item} model={modelLabel} />
          </span>
          {state !== undefined && (
            <span className="subagent-state" data-tone={state.tone}>
              {state.text}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className="workgroup-caret"
            data-hidden={hasBody ? undefined : "true"}
            data-open={open ? "true" : "false"}
            size={12}
          />
        </ItemButton>
        {chat !== undefined && (
          <IconButton
            size="sm"
            aria-label="Open the thread"
            aria-description={subagentLabel(item)}
            className="subagent-open"
            data-tone={waiting ? "warning" : undefined}
            onClick={() => threadChats?.open(chat.id)}
            title="Open the thread"
          >
            <ArrowUpRight size={14} />
          </IconButton>
        )}
      </div>
      {hasBody && (
        <Collapse open={open}>
          <div className="subagent-body">
            {truncated && task !== undefined && (
              <div className={`subagent-brief${isShell ? " mono" : ""}`}>{task}</div>
            )}
            {summary !== undefined && (
              <Folded className="subagent-summary" findId={`${item.id}:summary`} lines={10}>
                <Markdown text={summary.text} />
              </Folded>
            )}
            {steps.length > 0 && (
              <div className="subagent-steps">
                <StepTimeline items={steps} running={running} />
              </div>
            )}
          </div>
        </Collapse>
      )}
    </div>
  );
}
