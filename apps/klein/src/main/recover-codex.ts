import { glob, open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { seedTimeline } from "../renderer/state.js";
import { nextId, type TimelineItem } from "../renderer/timeline.js";
import { LOCAL_CONNECTION_ID } from "../shared/ipc.js";
import type { ChatRecord } from "./store.js";
import type { SavedTimeline } from "./timelines.js";

type Chat = Pick<ChatRecord, "provider" | "connectionId" | "nativeSessionId" | "transcript">;

// History preview and session startup can request the same file concurrently.
const repairs = new WeakMap<SavedTimeline, Promise<SavedTimeline>>();
/** Session files, as they were, that had nothing to add to a timeline of so many rows: they can be long to read. */
const complete = new Map<string, string>();

/** Older saves replaced whole turns with transcript text. A prompt seeded
 * that way has no timestamp, and an interrupted turn has no transcript reply. */
export function recoverCodexMessages(chat: Chat, saved: SavedTimeline): Promise<SavedTimeline> {
  const id = chat.nativeSessionId;
  if (chat.provider !== "codex" || chat.connectionId !== LOCAL_CONNECTION_ID || !id || !/^[a-f0-9-]{36}$/i.test(id)) {
    return Promise.resolve(saved);
  }
  const cached = repairs.get(saved);
  if (cached) return cached;
  const repair = recover(chat, saved, id).catch(() => saved);
  repairs.set(saved, repair);
  return repair;
}

async function recover(chat: Chat, saved: SavedTimeline, id: string): Promise<SavedTimeline> {
  let items = saved.items as TimelineItem[];
  if (saved.userOffset) {
    let prompts = 0;
    const end = chat.transcript.findIndex(message => message.role === "user" && ++prompts > saved.userOffset);
    items = seedTimeline(chat.transcript.slice(0, end < 0 ? undefined : end)).concat(items);
  }
  const prompts: string[] = [];
  const gaps = new Map<number, number>();
  for (const [i, row] of items.entries()) {
    if (row?.kind !== "user" && row?.kind !== "steer") continue;
    prompts.push(row.text);
    // Only the prefix could have been trimmed. Leave newer prompts and
    // any active turn to the normal stream and reconnect handling.
    if (row.kind === "steer" || row.at !== undefined) break;
    const next = items[i + 1];
    if (next === undefined || next.kind === "user") gaps.set(prompts.length - 1, i);
  }
  if (!gaps.size) return saved;

  const home = process.env["CODEX_HOME"] || join(homedir(), ".codex");
  const cwd = join(home, "sessions");
  for await (const path of glob(`*/*/*/rollout-*-${id}.jsonl`, { cwd })) {
    const { size, mtimeMs } = await stat(join(cwd, path));
    const read = `${saved.items.length} ${size} ${mtimeMs}`;
    if (complete.get(id) === read) return saved;
    const recovered = await readMessages(join(cwd, path), prompts, gaps);
    if (!recovered.size) {
      complete.set(id, read);
      return saved;
    }
    return { items: items.flatMap((item, i) => [item, ...(recovered.get(i) ?? [])]), userOffset: 0 };
  }
  return saved;
}

/** Stream only visible message records. A full replay of one of these
 * sessions can load hundreds of megabytes of tool output into memory. */
async function readMessages(file: string, prompts: string[], gaps: Map<number, number>) {
  const replies = new Map<number, TimelineItem[]>();
  const last = [...gaps.keys()].at(-1)!;
  let prompt = -1;
  const handle = await open(file, "r");
  try {
    for await (const line of handle.readLines()) {
      if (!line.includes('"response_item"') || !line.includes('"message"')) continue;
      const { type, payload } = JSON.parse(line);
      if (type !== "response_item" || payload?.type !== "message" || !Array.isArray(payload.content)) continue;
      const content: { type: string; text?: string }[] = payload.content;
      if (payload.role === "user") {
        const text = content.filter(part => part.type === "input_text").map(part => part.text).join("\n");
        if (text.startsWith("<environment_context>") && text.endsWith("</environment_context>")) continue;
        // Stop on any divergence (fork, rewind, different prompt expansion).
        if (text !== prompts[++prompt]) return new Map<number, TimelineItem[]>();
        if (prompt > last) break;
      } else if (payload.role === "assistant" && (payload.phase === "commentary" || payload.phase === "final_answer")) {
        const index = gaps.get(prompt);
        if (index === undefined) continue;
        const text = content.filter(part => part.type === "output_text").map(part => part.text).join("");
        if (!text.trim()) continue;
        const rows = replies.get(index) ?? [];
        rows.push({ kind: "assistant", text, streaming: false, id: nextId() });
        replies.set(index, rows);
      }
    }
  } finally {
    await handle.close();
  }
  // An incomplete or stale file can't establish the position of the gap.
  return prompt >= Math.min(last + 1, prompts.length - 1) ? replies : new Map<number, TimelineItem[]>();
}
