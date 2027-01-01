import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Bot, Check, ChevronDown, CircleStop, Locate, MessageCircleQuestion, ShieldQuestion, Terminal, X } from "../../icons/index.js";
import { PROVIDER_LABELS } from "../../../shared/ipc.js";
import { backgroundAgents, dockSummary, listAgents, withoutWorkflowAgents, type AgentEntry } from "../../agents.js";
import type { Attention } from "../../attention.js";
import { BrandIcon, modelBrand } from "../../brand-icons.js";
import { IconButton, ItemButton } from "../../controls.js";
import { Collapse } from "../../collapse.js";
import { currentActivity, Folded, Markdown, StepTimeline, subagentLabel, subagentState, ThreadChatsContext, useTruncated } from "../../items.js";
import { OrbIcon, REASONING_ORB_STATE, TOOL_ORB_STATE } from "../../orb.js";
import { subagentSummary, type TurnBlock } from "../../workgroups.js";
import { PaneAside } from "../aside-host.js";
import { DockSection } from "../composer.js";
import { agentMeta, Meta, useSecondClock } from "./meta.js";
import { isWorkflow } from "../../workflows.js";
import { WorkflowAgents } from "./workflow.js";

function StatusGlyph({ entry, needs }: { entry: AgentEntry; needs: Attention | undefined }) {
  const { item } = entry;
  if (item.status === "running" && needs === "question") return <MessageCircleQuestion size={14} />;
  if (item.status === "running" && needs === "approval") return <ShieldQuestion size={14} />;
  if (item.status === "running") {
    const activity = currentActivity(item);
    return <OrbIcon state={activity?.toolKind !== undefined ? TOOL_ORB_STATE[activity.toolKind] : REASONING_ORB_STATE} />;
  }
  if (item.status === "error") return <X size={14} />;
  if (item.status === "canceled") return <CircleStop size={14} />;
  return <Check size={14} />;
}

