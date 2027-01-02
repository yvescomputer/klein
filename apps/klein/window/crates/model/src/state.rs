//! `state.ts`: the open tabs, their order and groups, and the small facts read from them. A tab and how events change it
//! are in `tab.rs`.
//!
//! Where TypeScript gave back the same array when nothing changed, these give `None`.

use klein_wire::*;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::attention::last_turn_end;
use crate::items::{AssistantItem, IntoItem, Item, NoticeItem, SubagentItem, Timeline, UserItem};
use crate::js;
use crate::project_groups::group_of;
use crate::saved_rows::{load_timeline, note_empty};
use crate::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT, is_permission_mode, provider_label};
pub use crate::shared::model_names::format_model_name;
pub use crate::tab::{
    Tab, TabEvent, apply_events_to_tab, apply_session_events, apply_to_tab, bind_first_prompt,
    enqueue, restore_tab,
};
use crate::timeline::{
    TurnEnd, add_computer_prompt, computer_prompt_chat, legacy_origin, next_id, pending_permission,
    random_word, restore_timeline,
};

pub type Tabs = Vec<Arc<Tab>>;

/// How well `query`'s letters, in order, match a text: tighter and earlier matches score higher, 0 is no match.
pub fn match_score(query: &str, text: &str) -> f64 {
    let (query, text) = (query.to_lowercase(), text.to_lowercase());
    let mut left = text.chars();
    let mut at = 0;
    let (mut last, mut gaps) = (None, 0);
    for wanted in query.chars() {
        loop {
            let Some(char) = left.next() else { return 0.0 };
            let place = at;
            at += char.len_utf16();
            if char == wanted {
                gaps += last.map_or(0, |last| place - last - 1);
                last = Some(place);
                break;
            }
        }
    }
    last.map_or(1.0, |last| 1_000.0 - gaps as f64 - last as f64)
}

/// Its agent has stopped, and only the user can send on what is queued.
pub fn is_held(tab: &Tab) -> bool {
    !tab.running && !tab.queue.is_empty() && tab.queue.iter().all(|entry| entry.held == Some(true))
}

pub fn new_tab_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!(
        "tab-{}-{}",
        COUNTER.fetch_add(1, Ordering::Relaxed) + 1,
        &random_word()[..6]
    )
}

/// Where a new chat's files wait until its first prompt starts it; never a chat's id.
pub fn draft_attachments_id(tab_id: &str) -> String {
    format!("draft-{tab_id}")
}

/// Adds a paired client's chat without replacing a draft, selecting it, or duplicating a live tab.
pub fn place_hosted_chat(
    tabs: &[Arc<Tab>],
    chat: &ChatSummary,
    pinned_projects: &HashSet<String>,
) -> Option<Tabs> {
    if chat.archived == Some(true)
        || tabs
            .iter()
            .any(|tab| tab.chat_id.as_ref() == Some(&chat.id))
    {
        return None;
    }
    let persisted = PersistedTab {
        id: new_tab_id(),
        chat_id: Some(chat.id.clone()),
        project_id: chat.project_id.clone(),
        connection_id: chat.connection_id.clone(),
        ..PersistedTab::default()
    };
    let tab = Tab {
        unread: true,
        ..cold_tab(&persisted, Some(chat))
    };
    Some(insert_tab(tabs, Arc::new(tab), None, pinned_projects))
}

pub fn draft_tab(project_id: &str, connection_id: &str) -> Tab {
    Tab {
        id: new_tab_id(),
        project_id: project_id.to_owned(),
        connection_id: connection_id.to_owned(),
        title: "New chat".to_owned(),
        status: TabStatus::Draft,
        mode: PermissionMode::AcceptEdits,
        models: Some(Vec::new()),
        local: connection_id == LOCAL_CONNECTION_ID,
        ..Tab::default()
    }
}

/// A tab as it was saved: its stored chat, not running yet, or a new-chat page when it has none.
pub fn cold_tab(persisted: &PersistedTab, chat: Option<&ChatSummary>) -> Tab {
    let connection_id = chat.map_or(&persisted.connection_id, |chat| &chat.connection_id);
    let base = Tab {
        id: persisted.id.clone(),
        opened_at: persisted.opened_at,
        ..draft_tab(&persisted.project_id, connection_id)
    };
    let Some(chat) = chat else {
        return Tab {
            provider: persisted.provider.clone(),
            draft_mode: persisted.mode.clone().filter(is_permission_mode),
            pinned: persisted.pinned.filter(|pinned| *pinned),
            ..base
        };
    };
    let unread = persisted.unread == Some(true);
    let end = persisted.unread_end.as_ref().filter(|_| unread);
    Tab {
        chat_id: Some(chat.id.clone()),
        provider: Some(chat.provider.clone()),
        title: chat.title.clone(),
        status: TabStatus::Cold,
        unread,
        unread_end: end.map(|end| end.as_str().into()),
        mode: chat.mode.clone().unwrap_or(PermissionMode::Ask),
        mode_unknown: chat.mode.is_none().then_some(true),
        ..of_chat(chat, base)
    }
}

/// What a tab takes from its stored chat besides its name and state.
fn of_chat(chat: &ChatSummary, base: Tab) -> Tab {
    Tab {
        model: chat.model.clone(),
        worktree: chat.worktree.clone(),
        execution: chat.execution.as_ref().map(|run| TabExecution {
            id: run.id.clone(),
            cwd: run.cwd.clone(),
        }),
        started_by: chat.started_by.clone(),
        pinned: chat.pinned.filter(|pinned| *pinned),
        ..base
    }
}

fn latest_first(
    a_pinned: Option<bool>,
    a: f64,
    b_pinned: Option<bool>,
    b: f64,
) -> std::cmp::Ordering {
    let pinned = |pinned| pinned == Some(true);
    pinned(b_pinned)
        .cmp(&pinned(a_pinned))
        .then(b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal))
}

