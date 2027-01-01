//! The pure helpers of `items.tsx` and its neighbours: what an agent, an approval, an attachment or a model is called,
//! and what a turn showed.

use indexmap::IndexMap;
use klein_wire::{
    CustomCommand, FileChange, FileChangeKind, MobileStatus, ProviderId, RunStatus, ToolKind,
    UpdateStatus,
};
use std::borrow::Cow;

use crate::attention::{Attention, attention_of, awaiting_approval};
use crate::diff::{DiffLine, LineKind, parse_patch, patch_has_positions};
use crate::items::{AssistantItem, Item, SubagentItem, TimelineItem, ToolItem, UserItem};
use crate::js::{self, re};
use crate::shared::klein_tools::klein_tool;
use crate::shared::sites::{is_site_tool, shown_site};
use crate::shared::visualizations::{ShownViz, is_viz_tool, shown_viz};
use crate::tab::Tab;
use crate::workflows::workflow_progress;
use crate::workgroups::{
    PathBase, TimelineRow, TurnBlock, entry_action, is_patch, tool_detail, whole_hunk,
};

/// "42s", "7m 6s", "1h 5m". Rounds down like the live counter does, so a finished turn reads the second it stopped on
/// rather than one past it.
pub fn format_duration(ms: f64) -> String {
    let seconds = (ms / 1000.0).floor().max(0.0) as u64;
    let (minutes, rest) = (seconds / 60, seconds % 60);
    let (hours, rest_minutes) = (minutes / 60, minutes % 60);
    match (hours, minutes, seconds) {
        (0, 0, 0) => "<1s".to_owned(),
        (0, 0, _) => format!("{seconds}s"),
        (0, ..) if rest > 0 => format!("{minutes}m {rest}s"),
        (0, ..) => format!("{minutes}m"),
        _ if rest_minutes > 0 => format!("{hours}h {rest_minutes}m"),
        _ => format!("{hours}h"),
    }
}

pub fn format_attachment_bytes(bytes: f64) -> String {
    let kb = js::round(bytes / 1024.0);
    if bytes < 1024.0 {
        format!("{} B", js::number(bytes))
    } else if kb < 1024.0 {
        format!("{} KB", js::number(kb))
    } else {
        let mb = bytes / (1024.0 * 1024.0);
        format!("{} MB", js::fixed(mb, usize::from(mb < 10.0)))
    }
}

pub fn count_tools(items: &[Item]) -> usize {
    let tools = |item: &Item| match &**item {
        TimelineItem::Tool(_) => 1,
        TimelineItem::Subagent(agent) => count_tools(&agent.items),
        _ => 0,
    };
    items.iter().map(tools).sum()
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Activity {
    pub label: String,
    pub detail: Option<String>,
    pub tool_kind: Option<ToolKind>,
}

/// A glyph for the kind of agent, by its name in `icons/index.ts`, guessed from the agent's name (Claude's
/// subagent_type, OpenCode's @agent). First match wins; anything unrecognised is a plain bot.
pub fn subagent_icon(item: &SubagentItem) -> &'static str {
    match item.agent_kind.as_ref().map(|kind| kind.as_str()) {
        Some("shell") => return "Terminal",
        Some("workflow") => return "Workflow",
        _ => {}
    }
    let key = item.name.as_deref().unwrap_or_default().to_lowercase();
    let icons = [
        (re!(r"explor|search|find|scout|locat"), "Telescope"),
        (re!(r"plan|architect|design"), "Map"),
        (re!(r"review|audit|verif|check"), "ScanEye"),
        (re!(r"test|qa\b"), "FlaskConical"),
        (re!(r"debug|fix|diagnos"), "Bug"),
        (re!(r"guide|doc|research|explain"), "BookOpen"),
        (re!(r"web|fetch|brows"), "Globe"),
        (re!(r"fork"), "GitFork"),
    ];
    icons
        .iter()
        .find(|(words, _)| words.is_match(&key))
        .map_or("Bot", |(_, icon)| icon)
}

/// What to call it: its agent's name, or what it is when it has none.
pub fn subagent_label(item: &SubagentItem) -> &str {
    item.name
        .as_deref()
        .unwrap_or(match item.agent_kind.as_ref().map(|kind| kind.as_str()) {
            Some("shell") => "Shell",
            Some("workflow") => "Workflow",
            _ => "Subagent",
        })
}

