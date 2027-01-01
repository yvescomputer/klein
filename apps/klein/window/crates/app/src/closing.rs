//! Closing tabs, and bringing them back.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use klein_model::binding::draft_key;
use klein_model::closed_tabs::{
    ClosedBatch, ClosedTab, MAX_CLOSED, PaneSnapshot, ReopenPlan, ReopenWorld, closed_tab,
    group_index_of, place_reopened, plan_reopen, project_restored, push_closed, removed_batch,
    reopenable, take_batch, take_latest,
};
use klein_model::held_prompts::{is_unsent, with_unsent};
use klein_model::state::{
    after_close, cold_tab, fresh_draft, is_busy, is_held, new_tab_id,
    on_start_page, place_hosted_chat, replaceable_draft, sort_projects,
};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::Confirm;
use crate::ask::Ask;
use crate::sessions::Wake;

/// How a close is remembered, to take it back.
#[derive(Debug, Clone)]
pub(crate) enum CloseRecord {
    Closed,
    /// With the project removed, whose chats are archived and lose only their tabs.
    Removed(Box<Project>),
    /// Their chats are being deleted: nothing of them can come back.
    Forget,
}

impl App {
    /// What is typed in a tab, whether it is a chat or a new chat's page.
    pub(crate) fn typed_in(self, tab: &Tab) -> Option<PaneSnapshot> {
        if on_start_page(tab) {
            Some(PaneSnapshot {
                draft: self
                    .draft_texts
                    .borrow()
                    .get(&tab.id)
                    .cloned()
                    .unwrap_or_default(),
                ..PaneSnapshot::default()
            })
        } else {
            with_unsent(self.pane_snapshot(&tab.id), tab)
        }
    }

    pub(crate) fn discard(self, owner: &str, file: &Attachment) {
        self.tell(self.klein.discard_attachment(owner, file));
    }