/// Projects ordered pinned first, then most recently opened first.
pub fn sort_projects(projects: &[Project]) -> Vec<Project> {
    let mut sorted = projects.to_vec();
    sorted.sort_by(|a, b| latest_first(a.pinned, a.last_opened_at, b.pinned, b.last_opened_at));
    sorted
}

/// Stored chats ordered pinned first, then most recently updated first.
pub fn sort_chats(chats: &[ChatSummary]) -> Vec<ChatSummary> {
    let mut sorted = chats.to_vec();
    sorted.sort_by(|a, b| latest_first(a.pinned, a.updated_at, b.pinned, b.updated_at));
    sorted
}

/// Whether a tab shows the new-chat page: a draft, and still while its first message starts the session, so the prompt
/// stays where it was typed until the conversation can show it.
pub fn on_start_page(tab: &Tab) -> bool {
    tab.status == TabStatus::Draft || (tab.status == TabStatus::Starting && tab.chat_id.is_none())
}

/// Whether a tab needs its pane now. Unvisited background chats wait until selected, unless they already carry a
/// restored draft or scroll position or stashed messages. Once visited, a tab stays in `mounted`, so switching back
/// keeps its scroll and composer.
pub fn should_mount_tab_pane(
    tab: &Tab,
    active_tab_id: Option<&str>,
    mounted: &HashSet<String>,
    has_restored_stash: bool,
) -> bool {
    Some(tab.id.as_str()) == active_tab_id
        || mounted.contains(&tab.id)
        || on_start_page(tab)
        || has_restored_stash
        || tab.reopened.is_some()
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabGroup {
    pub project_id: String,
    /// Stable: opening or closing a tab elsewhere must not draw the group anew.
    pub key: String,
    pub tabs: Tabs,
    /// Index of the group's first tab in the flat list, for reordering.
    pub offset: usize,
}

/// Contiguous runs of same-project tabs, the way Chrome draws tab groups.
pub fn group_tabs(tabs: &[Arc<Tab>]) -> Vec<TabGroup> {
    let mut groups: Vec<TabGroup> = Vec::new();
    for (offset, tab) in tabs.iter().enumerate() {
        let project_id = tab.group();
        if let Some(last) = groups
            .last_mut()
            .filter(|last| last.project_id == project_id)
        {
            last.tabs.push(Arc::clone(tab));
            continue;
        }
        // A project's tabs are normally one run; a second run (an old saved layout) still needs a key of its own.
        let nth = groups
            .iter()
            .filter(|group| group.project_id == project_id)
            .count();
        let key = if nth == 0 {
            project_id.clone()
        } else {
            format!("{project_id}#{nth}")
        };
        groups.push(TabGroup {
            project_id,
            key,
            tabs: vec![Arc::clone(tab)],
            offset,
        });
    }
    groups
}

fn same_tabs(a: &[Arc<Tab>], b: &[Arc<Tab>]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| Arc::ptr_eq(a, b))
}

/// Each group's tabs in one run, pinned ones first, groups in the order they first appear: what a folder found on a
/// second machine needs, once its tabs and the first machine's are one group. `None` when nothing moves.
pub fn regroup_tabs(tabs: &[Arc<Tab>]) -> Option<Tabs> {
    let mut runs: indexmap::IndexMap<String, Tabs> = indexmap::IndexMap::new();
    for tab in tabs {
        runs.entry(tab.group()).or_default().push(Arc::clone(tab));
    }
    let next: Tabs = runs.into_values().flat_map(pinned_first).collect();
    (!same_tabs(&next, tabs)).then_some(next)
}

fn pinned_first(tabs: Tabs) -> Tabs {
    let (mut pinned, rest): (Tabs, Tabs) = tabs.into_iter().partition(|tab| tab.is_pinned());
    pinned.extend(rest);
    pinned
}

/// Inserts next to the project's existing tabs so every group and pin section stays contiguous.
pub fn insert_tab(
    tabs: &[Arc<Tab>],
    tab: Arc<Tab>,
    after: Option<&str>,
    pinned_projects: &HashSet<String>,
) -> Tabs {
    let mut next = tabs.to_vec();
    let group = tab.group();
    let in_group: Vec<usize> = (0..tabs.len())
        .filter(|at| tabs[*at].group() == group)
        .collect();
    let at = if let (Some(first), Some(last)) = (in_group.first(), in_group.last()) {
        let anchor = after.and_then(|after| tabs.iter().position(|entry| entry.id == after));
        let anchor = anchor.filter(|at| in_group.contains(at));
        let last_pinned = in_group.iter().copied().rfind(|at| tabs[*at].is_pinned());
        if tab.is_pinned() {
            match anchor.filter(|at| tabs[*at].is_pinned()).or(last_pinned) {
                Some(before) => before + 1,
                None => *first,
            }
        } else {
            match anchor {
                // An unpinned tab never lands among the pinned ones.
                Some(anchor) if tabs[anchor].is_pinned() => {
                    last_pinned.map_or(anchor, |last| last.max(anchor)) + 1
                }
                Some(anchor) => anchor + 1,
                None => last + 1,
            }
        }
    } else if pinned_projects.contains(&group) {
        tabs.iter()
            .rposition(|entry| pinned_projects.contains(&entry.group()))
            .map_or(0, |last| last + 1)
    } else {
        tabs.len()
    };
    next.insert(at, tab);
    next
}

