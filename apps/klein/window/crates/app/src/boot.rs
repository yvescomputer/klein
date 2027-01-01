//! Loading the workspace, and what follows from it for as long as the window is open.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use hayai::{effect, memo, untrack};
use klein_model::attention::awaiting_approval;
use klein_model::binding::{draft_key, without_archived};
use klein_model::chat_sort::restored_filter;
use klein_model::held_prompts::is_unsent;
use klein_model::pane_widths::{
    CHAT_MIN, SIDE_PANEL_MIN, SIDEBAR_MAX, SIDEBAR_MIN, restored_width,
};
use klein_model::project_groups::set_grouped_projects;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::sidebar_shelves::{ARCHIVED_KEY, take_settled};
use klein_model::state::{
    OpenedFolder, Tabs, blank_draft, cold_tab, drop_duplicate_drafts, fresh_draft,
    open_folder_chats, place_computer_prompts, place_hosted_chat, restored_collapsed,
    showed_workflow,
};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;
use serde_json::{Value, json};

use crate::App;
use crate::app::Onboarding;
use crate::convert::{context_of, read_as};

/// The branches wait this long for the restored chat, should its history never come.
const FIRST_CHAT_MS: f64 = 4_000.0;

/// Takes out of a saved layout what an older Klein, or a hand, wrote otherwise: that is left at its default, and the
/// chats open all the same.
fn readable(layout: &mut Value) {
    let Some(layout) = layout.as_object_mut() else {
        return;
    };
    for name in ["sidebarWidth", "sidePanelWidth", "documentPanelWidth"] {
        if layout.get(name).is_some_and(|width| !width.is_number()) {
            layout.remove(name);
        }
    }
    for name in ["projectOrder", "collapsed"] {
        match layout.get_mut(name) {
            Some(Value::Array(ids)) => ids.retain(Value::is_string),
            Some(_) => _ = layout.remove(name),
            None => {}
        }
    }
    match layout.get_mut("chatFilter") {
        Some(Value::Object(filter)) => {
            if !filter.get("provider").is_some_and(Value::is_string) {
                filter.remove("provider");
            }
            // Listed unless it was switched off.
            let idle = filter.get("idleProjects") != Some(&Value::Bool(false));
            filter.insert("idleProjects".to_owned(), Value::Bool(idle));
        }
        Some(_) => _ = layout.remove("chatFilter"),
        None => {}
    }
}

/// The workspace, with the tabs that showed a workflow run: only the JSON says so.
struct Saved {
    info: Bootstrap,
    runs: HashSet<String>,
}

impl<'de> serde::Deserialize<'de> for Saved {
    fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let mut value = Value::deserialize(from)?;
        readable(&mut value["layout"]);
        let tabs = value["layout"]["tabs"].as_array();
        let runs = tabs
            .into_iter()
            .flatten()
            .filter(|tab| showed_workflow(tab));
        let runs = runs
            .filter_map(|tab| Some(tab["id"].as_str()?.to_owned()))
            .collect();
        let info = Bootstrap::deserialize(value).map_err(serde::de::Error::custom)?;
        Ok(Self { info, runs })
    }
}

impl App {
    /// Loads the workspace and listens from now on. Called once the window is there to show it.
    pub fn start(self) {
        self.listen();
        self.boot();
    }

    /// Loads it again, after it couldn't be.
    pub fn boot(self) {
        self.boot_error.set(None);
        self.ask(self.klein.ask::<Saved>("app:bootstrap", Args::new()))
            .then(move |saved| match saved {
                Ok(saved) => self.restore(saved),
                Err(error) => self.boot_error.set(Some(error)),
            });
    }