/// What the subagent is doing right now, drilling into nested subagents.
pub fn current_activity(item: &SubagentItem) -> Option<Activity> {
    let says = |label: &str| {
        Some(Activity {
            label: label.to_owned(),
            ..Activity::default()
        })
    };
    item.items.iter().rev().find_map(|child| match &**child {
        TimelineItem::Tool(tool) if tool.status == RunStatus::Running => Some(Activity {
            label: entry_action(tool),
            detail: Some(tool_detail(tool, &PathBase::default())),
            tool_kind: Some(tool.tool_kind.clone()),
        }),
        TimelineItem::Subagent(agent) if agent.status == RunStatus::Running => {
            current_activity(agent).or_else(|| says(subagent_label(agent)))
        }
        TimelineItem::Reasoning(thought) if thought.streaming => says("Thinking\u{2026}"),
        TimelineItem::Assistant(reply) if reply.streaming => says("Writing\u{2026}"),
        _ => None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Warning,
    Error,
    Muted,
}

/// A word for a subagent's state when it isn't simply running or done.
pub fn subagent_state(
    item: &SubagentItem,
    needs: Option<Attention>,
) -> Option<(&'static str, Tone)> {
    Some(match (&item.status, needs) {
        (RunStatus::Running, Some(Attention::Question)) => ("Has a question", Tone::Warning),
        (RunStatus::Running, Some(Attention::Approval)) => ("Needs approval", Tone::Warning),
        (RunStatus::Error, _) => ("Failed", Tone::Error),
        (RunStatus::Canceled, _) => ("Stopped", Tone::Muted),
        _ => return None,
    })
}

/// What an agent is doing now, or what it did, and for how long.
pub fn agent_meta(item: &SubagentItem, now: f64, model: Option<&str>) -> Vec<String> {
    let running = item.status == RunStatus::Running;
    if item.workflow.is_some() {
        let took = format_duration((item.ended_at.unwrap_or(now) - item.started_at).max(0.0));
        let parts = [workflow_progress(item), took];
        return parts.into_iter().filter(|part| !part.is_empty()).collect();
    }
    let activity = running.then(|| current_activity(item)).flatten();
    let tools = count_tools(&item.items);
    let end = item.ended_at.or(running.then_some(now));
    let in_background = running && activity.is_none() && item.background == Some(true);
    let doing = activity.map(|activity| {
        let parts = [Some(activity.label), activity.detail];
        parts
            .into_iter()
            .flatten()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    });
    let parts = [
        model.map(str::to_owned),
        in_background.then(|| "in background".to_owned()),
        doing,
        (!running && tools > 0)
            .then(|| format!("{tools} {}", if tools == 1 { "tool" } else { "tools" })),
        end.map(|end| format_duration((end - item.started_at).max(0.0))),
    ];
    parts
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect()
}

/// The chord that answers the newest card from anywhere in its chat.
pub fn approve_chord(session: bool, mac: bool) -> &'static str {
    match (mac, session) {
        (true, true) => "\u{2318}\u{21e7}Enter",
        (true, false) => "\u{2318}Enter",
        (false, true) => "Ctrl+Shift+Enter",
        (false, false) => "Ctrl+Enter",
    }
}

/// The glyph of a tool's kind, by its name in `icons/index.ts`.
pub fn tool_icon(kind: &ToolKind) -> &'static str {
    match kind {
        ToolKind::Shell => "Terminal",
        ToolKind::FileRead => "FileText",
        ToolKind::FileEdit => "FilePen",
        ToolKind::Search => "Search",
        ToolKind::Web => "Globe",
        ToolKind::Mcp => "Blocks",
        ToolKind::Task => "Bot",
        _ => "Wrench",
    }
}

/// The glyph of a group's weightiest tool. Klein's own rank with MCP tools, and the group wears its mark, "KleinMark",
/// unless another server's tools are in it too.
pub fn group_icon(tools: &[&ToolItem]) -> &'static str {
    let is_other = |tool: &&&ToolItem| klein_tool(&tool.name, tool.title.as_deref()).is_none();
    let others: Vec<&&ToolItem> = tools.iter().filter(is_other).collect();
    for kind in GROUP_ICON_PRIORITY {
        if kind == ToolKind::Other && others.len() < tools.len() {
            return "KleinMark";
        }
        if others.iter().any(|tool| tool.tool_kind == kind) {
            return tool_icon(&kind);
        }
    }
    "Wrench"
}

const GROUP_ICON_PRIORITY: [ToolKind; 8] = [
    ToolKind::Task,
    ToolKind::FileEdit,
    ToolKind::Shell,
    ToolKind::Search,
    ToolKind::FileRead,
    ToolKind::Web,
    ToolKind::Mcp,
    ToolKind::Other,
];