/// Pins or unpins a tab within its project group: pinning moves it to the end of the group's pinned tabs; unpinning
/// moves it to the start of the unpinned tabs. `None` when it already is so.
pub fn pin_tab(tabs: &[Arc<Tab>], tab_id: &str, pinned: bool) -> Option<Tabs> {
    let target = tabs
        .iter()
        .find(|tab| tab.id == tab_id)
        .filter(|tab| tab.is_pinned() != pinned)?;
    let group = group_tabs(tabs)
        .into_iter()
        .find(|group| group.tabs.iter().any(|tab| tab.id == tab_id))?;
    let updated = Arc::new(Tab {
        pinned: pinned.then_some(true),
        ..Tab::clone(target)
    });
    let others = group.tabs.iter().filter(|tab| tab.id != tab_id).cloned();
    let (mut reordered, rest): (Tabs, Tabs) = others.partition(|tab| tab.is_pinned());
    reordered.push(updated);
    reordered.extend(rest);
    let mut next = tabs.to_vec();
    next.splice(group.offset..group.offset + group.tabs.len(), reordered);
    Some(next)
}

/// Moves a project's tabs when it is pinned or unpinned: pinned project groups sit ahead of unpinned ones. `None` when
/// it has no tabs.
pub fn pin_project_tabs(
    tabs: &[Arc<Tab>],
    project_id: &str,
    pinned_projects: &HashSet<String>,
) -> Option<Tabs> {
    let group = group_of(project_id);
    let (own, rest): (Tabs, Tabs) = tabs.iter().cloned().partition(|tab| tab.group() == group);
    if own.is_empty() {
        return None;
    }
    let (mut next, after): (Tabs, Tabs) = rest
        .into_iter()
        .partition(|tab| pinned_projects.contains(&tab.group()));
    next.extend(own);
    next.extend(after);
    Some(next)
}

/// A new chat's page, with or without a message begun on it.
pub fn is_new_chat_page(tab: &Tab) -> bool {
    // A first send that failed still shows its error; that page isn't blank.
    tab.status == TabStatus::Draft && tab.chat_id.is_none() && tab.error.is_none()
}

/// An untouched new-chat page for this project and machine, if one is open.
pub fn blank_draft<'a>(
    tabs: &'a [Arc<Tab>],
    project_id: &str,
    connection_id: &str,
) -> Option<&'a Arc<Tab>> {
    tabs.iter().find(|tab| {
        is_new_chat_page(tab) && tab.project_id == project_id && tab.connection_id == connection_id
    })
}

fn has_draft_context(tab: &Tab) -> bool {
    tab.draft_context
        .as_ref()
        .is_some_and(|context| !context.is_empty())
}

/// A new-chat page with nothing on it to lose.
pub fn empty_new_chat_page(tab: &Tab) -> bool {
    is_new_chat_page(tab)
        && replaceable_draft(tab)
        && !has_draft_context(tab)
        && tab.prefill.is_none()
        && tab.pet_studio.is_none()
}

/// A new-chat page with no chat and no typed prompt, so opening something else from it can take its place.
pub fn replaceable_draft(tab: &Tab) -> bool {
    tab.status == TabStatus::Draft
        && tab.chat_id.is_none()
        && tab.typed != Some(true)
        && !tab.is_pinned()
}

/// Restored tabs keep one blank draft per project and machine; the rest were stray clicks, unless something is typed
/// there.
pub fn drop_duplicate_drafts(tabs: &[Arc<Tab>]) -> Tabs {
    let unpinned: Tabs = tabs
        .iter()
        .filter(|tab| !tab.is_pinned())
        .cloned()
        .collect();
    let first = |tab: &Arc<Tab>| {
        blank_draft(&unpinned, &tab.project_id, &tab.connection_id)
            .is_some_and(|blank| Arc::ptr_eq(blank, tab))
    };
    let keep = |tab: &&Arc<Tab>| {
        tab.status != TabStatus::Draft
            || tab.is_pinned()
            || tab.typed == Some(true)
            || has_draft_context(tab)
            || first(tab)
    };
    tabs.iter().filter(keep).cloned().collect()
}

/// A folder opened from a terminal: its project and the machine it is on.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFolder {
    pub project_id: String,
    pub connection_id: String,
}

/// Folders opened from a terminal (`klein <folder>...`), each in a chat. A folder goes back to its blank new-chat page if
/// it has one, as the + button does; otherwise the first takes the draft in front if nothing is on it yet, and the rest
/// get new drafts, on `effort`, beside it. Gives the tabs and the one to have in front: the last folder's.
pub fn open_folder_chats(
    tabs: &[Arc<Tab>],
    active_id: Option<&str>,
    folders: &[OpenedFolder],
    effort: Option<&ReasoningEffort>,
    pinned_projects: &HashSet<String>,
) -> (Tabs, Option<String>) {
    let mut next = tabs.to_vec();
    let mut active = active_id.map(str::to_owned);
    for (
        index,
        OpenedFolder {
            project_id,
            connection_id,
        },
    ) in folders.iter().enumerate()
    {
        if let Some(blank) = blank_draft(&next, project_id, connection_id) {
            active = Some(blank.id.clone());
            continue;
        }
        let front = next
            .iter()
            .find(|tab| Some(&tab.id) == active.as_ref())
            .cloned();
        let taken = front.as_ref().filter(|front| {
            index == 0
                && replaceable_draft(front)
                && front.error.is_none()
                && front.connection_id == *connection_id
        });
        if let Some(front) = taken {
            // Put in again, so it joins its new project's group.
            next.retain(|tab| tab.id != front.id);
            let moved = Tab {
                project_id: project_id.clone(),
                ..Tab::clone(front)
            };
            next = insert_tab(&next, Arc::new(moved), None, pinned_projects);
        } else {
            let tab = Tab {
                effort: effort.cloned(),
                ..draft_tab(project_id, connection_id)
            };
            active = Some(tab.id.clone());
            next = insert_tab(
                &next,
                Arc::new(tab),
                front.as_ref().map(|front| front.id.as_str()),
                pinned_projects,
            );
        }
    }
    (next, active)
}