    fn restore(self, Saved { info, runs }: Saved) {
        self.home_dir.set(info.home_dir);
        self.platform.set(info.platform);
        self.mobile_status.set(info.mobile);
        self.nightly.set(info.nightly == Some(true));
        self.update.set(info.update);
        self.store_error.set(info.store_error);
        self.default_terminal.set(info.default_terminal);
        self.default_editor.set(info.default_editor);
        self.editors.set(Arc::new(info.editors.unwrap_or_default()));
        // Only a workspace with nothing in it yet is welcomed: people updating Klein already know it. One project is
        // allowed: the folder Klein was opened in is added before anything else.
        let fresh = !info.settings.onboarded && info.projects.len() <= 1 && info.chats.is_empty();
        self.onboarding.set(fresh.then_some(Onboarding::Welcome));
        self.themes.set(Arc::new(info.themes));
        self.pets.set(Arc::new(info.pets));
        let checklists = info.checklists.unwrap_or_default();
        self.checklists.set(
            checklists
                .into_iter()
                .map(|(id, list)| (id, Arc::new(list)))
                .collect(),
        );
        self.computer.set(Arc::new(info.computer));
        self.remote.set(info.remote);
        self.computer_accent.set(info.computer_accent);
        *self.computer_prompts.borrow_mut() = info.computer_prompts.clone();
        self.connections.set(Arc::new(info.connections));
        let removed = info.removed_projects.unwrap_or_default();

        let by_id: HashMap<&str, &ChatSummary> = info
            .chats
            .iter()
            .map(|chat| (chat.id.as_str(), chat))
            .collect();
        let known: HashSet<String> = std::iter::once(NO_PROJECT.to_owned())
            .chain(info.projects.iter().map(|project| project.id.clone()))
            .chain(removed.iter().map(|entry| entry.project.id.clone()))
            .collect();
        set_grouped_projects(&info.projects);
        let pinned: HashSet<String> = info
            .projects
            .iter()
            .filter(|project| project.pinned == Some(true))
            .map(|project| project.id.clone())
            .collect();
        let warm: HashMap<String, Tab> = info
            .warm_tabs
            .unwrap_or_default()
            .iter()
            .filter_map(read_as::<Tab>)
            .map(|tab| (tab.id.clone(), tab))
            .collect();
        let live_chats = info.live_chats.unwrap_or_default();
        let live: HashSet<String> = live_chats.iter().cloned().collect();
        self.archive_keeps_working
            .set(info.archive_keeps_working == Some(true));
        *self.reconnect_chats.borrow_mut() = live.clone();
        let drafts = info.drafts.unwrap_or_default();
        let archived = |chat: &str| {
            by_id
                .get(chat)
                .is_some_and(|chat| chat.archived == Some(true))
        };
        let restored: Tabs = info
            .layout
            .tabs
            .iter()
            // A tab whose project was removed elsewhere has nowhere to run.
            .filter(|tab| known.contains(&tab.project_id) && !runs.contains(&tab.id))
            // An archived chat needs one only for an agent at work or a message not sent yet.
            .filter(|tab| {
                tab.chat_id.as_ref().is_none_or(|chat| {
                    !archived(chat)
                        || live.contains(chat)
                        || warm.contains_key(&tab.id)
                        || drafts.get(chat.as_str()).is_some()
                })
            })
            .map(|persisted| {
                let previous = warm.get(&persisted.id).filter(|previous| {
                    previous.chat_id == persisted.chat_id
                        && previous.project_id == persisted.project_id
                });
                if let Some(previous) = previous {
                    let mut tab = previous.clone();
                    // A handoff or a wake started in the old window has nobody here to finish binding it. Reconnect to
                    // the session the workspace kept.
                    if tab.status == TabStatus::Starting && tab.chat_id.is_some() {
                        tab.handoff = None;
                        tab.session_id = None;
                        tab.status = TabStatus::Cold;
                    }
                    return Arc::new(tab);
                }
                let chat = persisted
                    .chat_id
                    .as_deref()
                    .and_then(|id| by_id.get(id))
                    .copied();
                let mut cold = cold_tab(persisted, chat);
                if let Some(kept) = drafts.get(draft_key(&cold).as_str()) {
                    let context = context_of(&kept.context);
                    if cold.status == TabStatus::Draft {
                        self.draft_texts
                            .borrow_mut()
                            .insert(cold.id.clone(), kept.draft.clone());
                        cold.typed = Some(true);
                        cold.draft_context = Some(context);
                    } else {
                        cold.reopened = Some(ReopenedView {
                            draft: Some(kept.draft.clone()),
                            context: Some(context),
                            ..ReopenedView::default()
                        });
                    }
                }
                Arc::new(cold)
            })
            .collect();
        let mut restored = drop_duplicate_drafts(&restored);

        // Folders named on the command line each open in a chat, the way they do when Klein is running.
        let launched: Vec<String> = info
            .open_project_ids
            .unwrap_or_default()
            .into_iter()
            .filter(|id| known.contains(id))
            .collect();
        // An archived chat whose agent still works has a tab, but isn't one to open on.
        if without_archived(&restored, &info.chats).is_empty() {
            let first = launched.first().map(String::as_str);
            restored.push(Arc::new(fresh_draft(&info.projects, first)));
        }
        let openable = without_archived(&restored, &info.chats);
        let saved_active = info.layout.active_tab_id.as_deref();
        let front = openable
            .iter()
            .find(|tab| Some(tab.id.as_str()) == saved_active)
            .or(openable.first())
            .map(|tab| tab.id.clone());
        let effort = info.settings.default_effort.clone();
        let folders: Vec<OpenedFolder> = launched
            .iter()
            .map(|id| OpenedFolder {
                project_id: id.clone(),
                connection_id: LOCAL_CONNECTION_ID.to_owned(),
            })
            .collect();
        let (tabs, launch_active) = open_folder_chats(
            &restored,
            front.as_deref(),
            &folders,
            effort.as_ref(),
            &pinned,
        );
        // A new chat starts on the default effort, so its picker shows what its first turn sends.
        let tabs: Tabs = tabs
            .iter()
            .map(|tab| {
                if tab.status == TabStatus::Draft && !warm.contains_key(&tab.id) {
                    Arc::new(Tab {
                        effort: effort.clone(),
                        ..Tab::clone(tab)
                    })
                } else {
                    tab.clone()
                }
            })
            .collect();
        // Cards still waiting from before a reload go back into their chats' tabs.
        let mut opening = place_computer_prompts(
            &tabs,
            &info.computer_prompts,
            &info.chats,
            launch_active.as_deref().or(front.as_deref()),
            &pinned,
        );
        // Live chats can arrive while the window is detached or reloading.
        for chat in live_chats.iter().filter_map(|id| by_id.get(id.as_str())) {
            if chat.connection_id == LOCAL_CONNECTION_ID
                && known.contains(&chat.project_id)
                && let Some(placed) = place_hosted_chat(&opening, chat, &pinned)
            {
                opening = placed;
            }
        }
        for tab in &opening {
            if let Some(kept) = drafts
                .get(draft_key(tab).as_str())
                .filter(|kept| !kept.stash.is_empty())
            {
                self.stashes
                    .borrow_mut()
                    .insert(tab.id.clone(), kept.stash.clone());
            }
        }
        *self.saved_drafts.borrow_mut() = drafts
            .iter()
            .map(|(key, draft)| (key.to_string(), json!(draft).to_string()))
            .collect();
        // A dropped duplicate draft hands selection to the draft kept in its place, and a folder named on the command
        // line opens in front.
        let active = launch_active
            .filter(|_| !launched.is_empty())
            .or_else(|| {
                let tab = openable
                    .iter()
                    .find(|tab| Some(tab.id.as_str()) == saved_active)?;
                Some(tab.id.clone())
            })
            .or_else(|| {
                let tabs = &info.layout.tabs;
                let saved = tabs
                    .iter()
                    .find(|tab| Some(tab.id.as_str()) == saved_active)?;
                let blank = blank_draft(&opening, &saved.project_id, &saved.connection_id)?;
                Some(blank.id.clone())
            })
            .or(front);
        let active_tab = opening
            .iter()
            .find(|tab| Some(&tab.id) == active.as_ref())
            .cloned();
        // What the version before this one listed under Settled.
        let settled = if self.archive_keeps_working.get() {
            let stored = self.keep.get(klein_model::sidebar_shelves::SHELF_KEY);
            let first = self.keep.get(ARCHIVED_KEY).is_none();
            let (ids, next) = take_settled(&info.chats, &opening, stored.as_deref(), first);
            self.keep.set(ARCHIVED_KEY, "1");
            if let Some(next) = next {
                self.keep
                    .set(klein_model::sidebar_shelves::SHELF_KEY, &next);
            }
            let front = active_tab.as_ref().and_then(|tab| tab.chat_id.clone());
            ids.into_iter()
                .filter(|id| Some(id) != front.as_ref() && !live.contains(id))
                .collect()
        } else {
            Vec::new()
        };
        // The active tab's group stays open, whatever was saved.
        let shut = restored_collapsed(
            &info.layout.collapsed.unwrap_or_default(),
            &known,
            active_tab.as_ref().map(|tab| tab.project_id.as_str()),
        );
        self.settings.set(Arc::new(info.settings));
        self.projects.set(Arc::new(info.projects));
        self.removed_projects.set(Arc::new(removed));
        self.chats.set(Arc::new(info.chats));
        self.mounted.set(Arc::default());
        self.commit_tabs(opening);
        self.active_tab_id.set(active);
        self.publish_active();
        self.chats_hidden
            .set(info.layout.chats_hidden.unwrap_or(false));
        self.chat_filter
            .set(restored_filter(info.layout.chat_filter.as_ref()));
        self.saved_project_order
            .set(info.layout.project_order.map(Arc::new));
        self.collapsed.set(Arc::new(shut));
        if let Some(starter) = active_tab.and_then(|tab| tab.started_by.clone()) {
            self.open_threads.set(Arc::new(HashSet::from([starter])));
        }
        let width =
            |saved: Option<f64>, min: f64, max: f64| restored_width(&json!(saved), min, max);
        self.sidebar_width
            .set(width(info.layout.sidebar_width, SIDEBAR_MIN, SIDEBAR_MAX));
        // A width dragged on a bigger screen isn't the one saved on this one.
        let widest = self.window_width.peek() - CHAT_MIN;
        self.side_panel_width
            .set(width(info.layout.side_panel_width, SIDE_PANEL_MIN, widest));
        self.document_panel_width.set(width(
            info.layout.document_panel_width,
            SIDE_PANEL_MIN,
            widest,
        ));
        self.booted.set(true);
        self.after(16.0, |app| app.settled.set(true));
        if !settled.is_empty() {
            self.run(async move {
                for id in settled {
                    _ = self.ask(self.klein.archive_chat(&id, true)).await;
                }
                self.refresh_chats();
            });
        }
        self.load_stores();
        self.resume_restored();
    }

