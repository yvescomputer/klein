//! `shared/checklists.ts`: a chat's live checklist. The service keeps it and folds agents' updates into it; the window
//! draws it, exports it and writes the prompts of its buttons.

use klein_wire::{ChatChecklist, ChecklistStatus, ChecklistStep, ChecklistStepInput};

use crate::js::{self, re};

/// The most a field holds, in UTF-16 units.
pub const CHECKLIST_MAX_ITEMS: usize = 120;
pub const CHECKLIST_MAX_TEXT: usize = 400;
pub const CHECKLIST_MAX_NOTE: usize = 800;
pub const CHECKLIST_MAX_TITLE: usize = 140;
pub const CHECKLIST_MAX_GROUP: usize = 80;

const TOOLS: [&str; 4] = [
    "checklist_get",
    "checklist_set",
    "checklist_update",
    "checklist_clear",
];

/// Whether a call is an agent's own checklist tool or Klein's, in every agent's way of naming it: those don't clutter
/// the timeline.
pub fn is_checklist_tool(name: &str) -> bool {
    let name = js::trim(name).to_lowercase();
    matches!(name.as_str(), "todowrite" | "taskcreate" | "taskupdate")
        || name.contains("klein-checklist")
        || name.contains("klein_checklist")
        || TOOLS.iter().any(|tool| {
            name.strip_suffix(tool)
                .is_some_and(|start| start.is_empty() || start.ends_with(['_', ':', '.']))
        })
}

/// A checkbox ticked or cleared.
pub fn toggled_status(current: &ChecklistStatus) -> ChecklistStatus {
    if *current == ChecklistStatus::Completed {
        ChecklistStatus::Pending
    } else {
        ChecklistStatus::Completed
    }
}