/// Closing the tab would stop work in progress: a turn or queued prompts. One still waiting for its agent to start
/// hasn't left, and is kept like a draft.
pub fn is_busy(tab: &Tab) -> bool {
    tab.running || tab.queue.iter().any(|entry| entry.unsent.is_none())
}

/// Whether an agent with nothing to do can end without anything in its tab changing. The active tab never asks.
pub fn can_sleep(tab: &Tab, unseen_since: f64) -> bool {
    tab.status == TabStatus::Live
        && !tab.ended
        && !is_busy(tab)
        && tab.chat_id.is_some()
        && tab.handoff.is_none()
        && tab.restoring.is_none()
        && tab.prefill.is_none()
        && tab.lost.is_none()
        && tab.opened_at.unwrap_or_default() <= unseen_since
}

/// Its agent ended for being idle: the tab stays as it is, and wakes like any cold one.
pub fn sleep_tab(tab: &Tab, messages: f64) -> Tab {
    Tab {
        session_id: None,
        status: TabStatus::Cold,
        asleep: Some(TabAsleep { messages }),
        ..tab.clone()
    }
}

/// A chat to keep from starting by accident. One asleep was running until Klein ended it, so it counts as running.
pub fn is_cold(tab: &Tab) -> bool {
    tab.status == TabStatus::Cold && tab.asleep.is_none()
}

/// Why the chat can't change agents now.
pub fn handoff_blocker(tab: &Tab) -> Option<&'static str> {
    let named = |id: &Option<String>| id.as_ref().is_some_and(|id| !id.is_empty());
    if tab.status == TabStatus::Starting && tab.handoff.is_some() {
        return Some("Switching agents\u{2026}");
    }
    if tab.status != TabStatus::Live
        || tab.ended
        || !named(&tab.chat_id)
        || !named(&tab.session_id)
        || tab.provider.is_none()
    {
        return Some("Resume this chat before switching agents.");
    }
    if named(&tab.restoring) {
        return Some("Wait for the restore to finish before switching agents.");
    }
    if is_held(tab) {
        return Some("Send or remove the queued messages before switching agents.");
    }
    if is_busy(tab) || pending_permission(&tab.items).is_some() {
        return Some("Wait for this chat to finish or stop it before switching agents.");
    }
    let working = |card: &SubagentItem| {
        card.background == Some(true)
            && card.status == RunStatus::Running
            && card.agent_kind != Some(TimelineItemSubagentAgentKind::Thread)
    };
    tab.items
        .iter()
        .any(|item| item.subagent().is_some_and(working))
        .then_some("Wait for background work to finish before switching agents.")
}

/// A model picked together with its agent.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChoice {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ReasoningEffort>,
    /// The agent's models as last heard, to name the pick by until it answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ModelInfo>>,
}

/// The tab with another agent picked for its next send; `None` when it stays as it is. Picking the original provider
/// cancels the preview, including its model and effort.
pub fn pick_provider(
    tab: &Tab,
    provider: &ProviderId,
    choice: Option<&AgentChoice>,
) -> Option<Tab> {
    if tab.status != TabStatus::Live {
        return None;
    }
    if tab.provider.as_ref() == Some(provider) {
        return Some(Tab {
            handoff: None,
            ..tab.clone()
        });
    }
    let picked = tab
        .handoff
        .as_ref()
        .is_some_and(|handoff| handoff.provider == *provider);
    if (picked && choice.is_none()) || handoff_blocker(tab).is_some() {
        return None;
    }
    let models = choice.and_then(|choice| choice.models.clone());
    let takes_level = |model: &ModelInfo| {
        model
            .reasoning_efforts
            .as_ref()
            .is_some_and(|levels| !levels.is_empty())
    };
    let handoff = TabHandoff {
        provider: provider.clone(),
        model: choice.map(|choice| choice.model.clone()),
        effort: choice.and_then(|choice| choice.effort.clone()),
        // Until the agent itself has answered, its models say whether they take a level.
        effort_supported: models.iter().flatten().any(takes_level),
        models,
        ..TabHandoff::default()
    };
    Some(Tab {
        handoff: Some(handoff),
        ..tab.clone()
    })
}

/// A new draft when no tab is left: in the preferred project if it still exists, else the most recent one, on the
/// machine that folder is on.
pub fn fresh_draft(projects: &[Project], prefer: Option<&str>) -> Tab {
    if prefer == Some(NO_PROJECT) {
        return draft_tab(NO_PROJECT, LOCAL_CONNECTION_ID);
    }
    let preferred = projects
        .iter()
        .find(|project| Some(project.id.as_str()) == prefer);
    match preferred.or(projects.first()) {
        Some(project) => draft_tab(
            &project.id,
            project
                .connection_id
                .as_deref()
                .unwrap_or(LOCAL_CONNECTION_ID),
        ),
        None => draft_tab(NO_PROJECT, LOCAL_CONNECTION_ID),
    }
}

/// The tabs from `after` on, then those before `first`, each nearest first.
fn nearest(tabs: &[Arc<Tab>], first: usize, after: usize) -> impl Iterator<Item = &Arc<Tab>> {
    tabs[after..].iter().chain(tabs[..first].iter().rev())
}

