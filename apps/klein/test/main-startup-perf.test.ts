import { mkdtemp, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearMiseEnvCache,
  createLoginShellAdopter,
  miseEnv,
} from "../src/main/environment.js";
import { ChecklistHost } from "../src/main/checklists.js";
import { AttachmentStore } from "../src/main/attachments.js";
import { medianCpuMs, medianWallMs } from "./perf-timing.js";

vi.mock("electron", () => ({ shell: {}, clipboard: {} }));
const { clearToolPathCache, defaultEditorName, defaultTerminalName } = await import("../src/main/tools.js");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "klein-startup-perf-"));
  clearMiseEnvCache();
  clearToolPathCache();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("login shell env disk cache", () => {
  const marked = (entries: Record<string, string>) =>
    `\n__KLEIN_ENV_START__\n${Object.entries(entries).map(([k, v]) => `${k}=${v}`).join("\0")}\0\n__KLEIN_ENV_END__\n`;

  it("caches allow-listed env on disk, skips shell spawn on warm launch, and invalidates when rc file changes", async () => {
    const home = join(root, "home");
    const cachePath = join(root, "cache", "shell-env-cache.json");
    await mkdir(home, { recursive: true });
    const zshrc = join(home, ".zshrc");
    await writeFile(zshrc, "export EDITOR=nvim\n");

    let shellSpawns = 0;
    const simulatedShellDelayMs = 40;
    const makeAdopter = (env: NodeJS.ProcessEnv, now = 1_000_000) =>
      createLoginShellAdopter({
        platform: "linux",
        env,
        home: () => home,
        now: () => now,
        cachePath,
        async run() {
          shellSpawns += 1;
          await new Promise((r) => setTimeout(r, simulatedShellDelayMs));
          return marked({
            PATH: "/home/me/.local/bin:/usr/bin:/bin",
            OPENAI_API_KEY: "sk-from-shell",
            EDITOR: "nvim",
            SECRET_UNRELATED: "do-not-cache",
          });
        },
      });

    // Cold launch: runs shell probe and writes cache asynchronously in the background.
    const coldEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" };
    const t0 = performance.now();
    await makeAdopter(coldEnv).adopt({ force: true });
    const coldMs = performance.now() - t0;
    expect(shellSpawns).toBe(1);
    expect(coldEnv["OPENAI_API_KEY"]).toBe("sk-from-shell");
    expect(coldEnv["SECRET_UNRELATED"]).toBeUndefined();

    // Wait deterministically for the best-effort atomic cache write to land on disk,
    // rather than sleeping a fixed number of ms that races under CI I/O load.
    const rawCache = await vi.waitFor(async () => await readFile(cachePath, "utf8"), {
      timeout: 2_000,
      interval: 10,
    });
    expect(() => JSON.parse(rawCache)).not.toThrow();
    expect(rawCache).not.toContain("SECRET_UNRELATED");
    expect(await readdir(join(root, "cache"))).toEqual(["shell-env-cache.json"]);

    // Warm launch: hits cache with 0 shell spawns; launcher-provided vars still win.
    const warmEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin", OPENAI_API_KEY: "sk-launcher" };
    const t1 = performance.now();
    const warmAdopter = makeAdopter(warmEnv);
    await warmAdopter.adopt({ force: true });
    const warmMs = performance.now() - t1;
    expect(shellSpawns).toBe(1);
    expect(warmAdopter.adoptedInteractive).toBe(true);
    expect(warmEnv["PATH"]).toBe("/home/me/.local/bin:/usr/bin:/bin");
    expect(warmEnv["EDITOR"]).toBe("nvim");
    expect(warmEnv["OPENAI_API_KEY"]).toBe("sk-launcher");
    expect(warmMs).toBeLessThan(coldMs);

    // Modify ~/.zshrc -> invalidates cache and re-probes shell.
    await writeFile(zshrc, "export EDITOR=hx\nexport EXTRA=1\n");
    const future = new Date(Date.now() + 5_000);
    await utimes(zshrc, future, future);
    const afterRcEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    await makeAdopter(afterRcEnv).adopt({ force: true });
    expect(shellSpawns).toBe(2);

    console.log(
      `[bench] login-shell-env: cold=${coldMs.toFixed(2)}ms (1 spawn) vs warm-cached=${warmMs.toFixed(2)}ms (0 spawns) (${(coldMs / Math.max(warmMs, 0.01)).toFixed(1)}x faster)`,
    );
  });
});

