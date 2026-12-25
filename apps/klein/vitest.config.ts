import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // GUI tests run only through vitest.gui.config.ts (`pnpm test:gui`).
  test: {
    exclude: [...configDefaults.exclude, "dist/**", "release/**", "test/gui/**"],
    // Real Git worktrees and child processes can outlive the default 5s on
    // Windows runners. Let them settle before teardown removes their cwd.
    ...(process.platform === "win32" && { testTimeout: 20_000, hookTimeout: 20_000 }),
  },
});