/// The tabs left after closing `closing`, and the one to select if the active tab was among them: the nearest survivor
/// after it, else the nearest before, staying in the closed tab's own group when it has tabs left, then preferring open
/// groups and tabs that are live or drafts. Like collapsing, closing shouldn't open a shut group or resume a chat nobody
/// asked for. Chats in `away`, settled or snoozed, are never selected.
pub fn after_close(
    tabs: &[Arc<Tab>],
    closing: &HashSet<String>,
    active_id: Option<&str>,
    collapsed: &HashSet<String>,
    away: &HashSet<String>,
) -> (Tabs, Option<Arc<Tab>>) {
    let survivors: Tabs = tabs
        .iter()
        .filter(|tab| !closing.contains(&tab.id))
        .cloned()
        .collect();
    let Some(active) = active_id.filter(|id| closing.contains(*id)) else {
        return (survivors, None);
    };
    let at = tabs.iter().position(|tab| tab.id == active);
    let near: Vec<&Arc<Tab>> = match at {
        Some(at) => nearest(tabs, at, at + 1).collect(),
        None => tabs.iter().collect(),
    };
    let near: Vec<&Arc<Tab>> = near
        .into_iter()
        .filter(|tab| {
            !closing.contains(&tab.id)
                && tab.chat_id.as_ref().is_none_or(|chat| !away.contains(chat))
        })
        .collect();
    let group = at.map(|at| tabs[at].group());
    let own = |tab: &&&Arc<Tab>| Some(tab.group()) == group;
    let open = |tab: &&&Arc<Tab>| !collapsed.contains(&tab.group());
    let select = near
        .iter()
        .find(|tab| own(tab) && !is_cold(tab))
        .or_else(|| near.iter().find(own))
        .or_else(|| near.iter().find(|tab| open(tab) && !is_cold(tab)))
        .or_else(|| near.iter().find(open))
        .or(near.first());
    (survivors, select.map(|tab| Arc::clone(tab)))
}

/// Where selection goes when the active tab's group is collapsed: the nearest tab after the group, else before it, in a
/// group that is still open. Tabs that are already running or drafts win over cold ones, so collapsing never resumes a
/// chat nobody asked for unless there is nothing else to show. `collapsed` already includes the group being shut.
pub fn selection_outside(
    tabs: &[Arc<Tab>],
    project_id: &str,
    collapsed: &HashSet<String>,
) -> Option<Arc<Tab>> {
    let group = group_of(project_id);
    let own = |tab: &Arc<Tab>| tab.group() == group;
    let first = tabs.iter().position(own).unwrap_or(0);
    let after = tabs.iter().rposition(own).map_or(0, |last| last + 1);
    let near: Vec<&Arc<Tab>> = nearest(tabs, first, after)
        .filter(|tab| !own(tab) && !collapsed.contains(&tab.group()))
        .collect();
    near.iter()
        .find(|tab| !is_cold(tab))
        .or(near.first())
        .map(|tab| Arc::clone(tab))
}

/// The tabs keyboard navigation moves through: those you can see. Tabs inside collapsed groups are passed over, as
/// Chrome does, so cycling neither springs groups open nor lands on hidden tabs.
pub fn visible_tabs(tabs: &[Arc<Tab>], collapsed: &HashSet<String>) -> Tabs {
    let shown: Tabs = tabs
        .iter()
        .filter(|tab| !collapsed.contains(&tab.group()))
        .cloned()
        .collect();
    if shown.is_empty() {
        tabs.to_vec()
    } else {
        shown
    }
}

/// Groups collapsed when the app last quit, still worth keeping shut: their project still exists and doesn't hold the
/// tab being selected.
pub fn restored_collapsed(
    saved: &[String],
    known: &HashSet<String>,
    active_project: Option<&str>,
) -> HashSet<String> {
    saved
        .iter()
        .filter(|id| known.contains(*id) && Some(id.as_str()) != active_project)
        .cloned()
        .collect()
}

/// `/effort <level>`: "auto" (or "default") hands it back to the agent, `Some(None)`; anything else has to be one of the
/// levels this model offers. `None` means the argument isn't one.
pub fn parse_effort(args: &str, levels: &[ReasoningEffort]) -> Option<Option<ReasoningEffort>> {
    let wanted = js::trim(args).to_lowercase();
    if matches!(wanted.as_str(), "auto" | "default") {
        return Some(None);
    }
    levels
        .iter()
        .find(|level| level.as_str() == wanted)
        .cloned()
        .map(Some)
}

/// The tab once it is shown: read. `None` when nothing changes: clicking the front row again only focuses the prompt,
/// and a manual mark survives it.
pub fn read_on_activation(tab: &Tab, previous_id: Option<&str>) -> Option<Tab> {
    (tab.unread && Some(tab.id.as_str()) != previous_id).then(|| Tab {
        unread: false,
        unread_end: None,
        ..tab.clone()
    })
}

pub fn to_persisted(tabs: &[Arc<Tab>]) -> Vec<PersistedTab> {
    let persisted = |tab: &Arc<Tab>| PersistedTab {
        id: tab.id.clone(),
        project_id: tab.project_id.clone(),
        connection_id: tab.connection_id.clone(),
        chat_id: tab.chat_id.clone(),
        provider: tab.provider.clone(),
        opened_at: tab.opened_at,
        pinned: tab.is_pinned().then_some(true),
        // Lost, the chat would fall back to the default, which may allow more than was picked.
        mode: tab
            .draft_mode
            .clone()
            .filter(|_| tab.status == TabStatus::Draft),
        unread: tab.unread.then_some(true),
        // Keep the outcome with the reply even if the visits cache later evicts this chat.
        unread_end: match last_turn_end(tab) {
            _ if !tab.unread || tab.running => None,
            TurnEnd::Done => None,
            TurnEnd::Failed => Some(PersistedTabUnreadEnd::Failed),
            TurnEnd::Stopped => Some(PersistedTabUnreadEnd::Stopped),
        },
    };
    tabs.iter().map(persisted).collect()
}

