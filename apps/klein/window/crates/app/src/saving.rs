//! What reaches the disk: settings, the layout, unsent messages and the chats' timelines. Everything waits a moment for
//! the next change, and leaves at once when the window goes.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use klein_model::attention::window_title;
use klein_model::binding::draft_key;
use klein_model::closed_tabs::PaneSnapshot;
use klein_model::held_prompts::with_unsent;
use klein_model::settings_patch::{SettingsPatch, merge_settings_patch, patch_delta};
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::state::{Tabs, on_start_page, to_persisted};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_model::timeline_saves::SaveRequest;
use klein_wire::*;
use serde_json::{Value, json};

use crate::App;
use crate::app::{PresetDialog, SettingsTarget};
use crate::ask::{Answer, Ask};
use crate::convert::{read_as, saved_context};
use crate::presets::{PRESET_LIMIT, capture_preset, preset_name};

const LAYOUT_MS: f64 = 400.0;
const DRAFTS_MS: u64 = 2_000;
const SETTINGS_MS: f64 = 250.0;
const BACKDROP_MS: f64 = 300.0;

fn map_of(value: &impl serde::Serialize) -> SettingsPatch {
    match serde_json::to_value(value) {
        Ok(Value::Object(map)) => map,
        _ => SettingsPatch::new(),
    }
}

fn view_of(pane: PaneSnapshot) -> ReopenedView {
    ReopenedView {
        context: pane.context,
        draft: Some(pane.draft),
        references: Some(pane.references),
        scroll: pane.scroll,
    }
}

impl App {
    // ---- the layout ----

    pub(crate) fn layout_followed(self) {
        self.persisted_version.get();
        self.active_tab_id.with(|_| ());
        self.chats_hidden.get();
        self.collapsed.with(|_| ());
        self.sidebar_width.get();
        self.side_panel_width.get();
        self.document_panel_width.get();
        self.chat_filter.with(|_| ());
        self.saved_project_order.with(|_| ());
        self.project_ids_version.get();
        self.projects.with(|_| ());
    }

    pub(crate) fn save_layout_soon(self) {
        self.later("layout", LAYOUT_MS, |app| drop(app.save_layout()));
    }

    fn layout(self) -> Layout {
        let mut collapsed: Vec<String> = self.collapsed.peek().iter().cloned().collect();
        // A set has no order of its own, and the same layout has to read the same.
        collapsed.sort();
        Layout {
            tabs: to_persisted(&self.tabs_now()),
            active_tab_id: self.active_id(),
            chats_hidden: Some(self.chats_hidden.peek()),
            collapsed: Some(collapsed),
            sidebar_width: self.sidebar_width.peek(),
            side_panel_width: self.side_panel_width.peek(),
            document_panel_width: self.document_panel_width.peek(),
            chat_filter: Some(self.chat_filter.peek()),
            project_order: Some(hayai::untrack(|| self.own_project_order())),
            ..Layout::default()
        }
    }

    fn save_layout(self) -> Option<Ask<()>> {
        if self.fixture.get() || !self.booted.peek() || self.tabs_now().is_empty() {
            return None;
        }
        let layout = self.layout();
        let text = json!(layout).to_string();
        if self.saved_layout.borrow().as_ref() == Some(&text) {
            return None;
        }
        *self.saved_layout.borrow_mut() = Some(text);
        Some(self.ask(self.klein.save_layout(&layout)))
    }

    // ---- timelines ----

    fn send_save(self, request: SaveRequest) {
        self.saving.set(self.saving.get() + 1);
        let chat = request.chat_id().to_owned();
        let answered = move |answer: Answer<Vec<f64>>| {
            self.saving.set(self.saving.get() - 1);
            let next = self.saves.borrow_mut().answered(&chat, answer);
            if let Some(next) = next {
                self.send_save(next);
            }
            if self.saving.get() == 0 {
                for waits in self.saves_waits.take() {
                    waits.tell(Ok(()));
                }
            }
            self.saves_due();
        };
        match request {
            SaveRequest::Change { chat_id, change } => {
                self.ask(self.klein.change_timeline(&chat_id, &change))
                    .then(answered);
            }
            SaveRequest::Whole { chat_id, items } => {
                let items: Vec<Value> = items.iter().map(|item| item.to_value()).collect();
                self.ask(self.klein.save_timeline(&chat_id, &items))
                    .then(move |answer| answered(answer.map(|()| Vec::new())));
            }
        }
    }

    fn saves_due(self) {
        let due = self.saves.borrow().due();
        self.at("timelines", due, |app| {
            let requests = app.saves.borrow_mut().tick(&app.tabs_now(), now());
            app.send_saves(requests);
        });
    }

