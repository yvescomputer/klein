//! What can be done to a stored chat, whether or not it is open.

use std::collections::HashSet;
use std::sync::Arc;

use klein_model::closed_tabs::forget_chats;
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::shared::put_away::{archived_under, with_subthreads_of};
use klein_model::state::{pin_project_tabs, pin_tab, place_hosted_chat, sort_chats, sort_projects};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::{Confirm, Rename};
use crate::closing::CloseRecord;
use crate::words::sentences;

impl App {
    /// Reads the list of chats again.
    pub fn refresh_chats(self) {
        // The fixture's chats aren't in the store; reading it would swap in the real ones.
        if self.fixture.get() {
            return;
        }
        self.ask(self.klein.list_chats()).then(move |chats| {
            if let Ok(chats) = chats {
                self.chats.set(Arc::new(chats));
            }
        });
    }

    pub(crate) fn change_chat(self, chat_id: &str, change: impl FnOnce(&mut ChatSummary)) {
        let mut chats = Vec::clone(&self.chats.peek());
        if let Some(chat) = chats.iter_mut().find(|chat| chat.id == chat_id) {
            change(chat);
            self.chats.set(Arc::new(chats));
        }
    }

    pub(crate) fn chat_now(self, chat_id: &str) -> Option<ChatSummary> {
        self.chats
            .peek()
            .iter()
            .find(|chat| chat.id == chat_id)
            .cloned()
    }

    pub(crate) fn is_archived(self, chat_id: &str) -> bool {
        self.chats
            .peek()
            .iter()
            .any(|chat| chat.id == chat_id && chat.archived == Some(true))
    }

    pub(crate) fn archived_ids(self) -> HashSet<String> {
        let chats = self.chats.peek();
        let away = chats.iter().filter(|chat| chat.archived == Some(true));
        away.map(|chat| chat.id.clone()).collect()
    }

    pub fn rename_chat(self, chat_id: &str, title: &str) {
        self.tell(self.klein.rename_chat(chat_id, title));
        self.change_chat(chat_id, |chat| title.clone_into(&mut chat.title));
        self.map_tabs(|tab| {
            (tab.chat_id.as_deref() == Some(chat_id)).then(|| Tab {
                title: title.to_owned(),
                ..Tab::clone(tab)
            })
        });
    }

    /// Asks for a chat's new name.
    pub fn ask_chat_name(self, chat_id: &str) {
        let title = self
            .tab_of_chat(chat_id)
            .map(|tab| tab.title.clone())
            .or_else(|| self.chat_now(chat_id).map(|chat| chat.title));
        if let Some(initial) = title {
            self.rename.set(Some(Rename::Chat {
                chat_id: chat_id.to_owned(),
                initial,
            }));
        }
    }

    /// The name dialog's answer; an empty or unchanged one only closes it.
    pub fn finish_rename(self, name: &str) {
        let asked = self.rename.peek();
        self.rename.set(None);
        let name = name.trim();
        match asked {
            Some(Rename::Chat { chat_id, initial }) if !name.is_empty() && name != initial => {
                self.rename_chat(&chat_id, name);
            }
            Some(Rename::Project {
                project_id,
                initial,
            }) if !name.is_empty() && name != initial => {
                self.rename_project(&project_id, name);
            }
            _ => return,
        }
        self.refresh_chats();
    }

    pub fn dismiss_rename(self) {
        self.rename.set(None);
    }

    // ---- the archive ----

