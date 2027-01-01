//! `shared/sessions.ts`.

use crate::js::re;

/// Whether an agent's error says the session it was asked to resume is gone. Resuming one never works again, so the
/// chat goes on in a new session, handed the conversation so far.
pub fn session_gone(message: &str) -> bool {
    re!(r"(?i)No conversation found with session ID|no rollout found for thread id")
        .is_match(message)
}
