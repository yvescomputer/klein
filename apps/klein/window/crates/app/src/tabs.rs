//! The open chats. The list changes at once, so whatever runs next sees it, and each tab has signals of its own: a
//! reply that streams in one chat touches nothing of another.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use hayai::{Scope, Signal, scope, signal};
use klein_model::closed_tabs::{ClosedBatch, PaneSnapshot};
use klein_model::composer_context::{add_context_item, item_references, reference_item};
use klein_model::items::Timeline;
use klein_model::project_groups::group_of;
use klein_model::state::{Tabs, regroup_tabs};
use klein_model::tab::Tab;
use klein_wire::ProjectColor;

use crate::App;

/// One open chat's signals.
#[derive(Clone, Copy)]
pub struct TabSignals {
    /// All of it. Follows every word that streams in.
    pub tab: Signal<Arc<Tab>>,
    /// All but its timeline, which is empty here: what a header or a composer follows.
    pub head: Signal<Arc<Tab>>,
    pub items: Signal<Timeline>,
}

struct Entry {
    signals: TabSignals,
    _owns: Scope,
}

#[derive(Default)]
pub(crate) struct TabStore {
    tabs: RefCell<Arc<Tabs>>,
    signals: RefCell<HashMap<String, Entry>>,
}

fn head_of(tab: &Tab) -> Arc<Tab> {
    let items = Timeline::default();
    Arc::new(Tab {
        items,
        ..tab.clone()
    })
}

impl App {
    /// The open chats as they are now, without following them.
    pub fn tabs_now(self) -> Arc<Tabs> {
        self.store.tabs.borrow().clone()
    }

    /// One open chat as it is now, without following it.
    pub fn tab_now(self, tab_id: &str) -> Option<Arc<Tab>> {
        self.store
            .tabs
            .borrow()
            .iter()
            .find(|tab| tab.id == tab_id)
            .cloned()
    }

    /// The signals of an open chat. They go when it closes, so keep them only in what is drawn for it.
    pub fn tab_signals(self, tab_id: &str) -> Option<TabSignals> {
        let signals = self.store.signals.borrow();
        signals.get(tab_id).map(|entry| entry.signals)
    }

    /// The signals of no chat, for what is drawn like a part of one.
    pub fn no_tab(self) -> TabSignals {
        let none = Arc::new(Tab::default());
        TabSignals { tab: signal(none.clone()), head: signal(none), items: signal(Timeline::default()) }
    }

    pub(crate) fn active_id(self) -> Option<String> {
        self.active_tab_id.peek()
    }

    /// The tab in front, whatever workspace is on screen.
    pub(crate) fn active_now(self) -> Option<Arc<Tab>> {
        self.tab_now(&self.active_id()?)
    }

    pub(crate) fn is_active(self, tab_id: &str) -> bool {
        self.active_tab_id
            .peek()
            .is_some_and(|active| active == tab_id)
    }

    pub(crate) fn tab_of_session(self, session: &str) -> Option<Arc<Tab>> {
        let tabs = self.store.tabs.borrow();
        tabs.iter()
            .find(|tab| tab.session_id.as_deref() == Some(session))
            .cloned()
    }

    pub(crate) fn tab_of_chat(self, chat_id: &str) -> Option<Arc<Tab>> {
        let tabs = self.store.tabs.borrow();
        tabs.iter()
            .find(|tab| tab.chat_id.as_deref() == Some(chat_id))
            .cloned()
    }

