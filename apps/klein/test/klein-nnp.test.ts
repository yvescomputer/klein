import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildKleinNnp } from "../native/build-native.mjs";

function hasCompiler(): boolean {
  try {
    execFileSync(process.env.CC || "cc", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// klein-nnp stands in for `setpriv --no-new-privs` when util-linux lacks it.
describe.skipIf(process.platform !== "linux" || process.env.KLEIN_SKIP_NATIVE === "1" || !hasCompiler())("klein-nnp", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it("runs the command with no_new_privs set, for it and every child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-nnp-"));
    dirs.push(dir);
    const nnp = await buildKleinNnp(dir);
    expect(nnp).toBe(join(dir, "klein-nnp"));
    const status = execFileSync(nnp!, ["sh", "-c", "cat /proc/self/status"], { encoding: "utf8" });
    expect(status).toMatch(/^NoNewPrivs:\s+1$/m);
    const missing = spawnSync(nnp!, [join(dir, "no-such-program")], { encoding: "utf8" });
    expect(missing.status).toBe(127);
    expect(missing.stderr).toMatch(/cannot run/);
    expect(spawnSync(nnp!, [], { encoding: "utf8" }).status).toBe(2);
  }, 30_000);
});
