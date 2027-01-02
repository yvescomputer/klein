//! `timeline.ts`: an agent's events folded into the chat's items.

use klein_wire::*;
use serde_json::Value;
use std::collections::HashSet;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};

use crate::items::IntoItem;
pub use crate::items::{
    AssistantItem, ChangesItem, Item, NoticeItem, OtherItem, PermissionItem, PlanItem,
    ReasoningItem, SteerItem, SubagentItem, Timeline, TimelineItem, ToolItem, UserItem, item,
};
use crate::js::{self, re};
use crate::saved_rows::keep_row;
use crate::shared::checklists::is_checklist_tool;
use crate::shared::sessions::session_gone;
use crate::shared::worktree_setup::{SetupPhase, asks_about_secrets, setup_message};
use crate::{events, time};

/// The failure code a remote session's mirror gives its turns when Klein lets go of the connection (Reconnect, a
/// removed server). The turns carry on on the server, and their output follows once the session is reattached.
pub const DETACHED: &str = "DETACHED";

/// Stands in for a secret answer: the timeline is saved to disk and copied into forks.
pub const SECRET_ANSWER: &str = "\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}";

/// A board keeps this many posts, the latest.
const MAX_POSTS: usize = 500;

/// A few letters nobody else drew: a live timeline can span several windows.
pub(crate) fn random_word() -> String {
    const LETTERS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    static DRAWN: AtomicU64 = AtomicU64::new(0);
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u64(DRAWN.fetch_add(1, Ordering::Relaxed));
    let mut left = hasher.finish();
    (0..11)
        .map(|_| {
            let letter = LETTERS[(left % 36) as usize] as char;
            left /= 36;
            letter
        })
        .collect()
}

pub fn next_id() -> String {
    static PAGE: LazyLock<String> = LazyLock::new(random_word);
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!(
        "item-{}-{}",
        *PAGE,
        COUNTER.fetch_add(1, Ordering::Relaxed) + 1
    )
}

// ---- saved timelines -----------------------------------------------------------

/// A message another thread sent, or Klein's report on threads, saved before messages kept who sent them: told apart
/// by the words Klein put on them then. `sent` (what the agent got) has the sending thread's id, when it's known.
pub fn legacy_origin(text: &str, sent: Option<&str>) -> Option<(String, MessageOrigin)> {
    let header = sent.and_then(|sent| {
        re!(r"^\[(Message from|This thread was started by) the agent in the Klein thread \u{201c}(.*?)\u{201d} \(id ([^)\s]+)\)")
            .captures(sent)
    });
    let chat_id = header.as_ref().map(|header| header[3].to_owned());
    if let Some(message) = re!(r"^From \u{201c}(.+?)\u{201d}:\n\n([\s\S]*)$").captures(text) {
        return Some((
            message[2].to_owned(),
            MessageOrigin {
                chat_id,
                title: message[1].to_owned(),
                report: None,
            },
        ));
    }
    // A thread's first message, from the agent that started it.
    if let Some(header) = header.filter(|header| &header[1] == "This thread was started by") {
        return Some((
            text.to_owned(),
            MessageOrigin {
                chat_id,
                title: header[2].to_owned(),
                report: None,
            },
        ));
    }
    let report = text
        .strip_prefix("Threads reported back:\n")
        .filter(|report| !report.is_empty())?;
    let lines: Vec<&str> = report
        .split('\n')
        .filter(|line| !js::is_blank(line))
        .collect();
    let title = match lines.as_slice() {
        [line] => re!(r"^\u{201c}(.+)\u{201d} ")
            .captures(line)
            .map(|found| found[1].to_owned()),
        _ => None,
    };
    let title = title.unwrap_or_else(|| format!("{} threads", lines.len()));
    Some((
        report.to_owned(),
        MessageOrigin {
            chat_id: None,
            title,
            report: Some(true),
        },
    ))
}

/// A saved timeline, made safe to render: unknown shapes dropped, ids re-minted so they can't collide with this run's
/// counter, and anything that was mid-flight when it was saved settled. `place` tells which row each value came from.
pub(crate) fn restore_rows(
    saved: &[Value],
    place: Option<&dyn Fn(usize) -> crate::saved_rows::Place>,
) -> Vec<Item> {
    let mut out = Vec::with_capacity(saved.len());
    for (at, value) in saved.iter().enumerate() {
        let Some(mut item) = TimelineItem::read(value) else {
            continue;
        };
        item.set_id(next_id());
        // A save names a subagent's steps by their place, so one that loses a step here is saved whole.
        let steady = match (&item, value.get("items")) {
            (TimelineItem::Subagent(card), Some(Value::Array(steps))) => {
                card.items.len() == steps.len()
            }
            _ => true,
        };
        let item = Arc::new(settled_restore(item));
        if let Some(place) = place.filter(|_| steady) {
            keep_row(&item, place(at));
        }
        out.push(item);
    }
    out
}

fn settled_restore(mut item: TimelineItem) -> TimelineItem {
    match &mut item {
        TimelineItem::User(user) if user.from.is_none() => {
            if let Some((text, from)) = legacy_origin(&user.text, None) {
                user.text = text;
                user.from = Some(from);
            }
        }
        TimelineItem::Assistant(AssistantItem { streaming, .. })
        | TimelineItem::Reasoning(ReasoningItem { streaming, .. }) => *streaming = false,
        TimelineItem::Tool(tool) if tool.status == RunStatus::Running => {
            tool.status = RunStatus::Canceled
        }
        TimelineItem::Subagent(card) => {
            let steps = card.items.iter().map(|step| {
                let mut step = (**step).clone();
                step.set_id(next_id());
                Arc::new(settled_restore(step))
            });
            card.items = steps.collect();
            if card.status == RunStatus::Running {
                card.status = RunStatus::Canceled;
            }
            card.state = None;
        }
        // How a setup still running when this was saved went is only in the Run panel now.
        TimelineItem::Notice(notice) => {
            if let Some(setup) = notice.setup.as_mut().filter(|setup| setup.running) {
                setup.running = false;
                (notice.level, notice.message) = setup_message(&setup.report, &SetupPhase::Unknown);
            }
        }
        // Approvals expire with the session. A message can still get a reply.
        TimelineItem::Permission(card) => {
            card.responding = None;
            if card.resolved.is_none() && card.reply_via_prompt != Some(true) {
                card.resolved = Some(TimelineItemPermissionResolved::Deny);
                card.expired = Some(true);
            }
        }
        _ => {}
    }
    item
}

pub fn restore_timeline(saved: &[Value]) -> Timeline {
    Timeline::new(restore_rows(saved, None))
}

// ---- cards Klein adds ------------------------------------------------------------