/// A change an approval proposes, as a patch.
#[derive(Debug, Clone, PartialEq)]
pub struct Proposal<'a> {
    pub change: &'a FileChange,
    pub patch: Cow<'a, str>,
    /// The line numbers are real ones.
    pub numbered: bool,
    pub default_open: bool,
}

impl Proposal<'_> {
    pub fn lines(&self) -> Vec<DiffLine<'_>> {
        parse_patch(&self.patch)
    }
}

/// The lines of the proposed changes that start open.
pub const OPEN_CHANGE_LINES: usize = 40;

/// Each change an approval proposes: Codex gives an added or deleted file's content rather than a diff of it, which
/// becomes the whole file's hunk. The first diffs open, within the card's line budget.
pub fn proposed_changes<'a>(changes: &'a [FileChange]) -> Vec<Proposal<'a>> {
    let mut budget = OPEN_CHANGE_LINES;
    let propose = |change: &'a FileChange| {
        let FileChange { diff, kind, .. } = change;
        let diff = diff.as_deref().unwrap_or_default();
        let content =
            !diff.is_empty() && !is_patch(diff) && !re!(r"^(?:diff --git |--- )").is_match(diff);
        let patch: Cow<str> = match kind {
            FileChangeKind::Create if content => whole_hunk("", diff).join("\n").into(),
            FileChangeKind::Delete if content => whole_hunk(diff, "").join("\n").into(),
            _ => diff.into(),
        };
        let drawn = parse_patch(&patch)
            .iter()
            .filter(|line| line.kind != LineKind::Hunk)
            .count();
        let default_open = drawn > 0 && drawn <= budget;
        if default_open {
            budget -= drawn;
        }
        // A whole file's hunk starts at line 1 for real.
        let numbered = patch != diff || patch_has_positions(&patch);
        Proposal {
            change,
            patch,
            numbered,
            default_open,
        }
    };
    changes.iter().map(propose).collect()
}

/// Errors arrive as raw lowercase strings ("stream disconnected…"); a notice reads as a sentence.
pub fn capitalize(text: &str) -> Cow<'_, str> {
    // Only a plain word: "package.json is invalid" keeps its case.
    if re!(r"^[a-z]+(?:[\s,:]|$)").is_match(text) {
        format!("{}{}", text[..1].to_uppercase(), &text[1..]).into()
    } else {
        text.into()
    }
}

/// Every visualization a turn's work showed, subagents' included, in the order shown; the same one shown twice, once.
pub fn turn_visualizations(rows: &[TimelineRow]) -> Vec<ShownViz> {
    fn visit(item: &Item, shown: &mut IndexMap<String, ShownViz>) {
        match &**item {
            TimelineItem::Subagent(agent) => agent.items.iter().for_each(|item| visit(item, shown)),
            TimelineItem::Tool(tool)
                if tool.status == RunStatus::Success && is_viz_tool(&tool.name) =>
            {
                shown.extend(shown_viz(&tool.input, &tool.output).map(|viz| (viz.id.clone(), viz)));
            }
            TimelineItem::Tool(tool)
                if tool.status == RunStatus::Success && is_site_tool(&tool.name) =>
            {
                // A site published (or updated) more than once in a turn: one card, the latest.
                if let Some(site) = shown_site(&tool.output) {
                    let id = format!("site:{}", site.id);
                    shown.shift_remove(&id);
                    let title = site.title.clone();
                    shown.insert(
                        id.clone(),
                        ShownViz {
                            site: Some(site),
                            media: None,
                            id,
                            title,
                            wide: false,
                        },
                    );
                }
            }
            _ => {}
        }
    }
    let mut shown = IndexMap::new();
    for row in rows {
        match row {
            TimelineRow::Group(group) => group
                .entries
                .iter()
                .for_each(|item| visit(item, &mut shown)),
            _ => row
                .item()
                .into_iter()
                .for_each(|item| visit(item, &mut shown)),
        }
    }
    shown.into_values().collect()
}

/// What a turn is known by while the chat grows.
pub fn turn_key(turn: &TurnBlock) -> &str {
    let first = turn.work.first().or(turn.tail.first());
    turn.user
        .as_ref()
        .map(|user| user.id())
        .or(first.map(TimelineRow::id))
        .unwrap_or("head")
}

pub fn turn_contains_id(turn: &TurnBlock, id: &str) -> bool {
    let in_group = |row: &TimelineRow| {
        row.group()
            .is_some_and(|group| group.entries.iter().any(|entry| entry.id() == id))
    };
    turn.user.as_ref().is_some_and(|user| user.id() == id)
        || turn
            .work
            .iter()
            .chain(&turn.tail)
            .any(|row| row.id() == id || in_group(row))
}

