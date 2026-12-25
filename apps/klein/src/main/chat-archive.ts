import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import type { ChatRecord, WorkspaceStore } from "./store.js";

type Copy = Pick<ChatRecord, "provider" | "title" | "createdAt" | "updatedAt" | "transcript">;
const FORMAT = "klein-chat-history";
const LIMIT = 128 * 1024 * 1024;
const SIZE_ERROR = "Chat archives can be up to 128 MiB. For larger histories, back up the Klein profile folder.";
const INVALID = "Choose a valid Klein chat history export.";

/** Project in both directions. Never spread untrusted input or copy future fields by accident. */
function textCopy(chat: Copy): Copy {
  if (typeof chat?.provider !== "string" || !Object.hasOwn(PROVIDER_LABELS, chat.provider)
    || typeof chat.title !== "string" || !Number.isFinite(chat.createdAt) || !Number.isFinite(chat.updatedAt)
    || !Array.isArray(chat.transcript) || !chat.transcript.length) throw new Error(INVALID);
  return {
    provider: chat.provider,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    transcript: chat.transcript.map((message) => {
      if ((message?.role !== "user" && message?.role !== "assistant") || typeof message.text !== "string") {
        throw new Error(INVALID);
      }
      return { role: message.role, text: message.text };
    }),
  };
}

/** Explicit local export only. No renderer-supplied path, no overwrites or network calls. */
export async function exportHistory(store: WorkspaceStore, directory: string): Promise<{ count: number; name: string }> {
  const chats = store.chatRecords().filter((chat) => chat.transcript.length).map(textCopy);
  if (!chats.length) throw new Error("There are no saved messages to export.");
  const json = JSON.stringify({ format: FORMAT, version: 1, chats });
  if (Buffer.byteLength(json) > LIMIT) throw new Error(SIZE_ERROR);
  const name = `Klein-chats-${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}.json`;
  const path = join(directory, name);
  const file = await open(path, "wx", 0o600).catch(() => {
    throw new Error("Couldn't create a chat export in that folder. Choose a writable folder and try again.");
  });
  try {
    try {
      await file.writeFile(json);
      await file.sync();
    } finally {
      await file.close();
    }
  } catch {
    await rm(path, { force: true }).catch(() => undefined);
    throw new Error("Couldn't save the chat export. Check the selected folder and available disk space.");
  }
  return { count: chats.length, name };
}

/** Validate the whole archive before touching the workspace. Parser errors may contain private text. */
export async function readHistory(path: string): Promise<Copy[]> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
    throw new Error("Couldn't open the selected export. Check that Klein can read it.");
  });
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size) throw new Error(INVALID);
    if (info.size > LIMIT) throw new Error(SIZE_ERROR);
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error(INVALID);
      offset += bytesRead;
    }
    let parsed: { format?: unknown; version?: unknown; chats?: unknown } | null;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new Error(INVALID);
    }
    if (parsed?.format !== FORMAT || parsed.version !== 1 || !Array.isArray(parsed.chats) || !parsed.chats.length) {
      throw new Error(INVALID);
    }
    return parsed.chats.map(textCopy);
  } finally {
    await file.close();
  }
}
