//! `shared/worktree-setup.ts`: what a chat says about its new worktree's setup.

use klein_wire::{
    OrphanWorktree, RunEnd, TimelineItemNoticeLevel as Level, WorktreeSetupReport,
    WorktreeSetupReportWithheld, WorktreeSetupReportWithheldAnswer as Answer,
};

use crate::js;

pub const WORKTREE_SETUP_FILE: &str = ".klein/worktree.json";

/// How many copied paths a message names before it counts the rest.
const NAMED: usize = 3;

/// "`.env`", "`.env` and `web/.env.local`", "`.env`, `a` and 4 more".
pub fn copied_list(paths: &[String]) -> String {
    let shown = if paths.len() > NAMED {
        NAMED - 1
    } else {
        NAMED
    };
    let mut parts: Vec<String> = paths.iter().take(shown).cloned().collect();
    if paths.len() > parts.len() {
        parts.push(format!("{} more", paths.len() - parts.len()));
    }
    match parts.as_slice() {
        [] => String::new(),
        [only] => only.clone(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

/// A command inside a sentence, quoted so it's clear where it ends.
pub fn quoted(command: &str) -> String {
    format!("\u{201c}{command}\u{201d}")
}

/// Why a repository's setup command didn't run, and how to let it.
pub fn untrusted_message(command: &str) -> String {
    format!(
        "Didn't run {}: a command from {WORKTREE_SETUP_FILE} runs only once you allow it in Project settings.",
        quoted(command)
    )
}

/// The repository's setup file couldn't be used: `error` ends a sentence about the file.
pub fn config_error_message(error: &str) -> String {
    format!("{WORKTREE_SETUP_FILE} {error}, so it was ignored.")
}

/// Why a setup command didn't succeed, as the end of a sentence: "exited with 1".
pub fn failure_reason(end: Option<&RunEnd>) -> String {
    let Some(end) = end else {
        return "stopped when Klein closed".to_owned();
    };
    if end.failed == Some(true) {
        return "couldn't start".to_owned();
    }
    if end.stopped == Some(true) {
        return "was stopped".to_owned();
    }
    match end.exit_code {
        None => format!(
            "was killed by {}",
            end.signal
                .as_ref()
                .and_then(Option::as_deref)
                .unwrap_or("a signal")
        ),
        Some(code) => format!("exited with {}", js::number(code)),
    }
}

/// Whether a setup command's end counts as success.
pub fn setup_succeeded(end: &RunEnd) -> bool {
    end.exit_code == Some(0.0) && end.failed != Some(true) && end.stopped != Some(true)
}

/// Where a setup's command is.
#[derive(Debug, Clone, PartialEq)]
pub enum SetupPhase {
    Running,
    Ended(Option<RunEnd>),
    /// It was running when the chat was last saved.
    Unknown,
    None,
}

/// Files that look like secrets stayed here: what a chat asks, or says once that is answered.
fn secrets_lines(withheld: &WorktreeSetupReportWithheld, computer: &str) -> Vec<String> {
    let one = withheld.files.len() == 1;
    let files = copied_list(&withheld.files);
    match &withheld.answer {
        Some(Answer::Kept) => vec![format!(
            "{files} {} on this computer.",
            if one { "stays" } else { "stay" }
        )],
        Some(Answer::Sent) => vec![match &withheld.error {
            None => format!("Sent {files} to {computer}."),
            Some(error) => format!("Didn't send every file: {error}"),
        }],
        _ => {
            let mut lines = vec![format!(
                "{files} {} stayed on this computer. Send {} to {computer}? Klein remembers the answer for this project there.",
                if one {
                    "looks like a secret, so it"
                } else {
                    "look like secrets, so they"
                },
                if one { "it" } else { "them" },
            )];
            lines.extend(withheld.error.clone());
            lines
        }
    }
}

/// Whether files that look like secrets still wait for an answer.
pub fn asks_about_secrets(report: &WorktreeSetupReport) -> bool {
    report
        .withheld
        .as_ref()
        .is_some_and(|withheld| withheld.answer.is_none())
}

/// What was copied in, what couldn't be, and how the command is doing. The level is a warning once anything went
/// wrong, which never blocks the chat.
pub fn setup_message(report: &WorktreeSetupReport, phase: &SetupPhase) -> (Level, String) {
    let mut lines = Vec::new();
    let mut warning = false;
    if !report.copied.is_empty() {
        lines.push(format!(
            "Copied {} into the worktree.",
            copied_list(&report.copied)
        ));
    }
    if let Some(failed) = report.failed.as_ref().filter(|failed| !failed.is_empty()) {
        warning = true;
        lines.push(format!("Couldn't copy {}.", copied_list(failed)));
    }
    if let Some(error) = &report.config_error {
        warning = true;
        lines.push(config_error_message(error));
    }
    if let Some(command) = &report.untrusted {
        lines.push(untrusted_message(command));
    }
    if let Some(withheld) = &report.withheld {
        warning |= withheld.error.is_some();
        lines.extend(secrets_lines(
            withheld,
            report.computer.as_deref().unwrap_or("the other computer"),
        ));
    }
    // Elsewhere there is no Terminal panel to look in: its notice opens the output itself.
    let output = if report.computer.is_none() {
        "; its output is in the Terminal panel"
    } else {
        ""
    };
    if let Some(command) = report.command.as_deref().map(quoted) {
        if let Some(error) = &report.error {
            warning = true;
            lines.push(format!("The setup command {command} didn't start: {error}"));
        } else {
            match phase {
                SetupPhase::Running => lines.push(format!("Setting up with {command}\u{2026}")),
                SetupPhase::Ended(Some(end)) if setup_succeeded(end) => {
                    lines.push(format!("Set up with {command}."))
                }
                SetupPhase::Ended(end) => {
                    warning = true;
                    let reason = failure_reason(end.as_ref());
                    lines.push(format!(
                        "The setup command {command} {reason}. The chat can go on{output}."
                    ));
                }
                SetupPhase::Unknown => {
                    lines.push(format!("Ran {command} to set up the worktree{output}."))
                }
                SetupPhase::None => {}
            }
        }
    }
    (
        if warning { Level::Warning } else { Level::Info },
        lines.join("\n"),
    )
}

/// What removing an orphan would throw away, in words; `None` when nothing.
pub fn orphan_losses(orphan: &OrphanWorktree) -> Option<String> {
    if orphan.detached == Some(true) {
        return Some(
            if orphan.repo_gone == Some(true) {
                "Its repository is gone, so anything in the folder goes with it."
            } else {
                "It isn't a git worktree, so anything in the folder goes with it."
            }
            .to_owned(),
        );
    }
    if orphan.workspace_id.is_some() {
        return orphan.dirty.then(|| {
            "It may have changes you didn't apply, which removing it deletes.".to_owned()
        });
    }
    let mut losses = Vec::new();
    if orphan.dirty {
        losses.push("uncommitted changes".to_owned());
    }
    if orphan.unmerged > 0.0 {
        let commits = if orphan.unmerged == 1.0 {
            "a commit".to_owned()
        } else {
            format!("{} commits", js::number(orphan.unmerged))
        };
        losses.push(format!("{commits} not merged into the repository's branch"));
    }
    let mut lines = Vec::new();
    if !losses.is_empty() {
        lines.push(format!(
            "It has {}, which removing it deletes.",
            losses.join(" and ")
        ));
    }
    if orphan.unowned == Some(true) {
        lines.push(
            "Another Klein on this computer may still work in it: it predates Klein noting which one made each worktree."
                .to_owned(),
        );
    }
    (!lines.is_empty()).then(|| lines.join(" "))
}