pub fn turn_has_open_permission(turn: &TurnBlock) -> bool {
    let rows = turn
        .work
        .iter()
        .chain(&turn.tail)
        .filter_map(TimelineRow::item);
    rows.filter_map(|item| item.permission())
        .any(|card| card.resolved.is_none())
}

/// What a retry asks first. `None` when the prompt is gone.
#[derive(Debug, Clone, PartialEq)]
pub struct RetryConfirmation {
    pub title: &'static str,
    pub body: String,
    pub confirm_label: &'static str,
    /// The prompt to send again, as it reads now; `None` runs the last one again.
    pub resend: Option<(String, String)>,
}

pub fn retry_confirmation(tab: &Tab, user_item_id: Option<&str>) -> Option<RetryConfirmation> {
    let item = match user_item_id {
        Some(id) => Some(tab.items.iter().find(|entry| entry.id() == id)?.user()?),
        None => None,
    };
    let body = match item {
        Some(_) => format!(
            "{}Klein will resend this message with only the earlier conversation. The original chat stays in history. Files stay as they are.",
            if tab.running {
                "This stops the current run. "
            } else {
                ""
            }
        ),
        None => {
            "Klein will run the last message again in this chat. Files stay as they are.".to_owned()
        }
    };
    Some(RetryConfirmation {
        title: "Retry message?",
        body,
        confirm_label: "Retry",
        resend: item.map(|item| (item.id.clone(), item.text.clone())),
    })
}

/// One side question and what came of it: the work along the way, then the answer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SideTurn {
    question: Option<Item>,
    pub work: Vec<Item>,
    answer: Option<Item>,
}

impl SideTurn {
    pub fn question(&self) -> Option<&UserItem> {
        self.question.as_ref().and_then(|item| item.user())
    }

    pub fn answer(&self) -> Option<&AssistantItem> {
        self.answer.as_ref().and_then(|item| item.assistant())
    }
}

pub fn side_turns(items: &[Item]) -> Vec<SideTurn> {
    let mut turns: Vec<SideTurn> = Vec::new();
    for item in items {
        if item.user().is_some() {
            turns.push(SideTurn {
                question: Some(item.clone()),
                ..SideTurn::default()
            });
            continue;
        }
        if turns.is_empty() {
            turns.push(SideTurn::default());
        }
        turns
            .last_mut()
            .expect("just added")
            .work
            .push(item.clone());
    }
    // The answer is what the turn ends on; anything said before more work is narration.
    for turn in &mut turns {
        if turn
            .work
            .last()
            .is_some_and(|last| last.assistant().is_some())
        {
            turn.answer = turn.work.pop();
        }
    }
    turns
}

/// What a chat is doing, as its pet sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatActivity {
    pub running: bool,
    pub waiting: bool,
    /// How its last turn ended, while that is unread.
    pub ended: Option<Attention>,
}

pub fn chat_activity(tab: &Tab) -> ChatActivity {
    ChatActivity {
        running: tab.running || tab.status == klein_wire::TabStatus::Starting,
        waiting: awaiting_approval(tab),
        ended: attention_of(tab).filter(|attention| !attention.is_waiting()),
    }
}

/// What a pet does, by its name in a pet's sheet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PetState {
    Waiting,
    Running,
    Failed,
    Review,
}

/// What a chat's pet shows beside it in the list, if anything: only chats working or needing you.
pub fn list_pet_state(running: bool, attention: Option<Attention>) -> Option<PetState> {
    match attention {
        Some(Attention::Approval | Attention::Question) => Some(PetState::Waiting),
        _ if running => Some(PetState::Running),
        Some(Attention::Failed) => Some(PetState::Failed),
        Some(Attention::Done) => Some(PetState::Review),
        _ => None,
    }
}

/// "Downloading 1.2.0, 43%", the same words in Settings and the toolbar's tooltip.
pub fn download_text(status: &UpdateStatus) -> String {
    let version = status.version.as_deref().unwrap_or("an update");
    match status.percent {
        // The whole file is here, and the installer is still checking it.
        Some(100.0) => format!("Preparing {version}\u{2026}"),
        Some(percent) => format!("Downloading {version}, {}%", js::number(percent)),
        None => format!("Downloading {version}\u{2026}"),
    }
}

/// Mobile access is on, but devices likely can't get in: waiting for Tailscale, or on a port they don't know.
pub fn mobile_attention(status: &MobileStatus) -> bool {
    status.waiting.is_some() || status.port_moved.is_some()
}