/// A tab an older Klein saved for a workflow run. Klein has no workflows now, and it would open as a blank new chat.
/// Asked of the saved JSON, as the type has no such field.
pub fn showed_workflow(tab: &Value) -> bool {
    tab.get("workflowRunId").is_some()
}

// ---- timelines from a started session ---------------------------------------------

/// The saved timeline when there is one, behind the turns trimmed off its front and topped up with any it missed (the
/// app quit mid-turn, or the chat ran from a phone), both from the transcript as text.
pub fn initial_timeline(result: &StartSessionResult) -> Timeline {
    let Some(saved) = &result.timeline else {
        return seed_timeline(&result.transcript);
    };
    let loaded = match &result.timeline_rows {
        Some(rows) => load_timeline(saved, rows, result.timeline_saves),
        None => restore_timeline(saved),
    };
    // Older windows saved the optimistic first row beside the started one. Keep the server-stamped copy before counting
    // prompts for transcript recovery.
    let twice = |at: usize, item: &Item| {
        let turn = |item: &Item| item.user().and_then(|user| user.turn_id.clone());
        turn(item).is_some_and(|own| loaded.get(at + 1).and_then(turn) == Some(own))
    };
    let items: Vec<Item> = loaded
        .iter()
        .enumerate()
        .filter(|(at, item)| !twice(*at, item))
        .map(|(_, item)| item.clone())
        .collect();
    let offset = result.timeline_offset.unwrap_or_default() as usize;
    // The transcript has steered prompts as prompts too.
    let saved = offset
        + items
            .iter()
            .filter(|item| matches!(item.kind(), "user" | "steer"))
            .count();
    let last_prompt = items.iter().rposition(|item| item.user().is_some());
    // A window saved the in-progress prompt and closed before the reply.
    let unanswered = |message: &TranscriptMessage| {
        let Some((at, prompt)) = last_prompt.and_then(|at| Some((at, items[at].user()?))) else {
            return false;
        };
        message.role == TranscriptMessageRole::Assistant
            && message.turn_id.is_some()
            && prompt.turn_id == message.turn_id
            && prompt.turn_ended_at.is_none()
            && !items[at + 1..].iter().any(|item| {
                item.assistant()
                    .is_some_and(|reply| reply.text == message.text)
            })
    };
    let (mut earlier, mut missing) = (Vec::new(), Vec::new());
    let mut seen = 0;
    for message in &result.transcript {
        seen += usize::from(message.role == TranscriptMessageRole::User);
        if seen > saved {
            missing.push(message.clone());
        } else if seen > 0 && seen <= offset {
            earlier.push(message.clone());
        } else if seen == saved && unanswered(message) {
            missing.push(message.clone());
        }
    }
    let (earlier, missing) = (seed_timeline(&earlier), seed_timeline(&missing));
    let restored: Timeline = earlier
        .iter()
        .chain(&items)
        .chain(missing.iter())
        .cloned()
        .collect();
    if result.timeline_rows.as_ref().is_some_and(Vec::is_empty) {
        note_empty(&restored, result.timeline_saves);
    }
    restored
}

pub fn handoff_notice(from: &ProviderId, to: &ProviderId) -> NoticeItem {
    NoticeItem {
        id: next_id(),
        level: TimelineItemNoticeLevel::Info,
        message: format!(
            "Context handoff \u{b7} {} \u{2192} {}",
            provider_label(from),
            provider_label(to)
        ),
        handoff: Some(TimelineItemNoticeHandoff {
            from: from.clone(),
            to: to.clone(),
        }),
        ..NoticeItem::default()
    }
}

/// A transcript as a timeline of its prompts and replies.
pub fn seed_timeline(transcript: &[TranscriptMessage]) -> Timeline {
    let mut items: Vec<Item> = Vec::new();
    for message in transcript {
        if let Some(handoff) = &message.handoff {
            items.push(handoff_notice(&handoff.from, &handoff.to).into_item());
        }
        let text = message.text.clone();
        if message.role != TranscriptMessageRole::User {
            items.push(
                AssistantItem {
                    id: next_id(),
                    text,
                    ..AssistantItem::default()
                }
                .into_item(),
            );
            continue;
        }
        let (text, from) = match &message.from {
            Some(from) => (text, Some(from.clone())),
            None => match legacy_origin(&text, message.sent.as_deref()) {
                Some((text, from)) => (text, Some(from)),
                None => (text, None),
            },
        };
        let prompt = UserItem {
            id: next_id(),
            text,
            from,
            turn_id: message.turn_id.clone(),
            attachments: message.attachments.clone(),
            references: message.references.clone(),
            ..UserItem::default()
        };
        items.push(prompt.into_item());
    }
    Timeline::new(items)
}

// ---- words --------------------------------------------------------------------------

/// A server's state in words, the same wherever it shows. A server nothing has connected to yet isn't "offline": it just
/// hasn't been tried.
pub fn connection_status_text(connection: &ConnectionInfo) -> &str {
    let or = |text| connection.error.as_deref().unwrap_or(text);
    match connection.status {
        ConnectionStatus::Connected => "Connected",
        ConnectionStatus::Connecting => "Connecting\u{2026}",
        ConnectionStatus::Reconnecting => "Reconnecting\u{2026}",
        ConnectionStatus::Blocked => or("Token rejected"),
        _ => or("Not connected yet"),
    }
}

/// The same for a chat on a server out of reach, by name and without the reason.
pub fn connection_line(connection: &ConnectionInfo) -> String {
    let label = &connection.label;
    match connection.status {
        ConnectionStatus::Blocked => format!("No access to {label}."),
        ConnectionStatus::Closed => format!("Can't reach {label}."),
        _ => format!("Reconnecting to {label}\u{2026}"),
    }
}