pub fn computer_prompt_id(prompt: &ComputerPrompt) -> &str {
    match prompt {
        ComputerPrompt::ServicePrompt(prompt) => match prompt {
            ServicePrompt::Access(ServicePromptAccess { id, .. })
            | ServicePrompt::Action(ServicePromptAction { id, .. })
            | ServicePrompt::Handoff(ServicePromptHandoff { id, .. })
            | ServicePrompt::Site(ServicePromptSite { id, .. })
            | ServicePrompt::Enable(ServicePromptEnable { id, .. }) => id,
            ServicePrompt::Unknown(value) => {
                value.get("id").and_then(Value::as_str).unwrap_or_default()
            }
        },
        ComputerPrompt::Screen(prompt) => &prompt.id,
        ComputerPrompt::Unknown(value) => {
            value.get("id").and_then(Value::as_str).unwrap_or_default()
        }
    }
}

pub fn computer_prompt_chat(prompt: &ComputerPrompt) -> &str {
    match prompt {
        ComputerPrompt::ServicePrompt(prompt) => match prompt {
            ServicePrompt::Access(ServicePromptAccess { chat_id, .. })
            | ServicePrompt::Action(ServicePromptAction { chat_id, .. })
            | ServicePrompt::Handoff(ServicePromptHandoff { chat_id, .. })
            | ServicePrompt::Site(ServicePromptSite { chat_id, .. })
            | ServicePrompt::Enable(ServicePromptEnable { chat_id, .. }) => chat_id,
            ServicePrompt::Unknown(value) => value
                .get("chatId")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        },
        ComputerPrompt::Screen(prompt) => &prompt.chat_id,
        ComputerPrompt::Unknown(value) => value
            .get("chatId")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    }
}

/// What a Klein Computer card asks, in one line (its title, and the notification's).
pub fn computer_prompt_title(prompt: &ComputerPrompt) -> String {
    match prompt {
        ComputerPrompt::ServicePrompt(ServicePrompt::Access(prompt)) => {
            let app = &prompt.app.name;
            if prompt.platform == Some(ServicePromptAccessPlatform::Macos) {
                format!("Let the agent use {app}?")
            } else if prompt.scope == AccessScope::Agent {
                format!("Let the agent use {app} on its own desktop?")
            } else {
                format!("Let the agent act in your {app} window (buttons and fields only)?")
            }
        }
        ComputerPrompt::ServicePrompt(ServicePrompt::Action(prompt)) => {
            let summary = &prompt.summary;
            format!(
                "{}?",
                summary.strip_suffix(['.', '?', '!']).unwrap_or(summary)
            )
        }
        ComputerPrompt::ServicePrompt(ServicePrompt::Handoff(prompt)) => {
            format!("Your turn: {}", prompt.reason)
        }
        ComputerPrompt::ServicePrompt(ServicePrompt::Enable(_)) => {
            "Turn on Klein Computer so the agent can use apps?".to_owned()
        }
        ComputerPrompt::ServicePrompt(ServicePrompt::Site(prompt)) => {
            format!("Let the agent use {} in your browser?", prompt.site)
        }
        ComputerPrompt::Screen(prompt) => {
            format!("Your turn on {}: {}", prompt.computer_name, prompt.reason)
        }
        ComputerPrompt::ServicePrompt(ServicePrompt::Unknown(_)) | ComputerPrompt::Unknown(_) => {
            String::new()
        }
    }
}

fn has_request(items: &[Item], id: &str) -> bool {
    items
        .iter()
        .any(|item| item.permission().is_some_and(|card| card.request.id == id))
}

/// A Klein Computer card, at the end of the chat's timeline.
pub fn add_computer_prompt(items: &Timeline, prompt: &ComputerPrompt) -> Timeline {
    let id = computer_prompt_id(prompt);
    if has_request(items, id) {
        return items.clone();
    }
    items.with_last(PermissionItem {
        id: next_id(),
        request: PermissionRequest {
            id: id.to_owned(),
            kind: PermissionKind::Other,
            title: computer_prompt_title(prompt),
            ..PermissionRequest::default()
        },
        computer: Some(prompt.clone()),
        ..PermissionItem::default()
    })
}

/// Settles a Klein Computer card. Its screenshot goes: the timeline is saved with the chat, and a settled card has no
/// need for it.
pub fn close_computer_prompt(
    items: &Timeline,
    prompt_id: &str,
    answer: TimelineItemPermissionAnswer,
) -> Timeline {
    items.map(|item| {
        let card = item.permission()?;
        if card.request.id != prompt_id || card.computer.is_none() || card.answer.is_some() {
            return None;
        }
        let mut card = card.clone();
        match &mut card.computer {
            Some(ComputerPrompt::ServicePrompt(ServicePrompt::Action(prompt))) => {
                prompt.preview = None
            }
            Some(ComputerPrompt::ServicePrompt(ServicePrompt::Handoff(prompt))) => {
                prompt.preview = None
            }
            _ => {}
        }
        let denied = matches!(
            answer,
            TimelineItemPermissionAnswer::Deny | TimelineItemPermissionAnswer::Closed
        );
        card.resolved = Some(if denied {
            TimelineItemPermissionResolved::Deny
        } else {
            TimelineItemPermissionResolved::Allow
        });
        card.answer = Some(answer.clone());
        Some(card.into())
    })
}

/// Put a turn's changes at the end of that turn: a report that lands after the next prompt already started (a queued
/// follow-up) still goes under its own reply. A repeat report for the same turn replaces the card in place.
pub fn add_changes(items: &Timeline, changes: &TurnChanges) -> Timeline {
    let card = |id: String, reverted: Option<bool>, cut: Option<Cut>| ChangesItem {
        id,
        turn_id: changes.turn_id.clone(),
        files: changes.files.clone(),
        more: changes.more,
        source: changes.source.as_str().into(),
        restorable: changes.restorable,
        reverted,
        cut,
    };
    let existing = items.iter().enumerate().find_map(|(at, item)| {
        Some((
            at,
            item.changes()
                .filter(|card| card.turn_id == changes.turn_id)?,
        ))
    });
    if let Some((at, old)) = existing {
        return items.with(at, card(old.id.clone(), old.reverted, old.cut.clone()));
    }
    let card = card(next_id(), None, None);
    let of_turn = |item: &Item| {
        item.user()
            .is_some_and(|user| user.turn_id.as_ref() == Some(&changes.turn_id))
    };
    let next_prompt = items.iter().position(of_turn).and_then(|prompt| {
        items[prompt + 1..]
            .iter()
            .position(|item| item.user().is_some())
            .map(|at| prompt + 1 + at)
    });
    let mut next = items.to_vec();
    next.insert(next_prompt.unwrap_or(items.len()), card.into_item());
    Timeline::new(next)
}

fn setup_phase(running: bool) -> SetupPhase {
    if running {
        SetupPhase::Running
    } else {
        SetupPhase::None
    }
}

