/**
 * The databases' upkeep, on a thread of its own so that none of it holds up a
 * reply: folding their logs in, copying the chats, and reading in the files an
 * older Klein kept timelines in.
 */
import { statfsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { ChatDatabase, chatDatabasePath } from "./chat-database.js";
import { FOLD_BYTES } from "./database.js";
import { TimelineStore } from "./timelines.js";
import type { StorageTask } from "./storage.js";

const { userDataDir } = workerData as { userDataDir: string };
const chats = new ChatDatabase(chatDatabasePath(userDataDir), true);
const timelines = new TimelineStore(userDataDir, { worker: true });

/** Reading files in stops while less than this is free. */
const KEEP_FREE_BYTES = 2 * 1024 ** 3;

let stopped = false;
const stopSignal = new AbortController();

function foldTimelinesQuietly(): void {
  try {
    timelines.fold();
  } catch (error) {
    failed(error);
  }
}

async function readFilesIn(): Promise<void> {
  let imported = false;
  for (const chatId of timelines.waitingFiles()) {
    const disk = statfsSync(userDataDir);
    if (stopped || disk.bavail * disk.bsize < KEEP_FREE_BYTES) {
      if (imported) foldTimelinesQuietly();
      return;
    }
    if (chats.deleted(chatId)) continue;
    const started = performance.now();
    await timelines.readIn(chatId).catch((error: unknown) => console.warn("klein: a saved timeline couldn't be read in.", error));
    imported = true;
    // wal_autocheckpoint is disabled on the worker; checkpoint periodically so
    // migrating hundreds of legacy files never leaves a multi-hundred-MB WAL.
    if (timelines.walBytes() > FOLD_BYTES) foldTimelinesQuietly();
    // At most a third of one core, however many files there are.
    await delay((performance.now() - started) * 2, undefined, { signal: stopSignal.signal }).catch(() => undefined);
  }
  if (stopped) {
    if (imported) foldTimelinesQuietly();
    return;
  }
  timelines.removeOldFiles();
  timelines.fold();
}

/** What is left of deleted chats. */
async function forget(): Promise<void> {
  const chatIds = chats.forgotten();
  for (const chatId of chatIds) await timelines.delete(chatId, true);
  if (chatIds.length > 0) timelines.fold();
  if (!stopped) chats.forget(userDataDir, chatIds);
}

const failed = (error: unknown): void => console.warn("klein: storage upkeep failed.", error);

async function run(task: StorageTask): Promise<void> {
  if (task.kind === "stop") {
    await timelines.settled();
    chats.close();
    timelines.close();
    parentPort!.close();
    return;
  }
  if (stopped) return;
  if (task.kind === "deleted") await forget();
  else if (task.kind === "chats") chats.fold();
  else if (task.kind === "timelines") timelines.fold();
  else {
    await forget();
    if (!stopped) chats.copy();
    if (!stopped) await readFilesIn();
  }
}

/** Serialize upkeep tasks so concurrent `start` and `deleted` never race on temp files, and `stop` waits before closing DBs. */
let queue: Promise<void> = Promise.resolve();

parentPort!.on("message", (task: StorageTask) => {
  if (task.kind === "stop") {
    stopped = true;
    stopSignal.abort();
  }
  queue = queue.then(async () => {
    try {
      await run(task);
    } catch (error) {
      failed(error);
    }
    if (task.kind !== "stop" && !stopped) parentPort?.postMessage(task.kind);
  });
});