    /// Removes tabs in one go: their sessions stop, and selection moves once, to the nearest tab left, so closing several
    /// never wakes a cold one that is about to go too.
    pub(crate) fn remove_tabs(self, ids: &HashSet<String>, record: &CloseRecord) {
        for tab in self.tabs_now().iter().filter(|tab| ids.contains(&tab.id)) {
            if let Some(session) = &tab.session_id {
                self.flush_session(session);
            }
        }
        let current = self.tabs_now();
        let closing: Vec<Arc<Tab>> = current
            .iter()
            .filter(|tab| ids.contains(&tab.id))
            .cloned()
            .collect();
        if closing.is_empty() && !matches!(record, CloseRecord::Removed(_)) {
            return;
        }
        let active = self.active_id();
        let mut remembered = Vec::new();
        let mut unsent: Vec<Arc<Tab>> = Vec::new();
        for tab in &closing {
            // Its chat is archived, and the service stops the agent. What is typed in it stays with it.
            if let (CloseRecord::Removed(_), Some(chat_id)) = (record, &tab.chat_id) {
                let kept = self.kept_draft(tab, chat_id);
                if kept.is_none() {
                    self.discard_files(tab);
                }
                unsent.extend(kept);
                self.save_timeline(tab);
                self.saves.borrow_mut().forget(chat_id);
                self.let_go(tab);
                continue;
            }
            if !matches!(record, CloseRecord::Forget) {
                let front = active.as_ref() == Some(&tab.id);
                let typed = self.typed_in(tab);
                remembered.extend(closed_tab(
                    tab,
                    front,
                    typed.as_ref(),
                    group_index_of(&current, &tab.id),
                ));
            }
            // Like those in its composer, files that never went out go with the tab.
            for file in tab
                .queue
                .iter()
                .filter(|entry| is_unsent(entry))
                .flat_map(|entry| &entry.attachments)
            {
                self.discard(tab.chat_id.as_deref().unwrap_or_default(), file);
            }
            // Its last turn may have settled too recently for the regular save; one cut short by the close keeps what it
            // did so far.
            self.save_timeline(tab);
            if let Some(chat) = &tab.chat_id {
                self.saves.borrow_mut().forget(chat);
            }
            if let Some(session) = &tab.session_id {
                self.tell(self.klein.close_session(session));
            }
            self.let_go(tab);
            self.discard_files(tab);
        }
        let removed = match record {
            CloseRecord::Removed(project) => Some(Project::clone(project)),
            _ => None,
        };
        if !matches!(record, CloseRecord::Forget) && (!remembered.is_empty() || removed.is_some()) {
            let removing = removed.is_some();
            let front = closing.iter().find(|tab| active.as_ref() == Some(&tab.id));
            let unread = closing
                .iter()
                .filter(|tab| tab.unread)
                .filter_map(|tab| tab.chat_id.clone());
            let batch = ClosedBatch {
                id: crate::new_id(),
                closed_at: now(),
                tabs: remembered,
                removed_project: removed,
                front: front
                    .and_then(|tab| tab.chat_id.clone())
                    .filter(|_| removing),
                unread: removing.then(|| unread.collect()),
            };
            self.commit_closed(|stack| push_closed(stack, batch, MAX_CLOSED));
        }
        let Some(first) = closing.first() else { return };
        let mut away: HashSet<String> = self.shelves.borrow().snoozed().keys().cloned().collect();
        away.extend(self.archived_ids());
        let (mut next, fallback) = after_close(
            &current,
            ids,
            active.as_deref(),
            &self.collapsed.peek(),
            &away,
        );
        let front_went = active.as_ref().is_some_and(|active| ids.contains(active));
        if next.is_empty() || (fallback.is_none() && front_went) {
            let fresh = Tab {
                effort: self.settings.peek().default_effort.clone(),
                ..fresh_draft(&self.projects.peek(), Some(&first.project_id))
            };
            let (id, connection) = (fresh.id.clone(), fresh.connection_id.clone());
            next.extend(unsent);
            next.push(Arc::new(fresh));
            self.commit_tabs(next);
            self.select(&id);
            self.ensure_providers(&connection);
            return;
        }
        next.extend(unsent);
        self.commit_tabs(next);
        if let Some(fallback) = fallback {
            self.go_to(&fallback.id, Wake::Later);
        }
    }

    /// Files attached but never sent go with the tab.
    fn discard_files(self, tab: &Tab) {
        for item in tab.draft_context.iter().flatten() {
            if let ComposerContextItem::Attachment(item) = item {
                self.discard(&draft_key(tab), &item.attachment);
            }
        }
    }

    fn let_go(self, tab: &Tab) {
        self.draft_texts.borrow_mut().remove(&tab.id);
        self.mount(&tab.id, false);
        self.drop_stash(&tab.id);
        self.panes.borrow_mut().remove(&tab.id);
    }

    /// The tab a removed project's chat leaves when something is typed in it.
    fn kept_draft(self, tab: &Tab, chat_id: &str) -> Option<Arc<Tab>> {
        let chats = self.chats.peek();
        let chat = chats.iter().find(|chat| chat.id == chat_id)?;
        let typed = with_unsent(self.pane_snapshot(&tab.id), tab);
        let (draft, context, references) = match (typed, &tab.reopened) {
            (Some(typed), _) => (
                typed.draft,
                typed.context.unwrap_or_default(),
                typed.references,
            ),
            (None, Some(view)) => (
                view.draft.clone().unwrap_or_default(),
                view.context.clone().unwrap_or_default(),
                view.references.clone().unwrap_or_default(),
            ),
            (None, None) => Default::default(),
        };
        let stash = self
            .stashes
            .borrow()
            .get(&tab.id)
            .cloned()
            .unwrap_or_default();
        if draft.is_empty() && context.is_empty() && references.is_empty() && stash.is_empty() {
            return None;
        }
        // A new id: an agent still starting for the old one is let go.
        let mut kept = cold_tab(
            &PersistedTab {
                id: new_tab_id(),
                project_id: tab.project_id.clone(),
                connection_id: tab.connection_id.clone(),
                ..PersistedTab::default()
            },
            Some(chat),
        );
        if !stash.is_empty() {
            self.stashes.borrow_mut().insert(kept.id.clone(), stash);
        }
        kept.reopened = Some(ReopenedView {
            draft: Some(draft),
            context: Some(context),
            references: Some(references),
            ..ReopenedView::default()
        });
        Some(Arc::new(kept))
    }

