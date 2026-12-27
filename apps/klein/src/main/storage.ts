import { Worker } from "node:worker_threads";

/** What the worker does: `start` once after launch, `chats` and `timelines` when that database's log is long. */
export type StorageTask = { kind: "start" | "chats" | "timelines" | "stop" } | { kind: "deleted"; chatIds: string[] };

/** The databases' upkeep, on a worker thread (storage-worker.ts). */
export class StorageUpkeep {
  #worker: Worker | undefined;
  readonly #waiting = new Set<StorageTask["kind"]>();

  constructor(private readonly userDataDir: string, private readonly script: string) {}

  run(task: StorageTask): void {
    // A log stays long until its fold is done: one is enough.
    if (task.kind !== "deleted" && this.#waiting.has(task.kind)) return;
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
    if (worker === undefined) return;
    this.#worker = undefined;
    const ended = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
    worker.postMessage({ kind: "stop" } satisfies StorageTask);
    await Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, 1_000).unref())]);
    await worker.terminate();
  }
}
