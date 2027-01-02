import type { TimelineItem } from "../renderer/timeline.js";
import type { TranscriptMessage } from "../shared/ipc.js";
import type { SavedTimeline } from "./timelines.js";

/** Keep file names readable without making another machine's paths local attachments. */
export function remoteText(message: Pick<TranscriptMessage, "text" | "attachments">): string {
  const names = message.attachments?.map((file) => file.name);
  return names?.length ? [message.text, `Attached: ${names.join(", ")}`].filter(Boolean).join("\n\n") : message.text;
}

/**
 * Only carry display data across machines. In particular, a remote timeline
 * can't grant access to a local attachment, approval, chat or undo action.
 * Apply the same projection on read as on write.
 */
export function remoteTimeline(saved: SavedTimeline): { items: TimelineItem[]; userOffset: number } {
  const items: TimelineItem[] = [];
  for (const row of saved.items as TimelineItem[]) {
    if (!row || typeof row.id !== "string") continue;
    const { id, kind } = row;
    switch (kind) {
      case "user":
      case "steer": {
        if (typeof row.text !== "string") break;
        const text = remoteText(row);
        if (row.kind === "steer") {
          items.push({ id, kind: "steer", text, at: row.at });
        } else {
          items.push({
            id, kind: "user", text,
            ...(typeof row.turnId === "string" ? { turnId: row.turnId } : {}),
            ...(typeof row.at === "number" ? { at: row.at } : {}),
            ...(typeof row.turnEndedAt === "number" ? { turnEndedAt: row.turnEndedAt } : {}),
            ...(row.turnOutcome ? { turnOutcome: row.turnOutcome } : {}),
          });
        }
        break;
      }
      case "assistant":
      case "reasoning":
        if (typeof row.text === "string") {
          items.push({ id, kind, text: row.text, streaming: false, ...(row.partial === true ? { partial: true } : {}) });
        }
        break;
      case "notice":
        if (typeof row.message === "string") items.push({ id, kind, message: row.message, level: row.level });
        break;
      case "tool": {
        const { name, toolId, toolKind, input, output, status, title } = row;
        if (typeof name !== "string" || typeof output !== "string") break;
        items.push({ id, kind, name, toolId, toolKind, input, output, status, ...(title ? { title } : {}) });
        break;
      }
      case "subagent": {
        const { subId, name, task, native, status, startedAt, endedAt, summary, agentKind, workflow, phase, model, usage, posts } = row;
        if (!Array.isArray(row.items)) break;
        items.push({
          id, kind, subId, native, status, startedAt,
          ...(name ? { name } : {}), ...(task ? { task } : {}), ...(summary ? { summary } : {}),
          ...(endedAt !== undefined ? { endedAt } : {}), ...(agentKind ? { agentKind } : {}),
          ...(workflow ? { workflow } : {}), ...(phase !== undefined ? { phase } : {}), ...(model ? { model } : {}),
          ...(usage ? { usage } : {}), ...(Array.isArray(posts) ? { posts } : {}),
          items: remoteTimeline({ items: row.items, userOffset: 0 }).items,
        });
        break;
      }
      case "changes":
        if (Array.isArray(row.files)) {
          items.push({
            id, kind, turnId: row.turnId, files: row.files, source: row.source, restorable: false,
            ...(row.more !== undefined ? { more: row.more } : {}),
            ...(row.reverted ? { reverted: true } : {}),
          });
        }
        break;
      case "plan":
        if (Array.isArray(row.steps)) items.push({ id, kind, steps: row.steps });
        break;
    }
  }
  return { items, userOffset: saved.userOffset };
}
