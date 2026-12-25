import { spawn, type ChildProcess } from "node:child_process";

/** How often groups are checked, so ones that emptied are struck off. */
const POLL_MS = 5_000;

/**
 * Reads `+ <pgid>` / `- <pgid>` lines until the pipe closes, then sends what
 * is still listed SIGTERM and, after a grace period, SIGKILL.
 */
const WATCHDOG = `
groups=""
while read -r op pgid; do
  case "$op" in
    +) groups="$groups $pgid" ;;
    -) kept=""; for g in $groups; do [ "$g" = "$pgid" ] || kept="$kept $g"; done; groups=$kept ;;
  esac
done
[ -n "$groups" ] || exit 0
for g in $groups; do kill -s TERM -- "-$g" 2>/dev/null; done
sleep "$1"
for g in $groups; do kill -s KILL -- "-$g" 2>/dev/null; done
`;

/**
 * Agents run in process groups of their own, which sessions sweep as they
 * close. If Klein dies without closing them (a crash, SIGKILL), nothing
 * would: `opencode serve` never notices, and neither do MCP or dev servers
 * an agent started. A small shell outside Klein's process tree holds the
 * other end of a pipe, which the kernel closes however Klein exits, and
 * reaps the groups it was told about. Groups are struck off its list once
 * they are empty, so a recycled pid is never signalled.
 */
export class GroupReaper {
  readonly #watchdog: ChildProcess | undefined;
  readonly #groups = new Set<number>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(graceSeconds = 2) {
    if (process.platform === "win32") return;
    try {
      this.#watchdog = spawn("/bin/sh", ["-c", WATCHDOG, "klein-reaper", String(graceSeconds)], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
    } catch {
      return;
    }
    this.#watchdog.on("error", () => undefined);
    this.#watchdog.stdin?.on("error", () => undefined);
    // Neither the shell nor its pipe should keep the app alive.
    this.#watchdog.unref();
    (this.#watchdog.stdin as { unref?: () => void } | null)?.unref?.();
  }

  track(pgid: number): void {
    if (this.#watchdog?.stdin == null || this.#groups.has(pgid)) return;
    this.#groups.add(pgid);
    this.#watchdog.stdin.write(`+ ${pgid}\n`);
    if (this.#timer === undefined) {
      this.#timer = setInterval(() => this.#sweep(), POLL_MS);
      this.#timer.unref();
    }
  }

  /** Strike off the groups that have emptied. */
  #sweep(): void {
    for (const pgid of this.#groups) {
      try {
        process.kill(-pgid, 0);
      } catch {
        // ESRCH: empty. EPERM: the pid now belongs to someone else.
        this.#groups.delete(pgid);
        this.#watchdog?.stdin?.write(`- ${pgid}\n`);
      }
    }
    if (this.#groups.size === 0 && this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  /** Close the pipe as Klein exiting would; for tests. */
  closePipe(): void {
    this.#watchdog?.stdin?.end();
    if (this.#timer !== undefined) clearInterval(this.#timer);
  }
}
