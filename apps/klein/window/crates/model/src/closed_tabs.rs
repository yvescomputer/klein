//! `closed-tabs.ts`: recently closed tabs, for Reopen Closed Tab and the palette's "Recently closed". One close is one
//! batch, so Remove project comes back whole, newest first.

use klein_wire::{
    ChatSummary, ComposerContextItem, PermissionMode, Prefill, Project, ProviderId,
    ReasoningEffort, Reference, ReopenedView, ReopenedViewScroll, TabStatus,
};
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::composer_context::item_references;
use crate::js;
use crate::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use crate::shared::references::reference_text;
use crate::shared::title::title_from;
use crate::state::{Tabs, draft_tab};
use crate::tab::Tab;

/// Closes that can be undone.
pub const MAX_CLOSED: usize = 20;

/// What a chat's pane held as it closed: the unsent prompt, its quoted replies, and where it was read.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Vec<ComposerContextItem>>,
    pub draft: String,
    pub references: Vec<Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll: Option<ReopenedViewScroll>,
}

/// A new chat's page: the agent, model and settings picked on it.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedDraft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolate: Option<bool>,
}

/// One closed tab, as much of it as can come back.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTab {
    /// Unique within the stack, for the palette's rows.
    pub key: String,
    pub project_id: String,
    pub connection_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<ClosedDraft>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<ReopenedView>,
    /// It was the selected tab: reopening the batch selects it again.
    pub active: bool,
    /// Where it sat in its project's group, to go back there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_index: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedBatch {
    pub id: String,
    pub closed_at: f64,
    pub tabs: Vec<ClosedTab>,
    /// The project removed with these tabs; reopening adds it back first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_project: Option<Project>,
    /// The chat of that project that was open: it opens again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub front: Option<String>,
    /// Chats of that project with a reply not read yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<Vec<String>>,
}

fn closed_key() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    format!("closed-{}", COUNT.fetch_add(1, Ordering::Relaxed) + 1)
}

/// A tab as it closes, or `None` when nothing about it is worth bringing back: a blank new-chat page.
pub fn closed_tab(
    tab: &Tab,
    active: bool,
    snapshot: Option<&PaneSnapshot>,
    group_index: Option<usize>,
) -> Option<ClosedTab> {
    let base = ClosedTab {
        key: closed_key(),
        project_id: tab.project_id.clone(),
        connection_id: tab.connection_id.clone(),
        title: tab.title.clone(),
        provider: tab.provider.clone(),
        active,
        group_index,
        pinned: tab.is_pinned(),
        ..ClosedTab::default()
    };
    if tab.chat_id.is_some() {
        return Some(ClosedTab {
            chat_id: tab.chat_id.clone(),
            view: snapshot.and_then(view_of),
            ..base
        });
    }
    if tab.status != TabStatus::Draft {
        return None;
    }
    // A new chat's page: only what was typed on it makes it worth reopening.
    let references = item_references(tab.draft_context.as_deref().unwrap_or_default());
    let typed = snapshot.map_or("", |snapshot| &snapshot.draft);
    if js::is_blank(typed) && references.is_empty() {
        return None;
    }
    // Named by what was typed, as its chat would have been.
    let quoted = || {
        references.first().map_or_else(String::new, |first| {
            js::head(&reference_text(first), 80).to_owned()
        })
    };
    let title = [title_from(typed), quoted()]
        .into_iter()
        .find(|title| !title.is_empty());
    Some(ClosedTab {
        title: title.unwrap_or(base.title),
        draft: Some(ClosedDraft {
            model: tab.model.clone(),
            account: tab.account.clone(),
            effort: tab.effort.clone(),
            fast_mode: tab.fast_mode,
            mode: tab.draft_mode.clone(),
            isolate: tab.isolate,
        }),
        view: Some(ReopenedView {
            draft: Some(typed.to_owned()),
            references: (!references.is_empty()).then_some(references),
            ..ReopenedView::default()
        }),
        ..base
    })
}

fn view_of(snapshot: &PaneSnapshot) -> Option<ReopenedView> {
    let view = ReopenedView {
        context: None,
        draft: Some(snapshot.draft.clone()).filter(|draft| !draft.is_empty()),
        references: Some(snapshot.references.clone()).filter(|references| !references.is_empty()),
        scroll: snapshot.scroll.clone(),
    };
    (view != ReopenedView::default()).then_some(view)
}

/// Puts a new close on top of the stack, and drops what falls off its bottom.
pub fn push_closed(stack: &mut Vec<ClosedBatch>, batch: ClosedBatch, max: usize) {
    if batch.tabs.is_empty() && batch.removed_project.is_none() {
        return;
    }
    stack.push(batch);
    stack.drain(..stack.len().saturating_sub(max));
}

