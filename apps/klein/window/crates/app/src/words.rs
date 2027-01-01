//! Small things many of the actions say or look up.

use klein_model::binding::notice;
use klein_model::items::NoticeItem;
use klein_model::shared::ipc::NO_PROJECT;
use klein_model::tab::Tab;
use klein_wire::{DirTarget, TimelineItemNoticeLevel};

use crate::App;
use crate::app::{Confirm, LaunchNote, LaunchTone};

pub(crate) fn warning(message: &str) -> NoticeItem {
    notice(message, TimelineItemNoticeLevel::Warning)
}

pub(crate) fn error(message: &str) -> NoticeItem {
    notice(message, TimelineItemNoticeLevel::Error)
}

pub(crate) fn target_key(target: &DirTarget) -> String {
    format!(
        "{}:{}",
        target.project_id,
        target.chat_id.as_deref().unwrap_or_default()
    )
}

/// "1 chat", "3 chats".
pub(crate) fn many(count: usize, one: &str, more: &str) -> String {
    if count == 1 {
        one.to_owned()
    } else {
        more.replace("{}", &count.to_string())
    }
}

/// Sentences that may be empty, as one line.
pub(crate) fn sentences(parts: &[String]) -> String {
    let said: Vec<&str> = parts
        .iter()
        .map(String::as_str)
        .filter(|part| !part.is_empty())
        .collect();
    said.join(" ")
}

impl App {
    /// Something failed: the chip in the bar says so.
    pub fn report_launch(self, text: impl Into<String>) {
        self.say(text, None);
    }

    pub(crate) fn say(self, text: impl Into<String>, tone: Option<LaunchTone>) {
        let note = LaunchNote {
            text: text.into(),
            at: klein_model::time::now(),
            tone,
        };
        // The same words again stay up for their whole time again.
        self.launch_note.update(|now| *now = Some(note));
    }

    pub fn dismiss_launch_note(self) {
        self.launch_note.set(None);
    }

    pub(crate) fn or_report<T: Send + 'static>(self, reply: klein_wire::Reply<T>) {
        self.ask(reply).then(move |done| {
            if let Err(error) = done {
                self.report_launch(error);
            }
        });
    }

    pub(crate) fn question(self, confirm: Confirm) {
        self.confirm.set(Some(confirm));
    }

    /// Yes to the question over the window.
    pub fn accept_confirm(self) {
        let confirm = self.confirm.peek();
        self.confirm.set(None);
        if let Some(confirm) = confirm {
            (confirm.run)(self);
        }
    }

    pub fn dismiss_confirm(self) {
        self.confirm.set(None);
    }

    /// Something to say in a chat. A new-chat page shows no timeline: there it goes where its errors go, rather than
    /// surfacing later in the chat it starts.
    pub(crate) fn add_notice(self, tab_id: &str, message: &str, level: TimelineItemNoticeLevel) {
        self.update_tab(tab_id, |tab| {
            if tab.status == klein_wire::TabStatus::Draft {
                tab.error = Some(message.to_owned());
            } else {
                tab.items = tab.items.with_last(notice(message, level));
            }
        });
    }

    /// An action on a tab failed: say why in it.
    pub fn report(self, tab_id: &str, error: &str) {
        self.add_notice(tab_id, error, TimelineItemNoticeLevel::Warning);
    }

    /// Where git, files and terminals of a tab are, when this computer has them.
    pub fn target_of(self, tab: &Tab) -> Option<DirTarget> {
        if !tab.local {
            return None;
        }
        if tab.project_id == NO_PROJECT {
            let chat = tab.chat_id.clone()?;
            return Some(DirTarget {
                project_id: NO_PROJECT.to_owned(),
                chat_id: Some(chat),
            });
        }
        // A draft moved here from a server may still name a folder there until one is picked.
        self.projects.with(|projects| {
            let project = projects
                .iter()
                .find(|project| project.id == tab.project_id)?;
            (project.connection_id.is_none() || tab.execution.is_some()).then(|| DirTarget {
                project_id: tab.project_id.clone(),
                chat_id: tab.chat_id.clone(),
            })
        })
    }
}