/** One task in the dock: the same quiet line as in the thread, with its full report a click away. */
function DockRow({
  entry,
  open,
  onToggle,
  onShow,
  onDismiss,
}: {
  entry: AgentEntry;
  open: boolean;
  onToggle: () => void;
  onShow: () => void;
  onDismiss: () => void;
}) {
  const threadChats = useContext(ThreadChatsContext);
  const taskRef = useRef<HTMLSpanElement>(null);
  const { item } = entry;
  const running = item.status === "running";
  const chat = item.agentKind === "thread" ? item.chat : undefined;
  const attention = chat !== undefined && running ? threadChats?.attention(chat.id) : undefined;
  const needs = attention === "approval" || attention === "question" ? attention : undefined;
  const task = item.task !== undefined && item.task !== "" ? item.task : undefined;
  const truncated = useTruncated(taskRef, task);
  const isShell = item.agentKind === "shell";
  const summary = running ? undefined : subagentSummary(item);
  const steps = summary?.from !== undefined ? item.items.filter((child) => child.id !== summary.from) : item.items;
  const hasBody = steps.length > 0 || summary !== undefined || truncated;
  const itemOpen = open && hasBody;
  const state = subagentState(item, needs);
  const model = chat !== undefined ? chat.model ?? PROVIDER_LABELS[chat.provider] : undefined;
  return (
    <div
      className="bg-dock-item"
      data-open={itemOpen ? "true" : "false"}
      data-status={needs !== undefined ? "waiting" : item.status}
    >
      <div className="bg-dock-row">
        <ItemButton
          kind="row"
          aria-expanded={hasBody ? itemOpen : undefined}
          className="bg-dock-row-btn"
          disabled={!hasBody}
          onClick={onToggle}
          title={task}
        >
          <span className="bg-dock-row-status">
            {chat !== undefined && !running ? (
              <BrandIcon brand={modelBrand(chat.provider, chat.model ?? null)} size={14} title={PROVIDER_LABELS[chat.provider]} />
            ) : (
              <StatusGlyph entry={entry} needs={needs} />
            )}
          </span>
          <span className="subagent-line">
            <span className={`subagent-name${running && needs === undefined ? " shimmer-text" : ""}`}>{subagentLabel(item)}</span>
            {task !== undefined && (
              <span className="subagent-task" ref={taskRef}>
                {task}
              </span>
            )}
            <Meta item={item} model={model} />
          </span>
          {state !== undefined && (
            <span className="subagent-state" data-tone={state.tone}>
              {state.text}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className="bg-dock-row-caret"
            data-hidden={hasBody ? undefined : "true"}
            data-open={itemOpen ? "true" : "false"}
            size={12}
          />
        </ItemButton>
        <div className="bg-dock-row-actions">
          {chat !== undefined && (
            <IconButton
              size="xs"
              aria-label="Open the thread"
              aria-description={subagentLabel(item)}
              className="bg-dock-action"
              data-tone={needs !== undefined ? "warning" : undefined}
              onClick={() => threadChats?.open(chat.id)}
              title="Open the thread"
            >
              <ArrowUpRight size={14} />
            </IconButton>
          )}
          <IconButton
            size="xs"
            aria-label={`Show ${subagentLabel(item)} in conversation`}
            className="bg-dock-action"
            onClick={onShow}
            title="Show in conversation"
          >
            <Locate size={14} />
          </IconButton>
          {!running && (
            <IconButton
              size="xs"
              aria-label={`Dismiss ${subagentLabel(item)}`}
              className="bg-dock-action"
              onClick={onDismiss}
              title="Dismiss"
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>
      {hasBody && (
        <Collapse open={itemOpen}>
          <div className="bg-dock-detail">
            {truncated && task !== undefined && (
              <div className={`subagent-brief${isShell ? " mono" : ""}`}>{task}</div>
            )}
            {summary !== undefined && (
              <Folded className="subagent-summary" lines={10}>
                <Markdown text={summary.text} />
              </Folded>
            )}
            {isWorkflow(item) ? (
              <WorkflowAgents run={item} />
            ) : steps.length > 0 && (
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

/** One task in the margin: what it is, and how long it has been at it. Clicking goes to it in the thread. */
function MarginRow({ entry, now, onShow, onDismiss }: { entry: AgentEntry; now: number; onShow: () => void; onDismiss: () => void }) {
  const threadChats = useContext(ThreadChatsContext);
  const { item } = entry;
  const running = item.status === "running";
  const chat = item.agentKind === "thread" ? item.chat : undefined;
  const attention = chat !== undefined && running ? threadChats?.attention(chat.id) : undefined;
  const state = subagentState(item, attention === "approval" || attention === "question" ? attention : undefined);
  const parts = agentMeta(item, now);
  const name = item.task || subagentLabel(item);
  const value = state?.text ?? (running ? parts.at(-1) : "Done");
  return (
    <div className="context-line">
      <ItemButton
        kind="row"
        className="context-row"
        data-status={item.status}
        aria-description={["Show in conversation", subagentLabel(item), running ? "Running" : "Done", ...parts].filter(Boolean).join(", ")}
        title={[subagentLabel(item), item.task, parts.join(", ")].filter(Boolean).join("\n")}
        onClick={onShow}
      >
        {entry.item.agentKind === "shell" ? <Terminal size={14} /> : <Bot size={14} />}
        <span className="context-name">{name}</span>
        <span className="context-value" data-tone={state?.tone}>{value}</span>
      </ItemButton>
      <div className="context-acts">
        {chat !== undefined && (
          <IconButton size="xs" aria-label="Open the thread" aria-description={subagentLabel(item)} onClick={() => threadChats?.open(chat.id)} title="Open the thread"><ArrowUpRight size={14} /></IconButton>
        )}
        {!running && <IconButton size="xs" aria-label={`Dismiss ${subagentLabel(item)}`} onClick={onDismiss} title="Dismiss"><X size={14} /></IconButton>}
      </div>
    </div>
  );
}

/** What outlived its turn, over the composer: the same rows the thread draws, each with its full report. */
export const BackgroundDock = memo(function BackgroundDock({
  turns,
  turnRunning,
  onShowAgent,
}: {
  turns: readonly TurnBlock[];
  turnRunning: boolean;
  onShowAgent: (entry: AgentEntry) => void;
}) {
  const aside = useContext(PaneAside);
  const all = useMemo(() => withoutWorkflowAgents(listAgents(turns)), [turns]);
  // The margin has room for every running agent, not only those that outlive their turn.
  const live = useMemo(
    () => (aside !== null ? all.filter((entry) => entry.item.status === "running") : backgroundAgents(turns, turnRunning)),
    [all, aside, turns, turnRunning],
  );

  // Remember tasks that ran in the dock so when they finish while the user is
  // idle, their completion stays visible until dismissed or the next turn starts.
  const [tracked, setTracked] = useState<readonly string[]>(() => live.map((entry) => entry.item.id));
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const wasRunning = useRef(turnRunning);

  useEffect(() => {
    const liveIds = live.map((entry) => entry.item.id);
    if (liveIds.length === 0) return;
    setTracked((current) => {
      const additions = liveIds.filter((id) => !current.includes(id));
      return additions.length > 0 ? [...current, ...additions] : current;
    });
    // A task that restarted (e.g. a Klein thread sent a follow-up) comes back.
    setDismissed((current) => {
      if (current.size === 0 || !liveIds.some((id) => current.has(id))) return current;
      const next = new Set(current);
      for (const id of liveIds) next.delete(id);
      return next;
    });
  }, [live]);

  // Starting a new turn clears settled notifications so the dock stays crisp.
  useEffect(() => {
    const started = turnRunning && !wasRunning.current;
    wasRunning.current = turnRunning;
    if (!started) return;
    const liveSet = new Set(live.map((entry) => entry.item.id));
    setTracked((current) => current.filter((id) => liveSet.has(id)));
    setDismissed(new Set());
  }, [turnRunning, live]);

  const visible = useMemo(() => {
    const liveIds = new Set(live.map((entry) => entry.item.id));
    const trackedSet = new Set(tracked);
    const settled = all
      .filter(
        (entry) =>
          !liveIds.has(entry.item.id) &&
          trackedSet.has(entry.item.id) &&
          !dismissed.has(entry.item.id) &&
          entry.item.status !== "running",
      )
      .sort((a, b) => (b.item.endedAt ?? b.item.startedAt) - (a.item.endedAt ?? a.item.startedAt));
    return [...live, ...settled];
  }, [all, dismissed, live, tracked]);

  const anyRunning = live.length > 0;
  const now = useSecondClock(aside !== null && anyRunning);

  if (visible.length === 0) return null;

  const dismissOne = (id: string) => {
    setDismissed((current) => new Set(current).add(id));
    setExpanded((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  const dismissAllSettled = () => {
    setDismissed((current) => {
      const next = new Set(current);
      for (const entry of visible) {
        if (entry.item.status !== "running") next.add(entry.item.id);
      }
      return next;
    });
  };

  const toggleItem = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (aside !== null) {
    return createPortal(
      [false, true].map((shell) => {
        const listed = visible.filter((entry) => (entry.item.agentKind === "shell") === shell);
        return listed.length > 0 && (
          <div className="context-group" key={String(shell)} role="region" aria-label={shell ? "Background commands" : "Background activity"}>
            <div className="context-line">
              <div className="context-head">{shell ? "Commands" : "Agents"}</div>
              {listed.length > 1 && !anyRunning && (
                <div className="context-acts">
                  <IconButton size="xs" aria-label="Dismiss finished background tasks" onClick={dismissAllSettled} title="Dismiss all"><X size={14} /></IconButton>
                </div>
              )}
            </div>
            {listed.map((entry) => (
              <MarginRow entry={entry} key={entry.item.id} now={now} onShow={() => onShowAgent(entry)} onDismiss={() => dismissOne(entry.item.id)} />
            ))}
          </div>
        );
      }),
      aside,
    );
  }

  return (
    <div className="bg-dock" role="region" aria-label="Background activity">
      <DockSection
        label={anyRunning ? "Running" : "Finished"}
        title={dockSummary(visible).replaceAll(" · ", ", ")}
        action={!anyRunning && (
          <IconButton size="xs" aria-label="Dismiss finished background tasks" onClick={dismissAllSettled} title="Dismiss all"><X size={12} /></IconButton>
        )}
      >
        <div className="bg-dock-list">
          {visible.map((entry) => (
            <DockRow
              entry={entry}
              key={entry.item.id}
              open={expanded.has(entry.item.id)}
              onDismiss={() => dismissOne(entry.item.id)}
              onShow={() => onShowAgent(entry)}
              onToggle={() => toggleItem(entry.item.id)}
            />
          ))}
        </div>
      </DockSection>
    </div>
  );
});
