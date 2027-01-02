//! Settings, Chats: what a new chat starts with, and who writes titles and summaries.

use crate::{ui::*, words::*};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_model::shared::{chat_modes::{MODE_OPTIONS, default_chat_mode, mode_detail, mode_holds}, ipc::{LOCAL_CONNECTION_ID, PROVIDER_LABELS, provider_label}, put_away::SNOOZE_CHOICES};
use klein_wire::{ProviderId, ProviderStatus, SnoozeFor};
use serde_json::json;
use std::{cell::Cell, rc::Rc};

/// The agents on this computer, as far as they were looked for.
#[derive(Clone, PartialEq, Default)]
pub enum Agents {
    #[default]
    Looking,
    Failed,
    Found(Rc<Vec<ProviderStatus>>),
}
impl Agents {
    pub fn of(&self, p: &ProviderId) -> Option<&ProviderStatus> {
        match self {
            Agents::Found(all) => all.iter().find(|a| a.provider == *p),
            _ => None,
        }
    }
}
/// Installed, and not known to be signed out.
pub fn ready(a: &ProviderStatus) -> bool {
    a.installed && a.authenticated != Some(false)
}

/// Looks for them once `wanted`, and keeps the answer while Settings is open.
pub fn agents(app: App, wanted: impl Fn() -> bool + 'static) -> Signal<Agents> {
    let (found, asked, wanted, alive) = (signal(Agents::Looking), Cell::new(false), memo(wanted), Alive::here());
    effect(move || {
        if !wanted.get() || asked.replace(true) {
            return;
        }
        let alive = alive.clone();
        untrack(|| app.detect_providers(LOCAL_CONNECTION_ID).then(move |answer| if alive.is() {
            found.set(answer.map_or(Agents::Failed, |a| Agents::Found(Rc::new(a))));
        }));
    });
    found
}

/// What writes text when the agent is changed: the quick model of each.
fn text_model(p: &ProviderId) -> &'static str {
    match p {
        ProviderId::Codex => "gpt-6-luna",
        ProviderId::Claude => "haiku",
        _ => "",
    }
}

pub fn page(app: App, agents: Signal<Agents>) -> El {
    let mode = setting(app, |s| s.default_mode.clone());
    let writer = setting(app, |s| s.text_provider.clone());
    let detail = move || mode.with(|m| format!("{}{}", mode_detail(m, None, false), if mode_holds(m, Some(&ProviderId::Cursor), false) { "" } else { " Cursor can\u{2019}t be held to this and runs restricted." }));
    let writers = move || PROVIDER_LABELS.iter().filter(|p| writer.with(|w| *w == p.0) || agents.with(|a| a.of(&p.0).is_some_and(|a| a.installed))).map(|p| (p.0.clone(), p.1.to_string())).collect::<Vec<_>>();
    let unavailable = move || agents.with(|a| writer.with(|w| match a {
        Agents::Found(_) if !a.of(w).is_some_and(ready) => format!("{} unavailable. Chats use the first message as the title.", provider_label(w)),
        _ => String::new(),
    }));
    col().children([
        settings_group([
            // Whatever is picked here, a chat can be given another under its message box.
            SettingsRow::new("Permission for new chats").hint(detail)
                .el(Select::new(MODE_OPTIONS.iter().map(|m| (m.value.clone(), m.label.to_string())).collect::<Vec<_>>(), move || mode.with(|m| default_chat_mode(Some(m))), move |m| put(app, "defaultMode", m)).confirm().el().w(200.0)),
            SettingsRow::new("Work in a git worktree").hint("Each chat gets its own branch.").divided().el(switch(app, "worktreeByDefault", |s| s.worktree_by_default)),
        ]),
        settings_subhead("Chat list"),
        settings_group([SettingsRow::new("Snooze for").hint("A question or a new reply brings a chat back sooner.")
            .el(Select::new(SNOOZE_CHOICES.iter().map(|c| (SnoozeFor::from(c.value), c.label.to_string())).collect::<Vec<_>>(), move || app.settings.with(|s| s.snooze_for.clone()), move |v| put(app, "snoozeFor", v)).el().w(200.0))]),
        settings_subhead("Writing"),
        settings_group([
            SettingsRow::new("Vim mode").hint("i to type, Esc for Normal mode.").el(switch(app, "composerVimMode", |s| s.composer_vim_mode)),
            SettingsRow::new("Mask swear words before sending").divided().el(switch(app, "censorSwearWords", |s| s.censor_swear_words)),
        ]),
        settings_subhead("Titles and summaries"),
        settings_group([
            SettingsRow::new("Written by").hint(unavailable).el(Select::new(writers, move || writer.get(), move |p: ProviderId| {
                let model = text_model(&p);
                put_all(app, &[("textProvider", json!(p)), ("textModel", json!(model))]);
            }).el().w(200.0)),
            SettingsRow::new("Summarize long replies").hint(AUTO_SUMMARY_HINT).divided().el(switch(app, "autoSummaries", |s| s.auto_summaries)),
            SettingsRow::new("Composer suggestions").hint(SUGGESTIONS_HINT).divided().el(switch(app, "composerSuggestions", |s| s.composer_suggestions)),
        ]),
    ])
}
