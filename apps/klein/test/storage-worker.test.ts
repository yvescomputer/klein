import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

const { ChatDatabase, chatDatabasePath } = await import("../src/main/chat-database.js");
const { FOLD_BYTES } = await import("../src/main/database.js");
const { StorageUpkeep } = await import("../src/main/storage.js");
const { WorkspaceStore } = await import("../src/main/store.js");

let bundleDir: string;
let workerScript: string;
let dir: string;

beforeAll(async () => {
  bundleDir = mkdtempSync(join(tmpdir(), "klein-storage-worker-bundle-"));
  workerScript = join(bundleDir, "storage-worker.mjs");
  await build({
    entryPoints: [resolve(import.meta.dirname, "../src/main/storage-worker.ts")],
    outfile: workerScript,
    bundle: true,
    platform: "node",
    format: "esm",
  });
});

afterAll(() => {
  rmSync(bundleDir, { recursive: true, force: true });
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-storage-worker-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("storage upkeep worker", () => {
  it("checkpoints timelines.db-wal periodically during legacy migration instead of letting WAL grow unboundedly", async () => {
    const store = new WorkspaceStore(dir, dir, { worker: true });
    store.flush();
    store.close();

    // Seed 80 legacy timeline files (~10 MB of WAL if never checkpointed).
    const tlDir = join(dir, "timelines");
    mkdirSync(tlDir, { recursive: true });
    const items = Array.from({ length: 40 }, (_, k) => ({
      kind: "tool",
      id: `t-${k}`,
      toolId: `t-${k}`,
      name: "Bash",
      toolKind: "shell",
      input: { command: "test" },
      output: `line ${k} ${"abcdefghij0123456789".repeat(400)}`,
      status: "success",
    }));
    const payload = JSON.stringify({ version: 2, userOffset: 0, items });
    for (let i = 0; i < 80; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      writeFileSync(join(tlDir, `${id}.json`), payload);
    }

    const upkeep = new StorageUpkeep(dir, workerScript);
    let maxWalSeen = 0;
    const sampler = setInterval(() => {
      const wal = statSync(join(dir, "timelines.db-wal"), { throwIfNoEntry: false })?.size ?? 0;
      if (wal > maxWalSeen) maxWalSeen = wal;
    }, 15);
    try {
      upkeep.run({ kind: "start" });
      // Wait for timelines.db to grow past 1 MB (proving checkpoints actually flushed pages to the main DB during migration)
      // and then stop mid-or-post migration.
      await vi.waitFor(() => {
        const dbSize = statSync(join(dir, "timelines.db"), { throwIfNoEntry: false })?.size ?? 0;
        expect(dbSize).toBeGreaterThan(1024 * 1024);
      }, { timeout: 15_000 });
    } finally {
      clearInterval(sampler);
      await upkeep.stop();
    }

    // After stop(), WAL must have been folded (not left multi-MB on disk),
    // and peak WAL stays near FOLD_BYTES rather than growing to the full ~10 MB.
    const finalWal = statSync(join(dir, "timelines.db-wal"), { throwIfNoEntry: false })?.size ?? 0;
    expect(finalWal).toBeLessThanOrEqual(FOLD_BYTES);
    expect(maxWalSeen).toBeLessThan(FOLD_BYTES * 2);
  });

  it("serializes concurrent start and deleted tasks and exits cleanly on stop without racing on temp files", async () => {
    const store = new WorkspaceStore(dir, dir, { worker: true });
    const project = store.ensureProject("/repo");
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      ids.push(store.createChat({
        projectId: project.id,
        connectionId: "local",
        provider: "claude",
        transcript: [{ role: "user", text: `secret-${i}` }],
      }).id);
    }
    store.flush();
    // Defer deletion cleanup to the worker.
    store.onChatsDeleted = () => undefined;
    for (const id of ids.slice(0, 4)) store.deleteChat(id);
    store.flush();
    store.close();

    const warnings: unknown[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args) => { warnings.push(args); });
    const upkeep = new StorageUpkeep(dir, workerScript);
    try {
      // Fire start and multiple deleted tasks back-to-back as happens right after launch.
      upkeep.run({ kind: "start" });
      upkeep.run({ kind: "deleted" });
      upkeep.run({ kind: "deleted" });
      await vi.waitFor(() => {
        const db = new ChatDatabase(chatDatabasePath(dir), true);
        try {
          expect(db.forgotten()).toEqual([]);
        } finally {
          db.close();
        }
      }, { timeout: 10_000 });
      await upkeep.stop();
    } finally {
      warnSpy.mockRestore();
    }

    expect(warnings).toEqual([]);
    expect(existsSync(join(dir, "chats.db.bak"))).toBe(true);
    expect(existsSync(join(dir, "chats.db.bak.tmp"))).toBe(false);
  });
});