/// The notice a chat in a new worktree opens with; `None` when its setup did nothing worth saying.
pub fn setup_notice(report: &WorktreeSetupReport) -> Option<TimelineItem> {
    let running = report.run_id.is_some();
    let (level, message) = setup_message(report, &setup_phase(running));
    (!message.is_empty()).then(|| {
        NoticeItem {
            id: next_id(),
            level,
            message,
            setup: Some(TimelineItemNoticeSetup {
                report: report.clone(),
                running,
                end: None,
            }),
            ..NoticeItem::default()
        }
        .into()
    })
}

/// How starting a worktree's setup command went.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SetupStarted {
    pub command: Option<String>,
    pub run_id: Option<String>,
    pub error: Option<String>,
}

/// The setup command started after the chat opened without it (once its project's settings allowed it): the notice
/// stops asking and says it runs.
pub fn started_setup(items: &Timeline, notice_id: &str, started: &SetupStarted) -> Timeline {
    items.map(|item| {
        let mut notice = item
            .notice()
            .filter(|notice| notice.id == notice_id && notice.setup.is_some())?
            .clone();
        let setup = notice.setup.as_mut()?;
        let report = &mut setup.report;
        report.untrusted = None;
        for (field, value) in [
            (&mut report.command, &started.command),
            (&mut report.run_id, &started.run_id),
            (&mut report.error, &started.error),
        ] {
            if value.is_some() {
                field.clone_from(value);
            }
        }
        setup.running = report.run_id.is_some();
        setup.end = None;
        (notice.level, notice.message) = setup_message(&setup.report, &setup_phase(setup.running));
        Some(notice.into())
    })
}

/// The user said whether files that look like secrets may go to `computer`: the notices that asked say so.
pub fn answered_secrets(
    items: &Timeline,
    computer: Option<&str>,
    answer: Option<WorktreeSetupReportWithheldAnswer>,
    error: Option<&str>,
) -> Timeline {
    items.map(|item| {
        let asks = |setup: &TimelineItemNoticeSetup| {
            setup.report.computer.as_deref() == computer && asks_about_secrets(&setup.report)
        };
        let mut notice = item
            .notice()
            .filter(|notice| notice.setup.as_ref().is_some_and(asks))?
            .clone();
        let setup = notice.setup.as_mut()?;
        let phase = match (&setup.end, setup.running) {
            (_, true) => SetupPhase::Running,
            (Some(end), _) => SetupPhase::Ended(Some(end.clone())),
            _ if setup.report.run_id.is_some() => SetupPhase::Unknown,
            _ => SetupPhase::None,
        };
        let withheld = setup.report.withheld.as_mut()?;
        withheld.answer.clone_from(&answer);
        withheld.error = error.map(str::to_owned);
        (notice.level, notice.message) = setup_message(&setup.report, &phase);
        Some(notice.into())
    })
}

/// A setup command ended: its notice says how, and stops spinning.
pub fn settle_setup(items: &Timeline, run_id: &str, end: &RunEnd) -> Timeline {
    items.map(|item| {
        let runs = |setup: &TimelineItemNoticeSetup| {
            setup.running && setup.report.run_id.as_deref() == Some(run_id)
        };
        let mut notice = item
            .notice()
            .filter(|notice| notice.setup.as_ref().is_some_and(runs))?
            .clone();
        let setup = notice.setup.as_mut()?;
        setup.running = false;
        setup.end = Some(end.clone());
        (notice.level, notice.message) =
            setup_message(&setup.report, &SetupPhase::Ended(Some(end.clone())));
        Some(notice.into())
    })
}

// ---- one change at a time ------------------------------------------------------------

/// What of a state's facts still holds in the next one.
#[derive(Clone, Copy, PartialEq)]
enum Keep {
    All,
    /// Everything but what the agents are doing.
    ButAgents,
    Nothing,
}

fn transition(from: &Timeline, items: Vec<Item>, at: usize, keep: Keep) -> Timeline {
    let meta = from
        .inner()
        .meta
        .get()
        .filter(|_| keep != Keep::Nothing)
        .map(|meta| match keep {
            Keep::ButAgents => Arc::new(TimelineMeta {
                subagent_version: next_version(),
                ..(**meta).clone()
            }),
            _ => meta.clone(),
        });
    from.next(items, at).with_meta(meta)
}

fn replace(from: &Timeline, at: usize, item: TimelineItem, keep: Keep) -> Timeline {
    let mut items = from.to_vec();
    items[at] = Arc::new(item);
    transition(from, items, at, keep)
}

fn append(from: &Timeline, item: impl Into<TimelineItem>, keep: Keep) -> Timeline {
    let mut items = Vec::with_capacity(from.len() + 1);
    items.extend_from_slice(from);
    items.push(Arc::new(item.into()));
    transition(from, items, from.len(), keep)
}

/// What an update makes of an item that was found. Each lives for one call, so its size doesn't matter.
#[allow(clippy::large_enum_variant)]
enum Update {
    Same,
    To(TimelineItem),
}

/// Update the newest item `find` takes. `None` when there is none.
fn update_last(
    items: &Timeline,
    keep: Keep,
    find: impl Fn(&TimelineItem) -> Option<Update>,
) -> Option<Timeline> {
    let (at, update) = items
        .iter()
        .enumerate()
        .rev()
        .find_map(|(at, item)| Some((at, find(item)?)))?;
    Some(match update {
        Update::Same => items.clone(),
        Update::To(item) => replace(items, at, item, keep),
    })
}

/// Where the bubble still streaming in the current turn is. The scan stops at the prompt that started the turn: a
/// bubble an earlier turn left open (its connection dropped mid-reply) must not swallow the new reply.
fn streaming_at(items: &Timeline, reasoning: bool) -> Option<usize> {
    for (at, item) in items.iter().enumerate().rev() {
        match &**item {
            TimelineItem::User(_) => return None,
            TimelineItem::Assistant(reply) if !reasoning && reply.streaming => return Some(at),
            TimelineItem::Reasoning(thought) if reasoning && thought.streaming => return Some(at),
            _ => {}
        }
    }
    None
}

fn added(text: &str, more: &str) -> String {
    let mut whole = String::with_capacity(text.len() + more.len());
    whole.push_str(text);
    whole.push_str(more);
    whole
}

/// Update the subagent card with the given id, wherever it nests. `None` when no card matches, so callers can fall
/// back.
fn update_subagent(
    items: &Timeline,
    sub_id: &str,
    keep: Keep,
    update: &mut dyn FnMut(&SubagentItem) -> Option<SubagentItem>,
) -> Option<Timeline> {
    for (at, item) in items.iter().enumerate().rev() {
        let Some(card) = item.subagent() else {
            continue;
        };
        if card.sub_id == sub_id {
            return Some(match update(card) {
                None => items.clone(),
                Some(card) => replace(items, at, card.into(), keep),
            });
        }
        if let Some(nested) = update_subagent(&card.items, sub_id, keep, update) {
            if nested.same(&card.items) {
                return Some(items.clone());
            }
            return Some(replace(
                items,
                at,
                SubagentItem {
                    items: nested,
                    ..card.clone()
                }
                .into(),
                keep,
            ));
        }
    }
    None
}