fn clip(text: &str, most: usize) -> &str {
    js::head(js::trim(text), most)
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecklistProgress {
    pub total: usize,
    pub completed: usize,
    pub in_progress: usize,
    pub blocked: usize,
    pub skipped: usize,
    pub pending: usize,
    pub done: usize,
    pub remaining: usize,
    /// Whole percents.
    pub percent: f64,
    /// The step at work, else the first one blocked, else the next one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_step: Option<ChecklistStep>,
    pub all_done: bool,
}

/// Counts for badges, progress bars and the dock.
pub fn checklist_progress(checklist: Option<&ChatChecklist>) -> ChecklistProgress {
    let items: &[ChecklistStep] = checklist.map_or(&[], |checklist| &checklist.items);
    let mut progress = ChecklistProgress {
        total: items.len(),
        ..ChecklistProgress::default()
    };
    for item in items {
        *match item.status {
            ChecklistStatus::Completed => &mut progress.completed,
            ChecklistStatus::InProgress => &mut progress.in_progress,
            ChecklistStatus::Blocked => &mut progress.blocked,
            ChecklistStatus::Skipped => &mut progress.skipped,
            _ => &mut progress.pending,
        } += 1;
    }
    progress.done = progress.completed + progress.skipped;
    progress.remaining = progress.total - progress.done;
    if progress.total > 0 {
        progress.percent = js::round(progress.done as f64 / progress.total as f64 * 100.0);
    }
    let first = |status: ChecklistStatus| items.iter().find(|item| item.status == status);
    progress.active_step = first(ChecklistStatus::InProgress)
        .or_else(|| first(ChecklistStatus::Blocked))
        .or_else(|| first(ChecklistStatus::Pending))
        .cloned();
    progress.all_done = progress.total > 0 && progress.remaining == 0;
    progress
}

fn step_line(item: &ChecklistStep) -> String {
    let marker = match item.status {
        ChecklistStatus::Completed => "x",
        ChecklistStatus::InProgress => "/",
        ChecklistStatus::Blocked => "!",
        ChecklistStatus::Skipped => "-",
        _ => " ",
    };
    let note = item.note.as_deref().filter(|note| !note.is_empty());
    format!(
        "- [{marker}] {}{}",
        item.text,
        note.map(|note| format!(" \u{2014} {note}"))
            .unwrap_or_default()
    )
}

/// A checklist as Markdown, for export, handoff or a prompt.
pub fn export_checklist_markdown(checklist: &ChatChecklist) -> String {
    let mut lines = Vec::new();
    if !js::is_blank(&checklist.title) {
        lines.push(format!("# {}", js::trim(&checklist.title)));
    }
    let mut group: Option<&str> = None;
    for item in &checklist.items {
        if item.group.as_deref() != group {
            group = item.group.as_deref();
            if let Some(group) = group.filter(|group| !group.is_empty()) {
                if !lines.is_empty() {
                    lines.push(String::new());
                }
                lines.push(format!("## {group}"));
            }
        }
        lines.push(step_line(item));
    }
    lines.join("\n")
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ParsedChecklist {
    pub title: Option<String>,
    pub items: Vec<ChecklistStepInput>,
}

/// Reads checklist lines, an optional `# Title` and `## Section` headings; with `loose`, for what a user pastes, also
/// plain, bullet and numbered lines.
pub fn parse_markdown_checklist(text: &str, loose: bool) -> ParsedChecklist {
    let mut parsed = ParsedChecklist::default();
    let mut group: Option<String> = None;
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    for line in text
        .split('\n')
        .map(js::trim)
        .filter(|line| !line.is_empty())
    {
        if parsed.items.is_empty()
            && parsed.title.is_none()
            && let Some(title) = re!(r"^#\s+(.+)$").captures(line)
        {
            parsed.title = Some(clip(&title[1], CHECKLIST_MAX_TITLE).to_owned());
            continue;
        }
        if let Some(heading) = re!(r"^#{2,4}\s+(.+)$").captures(line) {
            group = Some(clip(&heading[1], CHECKLIST_MAX_GROUP).to_owned());
            continue;
        }
        let checkbox = re!(r"^(?:[-*+]|\d+[.)])\s+\[([ xX/~!\-])\]\s+(.+)$").captures(line);
        let (said, status) = match &checkbox {
            Some(found) => {
                let status = match &found[1] {
                    "x" | "X" => ChecklistStatus::Completed,
                    "/" | "~" => ChecklistStatus::InProgress,
                    "!" => ChecklistStatus::Blocked,
                    "-" => ChecklistStatus::Skipped,
                    _ => ChecklistStatus::Pending,
                };
                (found.get(2), status)
            }
            None if loose => (
                re!(r"^(?:[-*+]|\d+[.)])\s+(.+)$")
                    .captures(line)
                    .and_then(|found| found.get(1)),
                ChecklistStatus::Pending,
            ),
            None => continue,
        };
        let said = said.map_or(line, |said| said.as_str());
        let (text, note) = match said.split_once(" :: ").filter(|(text, _)| !text.is_empty()) {
            Some((text, note)) => (text, clip(note, CHECKLIST_MAX_NOTE)),
            None => (said, ""),
        };
        let text = clip(text, CHECKLIST_MAX_TEXT);
        if !text.is_empty() {
            parsed.items.push(ChecklistStepInput {
                text: text.to_owned(),
                status: Some(status),
                group: group.clone(),
                note: (!note.is_empty()).then(|| note.to_owned()),
                ..ChecklistStepInput::default()
            });
        }
    }
    parsed
}

// How the prompts Klein writes for a checklist end, which also tells them from what the user typed.
const PLAN_WITH_TOOL: &str = "Use the `checklist_set` tool (from klein-checklist) to create the checklist with concise steps, optional sections, and relevant file paths.";
const PLAN_AS_TEXT: &str = "Output the checklist inside a fenced ```klein-checklist``` block using `# Title`, optional `## Section` headings, and `- [ ]` items so Klein tracks it live.";
const HANDOFF_END: &str = "Update each checklist step as you work through it.";

/// A prompt that asks any agent to plan a checklist.
pub fn plan_checklist_prompt(goal: &str, has_mcp: bool) -> String {
    let goal = js::trim(goal);
    let task = if goal.is_empty() {
        "Create a clear, actionable step-by-step checklist for our current task in this chat before proceeding.".to_owned()
    } else {
        format!(
            "Break down this goal into a clear, actionable checklist before implementing: {goal}"
        )
    };
    format!(
        "{task}\n\n{}",
        if has_mcp {
            PLAN_WITH_TOOL
        } else {
            PLAN_AS_TEXT
        }
    )
}

/// Whether Klein wrote this prompt for one of the checklist's buttons or `/checklist`, rather than the user.
pub fn is_checklist_prompt(text: &str) -> bool {
    [PLAN_WITH_TOOL, PLAN_AS_TEXT, HANDOFF_END]
        .iter()
        .any(|ending| text.ends_with(ending))
}

/// A prompt that hands the remaining steps to another agent.
pub fn handoff_checklist_prompt(checklist: &ChatChecklist) -> String {
    let left = |item: &&ChecklistStep| {
        !matches!(
            item.status,
            ChecklistStatus::Completed | ChecklistStatus::Skipped
        )
    };
    let mut target: Vec<&ChecklistStep> = checklist.items.iter().filter(left).collect();
    if target.is_empty() {
        target = checklist.items.iter().collect();
    }
    let title = if checklist.title.is_empty() {
        "Checklist"
    } else {
        &checklist.title
    };
    let mut lines = vec![
        format!("Continue working on \"{title}\" from the remaining checklist items below:"),
        String::new(),
    ];
    let mut group: Option<&str> = None;
    for item in target {
        if item.group.as_deref() != group {
            group = item.group.as_deref();
            lines.extend(
                group
                    .filter(|group| !group.is_empty())
                    .map(|group| format!("## {group}")),
            );
        }
        lines.push(step_line(item));
    }
    lines.push(String::new());
    lines.push(HANDOFF_END.to_owned());
    lines.join("\n")
}

/// A starter checklist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChecklistTemplate {
    pub id: &'static str,
    pub label: &'static str,
    pub title: &'static str,
    /// Each step and its section.
    pub steps: &'static [(&'static str, &'static str)],
}

impl ChecklistTemplate {
    pub fn items(&self) -> Vec<ChecklistStepInput> {
        let item = |(text, group): &(&str, &str)| ChecklistStepInput {
            text: (*text).to_owned(),
            group: Some((*group).to_owned()),
            ..ChecklistStepInput::default()
        };
        self.steps.iter().map(item).collect()
    }
}

pub const CHECKLIST_TEMPLATES: &[ChecklistTemplate] = &[
    ChecklistTemplate {
        id: "feature",
        label: "Feature build",
        title: "Feature implementation",
        steps: &[
            ("Explore relevant files and clarify scope", "Plan"),
            ("Implement core changes", "Build"),
            ("Add or update unit tests", "Verify"),
            ("Run typecheck, build, and test suite", "Verify"),
        ],
    },
    ChecklistTemplate {
        id: "bugfix",
        label: "Bug investigation",
        title: "Bug fix",
        steps: &[
            ("Reproduce the issue and locate root cause", "Investigate"),
            ("Implement minimal fix", "Fix"),
            ("Add regression test covering the failure", "Verify"),
            ("Verify full test suite passes", "Verify"),
        ],
    },
    ChecklistTemplate {
        id: "review",
        label: "Code review",
        title: "Code review",
        steps: &[
            (
                "Check correctness, edge cases, and error handling",
                "Review",
            ),
            (
                "Check security, permissions, and input validation",
                "Review",
            ),
            ("Verify tests and build pass", "Verify"),
            ("Summarize findings and suggested fixes", "Report"),
        ],
    },
];