    /// Closes a tab, asking first when that would stop an agent mid-run.
    pub fn close_tab(self, tab_id: &str) {
        let ids = HashSet::from([tab_id.to_owned()]);
        let Some(busy) = self.tab_now(tab_id).filter(|tab| is_busy(tab)) else {
            self.remove_tabs(&ids, &CloseRecord::Closed);
            return;
        };
        let (title, body, label) = if is_held(&busy) {
            let count = busy.queue.len();
            let (have, them) = if count == 1 {
                ("A queued message hasn't".to_owned(), "it")
            } else {
                (format!("{count} queued messages haven't"), "them")
            };
            let body = format!("{have} been sent. Closing this chat drops {them}.");
            ("Close this chat?", body, "Close chat")
        } else {
            let body =
                "The agent is still working. Closing this chat stops it mid-turn.".to_owned();
            ("Stop this chat?", body, "Stop and close")
        };
        self.question(Confirm {
            confirm_label: label.to_owned(),
            danger: true,
            cancel_default: true,
            ..Confirm::asking(title, body, move |app| {
                app.remove_tabs(&ids, &CloseRecord::Closed)
            })
        });
    }

    /// Closes a page that isn't a chat yet. One with something typed on it can be taken back.
    pub fn close_page(self, tab_id: &str) {
        let last = |app: App| app.closed.peek().last().map(|batch| batch.id.clone());
        let before = last(self);
        self.close_tab(tab_id);
        if let Some(batch) = last(self).filter(|batch| Some(batch) != before.as_ref()) {
            self.offer_undo("Draft closed", &[], move |app| {
                app.reopen_closed(Some(&batch));
            });
        }
    }

    // ---- bringing back ----

    /// Reopens what was closed last, or the close picked. Reopens run one at a time: a second Ctrl+Shift+T waits for the
    /// first, and takes the close before it.
    pub fn reopen_closed(self, batch: Option<&str>) {
        let batch = batch.map(str::to_owned);
        if let Some(waiting) = self.reopening.borrow_mut().as_mut() {
            waiting.push_back(batch);
            return;
        }
        *self.reopening.borrow_mut() = Some(VecDeque::from([batch]));
        self.run(async move {
            loop {
                let next = self
                    .reopening
                    .borrow_mut()
                    .as_mut()
                    .and_then(VecDeque::pop_front);
                let Some(batch) = next else { break };
                self.reopen_one(batch).await;
            }
            *self.reopening.borrow_mut() = None;
        });
    }

    /// Open again since, or with nowhere to run: those don't come back.
    fn can_reopen(self, entry: &ClosedTab, batch: &ClosedBatch) -> bool {
        let ids: Vec<String> = self
            .connections
            .peek()
            .iter()
            .map(|entry| entry.id.clone())
            .collect();
        reopenable(
            entry,
            batch,
            &ReopenWorld {
                tabs: &self.tabs_now(),
                projects: &self.projects.peek(),
                connection_ids: &ids,
            },
        )
    }