    /// Marks a chat and its subthreads here, as the service does.
    pub(crate) fn mark_archived(self, chat_id: &str, archived: bool) {
        let all = self.chats.peek();
        let Some(chat) = all.iter().find(|chat| chat.id == chat_id) else {
            return;
        };
        let head = if archived {
            chat
        } else {
            archived_under(&all, chat)
        };
        let family: HashSet<String> = with_subthreads_of(&all, &head.id)
            .iter()
            .map(|chat| chat.id.clone())
            .collect();
        let at = now();
        let mut homes = HashSet::new();
        let next: Vec<ChatSummary> = all
            .iter()
            .map(|chat| {
                if !family.contains(&chat.id) {
                    return chat.clone();
                }
                homes.insert(chat.project_id.clone());
                ChatSummary {
                    archived: archived.then_some(true),
                    archived_at: archived.then_some(at),
                    ..chat.clone()
                }
            })
            .collect();
        self.chats.set(Arc::new(next));
        if archived {
            return;
        }
        // A chat in use has its project in the lists.
        let removed = self.removed_projects.peek();
        let back: Vec<Project> = removed
            .iter()
            .filter(|entry| homes.contains(&entry.project.id))
            .map(|entry| Project {
                removed_at: None,
                ..entry.project.clone()
            })
            .collect();
        if !back.is_empty() {
            let projects: Vec<Project> = self.projects.peek().iter().cloned().chain(back).collect();
            self.projects.set(Arc::new(sort_projects(&projects)));
            self.forget_removed(|entry| homes.contains(&entry.project.id));
        }
    }

    /// Gives a chat its place in the list, if it has none.
    pub(crate) fn list_chat(self, chat_id: &str, unread: bool) {
        let Some(chat) = self.chat_now(chat_id) else {
            return;
        };
        let Some(mut next) = place_hosted_chat(&self.tabs_now(), &chat, &self.pinned_projects())
        else {
            return;
        };
        if !unread {
            for tab in next
                .iter_mut()
                .filter(|tab| tab.chat_id.as_deref() == Some(chat_id))
            {
                let tab = Arc::make_mut(tab);
                tab.unread = false;
                tab.opened_at = Some(now());
            }
        }
        self.commit_tabs(next);
    }

    /// Archives a chat with its subthreads, or brings them back. An agent at work goes on in its tab, out of the list,
    /// and the chat comes back with its result.
    pub fn archive_chat(self, chat_id: &str, archived: bool) {
        self.mark_archived(chat_id, archived);
        let family: Vec<String> = if archived {
            with_subthreads_of(&self.chats.peek(), chat_id)
                .iter()
                .map(|chat| chat.id.clone())
                .collect()
        } else {
            vec![chat_id.to_owned()]
        };
        // The service from before an update ends what it archives, and takes one chat at a time.
        let each = if self.archive_keeps_working.get() {
            vec![chat_id.to_owned()]
        } else {
            family.clone()
        };
        let asks: Vec<_> = each
            .iter()
            .map(|id| self.ask(self.klein.archive_chat(id, archived)))
            .collect();
        self.run(async move {
            let mut failure = None;
            for ask in asks {
                if let Err(error) = ask.await {
                    failure.get_or_insert(error);
                }
            }
            if let Some(error) = failure {
                self.report_launch(error);
            }
            self.refresh_chats();
        });
        if archived {
            for id in &family {
                self.forget_archived(id);
            }
        }
    }

    /// An archived chat at rest lets go of its history, which opening it loads again, unless something is typed in it.
    pub(crate) fn forget_archived(self, chat_id: &str) {
        let Some(tab) = self.tab_of_chat(chat_id) else {
            return;
        };
        if tab.asleep.is_none()
            || self.is_active(&tab.id)
            || !tab.queue.is_empty()
            || !self.is_archived(chat_id)
        {
            return;
        }
        let typed = self.pane_snapshot(&tab.id).is_some_and(|typed| {
            !typed.draft.is_empty()
                || !typed.references.is_empty()
                || typed.context.is_some_and(|context| !context.is_empty())
        });
        if typed || !self.stash(&tab.id).is_empty() {
            return;
        }
        self.mount(&tab.id, false);
        self.saves.borrow_mut().forget(chat_id);
        self.update_tab(&tab.id, |tab| {
            tab.asleep = None;
            tab.items = klein_model::items::Timeline::default();
        });
    }

    /// Back in the list, where a chat just used would be.
    pub fn restore_chats(self, chat_ids: &[String]) {
        for id in chat_ids {
            self.archive_chat(id, false);
            self.list_chat(id, false);
        }
    }

