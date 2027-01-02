//! What the keys, the menu, the palette and the slash commands do.

use std::cell::Cell;
use std::collections::HashSet;
use std::rc::Rc;

use hayai::untrack;
use klein_model::attention::{
    Attention, attention_queue, awaiting_approval, mark_jump, next_attention, open_request_ids,
};
use klein_model::binding::without_archived;
use klein_model::chat_walk::{WalkWorld, Way};
use klein_model::closed_tabs::batch_label;
use klein_model::held_prompts::{awaits_agent, is_unsent};
use klein_model::model_list::{effort_levels, fast_mode_enabled, find_model, organize_models};
use klein_model::palette_rank::{Rankable, hit_hint};
use klein_model::panel_surfaces::SingletonKind;
use klein_model::shared::chat_modes::{MODE_OPTIONS, mode_holds, mode_label, parse_chat_mode};
use klein_model::shared::checklists::plan_checklist_prompt;
use klein_model::shared::ipc::{
    LOCAL_CONNECTION_ID, NO_PROJECT, format_accelerator, provider_label,
};
use klein_model::shared::model_names::find_named_model;
use klein_model::shortcuts::{Keys, TabShortcut, keys_for, tab_shortcut};
use klein_model::state::{
    Tabs, blank_draft, draft_tab, format_age_ago, on_start_page, parse_effort, shorten_path,
    visible_tabs,
};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::{
    Confirm, LaunchTone, MobileDialog, Onboarding, PresetDialog, SettingsSection, SettingsTarget,
};
use crate::ask::Ask;
use crate::presets::{PRESET_LIMIT, preset_look, same_appearance};
use crate::sending::SendHow;
use crate::sessions::Wake;

/// One row of the palette.
#[derive(Clone)]
pub struct PaletteAction {
    pub id: String,
    pub group: &'static str,
    pub label: String,
    pub hint: String,
    /// More to match on, at a lower weight.
    pub keywords: String,
    pub chat_id: Option<String>,
    /// Its project's colour; the inner `None` keeps the place of one.
    pub swatch: Option<Option<ProjectColor>>,
    pub badge: Option<Attention>,
    pub pinned: bool,
    run: Rc<dyn Fn(App)>,
}

impl PaletteAction {
    fn new(
        group: &'static str,
        id: impl Into<String>,
        label: impl Into<String>,
        run: impl Fn(App) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            group,
            label: label.into(),
            hint: String::new(),
            keywords: String::new(),
            chat_id: None,
            swatch: None,
            badge: None,
            pinned: false,
            run: Rc::new(run),
        }
    }

    fn command(id: &str, label: impl Into<String>, run: impl Fn(App) + 'static) -> Self {
        Self::new("Commands", format!("cmd-{id}"), label, run)
    }

    fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = hint.into();
        self
    }

    fn keywords(mut self, words: impl Into<String>) -> Self {
        self.keywords = words.into();
        self
    }

    fn of(mut self, project: Option<&Project>) -> Self {
        self.swatch = Some(project.map(|project| project.color.clone()));
        self
    }

    /// What picking it does. The palette closes first.
    pub fn run(&self, app: App) {
        untrack(|| (self.run)(app));
    }
}

impl std::fmt::Debug for PaletteAction {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "PaletteAction({:?}, {:?}, {:?})",
            self.group, self.id, self.label
        )
    }
}

/// What it does is made with it, so the rest says whether it is the same row.
impl PartialEq for PaletteAction {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.group == other.group
            && self.label == other.label
            && self.hint == other.hint
            && self.keywords == other.keywords
            && self.chat_id == other.chat_id
            && self.swatch == other.swatch
            && self.badge == other.badge
            && self.pinned == other.pinned
    }
}

impl Rankable for PaletteAction {
    fn group(&self) -> &str {
        self.group
    }
    fn label(&self) -> &str {
        &self.label
    }
    fn keywords(&self) -> &str {
        &self.keywords
    }
}

fn joined(parts: &[Option<&str>], between: &str) -> String {
    let said: Vec<&str> = parts
        .iter()
        .flatten()
        .copied()
        .filter(|part| !part.is_empty())
        .collect();
    said.join(between)
}

fn project_hint(project_id: &str, project: Option<&Project>) -> String {
    if project_id == NO_PROJECT {
        "No project".to_owned()
    } else {
        project
            .map(|project| project.name.clone())
            .unwrap_or_default()
    }
}

impl App {
    // ---- slash commands ----

    /// Klein's own slash commands, from a chat or a new chat's page. `Err` says why one didn't run; the composer keeps
    /// the draft then. Text after a command that takes none isn't dropped: it moves to the new chat, or stays in the
    /// composer to send.
    pub fn run_builtin(self, tab_id: &str, name: &str, args: &str) -> Result<(), String> {
        untrack(|| self.builtin(tab_id, name, args))
    }

    fn builtin(self, tab_id: &str, name: &str, args: &str) -> Result<(), String> {
        let Some(tab) = self.tab_now(tab_id) else {
            return Ok(());
        };
        let draft = tab.status == TabStatus::Draft;
        let keep_text = || {
            if !args.is_empty() {
                self.prefill_tab(tab_id, args);
            }
        };
        if awaits_agent(&tab) && matches!(name, "model" | "mode" | "effort" | "fast" | "retry") {
            return Err(format!("/{name} works once this chat's agent is running."));
        }
        match name {
            // A new chat's page already is one.
            "new" if draft => keep_text(),
            "new" => self.new_tab_with(Some(&tab.project_id), None, Some(args), None),
            "clear" => return self.start_over(&tab, args),
            "fork" => self.fork_with(tab_id, None, Some(args).filter(|args| !args.is_empty())),
            "side" => {
                if tab.chat_id.is_none() || tab.items.is_empty() {
                    return Err(
                        "Nothing to ask about yet: side questions are about what's been said in this chat.".to_owned(),
                    );
                }
                self.request_side(tab_id, args);
            }
            "review" => {
                self.open_review(SingletonKind::Review);
                keep_text();
            }
            "run" => {
                if !args.is_empty() {
                    if self.target_of(&tab).is_none() {
                        return Err("/run works in folders on this computer.".to_owned());
                    }
                    self.seed_run(args);
                }
                self.open_review(SingletonKind::Run);
            }
            "checklist" => {
                self.open_review(SingletonKind::Checklist);
                let goal = klein_model::js::trim(args);
                if !goal.is_empty() {
                    let text = plan_checklist_prompt(goal, self.checklist_has_mcp(&tab));
                    // A page that is starting its chat already can't start it once more.
                    self.dispatch_prompt(tab_id, &text, tab.status == TabStatus::Draft);
                }
            }
            "settings" => self.open_settings(),
            "retry" => {
                if tab.running {
                    return Err(
                        "Wait for this turn to finish, or stop it, before retrying.".to_owned()
                    );
                }
                self.retry(tab_id, None);
                keep_text();
            }
            "model" => self.model_command(&tab, args),
            "mode" => return self.mode_command(&tab, args),
            "fast" => return self.fast_command(&tab, args),
            "effort" => return self.effort_command(&tab, args),
            _ => {}
        }
        Ok(())
    }

