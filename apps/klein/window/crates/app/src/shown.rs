//! What the page worked out as it drew: which chats have a pane, what the composer offers, where an import leads.

use std::collections::HashMap;

use klein_model::project_groups::group_of;
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::state::{on_start_page, should_mount_tab_pane};
use klein_model::thread_mentions::ThreadOption;
use klein_wire::TabStatus;

use crate::App;

/// The themes that leave the agent's cursor to the desktop.
const PLAIN_THEMES: [&str; 2] = ["klein", "omarchy"];

impl App {
    /// The chats with a pane, in the order of their tabs. One never opened waits until it is, unless something is
    /// typed or stashed in it; from then on it keeps its pane, so going back finds it where it was.
    pub fn panes_mounted(self) -> Vec<String> {
        let (ids, active, mounted) = (
            self.tab_ids.get(),
            self.active_tab_id.get(),
            self.mounted.get(),
        );
        let needs = |id: &String| {
            let Some(tab) = self.tab_signals(id).map(|own| own.head.get()) else {
                return false;
            };
            should_mount_tab_pane(
                &tab,
                active.as_deref(),
                &mounted,
                !self.stash(id).is_empty(),
            )
        };
        ids.iter().filter(|id| needs(id)).cloned().collect()
    }

    /// Whether the chat of this tab has subthreads listed under it, for its menu.
    pub fn has_subthreads(self, tab_id: &str) -> bool {
        self.sidebar_tabs.with(|tabs| {
            let Some(own) = tabs
                .iter()
                .find(|tab| tab.id == tab_id && tab.chat_id.is_some())
            else {
                return false;
            };
            let group = group_of(&own.project_id);
            tabs.iter()
                .any(|tab| tab.started_by == own.chat_id && group_of(&tab.project_id) == group)
        })
    }

    /// The chats `@` offers in a composer.
    pub fn thread_options(self) -> Vec<ThreadOption> {
        let projects = self.projects.get();
        let names: HashMap<&str, &str> = projects
            .iter()
            .map(|project| (project.id.as_str(), project.name.as_str()))
            .collect();
        let chats = self.chats.get();
        let listed = chats.iter().filter(|chat| chat.archived != Some(true));
        listed
            .map(|chat| ThreadOption {
                id: chat.id.clone(),
                title: chat.title.clone(),
                project: names
                    .get(chat.project_id.as_str())
                    .map(|name| (*name).to_owned()),
                updated_at: chat.updated_at,
            })
            .collect()
    }

    /// Opens a chat that was just imported, which ends the welcome.
    pub fn open_imported(self, chat_id: &str) {
        if self.onboarding.peek().is_some() {
            self.finish_onboarding(None);
        }
        if let Some(chat) = self.chat_now(chat_id) {
            return self.open_chat(&chat);
        }
        // The workspace's update can trail the answer.
        let id = chat_id.to_owned();
        self.ask(self.klein.list_chats()).then(move |chats| {
            let chats = chats.unwrap_or_default();
            if let Some(chat) = chats.iter().find(|chat| chat.id == id) {
                self.open_chat(chat);
            }
        });
    }

    /// Looks for this computer's agents again, sign-ins in other apps included.
    pub fn recheck_agents(self) {
        self.ask(self.klein.agent_setup_forget())
            .then(move |_| self.refresh_providers(LOCAL_CONNECTION_ID));
    }

    /// The desktop's own accent for the agent's cursor, unless the theme brings one.
    pub fn desktop_accent(self) -> Option<String> {
        let theme = self.settings.with(|settings| settings.color_theme.clone());
        // One that is no longer there counts as Klein's own.
        let plain = PLAIN_THEMES.contains(&theme.as_str())
            || !self
                .themes
                .with(|all| all.iter().any(|own| own.id == theme));
        self.computer_accent.get().filter(|_| plain)
    }

    /// Whether a checklist's steps can be handed to the chat in front right now.
    pub fn checklist_can_send(self) -> bool {
        self.active_tab.with(|tab| {
            tab.as_ref().is_some_and(|tab| {
                on_start_page(tab) || (tab.status == TabStatus::Live && !tab.ended)
            })
        })
    }

    /// The chat in front is still being read: nothing of it is there yet.
    pub fn chat_reading(self) -> bool {
        let Some(own) = self
            .active_tab_id
            .get()
            .and_then(|id| self.tab_signals(&id))
        else {
            return false;
        };
        let waits = own
            .head
            .with(|tab| matches!(tab.status, TabStatus::Cold | TabStatus::Starting));
        waits && own.items.with(|items| items.is_empty())
    }
}
