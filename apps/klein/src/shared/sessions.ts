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
