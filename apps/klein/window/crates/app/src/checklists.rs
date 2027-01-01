//! What the checklist panel does, and the prompts that hand its steps to an agent.

use klein_model::shared::checklists::{handoff_checklist_prompt, plan_checklist_prompt};
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::state::{draft_tab, on_start_page};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::sending::SendHow;

/// What a tab's checklist is kept under: its chat, or the draft until there is one.
fn list_key(tab: &Tab) -> String {
    tab.chat_id
        .clone()
        .unwrap_or_else(|| format!("draft:{}", tab.id))
}

impl App {
    /// Whether a chat's agent has Klein's own checklist tools.
    pub(crate) fn checklist_has_mcp(self, tab: &Tab) -> bool {
        tab.connection_id == LOCAL_CONNECTION_ID
            && self
                .checklist_provider(tab)
                .is_some_and(|provider| provider != ProviderId::Cursor)
    }

    pub fn toggle_step(self, chat: &str, step: &str, status: Option<&ChecklistStatus>) {
        self.or_report(self.klein.checklists_toggle_item(chat, step, status));
    }

    pub fn add_step(self, chat: &str, step: &ChecklistStepInput) {
        self.or_report(self.klein.checklists_add_item(chat, step));
    }

    pub fn update_step(self, chat: &str, step: &str, patch: &ChecklistStepPatch) {
        self.or_report(self.klein.checklists_update_item(chat, step, patch));
    }

    pub fn remove_step(self, chat: &str, step: &str) {
        self.or_report(self.klein.checklists_remove_item(chat, step));
    }

    pub fn reorder_steps(self, chat: &str, steps: &[String]) {
        self.or_report(self.klein.checklists_reorder(chat, steps));
    }

    pub fn set_checklist(self, chat: &str, input: &ChecklistsSetInput) {
        self.or_report(self.klein.checklists_set(chat, input));
    }

    pub fn title_checklist(self, chat: &str, title: &str) {
        self.or_report(self.klein.checklists_set_title(chat, title));
    }

    /// Whether what the agent does ticks steps off by itself.
    pub fn auto_track(self, chat: &str, on: bool) {
        self.or_report(self.klein.checklists_set_auto_track(chat, on));
    }

    pub fn import_checklist(self, chat: &str, markdown: &str, title: Option<&str>) {
        self.or_report(self.klein.checklists_import_markdown(chat, markdown, title));
    }

    pub fn clear_checklist(self, chat: &str) {
        self.or_report(self.klein.checklists_clear(chat));
    }

    /// Sends it where that can be done now, and otherwise leaves it in the composer.
    fn send_checklist_prompt(self, tab_id: &str, text: String) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let input = PromptInput {
            text: text.clone(),
            ..PromptInput::default()
        };
        if on_start_page(&tab) {
            drop(self.send_from_draft(tab_id, input));
        } else if tab.status == TabStatus::Live && !tab.ended {
            let id = tab_id.to_owned();
            self.send(tab_id, input, SendHow::default())
                .then(move |sent| {
                    if let Err(error) = sent {
                        self.report(&id, &error);
                    }
                });
        } else {
            self.prefill_tab(tab_id, &text);
        }
    }

    pub fn run_step(self, tab_id: &str, step: &ChecklistStep) {
        let note = step.note.as_ref().filter(|note| !note.is_empty());
        let note = note.map_or_else(String::new, |note| format!("\n  Note: {note}"));
        let text = format!(
            "Work on this checklist step and update its status when done:\n- {}{note}",
            step.text
        );
        self.send_checklist_prompt(tab_id, text);
    }

    /// Asks the agent in front to write a checklist for this.
    pub fn plan_checklist(self, goal: &str) {
        if let Some(tab) = self.active_tab.peek() {
            let text = plan_checklist_prompt(goal, hayai::untrack(|| self.checklist_has_mcp(&tab)));
            self.send_checklist_prompt(&tab.id, text);
        }
    }

    pub fn continue_checklist(self) {
        let list = hayai::untrack(|| self.active_checklist());
        let (Some(tab), Some(list)) = (self.active_tab.peek(), list) else {
            return;
        };
        let left: Vec<String> = list
            .items
            .iter()
            .filter(|step| {
                !matches!(
                    step.status,
                    ChecklistStatus::Completed | ChecklistStatus::Skipped
                )
            })
            .map(|step| format!("- {}", step.text))
            .collect();
        if !left.is_empty() {
            let text = format!(
                "Continue working through the remaining checklist items and update their status as you complete each one:\n{}",
                left.join("\n")
            );
            self.send_checklist_prompt(&tab.id, text);
        }
    }

    /// Hands what is left of the list to another agent, in a new chat beside this one.
    pub fn hand_off_checklist(self, provider: &ProviderId) {
        let list = hayai::untrack(|| self.active_checklist());
        let (Some(tab), Some(list)) = (self.active_tab.peek(), list) else {
            return;
        };
        let from = list_key(&tab);
        self.ensure_providers(&tab.connection_id);
        let fresh = Tab {
            provider: Some(provider.clone()),
            effort: self.settings.peek().default_effort.clone(),
            prefill: Some(Prefill {
                text: handoff_checklist_prompt(&list),
                nonce: now(),
                ..Prefill::default()
            }),
            ..draft_tab(&tab.project_id, &tab.connection_id)
        };
        let to = list_key(&fresh);
        self.insert_and_select(fresh, Some(&tab.id));
        let only_left = ChecklistsCloneOptions {
            only_remaining: Some(true),
        };
        self.or_report(self.klein.checklists_clone(&from, &to, Some(&only_left)));
        self.show_panel(klein_model::panel_surfaces::SingletonKind::Checklist);
    }
}
