//! `tabs-derived.ts`: what the whole window asks of the tabs, worked out again only for what changed.

use klein_wire::PendingApproval;
use std::sync::Arc;

use crate::attention::{
    attention_line, attention_of, awaiting_approval, open_approvals, open_request_ids,
};
use crate::state::Tabs;
use crate::tab::Tab;
use crate::turn_result::last_result_label;

#[derive(Debug, Clone)]
pub struct TabsDerived {
    pub tabs: Arc<Tabs>,
    /// The tabs' ids in order; the same pointer while they don't change.
    pub tab_ids: Arc<Vec<String>>,
    /// Goes up when any tab's project changes, or the number or order of tabs.
    pub project_ids_version: u64,
    /// Goes up when anything about a tab that the layout saves changes.
    pub persisted_version: u64,
    /// The same pointer while nothing the sidebar shows changes.
    pub sidebar_tabs: Arc<Tabs>,
    /// The subthreads that need the user: chat id and why.
    pub thread_attention: Arc<Vec<(String, &'static str)>>,
    /// Open approvals waiting on the user, so their notifications can go when they do.
    pub approvals: Arc<Vec<PendingApproval>>,
    /// Any tab awaits an answer (for the window title's dot).
    pub any_awaiting: bool,
    /// Tabs waiting on an approval or a question, for the pets.
    pub pet_waiting_tabs: Arc<Tabs>,
    /// Goes up when a chat that isn't running changes what its visit notes.
    pub note_tabs_version: u64,
}

fn same_persisted(a: &Tab, b: &Tab) -> bool {
    // The permission the layout saves: the one picked for a chat that hasn't started.
    let mode = |tab: &Tab| {
        tab.draft_mode
            .clone()
            .filter(|_| tab.status == klein_wire::TabStatus::Draft)
    };
    // What the layout saves of a reply nobody has read yet: that it is unread, and why.
    let attention = |tab: &Tab| tab.unread.then(|| attention_of(tab));
    a.id == b.id
        && a.project_id == b.project_id
        && a.connection_id == b.connection_id
        && a.chat_id == b.chat_id
        && a.provider == b.provider
        && a.opened_at == b.opened_at
        && a.is_pinned() == b.is_pinned()
        && mode(a) == mode(b)
        && attention(a) == attention(b)
}

/// What the row of a finished chat says it left behind.
fn unread_result(tab: &Tab) -> Option<&str> {
    if tab.unread && !tab.running {
        last_result_label(&tab.items)
    } else {
        None
    }
}

fn same_in_sidebar(a: &Tab, b: &Tab) -> bool {
    a.id == b.id
        && a.project_id == b.project_id
        && a.connection_id == b.connection_id
        && a.chat_id == b.chat_id
        && a.provider == b.provider
        && a.title == b.title
        && a.status == b.status
        && a.running == b.running
        && a.ended == b.ended
        && a.unread == b.unread
        && a.opened_at == b.opened_at
        && a.is_pinned() == b.is_pinned()
        && a.started_by == b.started_by
        && a.worktree.as_ref().map(|tree| &tree.branch) == b.worktree.as_ref().map(|tree| &tree.branch)
        && a.execution.as_ref().map(|execution| &execution.id) == b.execution.as_ref().map(|execution| &execution.id)
        && (a.typed == Some(true)) == (b.typed == Some(true))
        && attention_of(a) == attention_of(b)
        // One request can follow another, and the files a turn changed are counted after it ended.
        && attention_line(a, attention_of(a)) == attention_line(b, attention_of(b))
        && unread_result(a) == unread_result(b)
        && awaiting_approval(a) == awaiting_approval(b)
}

fn thread_entry(tab: &Tab) -> Option<(String, &'static str)> {
    tab.started_by.as_ref()?;
    Some((tab.chat_id.clone()?, attention_of(tab)?.as_str()))
}

fn same_approvals(a: &Tab, b: &Tab) -> bool {
    let asks = |tab: &Tab| tab.session_id.is_some() && awaiting_approval(tab);
    match (asks(a), asks(b)) {
        (false, false) => true,
        (true, true) => a.session_id == b.session_id && open_request_ids(a) == open_request_ids(b),
        _ => false,
    }
}

fn pet_waits(tab: &Tab) -> Option<(&str, crate::attention::Attention, &str)> {
    let kind = attention_of(tab).filter(|kind| kind.is_waiting())?;
    Some((&tab.id, kind, &tab.title))
}

fn same_note(a: &Tab, b: &Tab) -> bool {
    let noted = |tab: &Tab| tab.chat_id.is_some() && !tab.running;
    match (noted(a), noted(b)) {
        (false, false) => true,
        (true, true) => a.chat_id == b.chat_id && a.items.same(&b.items),
        _ => false,
    }
}

/// What the window needs of the tabs on each draw. With the same tabs as before this costs nothing. When a streaming
/// answer replaced one tab out of hundreds, the others are passed by on a pointer comparison, and only what changed is
/// worked out again.
pub fn derive_tabs(before: Option<&TabsDerived>, tabs: &Arc<Tabs>) -> TabsDerived {
    if let Some(before) = before.filter(|before| Arc::ptr_eq(&before.tabs, tabs)) {
        return before.clone();
    }
    let changed: Option<Vec<(&Arc<Tab>, &Arc<Tab>)>> = before
        .filter(|before| before.tabs.len() == tabs.len())
        .map(|before| {
            before
                .tabs
                .iter()
                .zip(tabs.iter())
                .filter(|(a, b)| !Arc::ptr_eq(a, b))
                .collect()
        });
    let differs = |same: &dyn Fn(&Tab, &Tab) -> bool| match &changed {
        Some(pairs) => pairs.iter().any(|(a, b)| !same(a, b)),
        None => true,
    };
    let version = |was: fn(&TabsDerived) -> u64, same: &dyn Fn(&Tab, &Tab) -> bool| {
        before.map_or(0, |before| was(before) + u64::from(differs(same)))
    };
    fn keep<T>(
        before: Option<&TabsDerived>,
        differs: bool,
        was: fn(&TabsDerived) -> &Arc<T>,
        make: impl FnOnce() -> T,
    ) -> Arc<T> {
        match before.filter(|_| !differs) {
            Some(before) => Arc::clone(was(before)),
            None => Arc::new(make()),
        }
    }
    let awaiting = differs(&|a, b| awaiting_approval(a) == awaiting_approval(b));
    TabsDerived {
        tab_ids: keep(
            before,
            differs(&|a, b| a.id == b.id),
            |was| &was.tab_ids,
            || tabs.iter().map(|tab| tab.id.clone()).collect(),
        ),
        project_ids_version: version(|was| was.project_ids_version, &|a, b| {
            a.project_id == b.project_id
        }),
        persisted_version: version(|was| was.persisted_version, &same_persisted),
        sidebar_tabs: match before.filter(|_| !differs(&same_in_sidebar)) {
            Some(before) => Arc::clone(&before.sidebar_tabs),
            None => Arc::clone(tabs),
        },
        thread_attention: keep(
            before,
            differs(&|a, b| thread_entry(a) == thread_entry(b)),
            |was| &was.thread_attention,
            || tabs.iter().filter_map(|tab| thread_entry(tab)).collect(),
        ),
        approvals: keep(
            before,
            differs(&same_approvals),
            |was| &was.approvals,
            || open_approvals(tabs),
        ),
        any_awaiting: match before.filter(|_| !awaiting) {
            Some(before) => before.any_awaiting,
            None => tabs.iter().any(|tab| awaiting_approval(tab)),
        },
        pet_waiting_tabs: keep(
            before,
            differs(&|a, b| pet_waits(a) == pet_waits(b)),
            |was| &was.pet_waiting_tabs,
            || {
                tabs.iter()
                    .filter(|tab| pet_waits(tab).is_some())
                    .cloned()
                    .collect()
            },
        ),
        note_tabs_version: version(|was| was.note_tabs_version, &same_note),
        tabs: Arc::clone(tabs),
    }
}