    /// A new chat set up like this one. Like any draft, its session and its place in history start with the first
    /// message; text after /clear waits in its composer.
    fn start_over(self, tab: &Tab, args: &str) -> Result<(), String> {
        let Some(provider) = tab.provider.clone() else {
            return Err("This chat has no agent to start over with.".to_owned());
        };
        let preset = |into: &mut Tab| {
            into.provider = Some(provider.clone());
            into.model.clone_from(&tab.model);
            into.effort.clone_from(&tab.effort);
            into.fast_mode = tab.fast_mode;
            into.draft_mode = Some(tab.mode.clone());
            into.isolate = Some(tab.worktree.is_some());
            if !args.is_empty() {
                into.prefill = Some(Prefill {
                    text: args.to_owned(),
                    nonce: now(),
                    ..Prefill::default()
                });
            }
        };
        let tabs = self.tabs_now();
        if let Some(blank) = blank_draft(&tabs, &tab.project_id, &tab.connection_id) {
            self.update_tab(&blank.id, preset);
            self.select(&blank.id);
        } else {
            let mut fresh = draft_tab(&tab.project_id, &tab.connection_id);
            preset(&mut fresh);
            self.insert_and_select(fresh, Some(&tab.id));
        }
        Ok(())
    }

    /// What the agent of a tab offers: the running one's list, or what a new chat's agent was heard to have.
    fn offered(self, tab: &Tab) -> Offered {
        if tab.status == TabStatus::Draft {
            let provider = self.draft_provider(tab);
            let found = provider
                .as_ref()
                .and_then(|provider| self.models_for(&tab.connection_id, provider));
            return Offered {
                model: self.draft_model(tab, provider.as_ref()),
                fast: tab.fast_mode,
                effort: found.as_ref().is_some_and(|found| found.effort_supported),
                models: found.map(|found| found.models.clone()),
                provider,
            };
        }
        match &tab.handoff {
            Some(to) => Offered {
                provider: Some(to.provider.clone()),
                model: to.model.clone(),
                fast: to.fast_mode,
                effort: to.effort_supported,
                models: to.models.as_ref().map(|models| models.to_vec()),
            },
            None => Offered {
                provider: tab.provider.clone(),
                model: tab.model.clone(),
                fast: tab.fast_mode,
                effort: tab.effort_supported,
                models: tab.models.as_ref().map(|models| models.to_vec()),
            },
        }
    }

    fn model_command(self, tab: &Tab, args: &str) {
        if args.is_empty() {
            // After the composer has cleared its line and settled.
            self.after(0.0, App::choose_model);
            return;
        }
        // By the name people use for it, else the id as typed.
        let offered = self.offered(tab);
        let models = offered.models.unwrap_or_default();
        let named = find_named_model(&models, args)
            .map_or_else(|| args.to_owned(), |model| model.id.clone());
        // A new chat's model is only a choice until its first message starts it. It belongs to the agent shown now,
        // which stays even if a recheck would pick another.
        if tab.status == TabStatus::Draft {
            self.pick_draft_model(&tab.id, &named);
        } else {
            self.change_model(&tab.id, &named);
        }
    }

    fn mode_command(self, tab: &Tab, args: &str) -> Result<(), String> {
        let Some(mode) = parse_chat_mode(args) else {
            let commands: Vec<&str> = MODE_OPTIONS.iter().map(|option| option.command).collect();
            return Err(format!("Usage: /mode {}", commands.join("|")));
        };
        let connections = self.connections.peek();
        let machine = connections
            .iter()
            .find(|entry| entry.id == tab.connection_id);
        let allowed = machine.and_then(|entry| entry.permission_modes.as_ref());
        if allowed.is_some_and(|allowed| !allowed.contains(&mode)) {
            return Err("This machine doesn’t allow that mode.".to_owned());
        }
        let agent = self.offered(tab).provider;
        if !mode_holds(&mode, agent.as_ref(), !tab.local) {
            return Err(format!(
                "{} can’t be held to {}{}.",
                agent.as_ref().map_or("This agent", provider_label),
                mode_label(&mode, None, false),
                if agent == Some(ProviderId::Cursor) {
                    ""
                } else {
                    " on this machine"
                },
            ));
        }
        self.change_mode(&tab.id, &mode);
        Ok(())
    }

    fn fast_command(self, tab: &Tab, args: &str) -> Result<(), String> {
        let offered = self.offered(tab);
        if offered.provider != Some(ProviderId::Codex) {
            return Err("Fast mode requires Codex.".to_owned());
        }
        let list = organize_models(offered.models.as_deref().unwrap_or_default());
        let model = match &offered.model {
            None => list.fallback.as_ref(),
            Some(id) => find_model(&list, Some(id)),
        };
        if model.is_some_and(|model| model.supports_fast_mode == Some(false)) {
            return Err("Fast mode is unavailable for this model.".to_owned());
        }
        let fast = match args.to_lowercase().as_str() {
            "" => !fast_mode_enabled(offered.fast, model.map(|model| &**model)),
            "on" => true,
            "off" => false,
            _ => return Err("Usage: /fast [on|off]".to_owned()),
        };
        self.change_fast_mode(&tab.id, fast);
        Ok(())
    }