    /// Deletes archived chats for good, once the user says so.
    pub fn delete_chats(self, chat_ids: &[String]) {
        let all = self.chats.peek();
        let picked: Vec<ChatSummary> = chat_ids
            .iter()
            .filter_map(|id| all.iter().find(|chat| chat.id == *id))
            .cloned()
            .collect();
        let mut doomed: Vec<ChatSummary> = Vec::new();
        for chat in picked
            .iter()
            .flat_map(|chat| with_subthreads_of(&all, &chat.id))
        {
            if !doomed.iter().any(|known| known.id == chat.id) {
                doomed.push(chat.clone());
            }
        }
        if picked.is_empty() {
            return;
        }
        let asks: Vec<_> = doomed
            .iter()
            .filter_map(|chat| {
                let tree = chat
                    .worktree
                    .as_ref()
                    .filter(|_| chat.connection_id == LOCAL_CONNECTION_ID)?;
                let target = DirTarget {
                    project_id: chat.project_id.clone(),
                    chat_id: Some(chat.id.clone()),
                };
                Some((
                    tree.branch.clone(),
                    self.ask(self.klein.git_uncommitted(&target)),
                ))
            })
            .collect();
        self.run(async move {
            let mut unsaved = Vec::new();
            for (branch, ask) in asks {
                if ask.await.unwrap_or(true) {
                    unsaved.push(branch);
                }
            }
            self.confirm_delete(&picked, doomed, &unsaved);
        });
    }

    fn confirm_delete(self, picked: &[ChatSummary], doomed: Vec<ChatSummary>, unsaved: &[String]) {
        let ids: HashSet<String> = doomed.iter().map(|chat| chat.id.clone()).collect();
        let own = move |tab: &Tab, ids: &HashSet<String>| {
            tab.chat_id.as_ref().is_some_and(|chat| ids.contains(chat))
        };
        let working = self
            .tabs_now()
            .iter()
            .filter(|tab| tab.running && own(tab, &ids))
            .count();
        let single = picked.len() == 1;
        let threads = doomed.len() - picked.len();
        let with_threads = match threads {
            0 => String::new(),
            1 => ", 1 subthread".to_owned(),
            more => format!(", {more} subthreads"),
        };
        let body = sentences(&[
            format!(
                "{}{with_threads} and {} restore points are deleted for good.",
                if single { "The chat" } else { "They" },
                if single && threads == 0 {
                    "its"
                } else {
                    "their"
                }
            ),
            match working {
                0 => String::new(),
                1 if single => "An agent is still working in it and will be stopped.".to_owned(),
                1 => "An agent is still working and will be stopped.".to_owned(),
                more => format!("{more} agents are still working and will be stopped."),
            },
            match unsaved.len() {
                0 => String::new(),
                count => {
                    let whose = if single && doomed.len() == 1 {
                        "Its worktree has".to_owned()
                    } else if count == 1 {
                        "One worktree has".to_owned()
                    } else {
                        format!("{count} worktrees have")
                    };
                    let stays = if count == 1 {
                        "That folder stays"
                    } else {
                        "Those folders stay"
                    };
                    format!(
                        "{whose} uncommitted work ({}). {stays} on disk.",
                        unsaved.join(", ")
                    )
                }
            },
        ]);
        let title = if single {
            format!("Delete “{}”?", picked[0].title)
        } else {
            format!("Delete {} chats?", picked.len())
        };
        let confirm_label = if working > 0 {
            "Stop and delete".to_owned()
        } else if single {
            "Delete permanently".to_owned()
        } else {
            format!("Delete {} permanently", picked.len())
        };
        let list = if single {
            Vec::new()
        } else {
            picked.iter().map(|chat| chat.title.clone()).collect()
        };
        self.question(Confirm {
            list,
            confirm_label,
            danger: true,
            cancel_default: true,
            ..Confirm::asking(title, body, move |app| {
                app.commit_closed(|stack| forget_chats(stack, &ids));
                let tabs: HashSet<String> = app
                    .tabs_now()
                    .iter()
                    .filter(|tab| own(tab, &ids))
                    .map(|tab| tab.id.clone())
                    .collect();
                app.remove_tabs(&tabs, &CloseRecord::Forget);
                for id in &ids {
                    app.saves.borrow_mut().forget(id);
                }
                let mut left = Vec::clone(&app.chats.peek());
                left.retain(|chat| !ids.contains(&chat.id));
                app.chats.set(Arc::new(left));
                app.delete_each(doomed.clone());
            })
        });
    }