/// Takes the newest close that still has something to bring back, cut to the tabs `reopenable` allows. Batches passed
/// over on the way (every tab in them open again, or gone) go.
pub fn take_latest(
    stack: &mut Vec<ClosedBatch>,
    reopenable: impl Fn(&ClosedTab, &ClosedBatch) -> bool,
) -> Option<ClosedBatch> {
    while let Some(batch) = stack.pop() {
        let tabs: Vec<ClosedTab> = batch
            .tabs
            .iter()
            .filter(|tab| reopenable(tab, &batch))
            .cloned()
            .collect();
        if !tabs.is_empty() || batch.removed_project.is_some() {
            return Some(ClosedBatch { tabs, ..batch });
        }
    }
    None
}

/// Takes one batch, by id, out of the stack.
pub fn take_batch(stack: &mut Vec<ClosedBatch>, batch_id: &str) -> Option<ClosedBatch> {
    let at = stack.iter().position(|batch| batch.id == batch_id)?;
    Some(stack.remove(at))
}

/// Takes the closed tab showing this chat out of the stack, with the batch it was in, so opening the chat any other way
/// still gets back its draft and place. A batch left with nothing to bring back goes too.
pub fn take_chat(stack: &mut Vec<ClosedBatch>, chat_id: &str) -> Option<(ClosedTab, ClosedBatch)> {
    let shows = |tab: &ClosedTab| tab.chat_id.as_deref() == Some(chat_id);
    let at = stack
        .iter()
        .rposition(|batch| batch.tabs.iter().any(shows))?;
    let batch = stack[at].clone();
    let place = batch.tabs.iter().position(shows)?;
    let tab = stack[at].tabs.remove(place);
    if stack[at].tabs.is_empty() && batch.removed_project.is_none() {
        stack.remove(at);
    }
    Some((tab, batch))
}

/// Drops these chats (deleted): they can't come back.
pub fn forget_chats(stack: &mut Vec<ClosedBatch>, chat_ids: &HashSet<String>) {
    stack.retain_mut(|batch| {
        let before = batch.tabs.len();
        batch.tabs.retain(|tab| {
            tab.chat_id
                .as_ref()
                .is_none_or(|chat| !chat_ids.contains(chat))
        });
        batch.tabs.len() == before || !batch.tabs.is_empty() || batch.removed_project.is_some()
    });
}

/// A removed project with nothing else to bring back: after a restart, say.
pub fn removed_batch(project: Project, removed_at: f64) -> ClosedBatch {
    ClosedBatch {
        id: format!("removed-{}", project.id),
        closed_at: removed_at,
        removed_project: Some(project),
        ..ClosedBatch::default()
    }
}

/// A removed project is back: its batch is an ordinary close from then on.
pub fn project_restored(stack: &mut Vec<ClosedBatch>, project_id: &str) {
    stack.retain_mut(|batch| {
        if batch
            .removed_project
            .as_ref()
            .is_none_or(|project| project.id != project_id)
        {
            return true;
        }
        (batch.removed_project, batch.front, batch.unread) = (None, None, None);
        !batch.tabs.is_empty()
    });
}

/// A closed tab as a tab again. A chat comes back cold, waking when it is selected, with its draft and place in the
/// conversation waiting for its pane; a new chat's page gets its typed prompt back as a prefill.
pub fn reopened_tab(entry: &ClosedTab, now: f64) -> Tab {
    let draft = draft_tab(&entry.project_id, &entry.connection_id);
    let base = Tab {
        pinned: entry.pinned.then_some(true),
        provider: entry.provider.clone().or_else(|| draft.provider.clone()),
        ..draft
    };
    if entry.chat_id.is_some() {
        return Tab {
            title: entry.title.clone(),
            chat_id: entry.chat_id.clone(),
            status: TabStatus::Cold,
            reopened: entry.view.clone(),
            ..base
        };
    }
    let picked = entry.draft.clone().unwrap_or_default();
    let prefill = entry.view.as_ref().map(|view| Prefill {
        text: view.draft.clone().unwrap_or_default(),
        references: view.references.clone(),
        nonce: now,
        ..Prefill::default()
    });
    Tab {
        title: "New chat".to_owned(),
        model: picked.model,
        account: picked.account.or(base.account),
        effort: picked.effort,
        fast_mode: picked.fast_mode,
        draft_mode: picked.mode.or(base.draft_mode),
        isolate: picked.isolate.or(base.isolate),
        prefill: prefill.or(base.prefill),
        ..base
    }
}

/// A tab's place in its project's group, counting only the tabs of that project.
pub fn group_index_of(tabs: &[Arc<Tab>], tab_id: &str) -> Option<usize> {
    let at = tabs.iter().position(|tab| tab.id == tab_id)?;
    Some(
        tabs[..at]
            .iter()
            .filter(|tab| tab.project_id == tabs[at].project_id)
            .count(),
    )
}

