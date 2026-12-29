import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // GUI tests run only through vitest.gui.config.ts (`pnpm test:gui`).
  test: {
    // Each isolated desktop worker can load jsdom and the renderer. Leave room
    // for other worktrees on large hosts, retaining Vitest's lower defaults
    // on small machines and in watch mode.
    ...(availableParallelism() > 12 && { maxWorkers: 6 }),
    exclude: [...configDefaults.exclude, "dist/**", "release/**", "test/gui/**"],
    // Reuse transforms between local runs. CI starts with an empty cache.
    fsModuleCache: !process.env.CI,
    // Real Git worktrees and child processes can outlive the default 5s on
    // Windows runners. Let them settle before teardown removes their cwd.
    ...(process.platform === "win32" && { testTimeout: 20_000, hookTimeout: 20_000 }),
  },
});
