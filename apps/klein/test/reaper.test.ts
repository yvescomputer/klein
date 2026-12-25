import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { GroupReaper } from "../src/main/reaper.js";

const groupAlive = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

describe.skipIf(process.platform === "win32")("GroupReaper", () => {
  it("kills the tracked groups, descendants included, once its pipe closes", async () => {
    // A leader with a child of its own in the group, like an agent and its MCP server.
    const leader = spawn("/bin/sh", ["-c", "sleep 30 & sleep 30"], { detached: true, stdio: "ignore" });
    const pgid = leader.pid!;
    const reaper = new GroupReaper(1);
    try {
      reaper.track(pgid);
      expect(groupAlive(pgid)).toBe(true);
      reaper.closePipe();
      expect(await until(() => !groupAlive(pgid), 4_000)).toBe(true);
    } finally {
      if (groupAlive(pgid)) process.kill(-pgid, "SIGKILL");
    }
  });

  it("leaves untracked groups alone", async () => {
    const other = spawn("/bin/sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
    const pgid = other.pid!;
    const reaper = new GroupReaper(1);
    try {
      reaper.closePipe();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(groupAlive(pgid)).toBe(true);
    } finally {
      process.kill(-pgid, "SIGKILL");
    }
  });
});
