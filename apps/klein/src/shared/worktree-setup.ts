import { WORKTREE_SETUP_FILE, type OrphanWorktree, type RunEnd, type WorktreeSetupReport } from "./ipc.js";

/** How many copied paths a message names before it counts the rest. */
const NAMED = 3;

/** "`.env`", "`.env` and `web/.env.local`", "`.env`, `a`, `b` and 4 more". */
export function copiedList(paths: readonly string[]): string {
  const named = paths.slice(0, paths.length > NAMED ? NAMED - 1 : NAMED);
  const rest = paths.length - named.length;
  const parts = rest > 0 ? [...named, `${rest} more`] : named;
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** A command inside a sentence, quoted so it's clear where it ends: “pnpm install --frozen-lockfile”. */
export function quoted(command: string): string {
  return `\u201c${command}\u201d`;
}

/** Why a repository's setup command didn't run, and how to let it. */
export function untrustedMessage(command: string): string {
  return `Didn't run ${quoted(command)}: a command from ${WORKTREE_SETUP_FILE} runs only once you allow it in Project settings.`;
}

/** The repository's setup file couldn't be used: `error` ends a sentence about the file. */
export function configErrorMessage(error: string): string {
  return `${WORKTREE_SETUP_FILE} ${error}, so it was ignored.`;
}

/** Why a setup command didn't succeed, as the end of a sentence: "exited with 1". */
export function failureReason(end: RunEnd | undefined): string {
  if (end === undefined) return "stopped when Klein closed";
  if (end.failed) return "couldn't start";
  if (end.stopped) return "was stopped";
  if (end.exitCode === null) return `was killed by ${end.signal ?? "a signal"}`;
  return `exited with ${end.exitCode}`;
}

/** Whether a setup command's end counts as success. */
export function setupSucceeded(end: RunEnd): boolean {
  return end.exitCode === 0 && !end.failed && !end.stopped;
}

/**
 * Where a setup's command is: running, ended (and how), not known any more
 * (it was running when the chat was last saved), or there is none.
 */
export type SetupPhase =
  | { state: "running" }
  | { state: "ended"; end: RunEnd | undefined }
  | { state: "unknown" }
  | { state: "none" };

/** Files that look like secrets stayed here: what a chat asks, or says once that is answered. */
function secretsLines({ files, answer, error }: NonNullable<WorktreeSetupReport["withheld"]>, computer: string): string[] {
  const one = files.length === 1;
  if (answer === "kept") return [`${copiedList(files)} ${one ? "stays" : "stay"} on this computer.`];
  if (answer === "sent") return [error === undefined ? `Sent ${copiedList(files)} to ${computer}.` : `Didn't send every file: ${error}`];
  return [
    `${copiedList(files)} ${one ? "looks like a secret, so it" : "look like secrets, so they"} stayed on this computer. Send ${one ? "it" : "them"} to ${computer}? Klein remembers the answer for this project there.`,
    ...(error !== undefined ? [error] : []),
  ];
}

/** Whether files that look like secrets still wait for an answer. */
export function asksAboutSecrets(report: WorktreeSetupReport): boolean {
  return report.withheld !== undefined && report.withheld.answer === undefined;
}

/**
 * What a chat says about its new worktree's setup: what was copied in, what
 * couldn't be, and how the command is doing. The level is what the notice
 * shows: a warning once anything went wrong, which never blocks the chat.
 */
export function setupMessage(
  report: WorktreeSetupReport,
  phase: SetupPhase,
): { level: "info" | "warning"; message: string } {
  const lines: string[] = [];
  let warning = false;
  if (report.copied.length > 0) lines.push(`Copied ${copiedList(report.copied)} into the worktree.`);
  if (report.failed !== undefined && report.failed.length > 0) {
    warning = true;
    lines.push(`Couldn't copy ${report.failed.length === 1 ? report.failed[0] : copiedList(report.failed)}.`);
  }
  if (report.configError !== undefined) {
    warning = true;
    lines.push(configErrorMessage(report.configError));
  }
  if (report.untrusted !== undefined) lines.push(untrustedMessage(report.untrusted));
  if (report.withheld !== undefined) {
    if (report.withheld.error !== undefined) warning = true;
    lines.push(...secretsLines(report.withheld, report.computer ?? "the other computer"));
  }
  /** Elsewhere there is no Terminal panel to look in: its notice opens the output itself. */
  const output = report.computer === undefined ? "; its output is in the Terminal panel" : "";
  const command = report.command !== undefined ? quoted(report.command) : undefined;
  if (command !== undefined) {
    if (report.error !== undefined) {
      warning = true;
      lines.push(`The setup command ${command} didn't start: ${report.error}`);
    } else if (phase.state === "running") {
      lines.push(`Setting up with ${command}…`);
    } else if (phase.state === "ended" && phase.end !== undefined && setupSucceeded(phase.end)) {
      lines.push(`Set up with ${command}.`);
    } else if (phase.state === "ended") {
      warning = true;
      lines.push(`The setup command ${command} ${failureReason(phase.end)}. The chat can go on${output}.`);
    } else if (phase.state === "unknown") {
      lines.push(`Ran ${command} to set up the worktree${output}.`);
    }
  }
  return { level: warning ? "warning" : "info", message: lines.join("\n") };
}

/** What removing an orphan would throw away, in words; undefined when nothing. */
export function orphanLosses(orphan: OrphanWorktree): string | undefined {
  if (orphan.detached) {
    return orphan.repoGone === true
      ? "Its repository is gone, so anything in the folder goes with it."
      : "It isn't a git worktree, so anything in the folder goes with it.";
  }
  if (orphan.workspaceId !== undefined) return orphan.dirty ? "It may have changes you didn't apply, which removing it deletes." : undefined;
  const losses: string[] = [];
  if (orphan.dirty) losses.push("uncommitted changes");
  if (orphan.unmerged > 0) {
    losses.push(`${orphan.unmerged === 1 ? "a commit" : `${orphan.unmerged} commits`} not merged into the repository's branch`);
  }
  const lines: string[] = [];
  if (losses.length > 0) lines.push(`It has ${losses.join(" and ")}, which removing it deletes.`);
  if (orphan.unowned === true) {
    lines.push("Another Klein on this computer may still work in it: it predates Klein noting which one made each worktree.");
  }
  return lines.length > 0 ? lines.join(" ") : undefined;
}