    pub(crate) fn commit_tabs(self, mut next: Tabs) {
        for tab in &mut next {
            self.take_reopened(tab);
        }
        let next = Arc::new(next);
        *self.store.tabs.borrow_mut() = next.clone();
        let mut gone = Vec::new();
        {
            let mut signals = self.store.signals.borrow_mut();
            let ids: HashSet<&str> = next.iter().map(|tab| tab.id.as_str()).collect();
            signals.retain(|id, entry| {
                let stays = ids.contains(id.as_str());
                if !stays {
                    gone.push(std::mem::replace(&mut entry._owns, scope(|| {}).1));
                }
                stays
            });
            for tab in next.iter() {
                if let Some(entry) = signals.get(&tab.id) {
                    let own = entry.signals;
                    if Arc::ptr_eq(&own.tab.peek(), tab) {
                        continue;
                    }
                    own.head.set(head_of(tab));
                    if !own.items.peek().same(&tab.items) {
                        own.items.update(|items| *items = tab.items.clone());
                    }
                    own.tab.update(|now| *now = tab.clone());
                } else {
                    let (made, owns) = scope(|| TabSignals {
                        tab: signal(tab.clone()),
                        head: signal(head_of(tab)),
                        items: signal(tab.items.clone()),
                    });
                    signals.insert(
                        tab.id.clone(),
                        Entry {
                            signals: made,
                            _owns: owns,
                        },
                    );
                }
            }
        }
        self.publish_tabs(&next);
        self.publish_active();
        // After the list no longer has them: what is drawn for a tab goes when the list changes, and may still read its
        // signals until then.
        if !gone.is_empty() {
            self.after(1_000.0, move |_| drop(gone));
        }
        self.tabs_saved_later(&next);
    }

    /// What a chat comes back with is in its composer from the start, drawn by now or not. Once that holds something of
    /// its own, or was emptied, it stays as it is.
    fn take_reopened(self, tab: &mut Arc<Tab>) {
        let Some(view) = tab.reopened.as_ref() else {
            return;
        };
        if self.draft_texts.borrow().contains_key(&tab.id) {
            return;
        }
        let text = view.draft.clone().unwrap_or_default();
        self.draft_texts.borrow_mut().insert(tab.id.clone(), text);
        if tab.chat_id.is_none() || tab.draft_context.is_some() {
            return;
        }
        let context = view.context.clone().unwrap_or_else(|| {
            let mut items = Vec::new();
            for reference in view.references.iter().flatten() {
                add_context_item(&mut items, reference_item(reference));
            }
            items
        });
        if !context.is_empty() {
            Arc::make_mut(tab).draft_context = Some(context);
        }
    }

    pub(crate) fn publish_active(self) {
        let active = self.active_id().and_then(|id| self.tab_signals(&id));
        let view = self.remote_scope();
        let shown = active
            .map(|signals| signals.head.peek())
            .filter(|tab| view.is_none_or(|scope| tab.connection_id == scope));
        self.active_tab.set(shown);
    }

    /// Changes every tab `change` has something for.
    pub(crate) fn map_tabs(self, mut change: impl FnMut(&Arc<Tab>) -> Option<Tab>) {
        let tabs = self.tabs_now();
        let mut changed = false;
        let next: Tabs = tabs
            .iter()
            .map(|tab| match change(tab) {
                Some(next) => {
                    changed = true;
                    Arc::new(next)
                }
                None => tab.clone(),
            })
            .collect();
        if changed {
            self.commit_tabs(next);
        }
    }

    pub(crate) fn put_tab(self, next: Arc<Tab>) {
        let tabs = self.tabs_now();
        let Some(at) = tabs.iter().position(|tab| tab.id == next.id) else {
            return;
        };
        if Arc::ptr_eq(&tabs[at], &next) {
            return;
        }
        let mut all = Tabs::clone(&tabs);
        all[at] = next;
        self.commit_tabs(all);
    }

    /// Changes one tab; a closed one is left alone.
    pub(crate) fn update_tab(self, tab_id: &str, change: impl FnOnce(&mut Tab)) {
        // Words a chat out of sight still holds come before whatever this adds.
        if let Some(session) = self.tab_now(tab_id).and_then(|tab| tab.session_id.clone()) {
            self.flush_session(&session);
        }
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let mut next = Tab::clone(&tab);
        change(&mut next);
        if next != *tab {
            self.put_tab(Arc::new(next));
        }
    }

