/**
 * Whether an agent's error says the session it was asked to resume is gone:
 * Claude Code clears its sessions out after a while (30 days by default), and
 * Codex's can be deleted. Resuming one never works again, so the chat goes on
 * in a new session instead, handed the conversation so far. Main and the
 * renderer both read the same error, so they agree on what happened.
 */
export function sessionGone(message: string): boolean {
  return /No conversation found with session ID|no rollout found for thread id/i.test(message);
}

/**
 * Whether a session's event stream ending with turns still in flight should
 * settle those turns (recording pre-turn git checkpoints and partial edits).
 * Local agent exits settle; remote streams only settle when the server
 * explicitly sent `session.ended`, never on a dropped/asleep connection where
 * the turn keeps running remotely.
 */
export function shouldSettleMidTurnExit(state: {
  local: boolean;
  ended: boolean;
  replaced: boolean;
  quitting: boolean;
  openTurns: number;
}): boolean {
  return !state.replaced && !state.quitting && state.openTurns > 0 && (state.local || state.ended);
}