    fn send_saves(self, requests: Vec<SaveRequest>) {
        for request in requests {
            self.send_save(request);
        }
        self.saves_due();
    }

    pub(crate) fn save_timeline(self, tab: &Tab) {
        // The fixture's chats aren't in the store.
        if self.fixture.get() {
            return;
        }
        let request = self.saves.borrow_mut().save(tab, now());
        if let Some(request) = request {
            self.send_save(request);
        }
    }

    /// Done once no save is under way.
    pub(crate) fn saves_done(self) -> Ask<()> {
        if self.saving.get() == 0 {
            return Ask::ready(Ok(()));
        }
        let (tell, ask) = Ask::pair();
        self.saves_waits.borrow_mut().push(tell);
        ask
    }

    pub(crate) fn tabs_saved_later(self, tabs: &Arc<Tabs>) {
        if self.fixture.get() || !self.booted.peek() {
            return;
        }
        let requests = self.saves.borrow_mut().changed(tabs, now());
        self.send_saves(requests);
    }

    /// The window went out of sight: what waits for a quiet moment is saved now.
    pub(crate) fn save_held(self) {
        if self.fixture.get() {
            return;
        }
        let requests = self.saves.borrow_mut().save_held(&self.tabs_now(), now());
        self.send_saves(requests);
    }

    // ---- unsent messages ----

    /// They are looked at every couple of seconds rather than on each key.
    pub(crate) fn follow_drafts(self) {
        hayai::every(Duration::from_millis(DRAFTS_MS), move || {
            hayai::untrack(|| drop(self.save_drafts()));
        });
    }

    pub(crate) fn save_drafts(self) -> Vec<Ask<()>> {
        if self.fixture.get() || !self.drafts_ready.get() {
            return Vec::new();
        }
        let mut saving = Vec::new();
        let mut keep = HashSet::new();
        for tab in self.tabs_now().iter() {
            let key = draft_key(tab);
            keep.insert(key.clone());
            let view = if on_start_page(tab) {
                Some(PaneSnapshot {
                    draft: self.draft_text(&tab.id),
                    context: tab.draft_context.clone(),
                    ..PaneSnapshot::default()
                })
            } else {
                with_unsent(self.pane_snapshot(&tab.id), tab)
            };
            let Some(view) = view else { continue };
            let draft = SavedDraft {
                draft: view.draft,
                context: saved_context(&view.context.unwrap_or_default()),
                stash: self.stash(&tab.id),
            };
            let empty =
                draft.draft.is_empty() && draft.context.is_empty() && draft.stash.is_empty();
            let next = (!empty).then(|| json!(draft).to_string());
            if self.saved_drafts.borrow().get(&key) == next.as_ref() {
                continue;
            }
            let has = next.is_some();
            match next {
                Some(next) => self.saved_drafts.borrow_mut().insert(key.clone(), next),
                None => self.saved_drafts.borrow_mut().remove(&key),
            };
            saving.push(self.ask(self.klein.save_draft(&key, has.then_some(&draft))));
        }
        let gone: Vec<String> = {
            let saved = self.saved_drafts.borrow();
            saved
                .keys()
                .filter(|key| !keep.contains(*key))
                .cloned()
                .collect()
        };
        for key in gone {
            self.saved_drafts.borrow_mut().remove(&key);
            saving.push(self.ask(self.klein.save_draft(&key, None)));
        }
        saving
    }

    // ---- leaving ----

    /// The open tabs as they are, for the window that comes after this one.
    pub(crate) fn answer_snapshot(self, request: SnapshotRequest) {
        self.flush_sessions();
        self.save_drafts();
        let tabs: Vec<Value> = self
            .tabs_now()
            .iter()
            .map(|tab| {
                let view = if on_start_page(tab) {
                    Some(PaneSnapshot {
                        draft: self.draft_text(&tab.id),
                        ..PaneSnapshot::default()
                    })
                } else {
                    self.pane_snapshot(&tab.id)
                };
                let Some(view) = view else {
                    return json!(**tab);
                };
                json!(Tab {
                    reopened: Some(view_of(view)),
                    ..Tab::clone(tab)
                })
            })
            .collect();
        request.answer_json(Value::Array(tabs));
    }

    pub(crate) fn answer_flush(self, request: FlushRequest) {
        self.flush().then(move |_| request.done());
    }

    /// Saves whatever is still waiting, running turns' timelines included. For a quit, and the window closing.
    pub fn flush(self) -> Ask<()> {
        self.flush_sessions();
        let settings = self.flush_settings();
        let layout = self.save_layout();
        let drafts = self.save_drafts();
        for tab in self.tabs_now().iter() {
            self.save_timeline(tab);
        }
        self.run_for(async move {
            _ = settings.await;
            if let Some(layout) = layout {
                _ = layout.await;
            }
            for draft in drafts {
                _ = draft.await;
            }
            self.saves_done().await
        })
    }