    /// A removed project is added back first; the batch's tabs return beside their groups, and the tab that was selected
    /// when they closed is selected again.
    async fn reopen_one(self, batch_id: Option<String>) {
        if self.fixture.get() {
            return;
        }
        loop {
            // Taken off the stack at once, so the next reopen brings back the close before it.
            let mut taken = None;
            self.commit_closed(|stack| {
                taken = match &batch_id {
                    Some(id) => take_batch(stack, id),
                    None => take_latest(stack, |entry, batch| self.can_reopen(entry, batch)),
                };
            });
            let Some(batch) = taken else { return };
            let entries: Vec<ClosedTab> = batch
                .tabs
                .iter()
                .filter(|entry| self.can_reopen(entry, &batch))
                .cloned()
                .collect();
            let mut back = None;
            if let Some(removed) = &batch.removed_project {
                match self.restore_removed(removed).await {
                    Ok(project) => back = Some(project),
                    Err(failure) => {
                        // Asked for by name, so say why nothing came: never reopen some other close instead.
                        let title = format!("Couldn't bring back {}", removed.name);
                        let body = failure.clone().unwrap_or_else(|| {
                            "Klein no longer has this project. Open its folder again to start over in it.".to_owned()
                        });
                        if failure.is_some() {
                            self.commit_closed(|stack| stack.push(batch));
                        }
                        self.question(Confirm::notice(title, body));
                        return;
                    }
                }
            }
            let list = self.ask(self.klein.list_chats()).await.ok();
            if let Some(list) = &list {
                let away = self.archived_ids();
                self.chats.set(Arc::new(list.clone()));
                // Its chats have their rows again, unopened, and unread where they were.
                if back.is_some() {
                    self.list_returned(list, &away, &batch);
                }
            }
            let tabs = self.tabs_now();
            let removed = batch.removed_project.as_ref();
            let pairs = plan_reopen(
                &entries,
                &ReopenPlan {
                    open: &tabs,
                    chats: list.as_deref(),
                    removed: removed.map(|project| (project.id.as_str(), back.as_ref())),
                    now: now(),
                },
            );
            let listed = |chat: &&ChatSummary| chat.archived != Some(true);
            let front = list
                .iter()
                .flatten()
                .filter(listed)
                .find(|chat| Some(&chat.id) == batch.front.as_ref());
            if pairs.is_empty() {
                // The project is back, on the chat that was open in it. One without chats opens on a new one.
                if let Some(back) = &back {
                    if let Some(front) = front {
                        self.open_chat(front);
                    } else if !list
                        .iter()
                        .flatten()
                        .filter(listed)
                        .any(|chat| chat.project_id == back.id)
                    {
                        self.new_tab(Some(&back.id));
                    }
                    return;
                }
                if batch_id.is_some() {
                    return;
                }
                continue;
            }
            let replace = self
                .active_now()
                .filter(|tab| replaceable_draft(tab))
                .map(|tab| tab.id.clone());
            let mut next = Vec::clone(&tabs);
            next.retain(|tab| Some(&tab.id) != replace.as_ref());
            let placed: Vec<(Arc<Tab>, Option<usize>)> = pairs
                .iter()
                .map(|(entry, tab)| (Arc::new(tab.clone()), entry.group_index))
                .collect();
            self.commit_tabs(place_reopened(&next, &placed, &self.pinned_projects()));
            for (_, tab) in &pairs {
                self.ensure_providers(&tab.connection_id);
            }
            if let Some(front) = front {
                self.open_chat(front);
                return;
            }
            // The tab that was selected when they closed, if it came back; the batch's first otherwise.
            let first = pairs
                .iter()
                .find(|(entry, _)| entry.active)
                .unwrap_or(&pairs[0]);
            self.activate(&first.1.id);
            return;
        }
    }

    /// The project as it came back, or why it didn't, when there is a reason.
    async fn restore_removed(self, removed: &Project) -> Result<Project, Option<String>> {
        let going = self
            .removals
            .borrow_mut()
            .get_mut(&removed.id)
            .map(|waiting| {
                let (tell, ask) = Ask::pair();
                waiting.push(tell);
                ask
            });
        if let Some(going) = going {
            _ = going.await;
        }
        let back = self
            .ask(self.klein.restore_project(&removed.id))
            .await
            .map_err(Some)?
            .ok_or(None)?;
        let mut projects = Vec::clone(&self.projects.peek());
        projects.retain(|entry| entry.id != back.id);
        projects.push(back.clone());
        self.projects.set(Arc::new(sort_projects(&projects)));
        self.commit_closed(|stack| project_restored(stack, &removed.id));
        self.forget_removed(|entry| entry.project.id == back.id);
        Ok(back)
    }