/// `~` for the home folder, but only at a path boundary: /home/ada-old stays as it is.
pub fn shorten_path(path: &str, home_dir: &str) -> String {
    let home = home_dir.trim_end_matches(['/', '\\']);
    match path.strip_prefix(home).filter(|_| !home.is_empty()) {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => format!("~{rest}"),
        _ => path.to_owned(),
    }
}

/// Why a chat in this folder can't run in its own worktree; `None` when it can, or when the folder hasn't been looked at
/// yet.
pub fn worktree_blocker(git: Option<&GitStatus>) -> Option<&'static str> {
    let git = git?;
    if !git.is_repo {
        return Some("Not a git repository");
    }
    if git.no_commits == Some(true) {
        return Some("Make a first commit to use a worktree");
    }
    (git.branch.as_deref() == Some("detached")).then_some("Check out a branch to use a worktree")
}

/// How long ago something happened, rounded down at every step so the same chat reads the same age everywhere: "3h".
pub fn format_age(ms: f64) -> String {
    let minutes = (ms / 60_000.0).floor();
    let hours = (minutes / 60.0).floor();
    let days = (hours / 24.0).floor();
    if minutes < 1.0 {
        "now".to_owned()
    } else if minutes < 60.0 {
        format!("{minutes}m")
    } else if hours < 24.0 {
        format!("{hours}h")
    } else if days < 7.0 {
        format!("{days}d")
    } else if days < 30.0 {
        format!("{}w", (days / 7.0).floor())
    } else {
        format!("{}mo", (days / 30.0).floor())
    }
}

/// The same as "3h ago", for the start page and the palette.
pub fn format_age_ago(ms: f64) -> String {
    match format_age(ms) {
        now if now == "now" => "just now".to_owned(),
        age => format!("{age} ago"),
    }
}

pub fn project_of<'a>(projects: &'a [Project], id: &str) -> Option<&'a Project> {
    projects.iter().find(|project| project.id == id)
}

/// Klein Computer cards waiting in the service, put into their chats' tabs. The tool call waits for the card, so it must
/// be seen: a chat with no tab (its agent still runs in Klein after a reload) gets one, cold and in the background,
/// which can answer the card without a session. Tabs other than `active` that get a card are marked unread. Cards of
/// chats Klein does not know are left out (there is no project to open them in).
pub fn place_computer_prompts(
    tabs: &[Arc<Tab>],
    prompts: &[ComputerPrompt],
    chats: &[ChatSummary],
    active: Option<&str>,
    pinned_projects: &HashSet<String>,
) -> Tabs {
    let mut next = tabs.to_vec();
    for prompt in prompts {
        let chat_id = computer_prompt_chat(prompt);
        let open = next
            .iter()
            .position(|tab| tab.chat_id.as_deref() == Some(chat_id));
        let at = match open {
            Some(at) => at,
            None => {
                let Some(chat) = chats.iter().find(|chat| chat.id == chat_id) else {
                    continue;
                };
                let tab = Tab {
                    chat_id: Some(chat.id.clone()),
                    provider: Some(chat.provider.clone()),
                    title: chat.title.clone(),
                    status: TabStatus::Cold,
                    started_by: None,
                    ..of_chat(chat, draft_tab(&chat.project_id, &chat.connection_id))
                };
                let id = tab.id.clone();
                next = insert_tab(&next, Arc::new(tab), active, pinned_projects);
                next.iter().position(|tab| tab.id == id).unwrap_or_default()
            }
        };
        let tab = &next[at];
        let unread = tab.unread || Some(tab.id.as_str()) != active;
        next[at] = Arc::new(Tab {
            items: add_computer_prompt(&tab.items, prompt),
            unread,
            ..Tab::clone(tab)
        });
    }
    next
}

// ---- threads agents start -----------------------------------------------------------

/// Where a thread an agent started goes: under the chat that started it, after the threads it started before, or with
/// its project's tabs when that chat has no tab.
pub fn insert_started_chat(
    tabs: &[Arc<Tab>],
    tab: Arc<Tab>,
    pinned_projects: &HashSet<String>,
) -> Tabs {
    let parent = tab.started_by.as_ref().and_then(|by| {
        tabs.iter()
            .position(|entry| entry.chat_id.as_ref() == Some(by))
    });
    let after = parent.map(|parent| {
        let siblings = tabs[parent + 1..]
            .iter()
            .take_while(|entry| entry.started_by == tab.started_by)
            .count();
        tabs[parent + siblings].id.clone()
    });
    insert_tab(tabs, tab, after.as_deref(), pinned_projects)
}

/// The list with each subthread moved to just after the chat that started it (its siblings in the order they came), the
/// rest where they were. A subthread whose starter isn't listed stays put, as a chat of its own.
pub fn with_subthreads(tabs: &[Arc<Tab>]) -> Tabs {
    let listed: HashSet<&str> = tabs
        .iter()
        .filter_map(|tab| tab.chat_id.as_deref())
        .collect();
    let parent = |tab: &Arc<Tab>| -> Option<String> {
        let by = tab.started_by.as_deref()?;
        (tab.chat_id.as_deref() != Some(by) && listed.contains(by)).then(|| by.to_owned())
    };
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    for (at, tab) in tabs.iter().enumerate() {
        if let Some(by) = parent(tab) {
            children.entry(by).or_default().push(at);
        }
    }
    let mut placed = vec![false; tabs.len()];
    let mut out = Vec::with_capacity(tabs.len());
    let mut place = |from: usize| {
        let mut waiting = vec![from];
        while let Some(at) = waiting.pop() {
            if std::mem::replace(&mut placed[at], true) {
                continue;
            }
            out.push(Arc::clone(&tabs[at]));
            let own = tabs[at]
                .chat_id
                .as_ref()
                .and_then(|chat| children.get(chat));
            waiting.extend(own.into_iter().flatten().rev());
        }
    };
    (0..tabs.len())
        .filter(|at| parent(&tabs[*at]).is_none())
        .for_each(&mut place);
    // A loop of starters (never made, but a hand-edited file could): what's left keeps its order.
    (0..tabs.len()).for_each(&mut place);
    out
}