    /// The window is going: everything is saved and its terminals end.
    pub fn leave(self) -> Ask<()> {
        self.close_terminals();
        self.flush()
    }

    // ---- settings ----

    fn take_settings(self, from: &Settings) {
        // Changes the user made here and Klein hasn't saved yet stay on top.
        let unsaved = self.flusher.borrow().unsaved();
        let next = merge_settings_patch(&map_of(from), &unsaved);
        self.settings
            .set(Arc::new(read_as(&next).unwrap_or_else(|| from.clone())));
    }

    pub(crate) fn settings_changed(self, settings: &Settings) {
        self.take_settings(settings);
    }

    /// Saves all of them as given, as the background dialog does.
    pub fn save_settings(self, next: Settings) -> Ask<()> {
        // This save carries the background too, and a trailing one sent after it would undo it.
        self.cancel("backdrop");
        // A fixture runs on default settings; saving them would write over the real ones.
        if self.fixture.get() {
            self.settings.set(Arc::new(next));
            return Ask::ready(Ok(()));
        }
        let asked = self.ask(self.klein.save_settings(&next));
        self.run_for(async move {
            let saved = asked.await?;
            self.settings.set(Arc::new(saved));
            Ok(())
        })
    }

    /// Applies a change at once and saves it shortly after the last one, so typing a command doesn't write the workspace
    /// with every key.
    pub fn patch_settings(self, patch: &SettingsPatch) {
        let before = map_of(&*self.settings.peek());
        let next = merge_settings_patch(&before, patch);
        let Some(settings) = read_as::<Settings>(&next) else {
            return;
        };
        let effort = settings.default_effort.clone();
        self.settings.set(Arc::new(settings));
        // The open blank composer follows Settings until the user makes a choice for that chat.
        if patch.contains_key("defaultModel") || patch.contains_key("defaultEffort") {
            self.map_tabs(|tab| {
                let blank = tab.status == TabStatus::Draft
                    && tab.provider.is_none()
                    && tab.model.is_none()
                    && tab.effort != effort;
                blank.then(|| Tab {
                    effort: effort.clone(),
                    ..Tab::clone(tab)
                })
            });
        }
        if self.fixture.get() {
            return;
        }
        // Only what moved is sent: a whole pet or computer object shrinks to its changed fields.
        let delta = patch_delta(&before, patch);
        if delta.is_empty() {
            return;
        }
        self.flusher.borrow_mut().queue(&delta);
        if delta.contains_key("telemetryEnabled") || delta.contains_key("onboarded") {
            self.cancel("settings");
            self.save_queued_settings();
        } else {
            self.later("settings", SETTINGS_MS, App::save_queued_settings);
        }
    }

    /// One setting, by the name it has on the wire.
    pub fn set_setting(self, name: &str, value: impl serde::Serialize) {
        let mut patch = SettingsPatch::new();
        patch.insert(name.to_owned(), json!(value));
        self.patch_settings(&patch);
    }

    fn save_queued_settings(self) {
        self.flush_settings()
            .then(move |saved| self.settings_error.set(saved.err()));
    }

    /// Sends what is queued; done once nothing of it waits.
    pub fn flush_settings(self) -> Ask<()> {
        let (tell, ask) = Ask::pair();
        let next = self.flusher.borrow_mut().flush();
        let under_way = self.settings_saving.get();
        if next.is_none() && !under_way {
            return Ask::ready(Ok(()));
        }
        self.settings_waits.borrow_mut().push(tell);
        if let Some(next) = next {
            self.send_settings(&next);
        }
        ask
    }

    fn send_settings(self, patch: &SettingsPatch) {
        let Some(patch) = read_as::<PatchSettingsPatch>(patch) else {
            return;
        };
        self.settings_saving.set(true);
        self.ask(self.klein.patch_settings(&patch))
            .then(move |saved| {
                let failed = saved.as_ref().err().cloned();
                let next = match &saved {
                    Ok(_) => self.flusher.borrow_mut().saved(),
                    Err(_) => self.flusher.borrow_mut().failed(),
                };
                if let Ok(saved) = &saved {
                    let mut all = saved.clone();
                    if let Some(next) = &next {
                        // What goes out next isn't in the answer yet.
                        all = read_as(&merge_settings_patch(&map_of(&all), next)).unwrap_or(all);
                    }
                    self.take_settings(&all);
                }
                if let Some(next) = next {
                    return self.send_settings(&next);
                }
                self.settings_saving.set(false);
                for waits in self.settings_waits.take() {
                    waits.tell(failed.clone().map_or(Ok(()), Err));
                }
            });
    }