// ---- turns -------------------------------------------------------------------------

/// Stamp the just-finished turn's end time, and how it ended, onto the prompt that started it. A prompt seeded from
/// the transcript never ran here, so an error while idle leaves it alone; a retried prompt drops its old outcome.
fn end_turn(items: &Timeline, ended_at: f64, outcome: Option<TurnOutcome>) -> Timeline {
    let prompt = items
        .iter()
        .enumerate()
        .rev()
        .find_map(|(at, item)| Some((at, item.user()?)));
    match prompt {
        Some((at, user)) if user.turn_ended_at.is_none() && user.at.is_some() => items.with(
            at,
            UserItem {
                turn_ended_at: Some(ended_at),
                turn_outcome: outcome,
                ..user.clone()
            },
        ),
        _ => items.clone(),
    }
}

/// The agent took up work nobody prompted (a background agent reported back while it was idle): the last prompt's work
/// goes on, and ends with that turn.
pub fn reopen_turn(items: &Timeline) -> Timeline {
    let prompt = items
        .iter()
        .enumerate()
        .rev()
        .find_map(|(at, item)| Some((at, item.user()?)));
    match prompt {
        Some((at, user)) if user.turn_ended_at.is_some() && user.at.is_some() => items.with(
            at,
            UserItem {
                turn_ended_at: None,
                turn_outcome: None,
                ..user.clone()
            },
        ),
        _ => items.clone(),
    }
}

/// Why a turn that hit a limit stopped, in Claude's words where it gave them.
fn limit_message(raw: Option<&Value>) -> &'static str {
    let said = |key: &str| {
        raw.and_then(|raw| raw.get(key))
            .filter(|value| !value.is_null())
            .map(js::string_of)
            .unwrap_or_default()
    };
    let reason = format!("{} {}", said("terminal_reason"), said("subtype"));
    if reason.contains("max_turns") {
        "Stopped: the agent hit its turn limit."
    } else if reason.contains("budget") {
        "Stopped: the agent ran out of budget."
    } else if reason.contains("prompt_too_long") || reason.contains("blocking_limit") {
        "Stopped: the context is full."
    } else {
        "Stopped: the agent hit a limit before finishing."
    }
}

/// The event stream stopped mid-turn (the connection dropped, the agent died): nothing more will arrive for what is
/// open, so stop it animating. The turn's end time is left unknown rather than guessed.
pub fn settle_timeline(items: &Timeline, at: f64) -> Timeline {
    close_streams(items, at, false)
}

/// End of turn: close streaming bubbles and settle still-running tools and subagents, all the way down. A background
/// subagent keeps running: it reports back on its own, after the turn that started it, unless the whole session is over
/// (`background`); it is marked so its card follows the reply.
fn close_streams(items: &Timeline, ended_at: f64, background: bool) -> Timeline {
    let mut out: Option<(usize, Vec<Item>)> = None;
    for (at, item) in items.iter().enumerate() {
        let next: Option<TimelineItem> = match &**item {
            TimelineItem::Assistant(reply) if reply.streaming => Some(
                AssistantItem {
                    streaming: false,
                    ..reply.clone()
                }
                .into(),
            ),
            TimelineItem::Reasoning(thought) if thought.streaming => Some(
                ReasoningItem {
                    streaming: false,
                    ..thought.clone()
                }
                .into(),
            ),
            TimelineItem::Tool(tool) if tool.status == RunStatus::Running => Some(
                ToolItem {
                    status: RunStatus::Canceled,
                    ..tool.clone()
                }
                .into(),
            ),
            TimelineItem::Subagent(card) => {
                let running = card.status == RunStatus::Running;
                if background || !(running && card.background == Some(true)) {
                    let steps = close_streams(&card.items, ended_at, background);
                    if running {
                        Some(
                            SubagentItem {
                                status: RunStatus::Canceled,
                                ended_at: Some(ended_at),
                                items: steps,
                                ..card.clone()
                            }
                            .into(),
                        )
                    } else if steps.same(&card.items) {
                        None
                    } else {
                        Some(
                            SubagentItem {
                                items: steps,
                                ..card.clone()
                            }
                            .into(),
                        )
                    }
                } else if card.outlived_turn != Some(true) {
                    Some(
                        SubagentItem {
                            outlived_turn: Some(true),
                            ..card.clone()
                        }
                        .into(),
                    )
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(next) = next {
            out.get_or_insert_with(|| (at, items.to_vec())).1[at] = Arc::new(next);
        }
    }
    match out {
        Some((first, next)) => transition(items, next, first, Keep::Nothing),
        None => items.clone(),
    }
}

/// Settle a turn whose end never arrived, e.g. one that kept running on a server the session is no longer attached to.
pub fn settle_turn(items: &Timeline, at: f64) -> Timeline {
    end_turn(&close_streams(items, at, false), at, None)
}

/// A patch can start before it knows what it touches (Codex streams a fileChange's changes after the item starts); the
/// settled item has them.
fn settled_changes(tool: &ToolItem, result: Option<&Value>) -> Option<Value> {
    if tool.tool_kind != ToolKind::FileEdit {
        return None;
    }
    let changes = result?.get("changes")?;
    if changes.as_array()?.is_empty() {
        return None;
    }
    let mut input = tool.input.clone();
    input
        .as_object_mut()?
        .insert("changes".to_owned(), changes.clone());
    Some(input)
}

/// One failure, one row: providers can report the same error twice (as the session's and as the turn's), so a repeat
/// updates the row it repeats. Only the same turn's, or a session error's from outside any turn: a retried turn that
/// fails the same way gets its own row, or Retry would look dead.
fn add_error(
    items: &Timeline,
    error: &ErrorInfo,
    retryable: bool,
    turn_id: Option<&str>,
) -> Timeline {
    let last = items.last().and_then(|item| item.notice()).filter(|last| {
        last.level == TimelineItemNoticeLevel::Error
            && last.message == error.message
            && (last.turn_id.as_deref() == turn_id
                || (last.turn_id.is_none() && last.retryable != Some(true)))
    });
    let mut notice = last.cloned().unwrap_or_else(|| NoticeItem {
        id: next_id(),
        level: TimelineItemNoticeLevel::Error,
        message: error.message.clone(),
        ..NoticeItem::default()
    });
    if retryable {
        notice.retryable = Some(true);
    }
    if turn_id.is_some() {
        notice.turn_id = turn_id.map(str::to_owned);
    }
    if error.code.is_some() {
        notice.code.clone_from(&error.code);
    }
    match last {
        Some(_) => items.with(items.len() - 1, notice),
        None => items.with_last(notice),
    }
}

// ---- approvals and questions ------------------------------------------------------------

/// Replace the plain-text fallback, including any streamed copy, with one question card.
pub fn add_codex_questions(items: &Timeline, request: &PermissionRequest) -> Timeline {
    if has_request(items, &request.id) {
        return items.clone();
    }
    let card = PermissionItem {
        id: next_id(),
        reply_via_prompt: Some(true),
        request: request.clone(),
        ..PermissionItem::default()
    };
    match streaming_at(items, false) {
        Some(at) => replace(items, at, card.into(), Keep::Nothing),
        None => append(items, card, Keep::Nothing),
    }
}

/// What goes to Codex for its questions, and what the chat shows for it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionReply {
    pub text: String,
    pub shown: String,
}

/// Codex's desktop reply format associates each answer with its question, even after more work. An error is what to
/// tell the user.
pub fn codex_question_reply(
    request: &PermissionRequest,
    answers: Option<&Map<Vec<String>>>,
) -> Result<QuestionReply, &'static str> {
    let mut replies = Vec::new();
    let mut shown = Vec::new();
    for question in request.questions.iter().flatten() {
        let answer = answers.and_then(|answers| answers.get(&question.id)?.first());
        let answer = answer
            .filter(|answer| !js::is_blank(answer))
            .ok_or("Answer every question before sending.")?;
        replies.push(serde_json::json!({ "question": question.question, "answer": answer }));
        shown.push(answer.as_str());
    }
    Ok(QuestionReply {
        text: format!(
            "<send_user_message_question_reply>\n{}\n</send_user_message_question_reply>",
            Value::Array(replies)
        ),
        shown: shown.join("\n"),
    })
}

/// What an answer changes on an open card; `None` leaves a field as it is.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PermissionUpdate {
    pub resolved: Option<TimelineItemPermissionResolved>,
    pub scope: Option<TimelineItemPermissionScope>,
    pub answers: Option<Map<Vec<String>>>,
    /// The card loses the one it had either way.
    pub responding: Option<bool>,
    pub expired: Option<bool>,
}

