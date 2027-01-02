import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // GUI tests run only through vitest.gui.config.ts (`pnpm test:gui`).
  test: {
    exclude: [...configDefaults.exclude, "dist/**", "release/**", "test/gui/**"],
    // Reuse transforms between local runs. CI starts with an empty cache.
    fsModuleCache: !process.env.CI,
    // Real Git worktrees and child processes can outlive the default 5s on
    // Windows and busy CI runners. Let them settle before teardown removes their cwd.
    ...((process.platform === "win32" || process.env.CI) && { testTimeout: 20_000, hookTimeout: 20_000 }),
  },
});
