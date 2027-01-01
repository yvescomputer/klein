//! The pure helpers of `app.tsx` and `sites.tsx` around a tab: a started session taking it over, and the notices and
//! question cards Klein itself puts in a chat.

use klein_wire::{
    ChatComputerState, ChatSummary, ComputerState, PermissionKind, PermissionRequest, Project,
    SiteQuestion, StartSessionResult, TabExecution, TabStatus, TabSteering,
    TimelineItemNoticeLevel, TimelineItemPermissionKlein, TimelineItemPermissionResolved,
    WorktreeSetupReport,
};
use std::collections::HashSet;
use std::sync::Arc;

use crate::held_prompts::is_unsent;
use crate::items::{NoticeItem, PermissionItem, Timeline, TimelineItem};
use crate::shared::ipc::NO_PROJECT;
use crate::state::{Tabs, draft_attachments_id, initial_timeline};
use crate::tab::Tab;
use crate::timeline::{PermissionUpdate, next_id, resolve_permission, setup_notice};

/// The chats in the list: one archived keeps its tab while its agent works.
pub fn without_archived(tabs: &[Arc<Tab>], chats: &[ChatSummary]) -> Tabs {
    let away: HashSet<&str> = chats
        .iter()
        .filter(|chat| chat.archived == Some(true))
        .map(|chat| &*chat.id)
        .collect();
    tabs.iter()
        .filter(|tab| tab.chat_id.as_deref().is_none_or(|id| !away.contains(id)))
        .cloned()
        .collect()
}

/// What a tab's unsent message is kept under: its chat, or a new chat's page.
pub fn draft_key(tab: &Tab) -> String {
    tab.chat_id
        .clone()
        .unwrap_or_else(|| draft_attachments_id(&tab.id))
}

/// Where a draft goes when its server is gone: this computer's most recently opened folder.
pub fn latest_local_project(projects: &[Project]) -> Option<&Project> {
    let local = projects
        .iter()
        .filter(|entry| entry.connection_id.is_none());
    local.reduce(|best, entry| {
        if entry.last_opened_at > best.last_opened_at {
            entry
        } else {
            best
        }
    })
}

/// A started session's tab; `shown` keeps the history already on screen rather than seeding it again. Binding also
/// happens in the background: only a visit clears unread.
pub fn bind(tab: &Tab, result: &StartSessionResult, shown: Option<Timeline>) -> Tab {
    let mut items = shown.unwrap_or_else(|| initial_timeline(result));
    if let Some(setup) = &result.setup {
        items = with_setup_notice(&items, setup);
    } else if result.missed_output == Some(true) {
        let message = "Reconnected. Output from while Klein was closed may be missing here.";
        items = items.with_last(notice(message, TimelineItemNoticeLevel::Warning));
    }
    let execution = result.execution.as_ref();
    let waiting = tab.queue.iter().filter(|entry| is_unsent(entry)).cloned();
    Tab {
        // What a failed or earlier start left no longer says anything about this one.
        error: None,
        lost: None,
        expired: None,
        asleep: None,
        usage: None,
        limits: None,
        handoff: None,
        model_discovery_error: None,
        isolate: None,
        execution_hint: None,
        mode_unknown: None,
        typed: None,
        // A draft's files go out with its first prompt, adopted by the chat that now exists. What waits in a stored
        // chat's composer stays there.
        draft_context: tab.draft_context.clone().filter(|_| tab.chat_id.is_some()),
        // One a failed first send left is in the composer already; it mustn't come back with the chat. A stored chat's
        // is still on its way there: its pane may be out of sight.
        prefill: tab.prefill.clone().filter(|_| tab.chat_id.is_some()),
        scratch_dir: (result.project_id == NO_PROJECT).then(|| result.cwd.clone()),
        execution: execution.map(|execution| TabExecution {
            id: execution.id.clone(),
            cwd: execution.cwd.clone(),
        }),
        worktree: result.worktree.clone(),
        chat_id: Some(result.chat_id.clone()),
        connection_id: result.connection_id.clone(),
        project_id: result.project_id.clone(),
        provider: Some(result.provider.clone()),
        session_id: Some(result.session_id.clone()),
        title: result.title.clone(),
        status: TabStatus::Live,
        ended: false,
        mode: result.mode.clone(),
        model: result.model.clone(),
        account: result.account.clone(),
        model_change_supported: result.model_change_supported,
        attachments_supported: result.attachments_supported,
        models: (!result.model_discovery_supported).then(Vec::new),
        effort: result.effort.clone(),
        fast_mode: result.fast_mode,
        effort_supported: result.effort_supported,
        steering: Some(TabSteering::from(result.steering.as_str())),
        joins_turns: Some(result.joins_turns),
        local: result.local,
        running: result.running,
        queue: result
            .queued
            .iter()
            .flatten()
            .cloned()
            .chain(waiting)
            .collect(),
        items,
        ..tab.clone()
    }
}