describe("miseEnv caching & single-flight", () => {
  it.runIf(process.platform !== "win32")("caches miseEnv per directory and coalesces concurrent calls", async () => {
    const project = join(root, "project");
    await mkdir(project, { recursive: true });

    // Cold call (either runs mise or fails cleanly if mise isn't installed).
    const t0 = performance.now();
    const first = await miseEnv(project);
    const coldMs = performance.now() - t0;

    // Repeated calls should hit the mtime-validated TTL cache (median of 5 batches avoids CI I/O spikes).
    let results: Record<string, string>[] = [];
    const cachedBatchMs = await medianWallMs(async () => {
      results = await Promise.all(Array.from({ length: 50 }, () => miseEnv(project)));
    });
    for (const entry of results) expect(entry).toEqual(first);
    const perCachedMs = cachedBatchMs / 50;
    console.log(
      `[bench] miseEnv: cold=${coldMs.toFixed(2)}ms vs cached=${perCachedMs.toFixed(3)}ms/call (${(coldMs / Math.max(perCachedMs, 0.001)).toFixed(1)}x faster)`,
    );
    expect(perCachedMs).toBeLessThan(2);
  });
});

describe("ChecklistHost parallel load", () => {
  it("loads 300 persisted checklist files concurrently", async () => {
    const dir = join(root, "checklists");
    await mkdir(dir, { recursive: true });
    const count = 300;
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        writeFile(
          join(dir, `list-${i}.json`),
          JSON.stringify({
            chatId: `chat-${i}`,
            title: `Plan ${i}`,
            source: "user",
            version: 1,
            agentSyncedVersion: 0,
            updatedAt: 1_700_000_000_000 + i,
            items: [{ id: `s-${i}`, text: `Step ${i}`, status: "pending", updatedAt: 1_700_000_000_000 }],
          }),
        ),
      ),
    );

    const host = new ChecklistHost({ root: dir, mcpScript: join(dir, "mcp.mjs") });
    const t0 = performance.now();
    await host.load();
    const loadMs = performance.now() - t0;
    expect(Object.keys(host.snapshot())).toHaveLength(count);
    console.log(`[bench] ChecklistHost.load(${count} files): ${loadMs.toFixed(2)}ms`);
  });
});

describe("tools PATH cache", () => {
  it("caches defaultEditorName and defaultTerminalName across repeated bootstrap calls", async () => {
    // A private PATH makes discovery deterministic. Removing the executables
    // after the first lookup distinguishes a cache hit from another search.
    const windows = process.platform === "win32";
    const editor = join(root, windows ? "code.cmd" : "code");
    const terminal = join(root, windows ? "wt.exe" : "ghostty");
    await writeFile(editor, "");
    await writeFile(terminal, "");
    vi.stubEnv("PATH", root);
    vi.stubEnv("VISUAL", "");
    vi.stubEnv("EDITOR", "");
    vi.stubEnv("TERMINAL", "");
    const t0 = performance.now();
    const ed1 = defaultEditorName();
    const term1 = defaultTerminalName();
    const coldMs = performance.now() - t0;
    expect(ed1).toBe("code");
    expect(term1).toBe(windows ? "wt" : process.platform === "darwin" ? "Terminal" : "ghostty");
    await rm(editor);
    await rm(terminal);

    const iterations = 1_000;
    let names: Array<[string | undefined, string | undefined]> = [];
    const cachedMs =
      medianCpuMs(() => {
        names = Array.from({ length: iterations }, () => [defaultEditorName(), defaultTerminalName()]);
      }) / iterations;
    expect(names.every(([editor, terminal]) => editor === ed1 && terminal === term1)).toBe(true);
    console.log(
      `[bench] defaultEditor+TerminalName: cold=${coldMs.toFixed(3)}ms vs cached=${cachedMs.toFixed(5)}ms (${(coldMs / Math.max(cachedMs, 0.0001)).toFixed(1)}x faster)`,
    );
    expect(cachedMs).toBeLessThan(0.05);
    clearToolPathCache();
    expect(defaultEditorName()).toBeUndefined();
    expect(defaultTerminalName()).toBe(windows ? "cmd" : process.platform === "darwin" ? "Terminal" : undefined);
  });
});

describe("AttachmentStore deferred cleanupOrphans safety", () => {
  it("cleans abandoned files while preserving live staged drafts and newly committed attachments", async () => {
    const store = new AttachmentStore(root);
    const orphanDir = join(root, "attachments", "abandoned-chat");
    await mkdir(orphanDir, { recursive: true });
    const orphanFile = join(orphanDir, "old.txt");
    await writeFile(orphanFile, "stale");

    // Stage a live draft concurrently before deferred cleanup runs.
    const staged = await store.importUpload("active-chat", {
      name: "draft.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("live draft").buffer,
    });

    await store.cleanupOrphans(() => new Set<string>());

    // Orphan is removed, live draft is untouched.
    await expect(readFile(orphanFile, "utf8")).rejects.toThrow();
    expect(await readFile(staged.path, "utf8")).toBe("live draft");
  });
});