    fn effort_command(self, tab: &Tab, args: &str) -> Result<(), String> {
        let offered = self.offered(tab);
        if !offered.effort {
            return Err("This agent has no reasoning-effort control.".to_owned());
        }
        // The levels its picker offers for this model, and nothing else.
        let list = organize_models(offered.models.as_deref().unwrap_or_default());
        let shown = match &offered.model {
            None => list.fallback.as_ref(),
            Some(id) => find_model(&list, Some(id)),
        };
        let levels = effort_levels(&list, shown.map(|model| &**model));
        match parse_effort(args, &levels) {
            Some(None) => self.change_effort(&tab.id, None),
            _ if levels.is_empty() => {
                return Err("This model has no reasoning-effort control.".to_owned());
            }
            Some(Some(effort)) => self.change_effort(&tab.id, Some(&effort)),
            None => {
                let words: Vec<&str> = levels.iter().map(ReasoningEffort::as_str).collect();
                return Err(format!("Usage: /effort {}|auto", words.join("|")));
            }
        }
        Ok(())
    }

    /// Sends a prompt Klein wrote for a chat, a new one's first included when `from_page`; otherwise it waits in the
    /// composer.
    pub(crate) fn dispatch_prompt(self, tab_id: &str, text: &str, from_page: bool) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let input = PromptInput {
            text: text.to_owned(),
            ..PromptInput::default()
        };
        if from_page {
            drop(self.send_from_draft(tab_id, input));
        } else if tab.status == TabStatus::Live && !tab.ended {
            let tab_id = tab_id.to_owned();
            self.send(&tab_id, input, SendHow::default())
                .then(move |sent| {
                    if let Err(error) = sent {
                        self.add_notice(&tab_id, &error, TimelineItemNoticeLevel::Error);
                    }
                });
        } else {
            self.prefill_tab(tab_id, text);
        }
    }

    // ---- settings, opened from elsewhere ----

    /// On the section it was last on.
    pub fn open_settings(self) {
        self.settings_open.set(true);
    }

    pub fn open_settings_at(self, section: SettingsSection) {
        self.settings_target.set(SettingsTarget::Section(section));
        self.open_settings();
    }

    /// Settings, Accounts; with a provider, adding another of its accounts.
    pub fn open_accounts(self, add: Option<&ProviderId>) {
        match add {
            None => self.open_settings_at(SettingsSection::Accounts),
            Some(provider) => {
                self.settings_target.set(SettingsTarget::Account {
                    provider: provider.clone(),
                    request: self.next_nonce(),
                });
                self.open_settings();
            }
        }
    }

    /// Settings, Machines: at one computer, maybe for a step its agent handed over.
    pub fn show_machines(self, id: Option<&str>, handoff: Option<(String, String)>) {
        self.settings_target.set(SettingsTarget::Machine {
            id: id.map(str::to_owned),
            handoff,
            request: self.next_nonce(),
        });
        self.open_settings();
    }

    /// Opens a web page in the browser. The service decides which addresses it takes.
    pub fn open_url(self, url: &str) {
        self.klein
            .tell("window:open-url", klein_wire::Args::new().with(url));
    }

    /// Opens an agent's work in the chat in front and scrolls to it.
    pub fn show_agent(self, item: &str) {
        self.agent_nudge.set(self.nudge(item));
    }

    pub fn open_mcp_settings(self) {
        self.open_settings_at(SettingsSection::Tools);
        self.mcp_nudge.update(|nonce| *nonce += 1);
    }

    pub fn show_welcome(self, step: Onboarding) {
        self.onboarding.set(Some(step));
    }

    /// The dialog that moves a chat to another computer.
    pub fn show_move_chat(self, chat_id: &str) {
        self.move_chat.set(Some(chat_id.to_owned()));
    }

    pub(crate) fn focus_from_notification(self, tab_id: String) {
        if let Some(job) = tab_id.strip_prefix("machines:job:") {
            self.remote_job.set(Some(job.to_owned()));
        } else if tab_id == "machines" || tab_id.starts_with("machines:") {
            self.show_machines(None, None);
        } else {
            self.activate(&tab_id);
        }
    }

    // ---- the menu and the keys ----

    /// Counts a dialog that opens now among those of the window. What comes back counts it out again, once: it is for the
    /// dialog's `on_close`.
    pub fn counted(self) -> impl Fn() + Clone + 'static {
        untrack(|| self.modals.update(|open| *open += 1));
        let there = Rc::new(Cell::new(true));
        move || {
            if there.replace(false) {
                self.modals.update(|open| *open = open.saturating_sub(1));
            }
        }
    }

    /// A dialog is open: shortcuts don't act on what is behind it.
    pub fn modal_open(self) -> bool {
        self.modals.peek() > 0
            || self.palette_open.peek()
            || self.settings_open.peek()
            || self.hatch_open.peek()
            || self.backgrounds_open.peek()
            || self.worktrees_open.peek()
            || self.confirm.with(Option::is_some)
            || self.rename.with(Option::is_some)
            || self.preset_dialog.with(Option::is_some)
            || self.project_settings.with(Option::is_some)
            || self.importing.with(Option::is_some)
            || self.onboarding.with(Option::is_some)
            || self.mobile_open.with(Option::is_some)
            || self.browsing.with(Option::is_some)
            || self.move_chat.with(Option::is_some)
            || self.remote_job.with(Option::is_some)
    }

    pub fn open_palette(self) {
        self.sidebar_open.set(false);
        self.refresh_chats();
        self.palette_open.set(true);
    }

    pub fn close_palette(self) {
        self.palette_open.set(false);
    }

    /// A command of the menu, from the service or from its keys.
    pub fn menu_command(self, command: MenuCommand) {
        untrack(|| self.do_menu_command(&command));
    }

    fn do_menu_command(self, command: &MenuCommand) {
        // A dialog in front owns the keys: nothing changes behind it, and nothing stacks on it, but the palette's key
        // still shuts it.
        if self.modal_open() {
            if *command == MenuCommand::Search {
                self.close_palette();
            }
            return;
        }
        match command {
            MenuCommand::NewTab => self.new_chat_or_step(),
            MenuCommand::CloseTab => self.close_or_archive_active(),
            MenuCommand::ReopenTab => self.bring_back_last(),
            MenuCommand::Search => self.open_palette(),
            MenuCommand::Find if self.document_focused.peek() => {
                self.document_find_nudge.update(|nonce| *nonce += 1);
            }
            MenuCommand::Find => self.find_in_chat(),
            MenuCommand::ToggleHistory => self.toggle_sidebar(),
            MenuCommand::OpenProject => self.scoped_add_project(),
            MenuCommand::NextTab => self.step_chats(Way::Recent, 1),
            MenuCommand::PrevTab => self.step_chats(Way::Recent, -1),
            MenuCommand::NextAttention => self.next_needing_you(),
            MenuCommand::Help => self.open_settings_at(SettingsSection::Help),
            MenuCommand::Settings => self.open_settings(),
            MenuCommand::Review | MenuCommand::Run | MenuCommand::Checklist => {
                self.panel_command(command)
            }
            MenuCommand::ChooseModel => self.choose_model(),
            MenuCommand::Dictate => self.dictate_nudge.update(|nonce| *nonce += 1),
            MenuCommand::PinChat => {
                if let Some(id) = self.active_id() {
                    self.toggle_pin_tab(&id);
                }
            }
            MenuCommand::Unknown(_) => {}
        }
    }

    pub fn find_in_chat(self) {
        self.find_nudge.update(|nonce| *nonce += 1);
    }

    fn close_or_archive_active(self) {
        // Only a page that isn't a chat yet closes.
        if !self.archive_active_chat()
            && let Some(id) = self.active_id()
        {
            self.close_page(&id);
        }
    }

    /// A key no menu item has. True when it was one of the tab shortcuts.
    pub fn tab_key(self, event: &Keys) -> bool {
        let Some(shortcut) = tab_shortcut(event) else {
            return false;
        };
        if self.modal_open() {
            return false;
        }
        untrack(|| match shortcut {
            // Held down, it makes one chat, not one per repeat.
            TabShortcut::New if event.repeat => {}
            TabShortcut::New => {
                let project = self.active_tab.peek().map(|tab| tab.project_id.clone());
                self.scoped_new_tab(project.as_deref());
            }
            TabShortcut::Step(direction) => self.step_chats(Way::List, direction),
            TabShortcut::Last | TabShortcut::Nth(_) => {
                // Numbered as they're shown: chats in collapsed groups don't count.
                let list = self.shown_tabs();
                let target = match shortcut {
                    TabShortcut::Nth(index) => list.get(index),
                    _ => list.last(),
                };
                if let Some(target) = target {
                    self.activate(&target.id);
                }
            }
        });
        true
    }

    /// Any key going down or up, or a press of the pointer, with whether Ctrl is down then.
    pub fn look_at_keys(self, ctrl: bool) {
        self.walk.borrow_mut().look(ctrl, now());
        self.publish_walking();
    }

    /// Any key going down. Ctrl (Command on a Mac) held by itself writes on each row the digit that opens it.
    pub fn key_went_down(self, event: &Keys) {
        let mac = self.mac();
        self.shortcut_held.borrow_mut().key_down(event, mac, now());
        self.publish_held();
    }

    /// Any key let go, by what it types ("Control").
    pub fn key_went_up(self, key: &str) {
        let mac = self.mac();
        self.shortcut_held.borrow_mut().key_up(key, mac);
        self.publish_held();
    }

    /// A press of the pointer or a turn of the wheel, anywhere: Ctrl isn't held by itself any more.
    pub fn pointer_used(self) {
        self.shortcut_held.borrow_mut().stop();
        self.publish_held();
    }

    fn mac(self) -> bool {
        self.platform.peek() == "darwin"
    }

    fn publish_held(self) {
        let (held, due) = {
            let keys = self.shortcut_held.borrow();
            (keys.held(), keys.due())
        };
        self.list_numbered.set(held);
        self.at("shortcut held", due, |app| {
            let modal = app.modal_open();
            app.shortcut_held.borrow_mut().tick(now(), modal);
            app.publish_held();
        });
    }

    pub(crate) fn walk_arrived(self) {
        self.walk.borrow_mut().arrive(now());
        self.publish_walking();
    }

    pub(crate) fn publish_walking(self) {
        let walking = self.walk.borrow().walking();
        self.walking.set(walking);
    }

    /// The chats in the order they are shown: the sidebar's sorted, filtered list. Collapsed groups don't count.
    pub(crate) fn shown_tabs(self) -> Tabs {
        let tabs = self.tabs_now();
        let rows = self.rows.borrow();
        // A list that is put away counts nothing.
        let hidden = self.list_hidden_now();
        let listed: Tabs = rows
            .iter()
            .filter(|_| !hidden)
            .filter_map(|id| tabs.iter().find(|tab| tab.id == *id).cloned())
            .collect();
        if listed.is_empty() {
            visible_tabs(
                &without_archived(&tabs, &self.chats.peek()),
                &self.collapsed.peek(),
            )
        } else {
            listed
        }
    }

    fn step_chats(self, way: Way, direction: i32) {
        // Those of the computer on screen, when only one computer's chats are shown.
        let scope = self.workspace_scope.peek();
        let open: Tabs = without_archived(&self.tabs_now(), &self.chats.peek())
            .into_iter()
            .filter(|tab| scope == LOCAL_CONNECTION_ID || tab.connection_id == scope)
            .collect();
        let (listed, active) = (self.shown_tabs(), self.active_id());
        let next = {
            let shelves = self.shelves.borrow();
            let world = WalkWorld {
                active_id: active.as_deref(),
                open: &open,
                listed: &listed,
                away: shelves.snoozed(),
            };
            self.walk.borrow_mut().step(way, direction, &world, now())
        };
        self.publish_walking();
        if let Some(next) = next {
            self.go_to(&next, Wake::Later);
            self.publish_walking();
        }
    }

    /// The next chat that waits for the user, else one that is done.
    pub fn next_needing_you(self) {
        let tabs = self.tabs_now();
        let open = without_archived(&tabs, &self.chats.peek());
        let active = self.active_id();
        let target = {
            let left = self.left.borrow();
            next_attention(&open, active.as_deref(), left.as_ref(), false)
        };
        let Some(target) = target else {
            // Already on the only chat waiting on the user: show what it asks, in the middle so the composer over the
            // thread's foot can't cover it.
            let asked = self
                .active_now()
                .filter(|tab| awaiting_approval(tab))
                .and_then(|tab| open_request_ids(&tab).first().cloned());
            if let Some(request) = asked {
                self.reveal_request.set(self.nudge(&request));
            }
            return;
        };
        *self.left.borrow_mut() = Some(mark_jump(&tabs, &target));
        self.activate(&target.tab.id);
    }

    /// After a message was sent to be left with: on to the next chat, unless the user has gone elsewhere since, or the
    /// agent didn't take the message.
    pub fn leave_sent(self, tab_id: &str) {
        let taken = self
            .tab_now(tab_id)
            .is_some_and(|tab| tab.running || tab.queue.iter().any(is_unsent));
        if taken && self.is_active(tab_id) {
            self.go_to_next_chat();
        }
    }

    // ---- small commands ----

    /// Puts `klein` in the user's terminal, and says how that went.
    pub fn install_cli(self) -> Ask<InstallCliAnswer> {
        self.ask(self.klein.install_cli())
    }

    fn install_cli_and_say(self) {
        self.install_cli().then(move |done| match done {
            Ok(done) => {
                let tone = if done.shadowed_by.is_some() {
                    LaunchTone::Warning
                } else {
                    LaunchTone::Done
                };
                self.say(done.message, Some(tone));
            }
            Err(error) => self.report_launch(error),
        });
    }

    pub fn reload(self) {
        self.tell(self.klein.reload());
    }

    pub fn restart_klein(self) {
        self.tell(self.klein.restart());
    }

    /// As its close button: the service decides what comes of it.
    pub fn close_window(self) {
        self.klein.window_close();
    }

    pub fn quit(self) {
        self.tell(self.klein.quit());
    }

    pub fn install_update(self) {
        self.tell(self.klein.install_update());
    }

    pub fn stop_mobile(self) {
        self.tell(self.klein.stop_mobile());
    }

    /// The same for the dialog, which stays open when that failed.
    pub fn turn_off_mobile(self) -> Ask<()> {
        self.ask(self.klein.stop_mobile())
    }

    /// Unpairs every phone, once confirmed; the dialog shows the new code, or says the server is off.
    pub fn revoke_mobile(self) {
        self.question(Confirm {
            confirm_label: "Revoke".to_owned(),
            danger: true,
            ..Confirm::asking(
                "Revoke paired devices?",
                "Every phone paired with this computer is disconnected and has to scan a new code to reconnect.",
                |app| app.mobile_open.set(Some(MobileDialog::Revoke)),
            )
        });
    }

    // ---- the palette ----

    /// The keys of a menu command, as this computer writes them.
    pub fn keys(self, command: &MenuCommand) -> String {
        self.platform.with(|platform| keys_for(command, platform))
    }

    fn chat_action(
        self,
        group: &'static str,
        chat: &ChatSummary,
        hint: Option<String>,
        found: Option<FoundMessage>,
    ) -> PaletteAction {
        let projects = self.projects.get();
        let removed = self.removed_projects.get();
        let project = projects
            .iter()
            .find(|project| project.id == chat.project_id)
            .or_else(|| {
                let entry = removed
                    .iter()
                    .find(|entry| entry.project.id == chat.project_id)?;
                Some(&entry.project)
            });
        let age = format_age_ago(now() - chat.updated_at);
        let place = project_hint(&chat.project_id, project);
        let about = || {
            joined(
                &[
                    Some(&place),
                    Some(provider_label(&chat.provider)),
                    Some(&age),
                ],
                " · ",
            )
        };
        let id = chat.id.clone();
        PaletteAction {
            chat_id: Some(chat.id.clone()),
            pinned: chat.pinned == Some(true),
            ..PaletteAction::new(
                group,
                format!("{group}-{}", chat.id),
                chat.title.clone(),
                move |app| {
                    if let Some(chat) = app.chat_now(&id) {
                        app.open_chat_at(&chat, found.clone());
                    }
                },
            )
            .hint(hint.unwrap_or_else(about))
            .keywords(
                project
                    .map(|project| project.name.clone())
                    .unwrap_or_default(),
            )
            .of(project)
        }
    }

    /// Chats whose messages mention the query, from the transcripts the service keeps.
    pub fn search_chat_text(self, query: &str) -> Ask<Vec<PaletteAction>> {
        if self.fixture.get() {
            return Ask::ready(Ok(Vec::new()));
        }
        let hits = self.ask(self.klein.search_chats(query));
        let query = query.to_owned();
        self.run_for(async move {
            let hits = hits.await?;
            let row = |hit: ChatSearchHit| {
                let chat = self.chat_now(&hit.chat_id)?;
                let hint = hit_hint(&hit.snippet, &query);
                let found = FoundMessage {
                    query: query.clone(),
                    role: hit.role,
                    snippet: hit.snippet,
                };
                Some(self.chat_action("Found in chats", &chat, Some(hint), Some(found)))
            };
            Ok(untrack(|| hits.into_iter().filter_map(row).collect()))
        })
    }

    /// Everything the palette offers now. Follows what it is made of: call it only while the palette is open.
    pub fn palette_actions(self) -> Vec<PaletteAction> {
        self.sidebar_tabs.with(|_| ());
        let chats = self.chats.get();
        let tabs = without_archived(&self.tabs_now(), &chats);
        let projects = self.projects.get();
        let active_id = self.active_tab_id.get();
        let remote = self.remote_view.get();
        // What needs the user leads, approvals and questions first. The chat on screen stays under Open chats: Enter on
        // the first row should go somewhere.
        let needed: Vec<_> = attention_queue(&tabs)
            .into_iter()
            .filter(|entry| Some(&entry.tab.id) != active_id.as_ref())
            .collect();
        let mut actions: Vec<PaletteAction> = needed
            .iter()
            .map(|entry| {
                let tab = &entry.tab;
                let project = projects.iter().find(|project| project.id == tab.project_id);
                let id = tab.id.clone();
                let words = joined(
                    &[
                        project.map(|project| project.name.as_str()),
                        Some(entry.kind.label()),
                    ],
                    " ",
                );
                PaletteAction {
                    chat_id: tab.chat_id.clone(),
                    badge: Some(entry.kind),
                    pinned: tab.is_pinned(),
                    ..PaletteAction::new(
                        "Needs you",
                        format!("attention-{}", tab.id),
                        tab.title.clone(),
                        move |app| {
                            app.activate(&id);
                        },
                    )
                    .hint(project_hint(&tab.project_id, project))
                    .keywords(words)
                    .of(project)
                }
            })
            .collect();
        self.palette_commands(&mut actions, !needed.is_empty(), &chats);

        let shown_projects = remote.as_ref().map_or(&projects, |view| &view.projects);
        let shown_chats = remote.as_ref().map_or(&chats, |view| &view.chats);
        let mut open = match &remote {
            Some(view) => without_archived(&view.sidebar_tabs, shown_chats),
            None => tabs,
        };
        open.sort_by_key(|tab| !tab.is_pinned());
        for tab in &open {
            // Listed once, under what it needs.
            if needed.iter().any(|entry| entry.tab.id == tab.id) {
                continue;
            }
            let project = shown_projects
                .iter()
                .find(|project| project.id == tab.project_id);
            let id = tab.id.clone();
            let label = if tab.status == TabStatus::Draft {
                "New chat".to_owned()
            } else {
                tab.title.clone()
            };
            actions.push(PaletteAction {
                chat_id: tab.chat_id.clone(),
                pinned: tab.is_pinned(),
                ..PaletteAction::new("Open chats", format!("tab-{}", tab.id), label, move |app| {
                    app.scoped_activate(&id)
                })
                .hint(project_hint(&tab.project_id, project))
                .keywords(
                    project
                        .map(|project| project.name.clone())
                        .unwrap_or_default(),
                )
                .of(project)
            });
        }
        let mut reopened: HashSet<String> = HashSet::new();
        if remote.is_none() {
            self.palette_closed(&mut actions, &mut reopened, &projects);
            self.palette_removed(&mut actions, &chats);
        }
        // Every chat, not just the latest: the palette shows a few and searches the rest.
        for chat in shown_chats.iter() {
            let is_open = open
                .iter()
                .any(|tab| tab.chat_id.as_ref() == Some(&chat.id));
            if is_open || reopened.contains(&chat.id) {
                continue;
            }
            let group = if chat.archived == Some(true) {
                "Archived"
            } else {
                "Recent chats"
            };
            if remote.is_none() {
                actions.push(self.chat_action(group, chat, None, None));
                continue;
            }
            let project = shown_projects
                .iter()
                .find(|project| project.id == chat.project_id);
            let age = format_age_ago(now() - chat.updated_at);
            let name = project.map(|project| project.name.as_str());
            let own = chat.clone();
            actions.push(PaletteAction {
                pinned: chat.pinned == Some(true),
                ..PaletteAction::new(
                    group,
                    format!("chat-{}", chat.id),
                    chat.title.clone(),
                    move |app| {
                        app.scoped_resume(&own);
                    },
                )
                .hint(joined(
                    &[name, Some(provider_label(&chat.provider)), Some(&age)],
                    " · ",
                ))
                .keywords(name.unwrap_or_default())
                .of(project)
            });
        }
        let home = self.home_dir.get();
        for project in shown_projects.iter() {
            let id = project.id.clone();
            let path = match project.connection_id {
                None => shorten_path(&project.path, &home),
                Some(_) => project.path.clone(),
            };
            actions.push(PaletteAction {
                pinned: project.pinned == Some(true),
                // Says what picking it does; matched on the name as a keyword, so the project's own chats rank above it.
                ..PaletteAction::new(
                    "Projects",
                    format!("project-{}", project.id),
                    format!("New chat in {}", project.name),
                    move |app| app.scoped_new_tab(Some(&id)),
                )
                .keywords(project.name.clone())
                .hint(path)
                .of(Some(project))
            });
        }
        actions
    }

    /// What was closed, the last one first.
    fn palette_closed(
        self,
        actions: &mut Vec<PaletteAction>,
        reopened: &mut HashSet<String>,
        projects: &[Project],
    ) {
        for batch in self.closed.get().iter().rev() {
            // What was typed in a removed project comes back with it.
            if batch.removed_project.is_some() {
                continue;
            }
            let mut ids: Vec<&str> = Vec::new();
            for entry in &batch.tabs {
                if !ids.contains(&entry.project_id.as_str()) {
                    ids.push(&entry.project_id);
                }
            }
            let groups: Vec<Option<&Project>> = ids
                .iter()
                .map(|id| projects.iter().find(|project| project.id == *id))
                .collect();
            let projectless = ids.contains(&NO_PROJECT);
            // Its project was removed since, and can't come back with it.
            if !projectless && groups.iter().all(Option::is_none) {
                continue;
            }
            let project = match groups.as_slice() {
                [only] => *only,
                _ => None,
            };
            let single = match batch.tabs.as_slice() {
                [only] => Some(only),
                _ => None,
            };
            let chat = single.and_then(|entry| entry.chat_id.clone());
            reopened.extend(chat.clone());
            let place = project
                .map(|project| project.name.as_str())
                .or_else(|| projectless.then_some("No project"));
            let age = format_age_ago(now() - batch.closed_at);
            let mut words: Vec<Option<&str>> = groups
                .iter()
                .map(|project| project.map(|project| project.name.as_str()))
                .collect();
            if single.is_none() {
                words.extend(batch.tabs.iter().map(|entry| Some(entry.title.as_str())));
            }
            let id = batch.id.clone();
            let mut row = PaletteAction::new(
                "Recently closed",
                format!("closed-{}", batch.id),
                batch_label(batch),
                move |app| {
                    app.reopen_closed(Some(&id));
                },
            )
            .hint(joined(&[place, Some(&age)], " · "))
            .keywords(joined(&words, " "));
            row.chat_id = chat;
            if groups.len() == 1 {
                row = row.of(project);
            }
            actions.push(row);
        }
    }

    fn palette_removed(self, actions: &mut Vec<PaletteAction>, chats: &[ChatSummary]) {
        for removed in self.removed_projects.get().iter().rev() {
            let project = &removed.project;
            let count = chats
                .iter()
                .filter(|chat| chat.archived_at == Some(removed.removed_at))
                .count();
            let chats = (count > 0).then(|| crate::words::many(count, "1 chat", "{} chats"));
            let age = format_age_ago(now() - removed.removed_at);
            let own = removed.clone();
            actions.push(
                PaletteAction::new(
                    "Removed projects",
                    format!("removed-{}", project.id),
                    format!("Bring back {}", project.name),
                    move |app| app.bring_back_project(&own),
                )
                .hint(joined(&[chats.as_deref(), Some(&age)], " · "))
                .keywords(project.name.clone())
                .of(Some(project)),
            );
        }
    }

    fn palette_commands(
        self,
        actions: &mut Vec<PaletteAction>,
        needed: bool,
        chats: &[ChatSummary],
    ) {
        type Row = PaletteAction;
        let keys = |command: MenuCommand| self.keys(&command);
        let platform = self.platform.get();
        let accelerator = |keys: &str| format_accelerator(keys, &platform);
        let tab = self.active_tab.get();
        let project = self.active_project();
        let settings = self.settings.get();
        let scope = self.workspace_scope.get();
        let connections = self.connections.get();
        let remotes: Vec<&ConnectionInfo> = connections
            .iter()
            .filter(|entry| entry.kind == ConnectionInfoKind::Remote)
            .collect();
        let is_remote = self.remote_view.with(Option::is_some);

        actions.push(
            Row::command("new", "New chat", |app| app.scoped_new_tab(None))
                .hint(keys(MenuCommand::NewTab)),
        );
        if needed {
            actions.push(
                Row::command(
                    "next-attention",
                    "Go to next chat that needs you",
                    App::next_needing_you,
                )
                .hint(keys(MenuCommand::NextAttention)),
            );
        }
        if self.closed.with(|closed| !closed.is_empty())
            || chats.iter().any(|chat| chat.archived_at.is_some())
        {
            actions.push(
                Row::command("reopen", "Bring back last chat", App::bring_back_last)
                    .hint(keys(MenuCommand::ReopenTab))
                    .keywords("reopen undo archived closed restore"),
            );
        }
        let sidebar = if self.chats_shown() {
            "Hide sidebar"
        } else {
            "Show sidebar"
        };
        actions.push(
            Row::command("sidebar", sidebar, App::toggle_sidebar)
                .hint(keys(MenuCommand::ToggleHistory)),
        );
        actions.push(
            Row::command("folder", "Open folder…", App::add_project)
                .hint(keys(MenuCommand::OpenProject)),
        );
        actions.push(
            Row::new("Computers", "cmd-servers", "Machines", |app| {
                app.show_machines(None, None)
            })
            .keywords("manage connections servers paired remote computers terminal screen control"),
        );
        if let Some(chat) = tab
            .as_ref()
            .filter(|tab| tab.project_id != NO_PROJECT && !remotes.is_empty())
            .and_then(|tab| tab.chat_id.clone())
        {
            actions.push(
                Row::new(
                    "Computers",
                    "cmd-move-chat",
                    "Move this chat to another computer…",
                    move |app| {
                        app.show_move_chat(&chat);
                    },
                )
                .keywords("transfer fork continue elsewhere machine"),
            );
        }
        if is_remote {
            actions.push(
                Row::new(
                    "Computers",
                    "cmd-scope-local",
                    "Switch to This computer",
                    |app| {
                        app.switch_workspace(LOCAL_CONNECTION_ID);
                    },
                )
                .hint("Local workspace"),
            );
        }
        for remote in remotes.iter().filter(|remote| remote.id != scope) {
            let id = remote.id.clone();
            let url = remote.url.as_deref().unwrap_or_default();
            actions.push(
                Row::new(
                    "Computers",
                    format!("cmd-scope-{}", remote.id),
                    format!("Switch to {}", remote.label),
                    move |app| app.switch_workspace(&id),
                )
                .hint(format!("View {}'s projects & chats", remote.label))
                .keywords(format!("remote switch computer {} {url}", remote.label)),
            );
        }
        actions.push(
            Row::command("settings", "Settings…", App::open_settings)
                .hint(keys(MenuCommand::Settings)),
        );
        actions.push(
            Row::command("help", "Help & feedback…", |app| app.open_settings_at(SettingsSection::Help))
                .hint(keys(MenuCommand::Help))
                .keywords("keyboard shortcuts support report issue report a bug GitHub diagnostics troubleshooting contact email FAQ what's new"),
        );
        actions.push(Row::command(
            "accounts",
            "Accounts: add or switch…",
            |app| app.open_accounts(None),
        ));
        actions.push(Row::command(
            "usage",
            "Usage: plan limits and tokens…",
            |app| {
                app.open_settings_at(SettingsSection::Usage);
            },
        ));
        // It runs on a server, so without one there is nothing to open.
        if !remotes.is_empty() {
            actions.push(
                Row::command(
                    "klein-mcp",
                    "Klein MCP: hosting and API keys…",
                    App::open_mcp_settings,
                )
                .keywords("tools mcp servers settings"),
            );
        }
        actions.push(Row::command("background", "Change background…", |app| {
            app.backgrounds_open.set(true)
        }));
        if settings.presets.len() < PRESET_LIMIT {
            actions.push(
                Row::command("preset-save", "Save preset…", |app| {
                    app.preset_dialog.set(Some(PresetDialog::Save));
                })
                .keywords("theme background appearance look"),
            );
        }
        for preset in &settings.presets {
            let id = preset.id.clone();
            let mut row = Row::new(
                "Presets",
                format!("cmd-preset-{}", preset.id),
                preset.name.clone(),
                move |app| {
                    let now = app.settings.peek();
                    let saved = now.presets.iter().find(|entry| entry.id == id);
                    if let Some(saved) = saved.filter(|saved| !same_appearance(saved, &now)) {
                        app.patch_settings(&preset_look(saved, &now));
                    }
                },
            )
            .keywords("preset theme background appearance");
            if same_appearance(preset, &settings) {
                row = row.hint("Current");
            }
            actions.push(row);
        }
        actions.push(
            Row::command("install-cli", "Install the CLI", App::install_cli_and_say)
                .hint("klein in your terminal")
                .keywords("command line terminal path shell klein chat"),
        );
        let panel = |kind: SingletonKind| move |app: App| app.open_review(kind);
        actions.push(
            Row::command("checklist", "Checklist", panel(SingletonKind::Checklist))
                .hint(keys(MenuCommand::Checklist)),
        );
        actions.push(
            // Once the palette has given the focus back.
            Row::command("choose-model", "Choose model", |app| {
                app.after(0.0, App::choose_model);
            })
            .hint(keys(MenuCommand::ChooseModel))
            .keywords("agent switch reasoning effort claude codex gemini cursor"),
        );
        if self.active_target().is_some() {
            actions.push(
                Row::command("review", "Review changes", panel(SingletonKind::Review))
                    .hint(keys(MenuCommand::Review)),
            );
            actions.push(
                Row::command("run", "Open terminal panel", panel(SingletonKind::Run))
                    .keywords("run a command shell")
                    .hint(keys(MenuCommand::Run)),
            );
            actions.push(Row::command("editor", self.open_in_editor_label(), |app| {
                app.open_active_file(None)
            }));
            actions.push(Row::command(
                "terminal",
                "Open in external terminal",
                App::open_external_terminal,
            ));
        }
        if let Some(tab) = &tab {
            if !self.tab_now(&tab.id).is_none_or(|tab| tab.items.is_empty()) {
                actions.push(
                    Row::command("find", "Find in chat…", App::find_in_chat)
                        .hint(keys(MenuCommand::Find)),
                );
            }
            let title = if tab.status == TabStatus::Draft {
                "New chat"
            } else {
                &tab.title
            };
            let id = tab.id.clone();
            let label = if tab.is_pinned() {
                "Unpin chat"
            } else {
                "Pin chat"
            };
            actions.push(
                Row::command("pin-chat", label, move |app| app.toggle_pin_tab(&id))
                    .hint(keys(MenuCommand::PinChat))
                    .keywords(format!("{title} pin unpin chat tab")),
            );
            if tab.chat_id.is_some() {
                actions.push(
                    Row::command("archive-chat", "Archive chat", |app| {
                        app.archive_active_chat();
                    })
                    .hint(keys(MenuCommand::CloseTab))
                    .keywords(format!("{} close done", tab.title)),
                );
            }
        }
        if let Some(project) = &project {
            let id = project.id.clone();
            let label = if project.pinned == Some(true) {
                "Unpin project"
            } else {
                "Pin project"
            };
            actions.push(
                Row::command("pin-project", label, move |app| app.toggle_pin_project(&id))
                    .hint(project.name.clone())
                    .keywords(format!("{} pin unpin project folder", project.name)),
            );
            let id = project.id.clone();
            actions.push(
                Row::command("project-settings", "Project settings…", move |app| {
                    app.project_settings.set(Some(id.clone()));
                })
                .hint(project.name.clone())
                .keywords(format!("{} name icon folders worktree setup", project.name)),
            );
        }
        let folder = project
            .as_ref()
            .filter(|project| {
                project.connection_id.is_none()
                    && tab.as_ref().is_some_and(|tab| on_start_page(tab))
            })
            .map(|project| project.path.clone());
        actions.push(
            Row::command(
                "import",
                "Import chats from Claude Code or Codex…",
                move |app| {
                    app.importing.set(Some(folder.clone()));
                },
            )
            .keywords("import history sessions threads claude code codex resume migrate"),
        );
        actions.push(
            Row::command("welcome", "Show welcome", |app| {
                app.show_welcome(Onboarding::Welcome)
            })
            .keywords("onboarding setup first run tour intro agents getting started"),
        );
        actions.push(
            Row::command("unused-worktrees", "Clean up unused worktrees…", |app| {
                app.worktrees_open.set(true)
            })
            .keywords("remove delete orphaned worktrees branches"),
        );
        if let Some(tab) = tab.as_ref().filter(|tab| tab.chat_id.is_some()) {
            if tab.status == TabStatus::Live {
                let id = tab.id.clone();
                actions.push(Row::command("fork", "Fork this chat", move |app| {
                    app.fork_chat(&id, None)
                }));
            }
            if self
                .tab_now(&tab.id)
                .is_some_and(|tab| !tab.items.is_empty())
            {
                let id = tab.id.clone();
                actions.push(
                    Row::command("side", "Ask a side question…", move |app| {
                        app.request_side(&id, "")
                    })
                    .hint("/side")
                    .keywords("side btw aside question ask overlay without interrupting"),
                );
            }
        }
        actions.push(Row::command("mobile", "Connect mobile device…", |app| {
            app.mobile_open.set(Some(MobileDialog::Start));
        }));
        if self
            .mobile_status
            .with(|status| status.running || status.waiting.is_some())
        {
            actions.push(Row::command(
                "mobile-stop",
                "Stop mobile server",
                App::stop_mobile,
            ));
        }
        actions.push(Row::command(
            "mobile-revoke",
            "Revoke paired devices",
            App::revoke_mobile,
        ));
        actions.push(
            Row::command("reload", "Reload window", App::reload).hint(accelerator("CmdOrCtrl+R")),
        );
        if platform == "linux" {
            actions.push(
                Row::command(
                    "restart",
                    "Restart Klein and keep threads running",
                    App::restart_klein,
                )
                .hint(accelerator("CmdOrCtrl+Shift+R")),
            );
        }
        actions
            .push(Row::command("quit", "Quit Klein", App::quit).hint(accelerator("CmdOrCtrl+Q")));
    }
}

/// What can be chosen for a tab's next turn.
struct Offered {
    provider: Option<ProviderId>,
    model: Option<String>,
    fast: Option<bool>,
    effort: bool,
    models: Option<Vec<ModelInfo>>,
}