/// A new worktree chat opens saying how its worktree was set up.
pub fn with_setup_notice(items: &Timeline, setup: &WorktreeSetupReport) -> Timeline {
    let about = |item: &NoticeItem| {
        item.setup
            .as_ref()
            .is_some_and(|own| own.report.workspace_id == setup.workspace_id)
    };
    // A chat that moved can hear of the same worktree twice.
    if setup.workspace_id.is_some() && items.iter().filter_map(|item| item.notice()).any(about) {
        return items.clone();
    }
    setup_notice(setup).map_or_else(|| items.clone(), |notice| items.with_last(notice))
}

pub fn notice(message: &str, level: TimelineItemNoticeLevel) -> NoticeItem {
    NoticeItem {
        id: next_id(),
        level,
        message: message.to_owned(),
        ..NoticeItem::default()
    }
}

/// Queued prompts that were never sent; their text is back in the composer.
pub fn unsent_notice(count: usize) -> NoticeItem {
    let message = match count {
        1 => "A queued prompt wasn't sent. It's back in the composer.".to_owned(),
        _ => format!("{count} queued prompts weren't sent. They're back in the composer."),
    };
    notice(&message, TimelineItemNoticeLevel::Warning)
}

/// The prompt that started `turn_id`, a retry's first attempt included.
pub fn is_prompt_of(item: &TimelineItem, turn_id: &str) -> bool {
    let is = |id: &Option<String>| id.as_deref() == Some(turn_id);
    item.user()
        .is_some_and(|user| is(&user.turn_id) || is(&user.restore_turn_id))
}

/// The timeline with no notice offering to undo its restore: only the newest restore can be undone.
pub fn without_undo(items: &Timeline) -> Timeline {
    items.map(|item| {
        let notice = item.notice().filter(|notice| notice.undo_turns.is_some())?;
        Some(
            NoticeItem {
                undo_turns: None,
                ..notice.clone()
            }
            .into(),
        )
    })
}

/// A chat's Klein Computer state (a stop of every chat already shows as each chat's).
pub fn computer_for<'a>(
    state: &'a ComputerState,
    chat_id: Option<&str>,
) -> Option<&'a ChatComputerState> {
    state
        .chats
        .iter()
        .find(|entry| Some(entry.chat_id.as_str()) == chat_id)
}

/// A Klein question at the end of a chat's timeline, drawn as the agent's own question card is.
pub fn add_site_question(items: &Timeline, question: &SiteQuestion) -> Timeline {
    if items
        .iter()
        .filter_map(|item| item.permission())
        .any(|card| card.request.id == question.id)
    {
        return items.clone();
    }
    let questions = serde_json::to_value(&question.questions)
        .and_then(serde_json::from_value)
        .ok();
    items.with_last(PermissionItem {
        id: next_id(),
        request: PermissionRequest {
            id: question.id.clone(),
            kind: PermissionKind::Question,
            title: question.title.clone(),
            detail: question.detail.clone(),
            questions,
            ..PermissionRequest::default()
        },
        klein: Some(TimelineItemPermissionKlein::Sites),
        ..PermissionItem::default()
    })
}

/// Klein asked nothing more: the card can't be answered any longer.
pub fn expire_site_question(items: &Timeline, id: &str) -> Timeline {
    let resolved = Some(TimelineItemPermissionResolved::Deny);
    resolve_permission(
        items,
        id,
        &PermissionUpdate {
            resolved,
            expired: Some(true),
            ..PermissionUpdate::default()
        },
        false,
    )
}

/// Answers a Klein question card: the chat's items after it. `None` when that isn't what `request_id` is, or it was
/// answered already; `is_site_question` tells them apart.
pub fn answer_site_question(
    items: &Timeline,
    request_id: &str,
    allow: bool,
    answers: Option<klein_wire::Map<Vec<String>>>,
) -> Option<Timeline> {
    site_question(items, request_id).filter(|card| card.resolved.is_none())?;
    let resolved = if allow {
        TimelineItemPermissionResolved::Allow
    } else {
        TimelineItemPermissionResolved::Deny
    };
    let answers = answers.filter(|_| allow);
    let update = PermissionUpdate {
        resolved: Some(resolved),
        answers,
        ..PermissionUpdate::default()
    };
    Some(resolve_permission(items, request_id, &update, false))
}

pub fn is_site_question(items: &Timeline, request_id: &str) -> bool {
    site_question(items, request_id).is_some()
}

fn site_question<'a>(items: &'a Timeline, request_id: &str) -> Option<&'a PermissionItem> {
    let cards = items.iter().filter_map(|item| item.permission());
    let mut sites = cards.filter(|card| card.klein == Some(TimelineItemPermissionKlein::Sites));
    sites.find(|card| card.request.id == request_id)
}