/// Settle the newest open card for a request. Ids can repeat (Codex restarts them with each process), so a card that
/// was already answered never flips. With `in_flight`, only the card an answer is already on its way for, so a late
/// reply can't settle a newer card that reuses the id.
pub fn resolve_permission(
    items: &Timeline,
    request_id: &str,
    update: &PermissionUpdate,
    in_flight: bool,
) -> Timeline {
    update_last(items, Keep::Nothing, |item| {
        let card = item.permission().filter(|card| {
            card.request.id == request_id
                && card.resolved.is_none()
                && (!in_flight || card.responding == Some(true))
        })?;
        let update = update.clone();
        let answers = update.answers.map(|answers| mask_secrets(card, answers));
        let card = card.clone();
        Some(Update::To(
            PermissionItem {
                resolved: update.resolved,
                scope: update.scope.or(card.scope),
                answers: answers.or(card.answers),
                responding: update.responding,
                expired: update.expired.or(card.expired),
                ..card
            }
            .into(),
        ))
    })
    .unwrap_or_else(|| items.clone())
}

fn mask_secrets(card: &PermissionItem, mut answers: Map<Vec<String>>) -> Map<Vec<String>> {
    for question in card
        .request
        .questions
        .iter()
        .flatten()
        .filter(|question| question.secret == Some(true))
    {
        if let Some(answer) = answers.get_mut(&question.id) {
            *answer = vec![SECRET_ANSWER.to_owned()];
        }
    }
    answers
}

/// Settles every open card. Successful turns can leave non-blocking questions open for a follow-up (`keep_async`).
pub fn expire_permissions(items: &Timeline, keep_async: bool) -> Timeline {
    items.map(|item| {
        let card = item.permission().filter(|card| card.resolved.is_none())?;
        if keep_async && card.reply_via_prompt == Some(true) {
            return None;
        }
        Some(
            PermissionItem {
                responding: None,
                resolved: Some(TimelineItemPermissionResolved::Deny),
                expired: Some(true),
                ..card.clone()
            }
            .into(),
        )
    })
}

// ---- facts about a timeline -----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TurnEnd {
    Done,
    Failed,
    Stopped,
}

/// What the app, the sidebar and the chat ask of a timeline, read once and carried along while tokens stream in, so
/// nobody rescans a long timeline on every frame.
#[derive(Debug, Clone)]
pub struct TimelineMeta {
    /// The newest card still waiting on the user.
    pub pending_permission: Option<Item>,
    pub open_permission_ids: Vec<String>,
    pub running_subagents: usize,
    pub has_subagents: bool,
    /// Bumped only when a subagent item is added or updated (not on top-level streaming deltas).
    pub subagent_version: u64,
    pub last_turn_end: TurnEnd,
    pub prompt_history: Vec<String>,
    pub latest_changes_id: Option<String>,
    pub restorable_user_ids: HashSet<String>,
}

fn next_version() -> u64 {
    static VERSION: AtomicU64 = AtomicU64::new(1);
    VERSION.fetch_add(1, Ordering::Relaxed) + 1
}

/// A run of agents counts as the ones at work in it, and as itself while there are none.
fn running_subagents(items: &[Item]) -> usize {
    let cards = items.iter().filter_map(|item| item.subagent());
    cards
        .map(|card| {
            let inside = running_subagents(&card.items);
            let own =
                card.status == RunStatus::Running && (card.workflow.is_none() || inside == 0);
            inside + usize::from(own)
        })
        .sum()
}

impl Timeline {
    pub fn meta(&self) -> &TimelineMeta {
        self.inner().meta.get_or_init(|| Arc::new(read_meta(self)))
    }
}

fn read_meta(items: &Timeline) -> TimelineMeta {
    let mut meta = TimelineMeta {
        pending_permission: None,
        open_permission_ids: Vec::new(),
        running_subagents: running_subagents(items),
        has_subagents: false,
        subagent_version: next_version(),
        last_turn_end: TurnEnd::Done,
        prompt_history: Vec::new(),
        latest_changes_id: None,
        restorable_user_ids: HashSet::new(),
    };
    let said = |text: &String, history: &mut Vec<String>| {
        if !js::is_blank(text) && history.last() != Some(text) {
            history.push(text.clone());
        }
    };
    for item in items.iter() {
        match &**item {
            TimelineItem::Permission(card) if card.resolved.is_none() => {
                meta.pending_permission = Some(item.clone());
                meta.open_permission_ids.push(card.request.id.clone());
            }
            TimelineItem::Subagent(_) => meta.has_subagents = true,
            TimelineItem::User(user) => {
                said(&user.text, &mut meta.prompt_history);
                if user.turn_ended_at.is_some() {
                    meta.last_turn_end = match user.turn_outcome {
                        Some(TurnOutcome::Failed) => TurnEnd::Failed,
                        Some(_) => TurnEnd::Stopped,
                        None => TurnEnd::Done,
                    };
                }
            }
            TimelineItem::Steer(steer) => said(&steer.text, &mut meta.prompt_history),
            TimelineItem::Changes(card) => meta.latest_changes_id = Some(card.id.clone()),
            _ => {}
        }
    }
    let mut later = false;
    for item in items.iter().rev() {
        match &**item {
            TimelineItem::Changes(card) => later |= card.restorable && card.reverted != Some(true),
            TimelineItem::User(user) if later => {
                meta.restorable_user_ids.insert(user.id.clone());
            }
            _ => {}
        }
    }
    meta
}