    fn delete_each(self, doomed: Vec<ChatSummary>) {
        self.run(async move {
            let mut notes = Vec::new();
            let mut failed = Vec::new();
            // One after the other: chats can share a worktree, and the last one takes it along.
            for chat in doomed {
                match self.ask(self.klein.delete_chat(&chat.id)).await {
                    Ok(kept) => notes.extend(kept),
                    Err(_) => failed.push(format!("“{}”", chat.title)),
                }
            }
            if !failed.is_empty() {
                self.report_launch(format!("Couldn’t delete {}.", failed.join(", ")));
            }
            self.refresh_chats();
            // What deleting them left on disk (a worktree with work in it, an unmerged branch), if anything.
            if !notes.is_empty() {
                self.question(Confirm::notice("Some work was kept", notes.join("\n")));
            }
        });
    }

    // ---- pins and threads ----

    pub fn pin_chat(self, chat_id: &str, pinned: bool) {
        self.tell(self.klein.pin_chat(chat_id, pinned));
        self.change_chat(chat_id, |chat| chat.pinned = pinned.then_some(true));
        self.chats.set(Arc::new(sort_chats(&self.chats.peek())));
    }

    pub fn toggle_pin_tab(self, tab_id: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let pinned = !tab.is_pinned();
        if let Some(next) = pin_tab(&self.tabs_now(), tab_id, pinned) {
            self.commit_tabs(next);
        }
        if let Some(chat) = &tab.chat_id {
            self.pin_chat(chat, pinned);
        }
    }

    /// A subthread the user wants as a thread of its own (it grew into its own piece of work): it leaves its starter,
    /// stops reporting back to it, and may start threads itself.
    pub fn promote_tab(self, tab_id: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let Some(from) = tab.started_by.clone() else {
            return;
        };
        self.map_tabs(|entry| {
            (entry.id == tab_id).then(|| Tab {
                started_by: None,
                ..Tab::clone(entry)
            })
        });
        if let Some(chat) = &tab.chat_id {
            self.tell(self.klein.promote_thread(chat));
            self.change_chat(chat, |chat| {
                chat.started_by = None;
                chat.spawned_from = Some(from);
            });
        }
    }

    pub fn toggle_pin_project(self, project_id: &str) {
        let mut projects = Vec::clone(&self.projects.peek());
        let Some(project) = projects.iter_mut().find(|project| project.id == project_id) else {
            return;
        };
        let pinned = project.pinned != Some(true);
        project.pinned = pinned.then_some(true);
        self.tell(self.klein.pin_project(project_id, pinned));
        self.projects.set(Arc::new(sort_projects(&projects)));
        if let Some(next) = pin_project_tabs(&self.tabs_now(), project_id, &self.pinned_projects())
        {
            self.commit_tabs(next);
        }
    }

    // ---- unread ----

    /// Marks a chat unread again, or a saved one by opening a place for it in the list.
    pub(crate) fn watch_chat(self, chat_id: &str, on: bool) {
        let mut watched = klein_model::chat_visits::WatchedChats::clone(&self.watched.peek());
        if watched.watch(chat_id, on) {
            self.keep
                .set(klein_model::chat_visits::WATCH_KEY, &watched.to_json());
            self.watched.set(Arc::new(watched));
        }
    }

    /// Say so when this chat's turn ends, whatever Settings say about finished chats.
    pub fn notify_when_done(self, chat_id: &str, on: bool) {
        self.watch_chat(chat_id, on);
    }
}