/// Where a subthread stands in the run drawn a step in under the chat that started it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SubthreadRow {
    Mid,
    /// Ends the run.
    Last,
}

/// Each tab with the chat it is drawn under: itself a row like any other (`None`), or a subthread right under the chat
/// that started it, or under that chat's other subthreads.
fn drawn_under(tabs: &[Arc<Tab>]) -> impl Iterator<Item = (&Arc<Tab>, Option<&str>)> {
    let mut parent: Option<&str> = None;
    tabs.iter().map(move |tab| match tab.started_by.as_deref() {
        Some(by) if Some(by) == parent => (tab, parent),
        _ => {
            parent = tab.chat_id.as_deref();
            (tab, None)
        }
    })
}

/// How each row hangs in the list as drawn. Rows that are like any other (their starter closed, hidden by the filter, or
/// dragged apart) aren't in it.
pub fn subthread_rows(tabs: &[Arc<Tab>]) -> HashMap<String, SubthreadRow> {
    let mut rows = HashMap::new();
    let mut previous: Option<&str> = None;
    for (tab, under) in drawn_under(tabs) {
        if under.is_some() {
            if let Some(before) = previous.and_then(|previous| rows.get_mut(previous)) {
                *before = SubthreadRow::Mid;
            }
            rows.insert(tab.id.clone(), SubthreadRow::Last);
        }
        previous = Some(&tab.id);
    }
    rows
}

/// Each parent chat's subthreads drawn right under it, by its chat id.
pub fn subthread_groups(tabs: &[Arc<Tab>]) -> HashMap<String, Tabs> {
    let mut groups: HashMap<String, Tabs> = HashMap::new();
    for (tab, under) in drawn_under(tabs) {
        if let Some(under) = under {
            groups
                .entry(under.to_owned())
                .or_default()
                .push(Arc::clone(tab));
        }
    }
    groups
}

/// The tabs without nested subthreads whose parent chat isn't opened up.
pub fn visible_group_tabs(tabs: &[Arc<Tab>], open_threads: &HashSet<String>) -> Tabs {
    let shown = drawn_under(tabs)
        .filter(|(_, under)| under.is_none_or(|under| open_threads.contains(under)));
    shown.map(|(tab, _)| Arc::clone(tab)).collect()
}

/// Where to cut a list at `limit` rows without parting a chat from its subthreads below it.
pub fn family_cut<V>(tabs: &[Arc<Tab>], limit: usize, rows: &HashMap<String, V>) -> usize {
    let cut = limit.min(tabs.len());
    cut + tabs[cut..]
        .iter()
        .take_while(|tab| rows.contains_key(&tab.id))
        .count()
}

fn thread_card(items: &Timeline, chat_id: &str) -> Option<(usize, SubagentItem)> {
    items.iter().enumerate().find_map(|(at, item)| {
        let card = item.subagent()?;
        (card.agent_kind == Some(TimelineItemSubagentAgentKind::Thread) && card.sub_id == chat_id)
            .then(|| (at, card.clone()))
    })
}

/// The longest task a thread's card says, in UTF-16 units.
const LONGEST_TASK: usize = 400;

/// A started thread's card in the chat that started it: added when it starts, kept in step after.
pub fn apply_thread_card(items: &Timeline, report: &ThreadReport) -> Timeline {
    let mut task = match &report.machine {
        Some(machine) if !machine.is_empty() => format!("{machine} \u{b7} "),
        _ => String::new(),
    };
    task.push_str(js::head(&report.task, LONGEST_TASK));
    if js::length(&report.task) > LONGEST_TASK {
        task.push('\u{2026}');
    }
    match &report.verdict {
        Some(ThreadReportVerdict::Approve) => task.push_str(" \u{b7} Approved"),
        Some(_) => task.push_str(" \u{b7} Revise"),
        None => {}
    }
    if report.independent == Some(true) {
        task.push_str(" \u{b7} Moved to a thread of its own");
    }
    let found = thread_card(items, &report.chat_id);
    let base = found
        .as_ref()
        .map(|(_, card)| card.clone())
        .unwrap_or_else(|| SubagentItem {
            id: next_id(),
            sub_id: report.chat_id.clone(),
            background: Some(true),
            agent_kind: Some(TimelineItemSubagentAgentKind::Thread),
            ..SubagentItem::default()
        });
    let card = SubagentItem {
        name: Some(report.title.clone()),
        task: Some(task),
        status: match report.status {
            ThreadReportStatus::Completed => RunStatus::Success,
            ThreadReportStatus::Failed => RunStatus::Error,
            ThreadReportStatus::Stopped => RunStatus::Canceled,
            _ => RunStatus::Running,
        },
        started_at: report.started_at,
        ended_at: report.ended_at,
        summary: report.summary.clone(),
        chat: Some(TimelineItemSubagentChat {
            id: report.chat_id.clone(),
            provider: report.provider.clone(),
            model: report.model.clone(),
        }),
        ..base
    };
    match found {
        Some((at, _)) => items.with(at, card),
        None => items.with_last(card),
    }
}

/// A thread's card under its new title; the same items when there is no card for it.
pub fn rename_thread_card(items: &Timeline, chat_id: &str, title: &str) -> Timeline {
    match thread_card(items, chat_id) {
        Some((at, card)) if card.name.as_deref() != Some(title) => items.with(
            at,
            SubagentItem {
                name: Some(title.to_owned()),
                ..card
            },
        ),
        _ => items.clone(),
    }
}