/// The newest card still waiting on the user, if any.
pub fn pending_permission(items: &Timeline) -> Option<&PermissionItem> {
    items
        .meta()
        .pending_permission
        .as_deref()
        .and_then(TimelineItem::permission)
}

// ---- events ---------------------------------------------------------------------------------

/// Whether `next` goes on the same message, thought or tool output `event` started.
pub(crate) fn goes_on(event: &AgentEvent, next: &AgentEvent) -> bool {
    let same_kind = match (event, next) {
        (AgentEvent::MessageDelta(_), AgentEvent::MessageDelta(_))
        | (AgentEvent::ReasoningDelta(_), AgentEvent::ReasoningDelta(_)) => true,
        (AgentEvent::ToolOutput(a), AgentEvent::ToolOutput(b)) => a.tool_id == b.tool_id,
        _ => false,
    };
    same_kind
        && events::subagent_id(event) == events::subagent_id(next)
        && events::turn_id(event) == events::turn_id(next)
}

/// Several deltas of one text as one.
pub(crate) fn merged<'a>(
    mut first: AgentEvent,
    rest: impl Iterator<Item = &'a AgentEvent>,
) -> AgentEvent {
    let text = match &mut first {
        AgentEvent::MessageDelta(event) => &mut event.text,
        AgentEvent::ReasoningDelta(event) => &mut event.text,
        AgentEvent::ToolOutput(event) => &mut event.chunk,
        _ => return first,
    };
    for event in rest {
        text.push_str(match event {
            AgentEvent::MessageDelta(event) => &event.text,
            AgentEvent::ReasoningDelta(event) => &event.text,
            AgentEvent::ToolOutput(event) => &event.chunk,
            _ => "",
        });
    }
    first
}

/// Merge consecutive streaming deltas of one text, so folding a burst of tokens copies the timeline once instead of
/// once per token.
pub fn coalesce_agent_events(all: &[AgentEvent]) -> Vec<AgentEvent> {
    let runs = all.chunk_by(goes_on);
    runs.map(|run| merged(run[0].clone(), run[1..].iter()))
        .collect()
}

/// Fold a batch of events into the timeline.
pub fn apply_events(items: &Timeline, all: &[AgentEvent]) -> Timeline {
    match all {
        [] => items.clone(),
        [event] => apply_event(items, event),
        _ => coalesce_agent_events(all)
            .iter()
            .fold(items.clone(), |items, event| apply_event(&items, event)),
    }
}

/// Whether an event changes nothing `TimelineMeta` tells at the level it lands on.
fn keeps_meta(event: &AgentEvent) -> bool {
    matches!(
        event,
        AgentEvent::MessageDelta(_)
            | AgentEvent::MessageCompleted(_)
            | AgentEvent::ReasoningDelta(_)
            | AgentEvent::ReasoningCompleted(_)
            | AgentEvent::ToolStarted(_)
            | AgentEvent::ToolOutput(_)
            | AgentEvent::ToolCompleted(_)
            | AgentEvent::ChecklistUpdated(_)
            | AgentEvent::Notice(_)
    )
}

/// Fold one event into the timeline.
pub fn apply_event(items: &Timeline, event: &AgentEvent) -> Timeline {
    if let Some(event) = events::mended(event) {
        return apply_event(items, &event);
    }
    // An event scoped to a subagent folds into that card's own timeline. When the card is missing (e.g. the session was
    // resumed mid-run), treat the event as top-level rather than dropping it.
    if let Some(subagent) = events::subagent_id(event) {
        if let AgentEvent::WorkflowMessage(event) = event {
            return post(items, subagent, event);
        }
        let keep = if keeps_meta(event) {
            Keep::ButAgents
        } else {
            Keep::Nothing
        };
        let scoped = update_subagent(items, subagent, keep, &mut |card| {
            let steps = fold(&card.items, event, true);
            (!steps.same(&card.items)).then(|| SubagentItem {
                items: steps,
                ..card.clone()
            })
        });
        if let Some(next) = scoped {
            return next;
        }
    }
    fold(items, event, false)
}

