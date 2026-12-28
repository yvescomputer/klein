import type { PermissionMode, ProviderId } from "@klein-kit/core";

/** What the user can choose, least access first. The same words everywhere: composer, Settings, /mode and the terminal. */
export const MODE_OPTIONS = [
  {
    value: "read-only", label: "Just looking", command: "just-looking", hint: "No edits",
    detail: "Reads and answers. Can’t edit files or make changes with commands.",
  },
  {
    value: "ask", label: "Ask first", command: "ask-first", hint: "Asks before changes",
    detail: "Asks before every edit, and before commands that could change something.",
  },
  {
    value: "accept-edits", label: "Auto", command: "auto", hint: "Edits, asks if risky",
    detail: "Edits files on its own. Asks before risky commands.",
  },
  {
    value: "full-auto", label: "Full access", command: "full-access", hint: "Never asks",
    detail: "Edits and runs commands without asking.",
  },
] as const satisfies readonly { value: PermissionMode; label: string; command: string; hint: string; detail: string }[];
export type ChatMode = (typeof MODE_OPTIONS)[number]["value"];

/** What a server's keys and an agent's new threads can be given: `klein serve` takes only these two. */
export const WORKING_MODE_OPTIONS = MODE_OPTIONS.filter((option) => option.value === "accept-edits" || option.value === "full-auto");

/** Undefined for a mode this Klein doesn't know, which a newer server may send. */
const option = (mode: PermissionMode) => MODE_OPTIONS.find((entry) => entry.value === mode);

/**
 * Whether the agent is really held to a mode, so Klein may offer it by name.
 * Checked against the agents themselves (test/permission-modes.test.ts):
 * - Cursor's print mode can't stop to ask, and its own "ask" mode is a request to the model, not a limit.
 * - Claude Code lets its own classifier approve commands in plan mode unless the session is told not to.
 *   Klein tells the ones it runs (main/claude-modes.ts); a paired computer's may not have been.
 */
export function modeHolds(mode: PermissionMode, provider: ProviderId | undefined, remote = false): boolean {
  if (mode === "accept-edits" || mode === "full-auto") return true;
  if (provider === "cursor") return false;
  return !(mode === "read-only" && provider === "claude" && remote);
}

/** The choices for a chat: what its machine allows and its agent is held to. */
export function modeOptions(allowed: readonly PermissionMode[] | undefined, provider: ProviderId | undefined, remote = false) {
  return MODE_OPTIONS.filter(({ value }) => (allowed?.includes(value) ?? true) && modeHolds(value, provider, remote));
}

/** The saved default, or Auto when there is none. A stricter one is kept: it never turns into more access. */
export function defaultChatMode(mode: unknown): ChatMode {
  return MODE_OPTIONS.find((entry) => entry.value === mode)?.value ?? "accept-edits";
}

/** A mode by name, or "Restricted" for a stricter policy its agent isn't fully held to. */
export function modeLabel(mode: PermissionMode, provider?: ProviderId, remote = false): string {
  return (modeHolds(mode, provider, remote) ? option(mode)?.label : undefined) ?? "Restricted";
}

/** A word or two on what a mode does with this agent. */
export function modeHint(mode: PermissionMode, provider?: ProviderId, remote = false): string {
  const hint = modeHolds(mode, provider, remote) ? option(mode)?.hint : undefined;
  // Cursor can't ask, so what it would ask about is refused.
  return provider === "cursor" && mode === "accept-edits" ? "Edits, skips risky commands" : hint ?? "Limited as far as this agent allows";
}

/** The same in a sentence. */
export function modeDetail(mode: PermissionMode, provider?: ProviderId, remote = false): string {
  return (modeHolds(mode, provider, remote) ? option(mode)?.detail : undefined) ?? "Limited as far as this agent allows.";
}

/** Why a choice is missing, in one line; undefined when all are there. */
export function modeNote(allowed: readonly PermissionMode[] | undefined, provider: ProviderId | undefined, remote = false): string | undefined {
  if (provider === "cursor") return "Cursor can’t stop to ask, so stricter choices aren’t offered.";
  if (allowed !== undefined && MODE_OPTIONS.some(({ value }) => !allowed.includes(value))) return "This computer limits the choices.";
  return modeHolds("read-only", provider, remote) ? undefined : "Just looking needs Claude on this computer.";
}

/** Also accept the wire IDs so existing scripts keep working. */
export function parseChatMode(text: string): ChatMode | undefined {
  const command = text.trim().toLowerCase().replace(/\s+/g, "-");
  return MODE_OPTIONS.find((entry) => entry.command === command || entry.value === command)?.value;
}
