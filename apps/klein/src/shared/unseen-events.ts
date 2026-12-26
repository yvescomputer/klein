import type { AgentEvent } from "@klein-kit/core";

/**
 * Events the window shows nothing of, however many come: a tool's input as the
 * agent writes it arrives as `unknown`, dozens a second, and Codex sends its
 * whole diff again after each edit (the window gets a turn's changes from main).
 * Main reads them itself and phones have their own stream, so only the window's
 * goes without.
 */
export function unseen(event: AgentEvent): boolean {
  return event.type === "unknown" || event.type === "turn.diff";
}