/// `nested` is set while folding into a subagent's own timeline.
fn fold(items: &Timeline, event: &AgentEvent, nested: bool) -> Timeline {
    match event {
        AgentEvent::MessageDelta(event) => {
            match streaming_at(items, false).map(|at| (at, items[at].assistant())) {
                Some((_, Some(_))) if event.text.is_empty() => items.clone(),
                Some((at, Some(reply))) => {
                    let text = added(&reply.text, &event.text);
                    let reply = AssistantItem {
                        id: reply.id.clone(),
                        text,
                        streaming: true,
                        summary: reply.summary.clone(),
                    };
                    replace(items, at, reply.into(), Keep::All)
                }
                _ => append(items, reply_of(&event.text, true), Keep::All),
            }
        }
        AgentEvent::MessageCompleted(event) => {
            match streaming_at(items, false).map(|at| (at, items[at].assistant())) {
                Some((at, Some(reply))) => {
                    let text = if event.text.is_empty() {
                        &reply.text
                    } else {
                        &event.text
                    };
                    let reply = AssistantItem {
                        text: text.clone(),
                        streaming: false,
                        ..reply.clone()
                    };
                    replace(items, at, reply.into(), Keep::All)
                }
                _ if event.text.is_empty() => items.clone(),
                _ => append(items, reply_of(&event.text, false), Keep::All),
            }
        }
        AgentEvent::ReasoningDelta(event) => {
            match streaming_at(items, true).map(|at| (at, items[at].reasoning())) {
                Some((_, Some(_))) if event.text.is_empty() => items.clone(),
                Some((at, Some(thought))) => {
                    let text = added(&thought.text, &event.text);
                    let thought = ReasoningItem {
                        id: thought.id.clone(),
                        text,
                        streaming: true,
                    };
                    replace(items, at, thought.into(), Keep::All)
                }
                _ => append(items, thought_of(&event.text, true), Keep::All),
            }
        }
        AgentEvent::ReasoningCompleted(event) => {
            match streaming_at(items, true).map(|at| (at, items[at].reasoning())) {
                Some((at, Some(thought))) => {
                    let text = event.text.as_ref().unwrap_or(&thought.text).clone();
                    replace(
                        items,
                        at,
                        ReasoningItem {
                            text,
                            streaming: false,
                            ..thought.clone()
                        }
                        .into(),
                        Keep::All,
                    )
                }
                // Some providers emit only a completed reasoning block, with no deltas.
                _ => match event.text.as_deref().filter(|text| !text.is_empty()) {
                    Some(text) => append(items, thought_of(text, false), Keep::All),
                    None => items.clone(),
                },
            }
        }
        AgentEvent::ToolStarted(event) => {
            let tool = &event.tool;
            // A subagent's checklist isn't shown anywhere else, so only the top level hides these.
            if !nested && is_checklist_tool(&tool.name) {
                return items.clone();
            }
            let item = ToolItem {
                id: next_id(),
                tool_id: tool.id.clone(),
                name: tool.name.clone(),
                tool_kind: tool.kind.clone(),
                title: tool.title.clone(),
                input: tool.input.clone(),
                output: String::new(),
                status: RunStatus::Running,
                cut: None,
            };
            append(items, item, Keep::All)
        }
        AgentEvent::ToolOutput(event) => update_last(items, Keep::All, |item| {
            let tool = item.tool().filter(|tool| tool.tool_id == event.tool_id)?;
            if event.chunk.is_empty() {
                return Some(Update::Same);
            }
            Some(Update::To(
                ToolItem {
                    output: added(&tool.output, &event.chunk),
                    ..tool.clone()
                }
                .into(),
            ))
        })
        .unwrap_or_else(|| items.clone()),
        AgentEvent::ToolCompleted(event) => update_last(items, Keep::All, |item| {
            let mut tool = item
                .tool()
                .filter(|tool| tool.tool_id == event.tool_id)?
                .clone();
            tool.status = event.outcome.as_str().into();
            if let Some(input) = settled_changes(&tool, event.result.as_ref()) {
                tool.input = input;
            }
            Some(Update::To(tool.into()))
        })
        .unwrap_or_else(|| items.clone()),
        AgentEvent::SubagentStarted(event) => {
            let info = &event.subagent;
            // When the subagent is a tool call under the same id, the card stands in for that call's row.
            let is_call = |item: &Item| item.tool().is_some_and(|tool| tool.tool_id == info.id);
            let rest = if items.iter().any(is_call) {
                items
                    .iter()
                    .filter(|item| !is_call(item))
                    .cloned()
                    .collect()
            } else {
                items.clone()
            };
            // Providers can announce the same subagent twice (Claude: the Agent tool call, then task_started); merge
            // into the existing card instead of creating a duplicate.
            let merged = update_subagent(&rest, &info.id, Keep::Nothing, &mut |card| {
                // Announced again after it ended: a resumed session's swarm went on.
                let again = card.ended_at.is_some_and(|ended| event.timestamp > ended);
                let state = event
                    .state
                    .as_ref()
                    .or(again.then_some(&SubagentState::Running));
                Some(told(with_state(card, state, event.timestamp), info))
            });
            merged.unwrap_or_else(|| {
                rest.with_last(SubagentItem {
                    state: event.state.as_ref().and_then(idle),
                    status: RunStatus::Running,
                    ..card_of(info, event.timestamp)
                })
            })
        }
        AgentEvent::SubagentUpdated(event) => {
            let updated = update_subagent(items, &event.subagent.id, Keep::Nothing, &mut |card| {
                let card = with_state(card, event.state.as_ref(), event.timestamp);
                let mut card = told(card, &event.subagent);
                if let Some(usage) = &event.usage {
                    let before = card.usage.unwrap_or_default();
                    card.usage = Some(TimelineItemSubagentUsage {
                        tokens: usage.tokens.or(before.tokens),
                        tool_calls: usage.tool_calls.or(before.tool_calls),
                    });
                }
                Some(card)
            });
            // One whose card is gone has nowhere to say it: its report still comes.
            updated.unwrap_or_else(|| items.clone())
        }
        AgentEvent::SubagentCompleted(event) => {
            let status = RunStatus::from(event.outcome.as_str());
            let settled = update_subagent(items, &event.subagent.id, Keep::Nothing, &mut |card| {
                Some(SubagentItem {
                    status: status.clone(),
                    ended_at: Some(event.timestamp),
                    summary: event.summary.clone().or_else(|| card.summary.clone()),
                    state: None,
                    ..card.clone()
                })
            });
            // A background agent can report back after a reload lost its card; the report still belongs in the chat.
            settled.unwrap_or_else(|| {
                items.with_last(SubagentItem {
                    status: status.clone(),
                    ended_at: Some(event.timestamp),
                    summary: event.summary.clone(),
                    ..card_of(&event.subagent, event.timestamp)
                })
            })
        }
        AgentEvent::ChecklistUpdated(event) => {
            let step = |item: &ChecklistItem| TimelineItemPlanStep {
                text: item.text.clone(),
                status: item.status.clone(),
            };
            let steps = event.items.iter().map(step).collect();
            // Update this turn's plan; an earlier turn's stays as it was.
            let this_turn = items
                .iter()
                .enumerate()
                .rev()
                .take_while(|(_, item)| item.user().is_none());
            let plan = this_turn
                .filter_map(|(at, item)| Some((at, item.plan()?)))
                .next();
            match plan {
                Some((at, plan)) => replace(
                    items,
                    at,
                    PlanItem {
                        id: plan.id.clone(),
                        steps,
                    }
                    .into(),
                    Keep::All,
                ),
                None => append(
                    items,
                    PlanItem {
                        id: next_id(),
                        steps,
                    },
                    Keep::All,
                ),
            }
        }
        AgentEvent::PermissionRequested(event) => {
            // A reattach re-announces requests still pending; the card may be here already. Only an open one: a
            // restarted agent reuses settled ids.
            if items.meta().open_permission_ids.contains(&event.request.id) {
                return items.clone();
            }
            let card = PermissionItem {
                id: next_id(),
                request: event.request.clone(),
                ..PermissionItem::default()
            };
            append(items, card, Keep::Nothing)
        }
        AgentEvent::PermissionResolved(event) => {
            // Withdrawn by the agent before anyone answered, like a card its turn left behind.
            let update = if event.behavior == AgentEventPermissionResolvedBehavior::Canceled {
                PermissionUpdate {
                    resolved: Some(TimelineItemPermissionResolved::Deny),
                    expired: Some(true),
                    ..PermissionUpdate::default()
                }
            } else {
                PermissionUpdate {
                    resolved: Some(event.behavior.as_str().into()),
                    scope: event.scope.as_ref().map(|scope| scope.as_str().into()),
                    answers: event.answers.clone(),
                    ..PermissionUpdate::default()
                }
            };
            resolve_permission(items, &event.request_id, &update, false)
        }
        AgentEvent::TurnCompleted(event) => {
            let reason = &event.result.stop_reason;
            let outcome = match reason {
                StopReason::Interrupted => Some(TurnOutcome::Interrupted),
                StopReason::Limit => Some(TurnOutcome::Limit),
                _ => None,
            };
            let expired = expire_permissions(items, *reason == StopReason::Completed);
            let ended = end_turn(
                &close_streams(&expired, event.timestamp, false),
                event.timestamp,
                outcome,
            );
            // Cut short by a limit, the reply can read like a finished one.
            if *reason != StopReason::Limit {
                return ended;
            }
            let said = event.result.stop_detail.clone();
            ended.with_last(NoticeItem {
                id: next_id(),
                level: TimelineItemNoticeLevel::Warning,
                message: said
                    .unwrap_or_else(|| limit_message(event.result.raw.as_ref()).to_owned()),
                // Only where going on can help: not into a full context or a spent budget.
                continuable: (event.result.stop_continuable == Some(true)).then_some(true),
                ..NoticeItem::default()
            })
        }
        AgentEvent::TurnFailed(event) => {
            // A queued prompt that was cancelled never ran, and a detached turn is still running on its server; either
            // way the running turn is untouched.
            if matches!(
                event.error.code.as_deref(),
                Some("QUEUE_CANCELED" | DETACHED)
            ) {
                return items.clone();
            }
            let closed = close_streams(&expire_permissions(items, false), event.timestamp, false);
            let ended = end_turn(&closed, event.timestamp, Some(TurnOutcome::Failed));
            add_error(&ended, &event.error, true, event.turn_id.as_deref())
        }
        // Background agents die with the session that ran them.
        AgentEvent::SessionEnded(event) => {
            close_streams(&expire_permissions(items, false), event.timestamp, true)
        }
        AgentEvent::SessionError(event) => {
            let closed = close_streams(items, event.timestamp, false);
            // The ended bar says the session is gone and offers a new one; the raw error adds only its id.
            if session_gone(&event.error.message) {
                return end_turn(&closed, event.timestamp, None);
            }
            // Cards stay open: a session error can leave the agent still waiting on one. Its turn's end, or the
            // session's, settles them.
            let ended = end_turn(&closed, event.timestamp, Some(TurnOutcome::Failed));
            add_error(&ended, &event.error, false, event.turn_id.as_deref())
        }
        AgentEvent::Notice(event) => {
            let mut notice = NoticeItem {
                level: event.level.as_str().into(),
                message: event.message.clone(),
                key: event.key.clone(),
                mcp: event.mcp.as_ref().map(|problem| problem.server.clone()),
                account_switch: event.account_switch.clone().map(|switch| {
                    TimelineItemNoticeAccountSwitch {
                        from: switch.from,
                        to: switch.to,
                        reason: switch.reason,
                        resets_at: switch.resets_at,
                        provider: event.provider.clone(),
                    }
                }),
                ..NoticeItem::default()
            };
            // Only within this turn: an older turn's status stays where it was.
            let this_turn = items
                .iter()
                .enumerate()
                .rev()
                .take_while(|(_, item)| item.user().is_none());
            let same = event.key.as_ref().and_then(|key| {
                this_turn
                    .filter_map(|(at, item)| Some((at, item.notice()?)))
                    .find(|(_, notice)| notice.key.as_ref() == Some(key))
            });
            match same {
                Some((at, old)) => {
                    notice.id.clone_from(&old.id);
                    replace(items, at, notice.into(), Keep::All)
                }
                None => {
                    notice.id = next_id();
                    append(items, notice, Keep::All)
                }
            }
        }
        _ => items.clone(),
    }
}

