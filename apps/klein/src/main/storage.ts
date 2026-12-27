import { Worker } from "node:worker_threads";

/**
 * What the worker does: `start` once after launch, `chats` and `timelines` when
 * that database's log is long, `deleted` once chats were deleted (they are
 * noted in the database, so what a crash or quit cuts short is done after the
 * next launch).
 */
export type StorageTask = { kind: "start" | "chats" | "timelines" | "deleted" | "stop" };

/** The databases' upkeep, on a worker thread (storage-worker.ts). */
export class StorageUpkeep {
  #worker: Worker | undefined;
  readonly #waiting = new Set<StorageTask["kind"]>();
  #stopped = false;

  constructor(private readonly userDataDir: string, private readonly script: string) {}

  run(task: StorageTask): void {
    // One that waits does for all: a log stays long until it is folded in. A deletion can follow one just looked at.
    if (this.#stopped || (task.kind !== "deleted" && this.#waiting.has(task.kind))) return;
    if (this.#worker === undefined) {
      const worker = new Worker(this.script, { workerData: { userDataDir: this.userDataDir } });
      worker.on("message", (kind: StorageTask["kind"]) => this.#waiting.delete(kind));
      worker.on("error", (error) => {
        console.warn("klein: storage upkeep stopped.", error);
        this.#forget(worker);
      });
      worker.on("exit", () => this.#forget(worker));
      worker.unref();
      this.#worker = worker;
    }
    this.#waiting.add(task.kind);
    this.#worker.postMessage(task);
  }

  #forget(worker: Worker): void {
    if (this.#worker !== worker) return;
    this.#worker = undefined;
    this.#waiting.clear();
  }

  /** Lets what it is doing finish, for a moment: any of it can be done again after the next launch. */
  async stop(): Promise<void> {
    const worker = this.#worker;
    this.#stopped = true;
    if (worker === undefined) return;
    this.#worker = undefined;
    const ended = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
    worker.postMessage({ kind: "stop" } satisfies StorageTask);
    await Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, 1_000).unref())]);
    await worker.terminate();
  }
}