    /// The background applies at once; dragging its strength shouldn't write the workspace on every step, so the save
    /// trails the last change.
    pub fn change_backdrop(self, backdrop: &BackdropSetting) {
        let before = self.settings.peek();
        let mut patch = SettingsPatch::new();
        patch.insert("backdrop".to_owned(), json!(backdrop));
        let delta = patch_delta(&map_of(&*before), &patch);
        self.settings.set(Arc::new(Settings {
            backdrop: backdrop.clone(),
            ..Settings::clone(&before)
        }));
        // Nothing moved (the image already shown, picked again): a save still waiting stays put.
        if self.fixture.get() || delta.is_empty() {
            return;
        }
        self.flusher.borrow_mut().queue(&delta);
        self.later("backdrop", BACKDROP_MS, |app| drop(app.flush_settings()));
    }

    pub fn close_settings(self) {
        self.settings_open.set(false);
        self.settings_target.set(SettingsTarget::Section(
            self.settings_target.peek().section(),
        ));
    }

    /// A model kept at the top of the pickers, or no longer.
    pub fn toggle_pinned_model(self, model: &PinnedModel) {
        let mut pinned = self.settings.peek().pinned_models.clone();
        match pinned.iter().position(|entry| entry == model) {
            Some(at) => _ = pinned.remove(at),
            None => pinned.push(model.clone()),
        }
        self.set_setting("pinnedModels", pinned);
    }

    /// The welcome is done, on the account it connected.
    pub fn finish_onboarding(self, provider: Option<&ProviderId>) {
        self.onboarding.set(None);
        if let Some(provider) = provider {
            let front = self.active_now().filter(|front| {
                front.status == TabStatus::Draft && front.connection_id == LOCAL_CONNECTION_ID
            });
            if let Some(front) = front {
                // The page behind the welcome goes on with this account, and what is typed there stays.
                let effort = self.settings.peek().default_effort.clone();
                self.update_tab(&front.id, |tab| {
                    tab.error = None;
                    if tab.provider.as_ref() != Some(provider) {
                        tab.provider = Some(provider.clone());
                        tab.model = None;
                        tab.effort = effort;
                        tab.fast_mode = None;
                    }
                });
                self.select(&front.id);
            } else {
                self.new_tab_with(Some(NO_PROJECT), Some(provider), None, None);
            }
        }
        if !self.settings.peek().onboarded {
            self.set_setting("onboarded", true);
        }
    }

    // ---- presets ----

    /// The name from the preset dialog: the look on screen saved under it, or a preset renamed.
    pub fn finish_preset(self, name: &str) {
        let Some(naming) = self.preset_dialog.peek() else {
            return;
        };
        self.preset_dialog.set(None);
        let settings = self.settings.peek();
        let mut presets = settings.presets.clone();
        match naming {
            PresetDialog::Save => {
                if presets.len() >= PRESET_LIMIT {
                    return;
                }
                let preset = capture_preset(&settings, name, &crate::new_id());
                if preset.name.is_empty() {
                    return;
                }
                presets.push(preset);
            }
            PresetDialog::Rename(id) => {
                let name = preset_name(name);
                if name.is_empty() {
                    return;
                }
                for preset in presets.iter_mut().filter(|preset| preset.id == id) {
                    preset.name.clone_from(&name);
                }
            }
        }
        self.set_setting("presets", presets);
    }

    /// A saved look becomes the one on screen.
    pub fn refresh_preset(self, id: &str) {
        let settings = self.settings.peek();
        let mut presets = settings.presets.clone();
        for preset in presets.iter_mut().filter(|preset| preset.id == id) {
            let name = preset.name.clone();
            *preset = AppearancePreset {
                name,
                ..capture_preset(&settings, "", id)
            };
        }
        self.set_setting("presets", presets);
    }

    pub fn delete_preset(self, id: &str) {
        let presets = self.settings.peek().presets.clone();
        let left: Vec<AppearancePreset> = presets
            .into_iter()
            .filter(|preset| preset.id != id)
            .collect();
        self.set_setting("presets", left);
    }

    // ---- the window ----

    /// What Hyprland, switchers and bars show for the window.
    pub fn title(self) -> String {
        self.any_awaiting.get();
        let nightly = self.nightly.get();
        let active = self.active_tab.get();
        let title = window_title(&self.tabs_now(), active.as_deref());
        if nightly {
            nightly_title(&title)
        } else {
            title
        }
    }
}

/// Nightly says so in its own name, which comes last.
fn nightly_title(title: &str) -> String {
    match title.strip_suffix("Klein") {
        Some(rest) => format!("{rest}Klein (Nightly)"),
        None => title.to_owned(),
    }
}