fn reply_of(text: &str, streaming: bool) -> AssistantItem {
    AssistantItem {
        id: next_id(),
        text: text.to_owned(),
        streaming,
        summary: None,
    }
}

fn thought_of(text: &str, streaming: bool) -> ReasoningItem {
    ReasoningItem {
        id: next_id(),
        text: text.to_owned(),
        streaming,
    }
}

fn card_of(info: &SubagentInfo, at: f64) -> SubagentItem {
    let card = SubagentItem {
        id: next_id(),
        sub_id: info.id.clone(),
        native: info.native,
        started_at: at,
        ..SubagentItem::default()
    };
    told(card, info)
}

/// The card with what an event says about its agent.
fn told(mut card: SubagentItem, info: &SubagentInfo) -> SubagentItem {
    fn put<T: Clone>(field: &mut Option<T>, says: &Option<T>) {
        if says.is_some() {
            field.clone_from(says);
        }
    }
    put(&mut card.name, &info.name);
    put(&mut card.task, &info.task);
    put(&mut card.workflow, &info.workflow);
    put(&mut card.phase, &info.phase);
    put(&mut card.model, &info.model);
    if info.background == Some(true) {
        card.background = Some(true);
    }
    if let Some(kind) = &info.kind {
        card.agent_kind = Some(kind.as_str().into());
    }
    card
}

/// The state of an agent that isn't at work, though it hasn't ended.
fn idle(state: &SubagentState) -> Option<TimelineItemSubagentState> {
    (*state != SubagentState::Running).then(|| state.as_str().into())
}

/// An agent that is at `state` from `at` on. One that had ended is at work again, its time going on from where it stopped.
fn with_state(card: &SubagentItem, state: Option<&SubagentState>, at: f64) -> SubagentItem {
    let card = card.clone();
    let Some(state) = state else { return card };
    let working = *state == SubagentState::Running;
    if card.status != RunStatus::Running {
        if !working {
            return card;
        }
        let took = (card.ended_at.unwrap_or(at) - card.started_at).max(0.0);
        return SubagentItem {
            status: RunStatus::Running,
            started_at: at - took,
            ended_at: None,
            outlived_turn: None,
            state: None,
            ..card
        };
    }
    let begins = working && card.state == Some(TimelineItemSubagentState::Queued);
    SubagentItem {
        state: idle(state),
        started_at: if begins { at } else { card.started_at },
        ..card
    }
}

/// Puts what an agent told the others on the board of its run. News of a run that isn't here is no one's.
fn post(items: &Timeline, run: &str, event: &AgentEventWorkflowMessage) -> Timeline {
    let posted = update_subagent(items, run, Keep::ButAgents, &mut |card| {
        let mut posts = card.posts.clone().unwrap_or_default();
        posts.push(WorkflowPost {
            author: event.author.clone(),
            text: event.text.clone(),
            at: event.at,
            brief: (event.brief == Some(true)).then_some(true),
        });
        posts.drain(..posts.len().saturating_sub(MAX_POSTS));
        Some(SubagentItem {
            posts: Some(posts),
            ..card.clone()
        })
    });
    posted.unwrap_or_else(|| items.clone())
}

/// `settle_timeline` as of now.
pub fn settle_timeline_now(items: &Timeline) -> Timeline {
    settle_timeline(items, time::now())
}