    /// Takes delivery up only once the restored tabs and all listeners exist. A crash may have left live sessions
    /// without an in-memory tab.
    fn resume_restored(self) {
        let waiting = self.reconnect_chats.take();
        for tab in self.tabs_now().iter() {
            let Some(chat) = tab
                .chat_id
                .as_ref()
                .filter(|_| tab.status == TabStatus::Cold)
            else {
                continue;
            };
            if waiting.contains(chat) || tab.queue.iter().any(is_unsent) {
                self.restart(&tab.id);
            }
        }
        self.tell(self.klein.window_ready());
        self.drafts_ready.set(true);
    }

    /// What the page's effects did: each follows what it read and runs again when that changes.
    pub(crate) fn follow(self) {
        // Before anything else groups tabs: a folder on several machines is one group.
        effect(move || {
            let projects = self.scoped_projects();
            untrack(|| set_grouped_projects(&projects));
        });
        // The tabs only move for a project that came or went, not for each look at another computer.
        effect(move || {
            self.projects.with(|_| ());
            untrack(|| {
                set_grouped_projects(&self.scoped_projects());
                self.regroup();
            });
        });
        effect(move || {
            self.workspace_scope.get();
            self.remote_workspaces.with(|_| ());
            self.remote_chat_map.with(|_| ());
            self.connections.with(|_| ());
            self.projects.with(|_| ());
            self.chats.with(|_| ());
            self.sidebar_tabs.with(|_| ());
            untrack(|| self.refresh_remote_view());
        });
        effect(move || {
            self.active_tab_id.with(|_| ());
            self.workspace_scope.with(|_| ());
            self.connections.with(|_| ());
            untrack(|| self.publish_active());
        });
        // A closed chat's panel and document go with it, once the saved tabs are back.
        effect(move || {
            let ids = self.tab_ids.get();
            if self.booted.get() {
                untrack(|| {
                    self.prune_panels(&ids);
                    self.prune_documents(&ids);
                });
            }
        });
        effect(move || {
            self.active_tab_id.with(|_| ());
            self.panel_version.get();
            untrack(|| self.publish_panel());
        });
        effect(move || {
            self.panel_version.get();
            self.sidebar_tabs.with(|_| ());
            untrack(|| self.prune_terminals());
        });
        // The list laid over the chat goes when something else is shown.
        let front = memo(move || self.active_panel.with(|panel| panel.front()));
        let compact = memo(move || self.compact());
        effect(move || {
            compact.get();
            self.active_tab_id.with(|_| ());
            front.with(|_| ());
            untrack(|| self.sidebar_open.set(false));
        });
        let chat = memo(move || {
            self.active_tab.with(|tab| {
                tab.as_ref()
                    .map(|tab| (tab.id.clone(), tab.chat_id.clone()))
            })
        });
        effect(move || {
            chat.with(|_| ());
            front.with(|_| ());
            if self.booted.get() {
                untrack(|| self.recall_document());
            }
        });
        // By the machine and not by each change of the tab: one that couldn't be asked isn't asked again with every word.
        let machine = memo(move || {
            self.active_tab
                .with(|tab| tab.as_ref().map(|tab| tab.connection_id.clone()))
        });
        effect(move || {
            if let Some(machine) = machine.get() {
                untrack(|| self.ensure_providers(&machine));
            }
        });
        // The welcome lists this computer's agents, whatever tab is in front.
        effect(move || {
            if self.onboarding.get().is_some() {
                untrack(|| self.ensure_providers(LOCAL_CONNECTION_ID));
            }
        });
        effect(move || {
            let note = self.launch_note.get();
            untrack(|| match note {
                // A success says what to do next; it stays long enough to read.
                Some(note) => {
                    let ms = if note.tone.is_some() {
                        12_000.0
                    } else {
                        6_000.0
                    };
                    self.later("launch note", ms, |app| app.launch_note.set(None));
                }
                None => self.cancel("launch note"),
            });
        });
        // Wake whichever tab was active when the app last quit.
        effect(move || {
            let active = self.active_tab_id.get();
            let any = self.tab_ids.with(|ids| !ids.is_empty());
            if let Some(active) = active.filter(|_| any && !self.woke_initial.get()) {
                self.woke_initial.set(true);
                untrack(|| self.activate(&active));
            }
        });
        // Opening an archived chat, from the search or a link, brings it back.
        effect(move || {
            self.active_tab_id.with(|_| ());
            untrack(|| {
                let chat = self.active_now().and_then(|tab| tab.chat_id.clone());
                if let Some(chat) = chat.filter(|chat| self.is_archived(chat)) {
                    self.archive_chat(&chat, false);
                }
            });
        });
        effect(move || {
            self.projects.with(|_| ());
            // The chats are read again once a removal is done, which is when its project counts.
            self.chats.with(|_| ());
            untrack(|| self.forget_listed_removals());
        });
        effect(move || {
            self.probe_nonce.get();
            let wanted = self.probe_wanted();
            untrack(|| match wanted {
                Some(wanted) => self.probe(wanted),
                None => *self.probed.borrow_mut() = None,
            });
        });
        // These ask the service, so they go by what they ask about and not by each change of the tab.
        // Another draft asks again, even for the same.
        let warm = memo(move || {
            let tab = self.active_tab_id.get();
            self.warm_request().map(|request| (tab, request))
        });
        effect(move || {
            let request = warm.get().map(|(_, request)| request);
            untrack(|| match request {
                Some(request) => self.later("warm", 150.0, move |app| {
                    app.tell(app.klein.warm_session(&request));
                }),
                None => self.cancel("warm"),
            });
        });
        effect(move || {
            self.layout_followed();
            if self.booted.get() {
                untrack(|| self.save_layout_soon());
            }
        });
        effect(move || {
            let approvals = self.approvals.get();
            if self.booted.get() && !self.fixture.get() {
                untrack(|| self.tell(self.klein.pending_approvals(&approvals)));
            }
        });
        let folder = memo(move || self.git_key());
        effect(move || {
            self.side_refresh.get();
            let folder = folder.get();
            untrack(|| self.read_git(folder));
        });
        let target = memo(move || self.active_target());
        effect(move || {
            self.runs_started.get();
            let target = target.get();
            untrack(|| self.check_run(target));
        });
        let server = memo(move || self.server_followed());
        effect(move || {
            server.with(|_| ());
            untrack(|| self.refresh_server_folders());
        });
        effect(move || {
            self.remote_connections_followed();
            untrack(|| self.refresh_remote_workspaces());
        });
        effect(move || {
            self.active_tab.with(|_| ());
            self.remote_view.with(|_| ());
            untrack(|| self.bind_remote_draft());
        });
        let computer = memo(move || self.computer_followed());
        effect(move || {
            if let Some((chat, shown)) = computer.get() {
                untrack(|| self.watch_computer(chat, shown));
            }
        });
        effect(move || {
            let active = self.active_tab_id.get();
            untrack(|| self.opened(active.as_deref()));
        });
        effect(move || {
            self.note_tabs_version.get();
            untrack(|| self.note_visits());
        });
        effect(move || {
            let chat = self
                .active_tab
                .with(|tab| tab.as_ref().and_then(|tab| tab.chat_id.clone()));
            untrack(|| self.show_visit(chat.as_deref()));
        });
        // Writing back is picking it up again, and so is answering; the line has done its job.
        effect(move || {
            let active = self.active_tab_id.get();
            // With its timeline, which says what it waits for.
            let answering = self.sidebar_tabs.with(|tabs| {
                let front = tabs.iter().find(|tab| Some(&tab.id) == active.as_ref());
                front.is_some_and(|tab| tab.running && !awaiting_approval(tab))
            });
            self.returned.with(|_| ());
            if answering {
                untrack(|| self.dismiss_return());
            }
        });
        effect(move || {
            self.list_followed();
            untrack(|| self.refresh_list());
        });
        effect(move || {
            self.sidebar_tabs.with(|_| ());
            self.active_tab_id.with(|_| ());
            untrack(|| self.branches_turned());
        });
        // The branches only decorate the list: they wait for the chat in front.
        effect(move || {
            let on = self.booted.get() && !self.list_hidden() && self.visible.get();
            untrack(|| {
                if on {
                    self.later("branches start", FIRST_CHAT_MS, |app| app.start_branches());
                } else {
                    self.cancel("branches start");
                    self.stop_branches();
                }
            });
        });
        effect(move || {
            if self.settled.get() && !self.chat_reading() {
                untrack(|| self.first_chat_shown());
            }
        });
        self.follow_drafts();
        hayai::every(std::time::Duration::from_secs(60), move || {
            self.now.set(now());
        });
    }

    /// The chat in front has its messages: work that only decorates the list may start.
    fn first_chat_shown(self) {
        if self.booted.peek() && !self.list_hidden_now() && self.visible.peek() {
            self.start_branches();
        }
    }
}
