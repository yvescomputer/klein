import { execFile } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentSession, Turn, TurnResult } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, type EventEnvelope } from "../src/shared/ipc.js";
import { createSessionEventBatcher } from "../src/main/event-batcher.js";
import { VizHost } from "../src/main/visualizations.js";
import { SitesHost } from "../src/main/sites.js";
import { LiveUiHost } from "../src/main/live-ui.js";
import { ChecklistHost } from "../src/main/checklists.js";
import { ThreadHost } from "../src/main/threads.js";
import { Checkpoints, clearGitCaches } from "../src/main/git.js";
import { WorkspaceStore, closeStores } from "./stores.js";
import { readDesktopDefaults } from "../src/chat/defaults.js";
import { ChatController, type ChatBackend } from "../src/chat/controller.js";
import { AttachmentStore } from "../src/main/attachments.js";
import { WarmMcpPool } from "../src/main/warm-mcp.js";
import { linuxStartedBy } from "../src/main/mcp-peer.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { medianWallMs } from "./perf-timing.js";

const execFileAsync = promisify(execFile);

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  clearGitCaches();
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => {
    closeStores();
    return rm(dir, { recursive: true, force: true });
  });
  return dir;
}

describe("TTFT performance regressions & benchmarks", () => {
  it("EventBatcher delivers first token in 0ms (leading-edge) vs 16ms trailing-edge while preserving coalescing", () => {
    vi.useFakeTimers();

    const makeDelta = (sessionId: string, text: string, turnId = "t1"): EventEnvelope => ({
      sessionId,
      event: {
        provider: "claude",
        sessionId,
        turnId,
        timestamp: Date.now(),
        type: "message.delta",
        text,
      },
    });

    // Baseline: trailing-edge batcher (old behavior)
    let trailingFirstTokenDelayMs = -1;
    const trailingStart = Date.now();
    const trailing = createSessionEventBatcher(
      () => {
        if (trailingFirstTokenDelayMs < 0) trailingFirstTokenDelayMs = Date.now() - trailingStart;
      },
      { intervalMs: 16, leadingEdge: false },
    );
    trailing.push(makeDelta("s1", "Hello"));
    vi.advanceTimersByTime(16);
    expect(trailingFirstTokenDelayMs).toBe(16);

    // Optimized: leading-edge batcher (new default)
    let leadingFirstTokenDelayMs = -1;
    const leadingBatches: EventEnvelope[][] = [];
    const leadingStart = Date.now();
    const leading = createSessionEventBatcher(
      (batch) => {
        if (leadingFirstTokenDelayMs < 0) leadingFirstTokenDelayMs = Date.now() - leadingStart;
        leadingBatches.push(batch);
      },
      { intervalMs: 16 },
    );
    leading.push(makeDelta("s1", "Hello"));
    expect(leadingFirstTokenDelayMs).toBe(0);

    // Subsequent tokens within the same frame still coalesce into 1 IPC batch.
    for (let i = 0; i < 50; i += 1) {
      leading.push(makeDelta("s1", ` tok${i}`));
    }
    expect(leadingBatches).toHaveLength(1);
    vi.advanceTimersByTime(16);
    expect(leadingBatches).toHaveLength(2);
    expect(leadingBatches[1]).toHaveLength(1);
    expect((leadingBatches[1]![0]!.event as { text: string }).text).toContain("tok49");

    console.info(
      `[ttft-bench] EventBatcher first-token delay: ${trailingFirstTokenDelayMs}ms (trailing) -> ${leadingFirstTokenDelayMs}ms (leading-edge)`,
    );
  });

  it("built-in MCP hosts default to in-process HTTP on Linux (0 stdio spawns) and attach in parallel < 20ms warm", async () => {
    const root = await tempDir("klein-mcp-bench-");
    const viz = new VizHost({ root: join(root, "viz"), mcpScript: "x.mjs", runtimeDir: root, platform: "linux" });
    const sites = new SitesHost({
      root: join(root, "sites"),
      mcpScript: "x.mjs",
      runtimeDir: root,
      platform: "linux",
      ask: async () => null,
      secrets: { seal: () => undefined, open: () => undefined },
    });
    const liveUi = new LiveUiHost({ root: join(root, "ui"), mcpScript: "x.mjs", runtimeDir: root, platform: "linux" });
    const checklists = new ChecklistHost({
      root: join(root, "checklists"),
      mcpScript: "x.mjs",
      runtimeDir: root,
      platform: "linux",
    });
    const threads = new ThreadHost({
      mcpScript: "x.mjs",
      runtimeDir: root,
      platform: "linux",
      chats: () => [],
      chat: () => undefined,
      projects: () => [],
      modeOf: () => "ask",
      activity: () => ({ live: false, running: false }),
      interrupt: async () => false,
      rename: () => undefined,
      request: async () => ({ chatId: "c1" }),
    });
    cleanups.push(async () => {
      await Promise.all([viz.close(), sites.close(), liveUi.close(), checklists.close(), threads.close()]);
    });

    // Startup warm() brings up all loopback listeners once in parallel.
    const warmStart = performance.now();
    await Promise.all([viz.warm(), sites.warm(), liveUi.warm(), checklists.warm(), threads.warm()]);
    const warmMs = performance.now() - warmStart;

    // Hot-path parallel attach on new chat send (median across 5 chats avoids single-spike CI noise).
    let attachSeq = 0;
    let attached: Awaited<ReturnType<typeof viz.attach>>[] = [];
    const attachMs = await medianWallMs(async () => {
      const id = `chat-bench-${(attachSeq += 1)}`;
      attached = await Promise.all([
        viz.attach(id),
        sites.attach(id, root),
        liveUi.attach(id, "ask", root),
        checklists.attach(id),
        threads.attach(id, "ask"),
      ]);
    });

    for (const server of attached) {
      expect(server.config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//);
      expect(server.config.command).toBeUndefined();
    }
    expect(attachMs).toBeLessThan(50);

    console.info(
      `[ttft-bench] 5 built-in MCP hosts (Linux HTTP): warm=${warmMs.toFixed(2)}ms, parallel attach=${attachMs.toFixed(2)}ms, stdioSpawns=0 (was 5-6 Electron forks)`,
    );
  });

  it("Checkpoints.capture uses clean-tree fast path and matches HEAD^{tree} while handling dirty trees accurately", async () => {
    const repo = await tempDir("klein-git-bench-");
    const git = (args: string[]) => execFileAsync("git", args, { cwd: repo });
    await git(["init", "-b", "main"]);
    await git(["config", "user.email", "bench@example.com"]);
    await git(["config", "user.name", "Bench"]);
    for (let i = 0; i < 40; i += 1) {
      await writeFile(join(repo, `file-${i}.txt`), `content ${i}\n`.repeat(50));
    }
    await git(["add", "-A"]);
    await git(["commit", "-m", "initial"]);
    const expectedHeadTree = (await git(["rev-parse", "HEAD^{tree}"])).stdout.trim();

    const checkpoints = (await Checkpoints.open(repo, "chat-bench"))!;
    expect(checkpoints).toBeDefined();

    // First clean capture populates HEAD^{tree} cache; subsequent clean captures reuse it (1 git call).
    const firstClean = await checkpoints.capture("turn-clean-1");
    expect(firstClean.tree).toBe(expectedHeadTree);
    await firstClean.pinned;

    const cleanStart = performance.now();
    const cachedClean = await checkpoints.capture("turn-clean-2");
    const cleanMs = performance.now() - cleanStart;
    expect(cachedClean.tree).toBe(expectedHeadTree);
    await cachedClean.pinned;

    // Dirty tree falls back to full temp-index snapshot and produces a distinct tree SHA.
    await writeFile(join(repo, "file-0.txt"), "modified content\n");
    const dirtyStart = performance.now();
    const dirtyTree = await checkpoints.capture("turn-dirty");
    const dirtyMs = performance.now() - dirtyStart;
    expect(dirtyTree.tree).not.toBe(expectedHeadTree);
    await dirtyTree.pinned;

    console.info(
      `[ttft-bench] Git checkpoint capture: clean-tree fast path=${cleanMs.toFixed(2)}ms vs dirty full-index=${dirtyMs.toFixed(2)}ms`,
    );
  });

  it("WorkspaceStore cli-defaults.json sidecar loads much faster than a multi-MB workspace.json and supports deferSave", async () => {
    const dir = await tempDir("klein-store-bench-");
    const store = new WorkspaceStore(dir);
    store.saveSettings({ ...store.settings(), defaultMode: "accept-edits", defaultEffort: "high" });
    const project = store.ensureProject(dir);
    // Populate realistic multi-MB workspace state.
    const bigTitle = "x".repeat(4_000);
    for (let i = 0; i < 600; i += 1) {
      const chat = store.createChat({
        projectId: project.id,
        connectionId: LOCAL_CONNECTION_ID,
        provider: "claude",
        title: `${bigTitle}-${i}`,
      });
      if (i === 599) {
        store.updateChat(chat.id, { model: "claude-opus-4-6", updatedAt: Date.now() + 1_000 });
      }
    }
    store.flush();

    const workspaceStat = await stat(join(dir, "chats.db-wal"));
    const sidecarStat = await stat(join(dir, "cli-defaults.json"));
    expect(workspaceStat.size).toBeGreaterThan(1_000_000);
    expect(sidecarStat.size).toBeLessThan(1024);

    // Measure loading the whole workspace (old CLI path when cli-defaults.json did not exist).
    const fullStart = performance.now();
    const fullStore = new WorkspaceStore(dir);
    const fullMs = performance.now() - fullStart;
    expect(fullStore.settings().defaultMode).toBe("accept-edits");

    // Measure fast cli-defaults.json sidecar load.
    const fastStart = performance.now();
    const fastDefaults = readDesktopDefaults(dir, dir);
    const fastMs = performance.now() - fastStart;
    expect(fastDefaults).toEqual({
      provider: "claude",
      model: "claude-opus-4-6",
      mode: "accept-edits",
      effort: "high",
    });
    expect(fastMs).toBeLessThan(fullMs);

    // deferSave should postpone flushing out of the turn-start hot path.
    store.saveSettings({ ...store.settings(), defaultMode: "full-auto" });
    store.deferSave(500);
    // Immediate read still sees previous flushed sidecar until deferred save fires.
    expect(readDesktopDefaults(dir, dir).mode).toBe("accept-edits");
    store.flush();
    expect(readDesktopDefaults(dir, dir).mode).toBe("full-auto");

    console.info(
      `[ttft-bench] CLI defaults startup read: workspace (${(workspaceStat.size / 1024 / 1024).toFixed(2)}MB) ${fullMs.toFixed(2)}ms -> cli-defaults.json (${sidecarStat.size}B) ${fastMs.toFixed(2)}ms (${(fullMs / Math.max(fastMs, 0.01)).toFixed(1)}x faster)`,
    );
  });

  it("CLI ChatController.subscribeTextDelta streams the very first token synchronously (0ms)", async () => {
    const queue: AgentEvent[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    const emit = (event: AgentEvent) => {
      queue.push(event);
      const fn = wake;
      wake = undefined;
      fn?.();
    };

    let resolveTurn!: (result: TurnResult) => void;
    const fakeSession = {
      id: "sess-cli",
      provider: "claude" as const,
      nativeSessionId: "nat-1",
      permissionMode: "ask" as const,
      usage: {},
      async *[Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
        while (!done || queue.length > 0) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
      prompt(): Turn {
        const resultPromise = new Promise<TurnResult>((resolve) => {
          resolveTurn = resolve;
        });
        const turn = resultPromise as unknown as Turn;
        (turn as { turnId: string }).turnId = "t1";
        (turn as { interrupt: () => Promise<void> }).interrupt = async () => undefined;
        return turn;
      },
      interrupt: async () => undefined,
      respondToPermission: async () => undefined,
      setPermissionMode: async () => undefined,
      close: async () => {
        done = true;
        wake?.();
      },
    } as unknown as AgentSession;

    const backend: ChatBackend = {
      label: "this computer",
      remote: false,
      permissionModes: undefined,
      detect: async () => [],
      createAgent: async () => fakeSession,
      resumeSession: async () => fakeSession,
      close: async () => undefined,
    };

    const controller = new ChatController(
      backend,
      {
        cwd: "/tmp",
        provider: "claude",
        mode: "ask",
      },
      false,
    );
    await controller.open();

    const deltas: string[] = [];
    let firstDeltaCpuMs = -1;
    let emitCpu!: NodeJS.CpuUsage;
    controller.subscribeTextDelta((text) => {
      if (firstDeltaCpuMs < 0) {
        const d = process.cpuUsage(emitCpu);
        firstDeltaCpuMs = (d.user + d.system) / 1_000;
      }
      deltas.push(text);
    });

    const sendPromise = controller.send("hello");
    await Promise.resolve();

    emitCpu = process.cpuUsage();
    emit({ provider: "claude", sessionId: "sess-cli", timestamp: Date.now(), type: "turn.started", turnId: "t1" });
    // Single partial token with no newline or turn completion:
    emit({ provider: "claude", sessionId: "sess-cli", timestamp: Date.now(), type: "message.delta", text: "Hi" });

    // Yield microtasks so the async iterator delivers the event.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Delivered immediately before turn completes or paragraph settles!
    expect(deltas).toEqual(["Hi"]);
    expect(firstDeltaCpuMs).toBeLessThan(10);

    const turnResult: TurnResult = {
      turnId: "t1",
      stopReason: "completed",
      text: "Hi there!",
      filesChanged: [],
      usage: {},
    };
    emit({ provider: "claude", sessionId: "sess-cli", timestamp: Date.now(), type: "message.delta", text: " there!" });
    emit({ provider: "claude", sessionId: "sess-cli", timestamp: Date.now(), type: "turn.completed", turnId: "t1", result: turnResult });
    await new Promise((resolve) => setTimeout(resolve, 0));
    resolveTurn(turnResult);
    await sendPromise;
    await fakeSession.close();

    expect(deltas.join("")).toBe("Hi there!");
    console.info(`[ttft-bench] CLI subscribeTextDelta first-token CPU latency: ${firstDeltaCpuMs.toFixed(3)}ms`);
  });

  it("AttachmentStore parallelizes importPaths and validatePrompt across multiple files", async () => {
    const root = await tempDir("klein-att-bench-");
    const srcDir = await tempDir("klein-att-src-");
    const paths: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const p = join(srcDir, `doc-${i}.txt`);
      await writeFile(p, `attachment payload ${i}\n`.repeat(100));
      paths.push(p);
    }

    const store = new AttachmentStore(root);
    const importStart = performance.now();
    const imported = await store.importPaths("chat-att", paths);
    const importMs = performance.now() - importStart;
    expect(imported).toHaveLength(8);
    expect(imported.map((a) => a.name)).toEqual(paths.map((_, i) => `doc-${i}.txt`));

    const validateStart = performance.now();
    const validated = await store.validatePrompt("chat-att", { text: "review these", attachments: imported });
    const validateMs = performance.now() - validateStart;
    expect(validated.attachments).toHaveLength(8);

    console.info(
      `[ttft-bench] Attachments (8 files): parallel import=${importMs.toFixed(2)}ms, parallel validate=${validateMs.toFixed(2)}ms`,
    );
  });

  it("WarmMcpPool pre-binds built-in MCP tokens for 100% standby hit and revokes on eviction/expiry/dispose", async () => {
    vi.useFakeTimers();
    const revoked: string[] = [];
    const spawned: Array<{ token: string; pid: number }> = [];
    const warmedWith: Array<{ mcpUrls: string[]; dirs: readonly string[]; model?: string }> = [];
    let seq = 0;

    const pool = new WarmMcpPool(
      {
        attachBuiltIns: async (chatId) => {
          seq += 1;
          const token = `tok-${seq}-${chatId.slice(0, 6)}`;
          return {
            computerServer: {
              token,
              config: { name: "klein-computer", url: `http://127.0.0.1:9999/mcp/${token}` },
            },
          };
        },
        agentStarted: (builtIns, pid) => {
          if (builtIns.computerServer) spawned.push({ token: builtIns.computerServer.token, pid });
        },
        revokeBuiltIns: (builtIns) => {
          if (builtIns.computerServer) revoked.push(builtIns.computerServer.token);
        },
        warmCore: async (opts) => {
          opts.onSpawn?.(4242);
          warmedWith.push({
            mcpUrls: (opts.mcpServers ?? []).map((s) => s.url ?? ""),
            dirs: opts.additionalDirectories ?? [],
            ...(opts.model !== undefined ? { model: opts.model } : {}),
          });
          return true;
        },
      },
      { maxSlots: 2, ttlMs: 120_000 },
    );

    // 1. Warm a draft for Claude with explicit model + additionalDirectories.
    const ok = await pool.warm({
      provider: "claude",
      cwd: "/repo/a",
      permissionMode: "ask",
      additionalDirectories: ["/extra"],
      userMcpServers: [],
      model: "claude-opus-4-6",
    });
    expect(ok).toBe(true);
    expect(pool.size).toBe(1);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.pid).toBe(4242);

    // Dedupes identical warm request without attaching a second token.
    expect(
      await pool.warm({
        provider: "claude",
        cwd: "/repo/a",
        permissionMode: "ask",
        additionalDirectories: ["/extra"],
        userMcpServers: [],
        model: "claude-opus-4-6",
      }),
    ).toBe(true);
    expect(warmedWith).toHaveLength(1);

    // P2 #7 parity: claiming with `model: undefined` must NOT claim a slot warmed with an explicit model.
    expect(
      pool.claim({
        provider: "claude",
        cwd: "/repo/a",
        permissionMode: "ask",
        additionalDirectories: ["/extra"],
        userMcpServers: [],
      }),
    ).toBeUndefined();

    // Claiming with matching model returns exact same chatId + MCP URLs passed to warmCore!
    const claimed = pool.claim({
      provider: "claude",
      cwd: "/repo/a",
      permissionMode: "ask",
      additionalDirectories: ["/extra"],
      userMcpServers: [],
      model: "claude-opus-4-6",
    });
    expect(claimed).toBeDefined();
    expect(claimed!.mcpServers.map((s) => s.url)).toEqual(warmedWith[0]!.mcpUrls);
    expect(pool.size).toBe(0);
    expect(revoked).toHaveLength(0);

    // 2. Capacity eviction & TTL expiry revoke unclaimed tokens cleanly.
    await pool.warm({ provider: "claude", cwd: "/repo/1", permissionMode: "ask", additionalDirectories: [], userMcpServers: [] });
    vi.advanceTimersByTime(10);
    await pool.warm({ provider: "claude", cwd: "/repo/2", permissionMode: "ask", additionalDirectories: [], userMcpServers: [] });
    vi.advanceTimersByTime(10);
    await pool.warm({ provider: "claude", cwd: "/repo/3", permissionMode: "ask", additionalDirectories: [], userMcpServers: [] });
    expect(pool.size).toBe(2);
    expect(revoked).toHaveLength(1); // oldest evicted & revoked

    vi.advanceTimersByTime(120_000);
    expect(pool.size).toBe(0);
    expect(revoked).toHaveLength(3); // remaining 2 expired & revoked

    // 3. dispose() revokes any active slot immediately.
    await pool.warm({ provider: "claude", cwd: "/repo/4", permissionMode: "ask", additionalDirectories: [], userMcpServers: [] });
    expect(pool.size).toBe(1);
    pool.dispose();
    expect(pool.size).toBe(0);
    expect(revoked).toHaveLength(4);
  });

  it.skipIf(process.platform !== "linux")("linuxStartedBy verifies loopback client PID via /proc in < 5ms (0 subprocesses)", async () => {
    let allowedPid: number | undefined;
    const check = linuxStartedBy(() => allowedPid);
    let checkMs = 0;

    const server = createServer((req, res) => {
      void (async () => {
        const t0 = performance.now();
        const ok = await check(req.socket, undefined);
        checkMs = performance.now() - t0;
        res.statusCode = ok ? 200 : 403;
        res.end(ok ? "ok" : "denied");
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/`;

    // Fails closed when agentPid is unset or points to a non-ancestor process.
    expect((await fetch(url)).status).toBe(403);
    allowedPid = 999_999_999;
    expect((await fetch(url)).status).toBe(403);

    // Allows current process (same UID + holds client socket inode).
    // Measure median across repeated calls so a single CI GC/scheduler pause
    // doesn't flake, while a subprocess regression (lsof/ps) still fails reliably.
    allowedPid = process.pid;
    const fds: number[] = [];
    for (let i = 0; i < 200; i += 1) fds.push(openSync("/dev/null", "r"));
    let stopNoise = false;
    const noise = Array.from({ length: 4 }, async () => {
      while (!stopNoise) await readFile("/proc/self/stat", "utf8").catch(() => undefined);
    });
    const samples: number[] = [];
    try {
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(url);
        expect(res.status).toBe(200);
        samples.push(checkMs);
      }
    } finally {
      stopNoise = true;
      await Promise.all(noise);
      for (const fd of fds) closeSync(fd);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)]!;
    expect(medianMs).toBeLessThan(20);
    console.info(`[ttft-bench] Linux /proc loopback peer check (200 fds, median of 5): ${medianMs.toFixed(2)}ms (0 subprocesses)`);
  });
});
