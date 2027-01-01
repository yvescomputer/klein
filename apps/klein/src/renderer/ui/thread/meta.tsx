import { memo, useEffect, useState } from "react";
import { countTools, currentActivity, formatDuration } from "../../items.js";
import { workflowProgress } from "../../workflows.js";
import type { SubagentItem } from "../../workgroups.js";

/** What an agent is doing now, or what it did, and for how long. */
export function agentMeta(item: SubagentItem, now: number, model?: string): string[] {
  const running = item.status === "running";
  if (item.workflow !== undefined) {
    return [workflowProgress(item), formatDuration(Math.max(0, (item.endedAt ?? now) - item.startedAt))].filter((part) => part !== "");
  }
  const activity = running ? currentActivity(item) : undefined;
  const tools = countTools(item.items);
  const end = item.endedAt ?? (running ? now : undefined);
  return [
    model,
    running && activity === undefined && item.background === true ? "in background" : undefined,
    activity && [activity.label, activity.detail].filter(Boolean).join(" "),
    !running && tools > 0 ? `${tools} ${tools === 1 ? "tool" : "tools"}` : undefined,
    end !== undefined ? formatDuration(Math.max(0, end - item.startedAt)) : undefined,
  ].filter((part): part is string => part !== undefined && part !== "");
}

export function MetaText({ parts }: { parts: readonly string[] }) {
  if (parts.length === 0) return null;
  return <span className="subagent-meta">{parts.map((part, index) => <span key={index}>{part}</span>)}</span>;
}

/** Ticks once a second while `active`. */
export function useSecondClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Holds the tick, so an agent's steps never redraw with it. */
export const Meta = memo(function Meta({ item, model }: { item: SubagentItem; model: string | undefined }) {
  const now = useSecondClock(item.status === "running");
  return <MetaText parts={agentMeta(item, now, model)} />;
});