/// Put reopened tabs back where they sat in their groups, as far as the group still reaches; a group that's gone starts
/// again at the end. Tabs go in from the front of each group, so a batch lands in its old order.
pub fn place_reopened(
    tabs: &[Arc<Tab>],
    reopened: &[(Arc<Tab>, Option<usize>)],
    pinned_projects: &HashSet<String>,
) -> Tabs {
    let mut order: Vec<&(Arc<Tab>, Option<usize>)> = reopened.iter().collect();
    order.sort_by_key(|(_, index)| index.unwrap_or(usize::MAX));
    let mut next = tabs.to_vec();
    for (tab, index) in order {
        let group: Vec<usize> = (0..next.len())
            .filter(|at| next[*at].project_id == tab.project_id)
            .collect();
        let Some(last) = group.last() else {
            let unpinned = next
                .iter()
                .position(|entry| !pinned_projects.contains(&entry.project_id));
            let at = unpinned
                .filter(|_| pinned_projects.contains(&tab.project_id))
                .unwrap_or(next.len());
            next.insert(at, Arc::clone(tab));
            continue;
        };
        let pinned = group.iter().filter(|at| next[**at].is_pinned()).count();
        let (least, most) = if tab.is_pinned() {
            (0, pinned)
        } else {
            (pinned, group.len())
        };
        let slot = index.unwrap_or(most).clamp(least, most);
        next.insert(
            group.get(slot).copied().unwrap_or(last + 1),
            Arc::clone(tab),
        );
    }
    next
}

/// How a batch reads as one row: its tabs' titles.
pub fn batch_label(batch: &ClosedBatch) -> String {
    let titles: Vec<&str> = batch.tabs.iter().map(|tab| tab.title.as_str()).collect();
    match titles.as_slice() {
        [] => String::new(),
        [one] => (*one).to_owned(),
        many => format!("{} chats: {}", many.len(), many.join(", ")),
    }
}

/// What a reopen checks a closed tab against: what is open, and where things can run.
#[derive(Debug, Clone, Copy)]
pub struct ReopenWorld<'a> {
    pub tabs: &'a [Arc<Tab>],
    pub projects: &'a [Project],
    pub connection_ids: &'a [String],
}

/// Whether a closed tab can come back: not when it is open again since, or has nowhere to run (its project or connection
/// gone). A removed project's own tabs can; reopening them adds it back first.
pub fn reopenable(entry: &ClosedTab, batch: &ClosedBatch, world: &ReopenWorld) -> bool {
    let local = entry.connection_id == LOCAL_CONNECTION_ID;
    if entry.chat_id.is_some() && world.tabs.iter().any(|tab| tab.chat_id == entry.chat_id) {
        return false;
    }
    if !local && !world.connection_ids.contains(&entry.connection_id) {
        return false;
    }
    if entry.project_id == NO_PROJECT {
        return local;
    }
    batch
        .removed_project
        .iter()
        .chain(world.projects)
        .any(|project| project.id == entry.project_id)
}

/// What a reopen knows when it brings tabs back.
#[derive(Debug, Clone, Copy)]
pub struct ReopenPlan<'a> {
    pub open: &'a [Arc<Tab>],
    /// The store's chats; `None` when they couldn't be read, so no chat comes back.
    pub chats: Option<&'a [ChatSummary]>,
    /// The removed project's id, and the project it came back as, if it did.
    pub removed: Option<(&'a str, Option<&'a Project>)>,
    pub now: f64,
}

/// The tabs a taken batch brings back, each with the entry it came from. A removed project's entries move to the project
/// it came back as (the folder's, if it was added again meanwhile), and go when it didn't come back. A chat comes back
/// as the store has it now; one deleted since, or dropped as empty, or open again, stays closed.
pub fn plan_reopen(entries: &[ClosedTab], plan: &ReopenPlan) -> Vec<(ClosedTab, Tab)> {
    let bring = |closed: &ClosedTab| {
        let mut entry = closed.clone();
        if let Some((_, back)) = plan.removed.filter(|(id, _)| *id == entry.project_id) {
            entry.project_id = back?.id.clone();
        }
        let Some(chat_id) = &entry.chat_id else {
            let tab = reopened_tab(&entry, plan.now);
            return Some((entry, tab));
        };
        if plan
            .open
            .iter()
            .any(|tab| tab.chat_id.as_ref() == Some(chat_id))
        {
            return None;
        }
        let chat = plan.chats?.iter().find(|chat| chat.id == *chat_id)?;
        let current = ClosedTab {
            title: chat.title.clone(),
            provider: Some(chat.provider.clone()),
            connection_id: chat.connection_id.clone(),
            pinned: chat.pinned == Some(true),
            ..entry.clone()
        };
        let tab = reopened_tab(&current, plan.now);
        let worktree = chat.worktree.clone().or_else(|| tab.worktree.clone());
        Some((
            entry,
            Tab {
                model: chat.model.clone(),
                worktree,
                ..tab
            },
        ))
    };
    entries.iter().filter_map(bring).collect()
}