/// Mobile access status for the computer menu.
pub fn mobile_status_text(status: &MobileStatus) -> String {
    if !status.running {
        return format!(
            "Waiting for Tailscale: {}",
            status.waiting.as_deref().unwrap_or("not listening yet")
        );
    }
    if let Some(moved) = &status.port_moved {
        let port = js::number(moved.saved);
        return format!(
            "Port {port} is in use, so paired devices can't connect. Click for details."
        );
    }
    let connected = match status.phones.unwrap_or_default() {
        0.0 => "No device connected".to_owned(),
        1.0 => "1 device connected".to_owned(),
        devices => format!("{} devices connected", js::number(devices)),
    };
    let url = status
        .url
        .as_deref()
        .filter(|url| !url.is_empty())
        .map(|url| format!(" ({url})"));
    format!("On \u{b7} {connected}{}", url.unwrap_or_default())
}

/// The mark to show next to a model id, by its name in `brand-icons.tsx`. A model whose vendor can be read off the id
/// wins: on a router-style provider like Pi, Claude's burst says far more than the Pi mark does. Otherwise it's the
/// agent's own mark.
pub fn model_brand(provider: &ProviderId, model: Option<&str>) -> &'static str {
    let brands = [
        (
            re!(r"(?i)(^|[-/])(anthropic|claude|opus|sonnet|haiku|fable)"),
            "claude",
        ),
        (re!(r"(?i)(^|[-/])(openai|gpt|codex|o[134])"), "openai"),
        (re!(r"(?i)(^|[-/])(google|gemini)"), "gemini"),
    ];
    let of_model = model.and_then(|model| brands.iter().find(|(words, _)| words.is_match(model)));
    of_model.map_or_else(|| provider_brand(provider), |(_, brand)| brand)
}

/// The mark for the agent itself: the CLI you're talking to. An agent Klein doesn't know has none.
pub fn provider_brand(provider: &ProviderId) -> &'static str {
    match provider {
        ProviderId::Claude => "claude-code",
        ProviderId::Codex => "codex",
        ProviderId::Cursor => "cursor",
        ProviderId::Opencode => "opencode",
        ProviderId::Pi => "pi",
        ProviderId::Antigravity => "antigravity",
        _ => "",
    }
}

/// The mark people know an agent by: Claude's burst, not the CLI's.
pub fn agent_brand(agent: &ProviderId) -> &'static str {
    if *agent == ProviderId::Claude {
        "claude"
    } else {
        provider_brand(agent)
    }
}

/// A slash command Klein itself handles; anything else typed after `/` goes to the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuiltinCommand {
    pub name: &'static str,
    pub description: &'static str,
    /// Takes text after the name, e.g. `/mode ask`.
    pub argument: Option<&'static str>,
}

const fn builtin(
    name: &'static str,
    description: &'static str,
    argument: Option<&'static str>,
) -> BuiltinCommand {
    BuiltinCommand {
        name,
        description,
        argument,
    }
}

pub const BUILTINS: &[BuiltinCommand] = &[
    builtin("new", "Start a new chat", None),
    builtin(
        "clear",
        "Start over in a new chat with the same agent",
        None,
    ),
    builtin("fork", "Branch this conversation into a new chat", None),
    builtin(
        "side",
        "Ask about this chat without interrupting it",
        Some("[question]"),
    ),
    builtin("review", "Review and commit the changes", None),
    builtin("run", "Run a command in this folder", Some("[command]")),
    builtin(
        "checklist",
        "Open or plan a live checklist for this chat",
        Some("[goal]"),
    ),
    builtin("model", "Choose the agent and model", Some("[name]")),
    builtin(
        "mode",
        "Permission mode",
        Some("<just-looking|ask-first|auto|full-access>"),
    ),
    builtin("effort", "Reasoning effort", Some("<level|auto>")),
    builtin(
        "fast",
        "Toggle Codex Fast mode (may use more credits)",
        None,
    ),
    builtin("retry", "Run the last message again", None),
    builtin("settings", "Open settings", None),
];

/// The built-ins a new chat's page offers: the ones that need no conversation yet.
pub fn draft_builtins() -> impl Iterator<Item = &'static BuiltinCommand> {
    let early = [
        "new",
        "checklist",
        "model",
        "mode",
        "effort",
        "fast",
        "settings",
    ];
    BUILTINS
        .iter()
        .filter(move |command| early.contains(&command.name))
}

/// What a custom command goes by after `/`. One named like a built-in would never be reached, so it takes its source as
/// a namespace (`/project:review`).
pub fn custom_command_name(command: &CustomCommand, builtins: &[BuiltinCommand]) -> String {
    if builtins.iter().any(|builtin| builtin.name == command.name) {
        format!("{}:{}", command.source.as_str(), command.name)
    } else {
        command.name.clone()
    }
}
