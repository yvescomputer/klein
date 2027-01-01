//! Sentences that a page shows and the search looks through.

pub const NOTIFICATIONS_HINT: &str = "Alerts for background chat requests, errors and limits.";
pub const AUTO_SUMMARY_HINT: &str = "Sends long replies to the selected agent.";
pub const SUGGESTIONS_HINT: &str = "Sends the last prompt and reply to the selected agent. Press Tab to accept.";
pub const PRIVACY_HINT: &str = "Shares usage, crashes and system country or region with PostHog. Excludes prompts, replies and files.";
pub const PRIVACY_MORE: &str = "Includes random installation and session IDs, app version, platform, prompt counts, feature use, agent outcomes, token counts and reported cost. Opting out clears local analytics IDs and pending retries.";
pub const HISTORY_HINT: &str = "Exports are unencrypted. Keep them private.";
pub const HISTORY_MORE: &str = "JSON exports include titles and messages from all chats. Restore adds text copies to Archived chats, excluding files, settings and sessions. Only restore trusted exports.";
