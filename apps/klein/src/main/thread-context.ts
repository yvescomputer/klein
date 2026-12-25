// Threads referenced in a prompt (`@` a chat in the composer): the agent gets
// each one's latest messages ahead of what the user typed, so it knows what
// "the thread about X" said without the user pasting it. The transcript keeps
// only the reference; what the agent got is the message's `sent`.

import { PROVIDER_LABELS } from "../shared/ipc.js";
import type { Project } from "../shared/ipc.js";
import { isMention, type Reference, type ThreadReference } from "../shared/references.js";
import type { ChatRecord } from "./store.js";

/** The latest messages of a referenced thread that are passed on, each clipped, and about how much text in all. */
const MAX_MESSAGES = 8;
const MAX_MESSAGE = 2000;
const MAX_THREAD = 8_000;
/** Several threads share this, so a prompt referencing many doesn't swamp the agent. */
const MAX_TOTAL = 16_000;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more characters]`;
}

/**
 * What the agent reads for the threads a prompt references, in order, or ""
 * when there are none. `self`, the chat sending it, is never quoted to itself.
 */
export function threadContext(
  threads: readonly ThreadReference[],
  lookup: { chat(id: string): ChatRecord | undefined; project(id: string): Project | undefined },
  self?: string,
): string {
  const seen = new Set<string>();
  const blocks: string[] = [];
  let total = MAX_TOTAL;
  for (const reference of threads) {
    if (reference.thread === self || seen.has(reference.thread)) continue;
    seen.add(reference.thread);
    const chat = lookup.chat(reference.thread);
    if (chat === undefined) {
      blocks.push(`[The user refers to the Klein thread “${reference.title}”, which no longer exists.]`);
      continue;
    }
    const block = describe(chat, lookup.project(chat.projectId), Math.min(MAX_THREAD, total));
    total -= block.length;
    blocks.push(block);
  }
  return blocks.join("\n\n");
}

function describe(chat: ChatRecord, project: Project | undefined, budget: number): string {
  const where = [project !== undefined ? `project ${project.name}` : undefined, PROVIDER_LABELS[chat.provider]]
    .filter(Boolean)
    .join(", ");
  const said = chat.transcript.filter((message) => message.text.trim() !== "");
  const messages: string[] = [];
  let left = budget;
  // Newest first until the budget runs out, then back in order.
  for (let at = said.length - 1; at >= 0 && messages.length < MAX_MESSAGES && left > 200; at--) {
    const message = said[at]!;
    const body = clip(message.text.trim(), Math.min(MAX_MESSAGE, left));
    left -= body.length;
    messages.unshift(`<message role="${message.role}">\n${body}\n</message>`);
  }
  const earlier = said.length - messages.length;
  const header =
    `[Referenced Klein thread “${chat.title}” (thread id ${chat.id}${where ? `, ${where}` : ""}). `
    + (messages.length === 0
      ? "Nothing has been said in it yet.]"
      : `Latest messages${earlier > 0 ? ` (${earlier} earlier ones aren't shown; use read_thread for more)` : ""}:]`);
  return messages.length === 0 ? header : `${header}\n<thread id="${chat.id}">\n${messages.join("\n")}\n</thread>`;
}

/**
 * What the agent reads for the models and computers a prompt names with `@`:
 * exactly which one each is and the tool that reaches it. Files need no
 * telling; their path is in the text. `delegates`: the chat has the thread
 * tools and may start threads.
 */
export function mentionContext(references: readonly Reference[], delegates: boolean): string {
  const lines: string[] = [];
  const quote = (value: string) => JSON.stringify(value);
  for (const reference of references) {
    if (!isMention(reference) || reference.mention === "file") continue;
    const label = quote(`@${reference.label}`);
    if (reference.mention === "model") {
      const args = JSON.stringify({ agent: reference.agent, ...(reference.model !== undefined ? { model: reference.model } : {}) });
      lines.push(`- ${label} is ${quote(reference.name)} (${PROVIDER_LABELS[reference.agent]}).${delegates ? ` Give it its part with start_thread ${args}.` : ""}`);
    } else {
      lines.push(`- ${label} is a paired computer.${delegates ? ` Run its part there: pass ${JSON.stringify({ machine: reference.machine })} to start_thread or run_remote.` : ""}`);
    }
  }
  if (lines.length === 0) return "";
  const how = delegates
    ? "Use the klein-threads tools for them, not their CLIs or ssh in a shell."
    : "This chat can't start Klein threads, so it can't reach them itself: say so rather than running their CLIs in a shell.";
  return `<klein-mentions>\nThe user picked these from Klein's @ menu. ${how}\n${lines.join("\n")}\n</klein-mentions>`;
}