    /// As `update_tab`, where a new tab is made from the old.
    pub(crate) fn amend_tab(self, tab_id: &str, change: impl FnOnce(&Tab) -> Tab) {
        self.update_tab(tab_id, |tab| *tab = change(tab));
    }

    /// The groups pinned projects head.
    pub(crate) fn pinned_projects(self) -> HashSet<String> {
        let projects = self.projects.peek();
        let pinned = projects
            .iter()
            .filter(|project| project.pinned == Some(true));
        pinned.map(|project| group_of(&project.id)).collect()
    }

    pub(crate) fn commit_closed(self, change: impl FnOnce(&mut Vec<ClosedBatch>)) {
        let mut next = Vec::clone(&self.closed.peek());
        change(&mut next);
        self.closed.set(Arc::new(next));
    }

    /// A pane that keeps its draft to itself says how to read it as the tab closes; with `None` it is gone. What goes
    /// through `keep_draft_text` and the tab's context needs none.
    pub fn register_pane(self, tab_id: &str, read: Option<crate::app::ReadPane>) {
        let mut panes = self.panes.borrow_mut();
        match read {
            Some(read) => panes.insert(tab_id.to_owned(), read),
            None => panes.remove(tab_id),
        };
    }

    /// The same for where it is scrolled to, which the thread knows and the composer, whose draft it is, does not.
    pub fn register_scroll(self, tab_id: &str, read: Option<crate::app::ReadScroll>) {
        let mut scrolls = self.scrolls.borrow_mut();
        match read {
            Some(read) => scrolls.insert(tab_id.to_owned(), read),
            None => scrolls.remove(tab_id),
        };
    }

    pub(crate) fn pane_snapshot(self, tab_id: &str) -> Option<PaneSnapshot> {
        let read = self.panes.borrow().get(tab_id).cloned();
        let scroll = self.scrolls.borrow().get(tab_id).cloned();
        let text = self.draft_texts.borrow().get(tab_id).cloned();
        let context = self.tab_now(tab_id).and_then(|tab| tab.draft_context.clone());
        // One never opened has nothing to say: what the service keeps for it stays.
        if read.is_none() && scroll.is_none() && text.is_none() && context.is_none() {
            return None;
        }
        let mut pane = read.map(|read| read()).unwrap_or_else(|| {
            let context = context.unwrap_or_default();
            PaneSnapshot {
                draft: text.unwrap_or_default(),
                references: item_references(&context),
                context: Some(context),
                ..PaneSnapshot::default()
            }
        });
        pane.scroll = pane.scroll.or_else(|| scroll.map(|read| read()));
        Some(pane)
    }

    /// A pane was opened: from here on it is kept, out of sight or not.
    pub(crate) fn mount(self, tab_id: &str, on: bool) {
        let mounted = self.mounted.peek();
        if mounted.contains(tab_id) != on {
            let mut next = HashSet::clone(&mounted);
            if on {
                next.insert(tab_id.to_owned());
            } else {
                next.remove(tab_id);
            }
            self.mounted.set(Arc::new(next));
        }
    }

    /// A folder found on a second machine joins its group: their tabs become one run.
    pub(crate) fn regroup(self) {
        if let Some(next) = regroup_tabs(&self.tabs_now()) {
            self.commit_tabs(next);
        }
    }

    /// The name and colour of a project, listed or removed.
    pub fn project_look(self, project_id: &str) -> Option<(String, ProjectColor)> {
        let projects = self.projects.get();
        if let Some(project) = projects.iter().find(|project| project.id == project_id) {
            return Some((project.name.clone(), project.color.clone()));
        }
        let removed = self.removed_projects.get();
        let entry = removed
            .iter()
            .find(|entry| entry.project.id == project_id)?;
        Some((entry.project.name.clone(), entry.project.color.clone()))
    }
}
