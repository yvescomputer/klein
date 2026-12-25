import { contextHandoffText } from "@klein-kit/server";
import type { TranscriptMessage } from "../shared/ipc.js";
import { withQuotes } from "../shared/references.js";

/** How much of a conversation is handed over as text; the newest turns are kept. */
const MAX_HANDOFF_CHARS = 24_000;

/** Strip bulky Klein-injected context blocks (`<thread>` / `<klein-checklist-update>`) from older turns on fork. */
function stripInjectedContext(text: string): string {
  return text
    .replace(/\[(?:The user refers to|Referenced Klein thread)[^\n]*\]\n<thread\b[^>]*>[\s\S]*?<\/thread>\s*/g, "")
    .replace(/<klein-mentions>[\s\S]*?<\/klein-mentions>\s*/g, "")
    .replace(/<klein-checklist-update>[\s\S]*?<\/klein-checklist-update>\s*/g, "")
    .trim();
}

/** Messages as a `<conversation>` block, newest kept when it runs past `max` characters. */
export function conversationBlock(transcript: readonly TranscriptMessage[], max = MAX_HANDOFF_CHARS): string {
  const lines: string[] = [];
  let size = 0;
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const message = transcript[i];
    if (!message) continue;
    // The fork reads what the agent got, without re-sending stale injected thread/checklist blocks.
    const raw = message.sent ?? withQuotes(message.text, message.references ?? []);
    const said = message.sent !== undefined ? stripInjectedContext(raw) || raw : raw;
    const line = `${message.role === "user" ? "User" : "Assistant"}: ${said}`;
    if (size + line.length > max) {
      lines.unshift("[earlier messages omitted]");
      break;
    }
    lines.unshift(line);
    size += line.length;
  }
  return `<conversation>\n${lines.join("\n\n")}\n</conversation>`;
}

/**
 * The conversation so far as plain text, for an agent starting a fork with
 * none of it in its own history. Newest turns are kept when it runs long.
 */
export function handoffText(transcript: readonly TranscriptMessage[]): string {
  return `Earlier conversation (context only—continue from here):\n\n${conversationBlock(transcript)}\n\n`;
}

/** A provider change transfers the visible conversation. `sent` can contain other
 * threads, injected checklists or command expansions, so rebuild from what the
 * user typed and explicitly quoted. The caller appends the new prompt verbatim. */
export function providerHandoffText(transcript: readonly TranscriptMessage[], timeline: readonly unknown[] = []): string {
  if (!transcript.length) return "";
  const { partials, activity } = handoffActivity(timeline);
  const answered = new Set<string>();
  return contextHandoffText(transcript, (message) => {
    const partial = message.turnId ? partials.get(message.turnId) : undefined;
    if (message.role === "assistant") {
      if (!message.text.trim()) return [];
      if (message.turnId) answered.add(message.turnId);
      return [`Assistant${partial !== undefined ? " (partial)" : ""}: ${message.text}`];
    }
    const lines: string[] = [];
    const author = message.from?.report ? "Klein report" : message.from ? "Another thread" : "User";
    const text = withQuotes(message.text, message.references ?? []);
    if (text || message.attachments?.length) lines.push(`${author}: ${text || "[attachment omitted]"}`);
    if (partial && message.turnId && !answered.has(message.turnId)) lines.push(`Assistant (partial): ${partial}`);
    return lines;
  }, activity);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Only top-level, user-visible outcomes. Never forward tool payloads, output,
 * diffs, reasoning, or the nested conversations of subagents. */
function handoffActivity(timeline: readonly unknown[]) {
  const partials = new Map<string, string>();
  let interrupted: string | undefined;
  const commands: string[] = [];
  const files: string[] = [];
  for (const item of timeline) {
    if (!isRecord(item)) continue;
    if (item.kind === "user") {
      interrupted = typeof item.turnId === "string" && (item.turnOutcome === "interrupted" ||
        item.turnOutcome === "failed" || item.turnOutcome === "limit") ? item.turnId : undefined;
      if (interrupted) partials.set(interrupted, "");
    } else if (item.kind === "assistant" && interrupted && typeof item.text === "string" && item.text.trim()) {
      // A failed turn can leave visible text but no final reply in the transcript.
      const previous = partials.get(interrupted);
      partials.set(interrupted, previous ? `${previous}\n\n${item.text}` : item.text);
    } else if (item.kind === "tool" && item.toolKind === "shell" &&
      (item.status === "success" || item.status === "error" || item.status === "canceled")) {
      // Command arguments can contain secrets. Keep just the executable and common build tasks.
      const command = isRecord(item.input) ? item.input.command ?? item.input.cmd : undefined;
      const name = typeof command === "string"
        ? command.trim().match(/^[\w.-]{1,48}(?=\s|$)(?: (?:run )?(?:test|build|check|lint|typecheck)(?=\s|$))?/)?.[0]
        : undefined;
      commands.push(`  ${name ?? "Shell command"} (${item.status})`);
    } else if (item.kind === "changes" && Array.isArray(item.files)) {
      for (const file of item.files) {
        if (!isRecord(file) || typeof file.path !== "string") continue;
        files.push(`  ${item.reverted ? "Reverted" : "Changed"} ${file.path.replace(/\s+/g, " ").slice(-200)}`);
      }
    }
  }
  return { partials, activity: [...commands.slice(-5), ...files.slice(-8)].join("\n") };
}
