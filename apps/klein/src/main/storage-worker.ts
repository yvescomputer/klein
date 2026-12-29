/**
 * The databases' upkeep, on a thread of its own so that none of it holds up a
 * reply: folding their logs in, copying the chats, and reading in the files an
 * older Klein kept timelines in.
 */
import { statfsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { ChatDatabase, chatDatabasePath } from "./chat-database.js";
import { TimelineStore } from "./timelines.js";
import { discardChatVisualizations } from "./viz-cleanup.js";
import type { StorageTask } from "./storage.js";

const { userDataDir } = workerData as { userDataDir: string };
const chats = new ChatDatabase(chatDatabasePath(userDataDir), true);
const timelines = new TimelineStore(userDataDir, { worker: true });

/** Reading files in stops while less than this is free. */
const KEEP_FREE_BYTES = 2 * 1024 ** 3;

let stopped = false;

async function readFilesIn(): Promise<void> {
  for (const chatId of timelines.waitingFiles()) {
    const disk = statfsSync(userDataDir);
    if (stopped || disk.bavail * disk.bsize < KEEP_FREE_BYTES) return;
    const started = performance.now();
    await timelines.readIn(chatId).catch((error: unknown) => console.warn("klein: a saved timeline couldn't be read in.", error));
    // At most a third of one core, however many files there are.
    await delay((performance.now() - started) * 2);
  }
  if (stopped) return;
  timelines.removeOldFiles();
  timelines.fold();
}

/** What is left of deleted chats. */
async function forget(): Promise<void> {
  const chatIds = chats.forgotten();
  for (const chatId of chatIds) await timelines.delete(chatId, true);
  if (chatIds.length > 0) {
    const deleted = new Set(chatIds);
    // Include files owned by previously-deleted chats too (`chats.deleted(owner)`):
    // if chat A was deleted while fork B still referenced A's media, deleting B
    // later reclaims A's now-unreferenced file without touching any non-deleted chat.
    const isDeletedOwner = (chatId: string): boolean => deleted.has(chatId) || chats.deleted(chatId);
    await discardChatVisualizations(join(userDataDir, "visualizations"), isDeletedOwner, (wanted) => {
      const surviving = chats.chatIds();
      const found = new Set<string>();
      const remaining = new Set(wanted);
      for (const { chatId, ids: media } of chats.mediaIds()) {
        if (!surviving.has(chatId)) continue;
        for (const id of media) {
          const lower = id.toLowerCase();
          found.add(lower);
          remaining.delete(lower);
        }
      }
      if (remaining.size === 0) return found;
      const fromTimelines = timelines.mediaIds(
        surviving,
        remaining,
        (chatId) => surviving.has(chatId) || (!deleted.has(chatId) && !chats.deleted(chatId)),
      );
      if (fromTimelines === undefined) return undefined;
      for (const id of fromTimelines) found.add(id);
      return found;
    });
    timelines.fold();
  }
  if (!stopped) chats.forget(userDataDir, chatIds);
}

const failed = (error: unknown): void => console.warn("klein: storage upkeep failed.", error);

function run(task: StorageTask): void {
  if (task.kind === "stop") {
    stopped = true;
    chats.close();
    timelines.close();
    parentPort!.close();
    return;
  }
  if (task.kind === "deleted") void forget().catch(failed);
  else if (task.kind === "chats") chats.fold();
  else if (task.kind === "timelines") timelines.fold();
  else {
    void forget().then(() => {
      if (!stopped) chats.copy();
      return readFilesIn();
    }).catch(failed);
  }
}

parentPort!.on("message", (task: StorageTask) => {
  try {
    run(task);
  } catch (error) {
    failed(error);
  }
  parentPort?.postMessage(task.kind);
});