    fn list_returned(self, list: &[ChatSummary], away: &HashSet<String>, batch: &ClosedBatch) {
        let pinned = self.pinned_projects();
        let mut tabs = Vec::clone(&self.tabs_now());
        let mut returned = HashSet::new();
        for chat in list
            .iter()
            .filter(|chat| away.contains(&chat.id) && chat.archived != Some(true))
        {
            returned.insert(chat.id.clone());
            if let Some(placed) = place_hosted_chat(&tabs, chat, &pinned) {
                tabs = placed;
            }
        }
        let unread = batch.unread.clone().unwrap_or_default();
        for tab in &mut tabs {
            if let Some(chat) = tab.chat_id.clone().filter(|chat| returned.contains(chat)) {
                Arc::make_mut(tab).unread = unread.contains(&chat);
            }
        }
        self.commit_tabs(tabs);
    }

    pub(crate) fn forget_removed(self, gone: impl Fn(&RemovedProject) -> bool) {
        let removed = self.removed_projects.peek();
        if removed.iter().any(&gone) {
            let left = removed
                .iter()
                .filter(|entry| !gone(entry))
                .cloned()
                .collect();
            self.removed_projects.set(Arc::new(left));
        }
    }

    /// A removed project back, with the chats that went with it.
    pub fn bring_back_project(self, removed: &RemovedProject) {
        let own = |app: App| {
            let closed = app.closed.peek();
            let is = |batch: &&ClosedBatch| {
                batch
                    .removed_project
                    .as_ref()
                    .is_some_and(|project| project.id == removed.project.id)
            };
            closed.iter().find(is).map(|batch| batch.id.clone())
        };
        if own(self).is_none() {
            let batch = removed_batch(removed.project.clone(), removed.removed_at);
            self.commit_closed(|stack| push_closed(stack, batch, MAX_CLOSED));
        }
        if let Some(batch) = own(self) {
            self.reopen_closed(Some(&batch));
        }
    }

    /// Listed again another way (its folder opened, a chat restored), a project isn't Ctrl+Shift+T's to bring back.
    pub(crate) fn forget_listed_removals(self) {
        let listed: HashSet<String> = {
            let going = self.removals.borrow();
            let projects = self.projects.peek();
            projects
                .iter()
                .filter(|project| !going.contains_key(&project.id))
                .map(|project| project.id.clone())
                .collect()
        };
        let back: Vec<String> = self
            .closed
            .peek()
            .iter()
            .filter_map(|batch| Some(batch.removed_project.as_ref()?.id.clone()))
            .filter(|id| listed.contains(id))
            .collect();
        for id in back {
            self.commit_closed(|stack| project_restored(stack, &id));
        }
        self.forget_removed(|entry| listed.contains(&entry.project.id));
    }

    /// Ctrl+Shift+T: the chat archived or project removed last, or what was closed since.
    pub fn bring_back_last(self) {
        let gone = self.removed_projects.peek().last().cloned();
        let closed_at = self
            .closed
            .peek()
            .last()
            .map_or(0.0, |batch| batch.closed_at);
        let chats = self.chats.peek();
        let mut last: Option<(&ChatSummary, f64)> = None;
        for chat in chats.iter() {
            let Some(at) = chat.archived_at else { continue };
            let own = klein_model::shared::put_away::archived_under(&chats, chat).id == chat.id;
            if own && at > last.map_or(0.0, |(_, at)| at) {
                last = Some((chat, at));
            }
        }
        let last_at = last.map_or(0.0, |(_, at)| at);
        if let Some(gone) = gone.filter(|gone| gone.removed_at >= last_at.max(closed_at)) {
            self.bring_back_project(&gone);
        } else if let Some((chat, _)) = last.filter(|(_, at)| *at > closed_at) {
            self.open_chat(chat);
        } else {
            self.reopen_closed(None);
        }
    }
}
