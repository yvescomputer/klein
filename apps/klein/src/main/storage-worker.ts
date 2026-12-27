/**
 * The databases' upkeep, on a thread of its own so that none of it holds up a
 * reply: folding their logs in, copying the chats, and reading in the files an
 * older Klein kept timelines in.
 */
import { statfsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { ChatDatabase, chatDatabasePath, forgetInOldWorkspace } from "./chat-database.js";
import { TimelineStore } from "./timelines.js";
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

function run(task: StorageTask): void {
  if (task.kind === "stop") {
    stopped = true;
    chats.close();
    timelines.close();
    parentPort!.close();
    return;
  }
  if (task.kind === "deleted") {
    forgetInOldWorkspace(userDataDir, new Set(task.chatIds));
    chats.fold();
    chats.copy(true);
    return;
  }
  if (task.kind === "chats") chats.fold();
  else if (task.kind === "timelines") timelines.fold();
  else {
    chats.copy();
    void readFilesIn().catch((error: unknown) => console.warn("klein: storage upkeep failed.", error));
  }
}

parentPort!.on("message", (task: StorageTask) => {
  try {
    run(task);
  } catch (error) {
    console.warn("klein: storage upkeep failed.", error);
  }
  parentPort?.postMessage(task.kind);
});
