//! The composer's line of buttons: files, model and reasoning, permissions, queue and send.

use hayai::*;
use klein_kit::{Choice, *};
use klein_look::icons::{self, Icon};
use klein_look::marks::{agent_brand, brand_icon_in_color};
use klein_look::motion::{Curve, EASE_CSS, eased};
use klein_look::{icon, *};
use klein_model::account_standing::{account_in_use, held_up};
use klein_model::composer_extras::{UsageLevel, effort_label, reset_label, usage_level};
use klein_model::js;
use klein_model::mention_catalog::AGENT_ORDER;
use klein_model::model_list::*;
use klein_model::model_picker::*;
use klein_model::pinned_models::is_pinned;
use klein_model::plan_limits::{agent_limit, model_limit};
use klein_model::shared::chat_modes::*;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, format_accelerator, provider_label};
use klein_model::shared::model_names::*;
use klein_model::state::AgentChoice;
use klein_model::time::now;
use klein_wire::*;
use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use crate::actions::How;
use crate::state::*;

const MATCHES: usize = 30;
/// Tabs beside the agents', which go by their ids.
const ACCOUNTS: &str = "account";
const LEVELS: &str = "level";
pub(crate) const META: Type = Type::new(size::TEXT_META, 18.0);

pub(crate) fn platform() -> &'static str {
    if cfg!(target_os = "macos") { "darwin" } else if cfg!(target_os = "windows") { "win32" } else { "linux" }
}
pub(crate) fn keys(accelerator: &str) -> String {
    format_accelerator(accelerator, platform())
}

/// The name people use, then which one it is.
fn name_parts(name: &str) -> (String, String) {
    short_model_name(name).map_or_else(|| (name.to_owned(), String::new()), |family| {
        (family, model_version(name).iter().map(|n| js::number(*n)).collect::<Vec<_>>().join("."))
    })
}
fn brand(agent: &ProviderId, size: f32) -> El {
    agent_brand(agent.as_str()).and_then(|brand| brand_icon_in_color(brand, size)).unwrap_or_else(|| col().size(size, size)).shrink(0.0).semantics(|s| s.hidden = true)
}
fn logo(agent: &ProviderId) -> El {
    brand(agent, 14.0)
}
fn ready(status: &ProviderStatus) -> bool {
    status.installed && status.authenticated != Some(false)
}

/// The mark and the word of a button of the line: muted, clear under the pointer. A part that may be missing brings the
/// space before it, as an empty one would still be set apart.
fn trigger(off: impl Fn() -> bool + 'static, act: impl Fn() + 'static, open: Signal<bool>, content: impl FnOnce(Feel) -> Vec<El>) -> El {
    let e = item_button(Kind::Trigger, off, act, |feel| {
        let inside = content(feel);
        vec![row().align(Align::Center).min_w(0.0).children(inside)]
    });
    let (over, down) = (e.hovered(), e.pressed());
    e.h(28.0).pad(8.0, 0.0).radius(size::RADIUS_SM).min_w(0.0).expanded(open).bg(move || {
        let t = tokens();
        if down.get() { t.selected } else if open.get() || over.get() { t.hover } else { Color::CLEAR }
    })
}

/// A press on the button of an open menu closes the menu before the click comes, which must not open it again.
#[derive(Clone, Copy)]
pub(crate) struct Presses {
    closed: Signal<bool>,
    skip: Signal<bool>,
}
impl Presses {
    pub fn new() -> Presses {
        Presses { closed: signal(false), skip: signal(false) }
    }
    /// The menu closed, whatever closed it.
    pub fn gone(self) {
        self.closed.set(true);
        after(std::time::Duration::ZERO, move || self.closed.set(false));
    }
    pub fn watch(self, button: El, open: impl Fn() -> bool + 'static) {
        button.on_event(move |e| {
            if let Event::Down(_) = e {
                self.skip.set(self.closed.peek() || untrack(&open));
            }
            false
        });
    }
    /// Whether this click was only for closing.
    pub fn spent(self) -> bool {
        let skip = self.skip.peek();
        self.skip.set(false);
        skip
    }
}

/// Opens one menu at a time from a button that also closes it.
#[derive(Clone, Copy)]
pub(crate) struct Opener {
    pub open: Signal<bool>,
    at: Signal<Option<Overlay>>,
    presses: Presses,
}
impl Opener {
    pub fn new() -> Opener {
        Opener { open: signal(false), at: signal(None), presses: Presses::new() }
    }
    pub fn watch(self, button: El) {
        self.presses.watch(button, move || self.open.get());
    }
    pub fn spent(self) -> bool {
        self.presses.spent()
    }
    pub fn close(self) {
        if let Some(o) = self.at.peek() {
            o.close();
        }
        self.gone();
    }
    pub fn gone(self) {
        self.presses.gone();
        self.at.set(None);
        self.open.set(false);
    }
    pub fn shown(self, o: Overlay) {
        self.at.set(Some(o));
        self.open.set(true);
    }
}

// ---- files ----

pub(crate) fn attach(c: Ctx) -> El {
    let says = move || if c.picking.get() { "Stop waiting for the file dialog".to_owned() } else { c.block_reason().unwrap_or_else(|| "Attach files".into()) };
    let never = signal(false);
    trigger(move || !c.picking.get() && c.block_reason().is_some(), move || c.pick_files(), never, move |feel| {
        let ink = move || if feel.hover() { tokens().foreground } else { tokens().muted };
        vec![col().center().size(16.0, 16.0).swap(move || c.busy.get() || c.picking.get(), move |busy| if busy { spinner(16.0) } else { icon(icons::PLUS, 16.0).color(ink) })]
    })
    .w(28.0)
    .pad(0.0, 0.0)
    .center()
    .label(move || if c.picking.get() { "Stop waiting for the file dialog" } else { "Attach files" }.to_owned())
    .title(says)
}

// ---- permissions ----

fn mode_icon(mode: &PermissionMode) -> Icon {
    match mode {
        PermissionMode::ReadOnly => icons::EYE,
        PermissionMode::Ask => icons::SHIELD_QUESTION,
        PermissionMode::AcceptEdits => icons::SHIELD_CHECK,
        PermissionMode::FullAuto => icons::SHIELD_OFF,
        _ => icons::SHIELD,
    }
}

pub(crate) fn permission(c: Ctx) -> El {
    // One that couldn't start may be for want of another permission.
    let shut = move || c.view.with(|v| v.waiting != Some(Waiting::Failed) && (v.disabled || v.waiting.is_some()) && !c.hero || mode_options(v.modes.as_deref(), v.provider.as_ref(), v.remote).is_empty());
    let label = move || c.view.with(|v| mode_label(&v.mode, v.provider.as_ref(), v.remote));
    let named = memo(move || c.view.with(|v| v.mode_choose || (c.names_mode.get() && !v.mode_unknown)));
    let opener = Opener::new();
    let anchor: Signal<Option<El>> = signal(None);
    let toggle = move || {
        if opener.spent() {
            return;
        }
        if opener.open.peek() {
            return opener.close();
        }
        let Some(anchor) = anchor.peek() else { return };
        let items = move || {
            let v = c.view.get();
            mode_options(v.modes.as_deref(), v.provider.as_ref(), v.remote).into_iter().map(|option| {
                let value = option.value.clone();
                let drawing = mode_icon(&option.value);
                Choice::new(option.value.as_str(), option.label, move || {
                    c.app.change_mode(&c.id(), &value);
                    c.back_to_prompt();
                })
                .lead(move |ink| icon(drawing, 14.0).color(ink))
                .hint(mode_hint(&option.value, v.provider.as_ref(), v.remote))
                .selected(!v.mode_choose && option.value == v.mode)
            }).collect()
        };
        let note = move || c.view.with(|v| mode_note(v.modes.as_deref(), v.provider.as_ref(), v.remote).map(str::to_owned));
        opener.shown(menu_in(c, ChoiceMenu::new(anchor, "Permissions", items)).align_end().note(note).on_close(move |how| closed(c, opener, how)).open());
    };
    let e = trigger(shut, toggle, opener.open, move |feel| {
        let ink = memo(move || {
            let t = tokens();
            c.view.with(|v| if v.mode_choose { t.amber } else if v.mode == PermissionMode::FullAuto && !v.mode_unknown { t.orange } else if feel.hover() { t.foreground } else { t.muted })
        });
        let drawing = memo(move || c.view.with(|v| if !v.mode_unknown && !v.mode_choose && mode_holds(&v.mode, v.provider.as_ref(), v.remote) { Some(v.mode.clone()) } else { None }));
        vec![
            col().size(16.0, 16.0).shrink(0.0).swap(drawing, move |mode: Option<PermissionMode>| icon(mode.as_ref().map_or(icons::SHIELD, mode_icon), 16.0).color(ink)),
            row().min_w(0.0).child_if(named, move || row().min_w(0.0).pad_each(6.0, 0.0, 0.0, 0.0).child(words(move || if c.view.with(|v| v.mode_choose) { "Choose access".to_owned() } else { label().to_owned() }, META).color(ink).one_line().ellipsis(Ellipsis::End))),
        ]
    });
    effect(move || {
        // Without a word only the icon is left, in the middle.
        let p = if named.get() { 8.0 } else { 6.0 };
        e.pad(p, 0.0).min_w(28.0);
    });
    anchor.set(Some(e));
    opener.watch(e);
    e.label(move || c.view.with(|v| if v.mode_choose { format!("Choose a permission: {} isn\u{2019}t allowed on this computer", label()) } else if v.mode_unknown { "Permissions".into() } else { format!("Permissions: {}", label()) }))
        .title(move || c.view.with(|v| {
            if v.mode_choose {
                return format!("This computer doesn\u{2019}t allow {}", label());
            }
            let more = if shut() { "Can be changed once the chat is running" } else { mode_hint(&v.mode, v.provider.as_ref(), v.remote) };
            [if v.mode_unknown { "" } else { label() }, more].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")
        }))
}

/// A menu stays over its own chat.
fn menu_in(c: Ctx, menu: ChoiceMenu) -> ChoiceMenu {
    match c.pane.peek() {
        Some(pane) => menu.within(pane),
        None => menu,
    }
}
fn closed(c: Ctx, opener: Opener, how: Closed) {
    opener.gone();
    if how == Closed::Picked {
        c.back_to_prompt();
    }
}

// ---- the model ----

/// A plan that is running out: said only when it matters.
struct Short {
    tone: Tone,
    label: String,
    text: String,
}
fn running_out(limit: Option<&UsageWindow>) -> Option<Short> {
    let limit = limit?;
    let tone = match usage_level(limit.used_percent / 100.0) {
        UsageLevel::Low => return None,
        UsageLevel::Mid => Tone::Warning,
        UsageLevel::High => Tone::Error,
    };
    let text = if limit.used_percent >= 100.0 {
        limit.resets_at.and_then(|at| reset_label(&RateLimit { name: limit.id.clone(), resets_at: Some(at), ..RateLimit::default() })).unwrap_or_else(|| "Limit reached".into())
    } else {
        format!("{}% used", js::number(js::round(limit.used_percent)))
    };
    Some(Short { tone, label: limit.label.clone(), text })
}

#[derive(Clone, PartialEq)]
struct Picked {
    offered: ModelList,
    shown: Option<Arc<ModelInfo>>,
    /// Also one that was hidden or retired meanwhile.
    selected: Option<Arc<ModelInfo>>,
    levels: Vec<ReasoningEffort>,
    level: Option<ReasoningEffort>,
    efforts: bool,
    fast: bool,
    can_go_fast: bool,
}
impl Picked {
    fn has_levels(&self) -> bool {
        self.efforts || self.can_go_fast
    }
    fn fallback(&self) -> Option<&str> {
        self.shown.as_ref()?.default_reasoning_effort.as_deref()
    }
    fn level_label(&self) -> String {
        self.level.as_ref().map(|l| l.as_str()).or(self.fallback()).map_or_else(|| "Default".into(), effort_label)
    }
    fn says(&self) -> String {
        if self.efforts {
            format!("Reasoning: {}{}", self.level_label(), if self.fast { ", Fast mode" } else { "" })
        } else {
            format!("Speed: {}", if self.fast { "Fast" } else { "Standard" })
        }
    }
}

#[derive(Clone, Copy)]
struct Models {
    c: Ctx,
    picked: Signal<Arc<Picked>>,
    choosing: Signal<bool>,
}

fn own_catalog(c: Ctx, v: &View) -> Option<AgentCatalog> {
    let provider = v.provider.clone()?;
    let known = c.app.models_on(&v.connection_id);
    let models = v.models.as_ref().map(|m| m.to_vec()).or_else(|| known.agents.get(&provider).map(|m| m.to_vec())).unwrap_or_default();
    Some(catalog(provider, &models, &v.hidden))
}

impl Models {
    fn account(self, v: &View) -> (Vec<ProviderAccountStatus>, Option<ProviderAccountStatus>) {
        let Some(standing) = v.provider.as_ref().filter(|_| v.agents.accounts).and_then(|p| self.c.app.standing(p)) else { return (vec![], None) };
        let accounts: Vec<ProviderAccountStatus> = standing.accounts.iter().filter(|a| a.enabled).cloned().collect();
        if accounts.len() < 2 {
            return (vec![], None);
        }
        let used = accounts.iter().find(|a| Some(&a.id) == v.agents.account.as_ref()).or_else(|| account_in_use(&accounts, now(), &standing.switching)).cloned();
        (accounts, used)
    }

    fn catalogs(self, v: &View) -> Vec<AgentCatalog> {
        let known = self.c.app.models_on(&v.connection_id);
        let hidden: HashMap<String, Vec<String>> = self.c.app.settings.with(|s| s.hidden_models.iter().map(|(k, v)| (k.to_string(), v.clone())).collect());
        let all = v.agents.providers.clone().unwrap_or_default();
        // The chat's own agent too, even when it couldn't start another one. Always in one order, so an agent is where it
        // was in the last chat.
        AGENT_ORDER.iter().filter_map(|agent| {
            if Some(agent) == v.provider.as_ref() {
                return own_catalog(self.c, v);
            }
            let known_here = known.agents.get(agent).cloned().unwrap_or_default();
            all.iter().any(|s| s.provider == *agent && ready(s)).then(|| catalog(agent.clone(), &known_here, hidden.get(agent.as_str()).map_or(&[], |h| h)))
        })
        // One whose models are all hidden isn't wanted. One that names none runs on its default.
        .filter(|entry| models_of(entry).next().is_some() || entry.offered.primary.is_empty())
        .collect()
    }

    fn choose(self, choice: &ModelChoice) {
        let (c, v) = (self.c, self.c.now());
        let (app, id) = (c.app, c.id());
        let picked = self.picked.peek();
        if Some(&choice.agent) == v.provider.as_ref() {
            let same = v.model.is_none() && picked.shown.as_ref().is_some_and(|s| s.id == choice.model.id);
            if v.model.as_ref() != Some(&choice.model.id) && !same {
                if c.hero { app.pick_draft_model(&id, &choice.model.id) } else { app.change_model(&id, &choice.model.id) }
            }
            if let Some(effort) = &choice.effort && *effort != v.effort {
                self.set_effort(effort.as_ref());
            }
            return;
        }
        // At the level it last ran at, unless one was asked for.
        let recent = untrack(|| self.recent(&v, &self.catalogs(&v)));
        let effort = choice.effort.clone().or_else(|| recent.iter().find(|r| r.agent == choice.agent && r.model.id == choice.model.id).and_then(|r| r.effort.clone()));
        if c.hero {
            return app.pick_draft_provider(&id, &choice.agent, Some(&choice.model.id), effort.as_ref().map(Option::as_ref));
        }
        let models = untrack(|| app.models_on(&v.connection_id)).agents.get(&choice.agent).filter(|m| !m.is_empty()).map(|m| m.to_vec());
        app.choose_provider(&id, &choice.agent, Some(&AgentChoice { model: choice.model.id.clone(), effort: effort.flatten(), models }));
    }
    fn choose_agent(self, agent: &ProviderId) {
        let (app, id) = (self.c.app, self.c.id());
        if self.c.hero { app.pick_draft_provider(&id, agent, None, None) } else { app.choose_provider(&id, agent, None) }
    }
    fn set_effort(self, effort: Option<&ReasoningEffort>) {
        let (app, id) = (self.c.app, self.c.id());
        if self.c.hero { app.pick_draft_effort(&id, effort) } else { app.change_effort(&id, effort) }
    }
    fn recent(self, v: &View, catalogs: &[AgentCatalog]) -> Vec<ModelChoice> {
        self.c.app.chats.with(|chats| recent_models(chats, &v.connection_id, catalogs, MATCHES))
    }

    fn model_item(self, v: &View, choice: &ModelChoice, effort: Option<String>) -> Choice {
        let (agent, option) = (choice.agent.clone(), choice.model.clone());
        let picked = self.picked.get();
        let name = model_name(&option).to_string();
        let (family, version) = name_parts(&name);
        let in_use = Some(&agent) == v.provider.as_ref() && picked.selected.as_ref().is_some_and(|s| s.id == option.id);
        let plans = self.c.app.plans.get();
        let pinned = self.c.app.settings.with(|s| is_pinned(&s.pinned_models, &agent, &option.id));
        let app = self.c.app;
        let pin = PinnedModel { provider: agent.clone(), model: option.id.clone() };
        let one = choice.clone();
        let quiet = [version, effort.unwrap_or_default()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
        let mut item = Choice::new(format!("{}:{}", agent.as_str(), option.id), name.clone(), move || {
            self.choose(&one);
            self.c.back_to_prompt();
        })
        .quiet(family, quiet)
        .selected(in_use)
        .disabled(if Some(&agent) == v.provider.as_ref() { !v.models_change && !in_use } else { v.agents.blocked.is_some() })
        .pin(Pinning { on: pinned, toggle: Rc::new(move || app.toggle_pinned_model(&pin)), unmarked: false });
        let facts = model_facts(&agent, &option);
        if !facts.is_empty() {
            item = item.title(facts);
        }
        if let Some(short) = plans.get(&agent).and_then(|w| running_out(model_limit(w, &name))) {
            item = item.hint(short.text).hint_tone(short.tone);
        }
        item
    }
    /// Among other agents' models, each says whose it is, and what that agent's plan has left.
    fn mixed(self, item: Choice, agent: &ProviderId) -> Choice {
        let own = agent.clone();
        let item = item.lead(move |_| logo(&own)).by(provider_label(agent));
        if item.hints() {
            return item;
        }
        match self.c.app.plans.with(|p| p.get(agent).and_then(|w| running_out(agent_limit(w)))) {
            Some(short) => item.hint(short.text).hint_tone(short.tone),
            None => item,
        }
    }
    /// An agent that hasn't said what it runs.
    fn agent_item(self, v: &View, agent: &ProviderId) -> Choice {
        let own = Some(agent) == v.provider.as_ref();
        let asking = self.c.app.models_on(&v.connection_id).asking.contains(agent);
        let (mark, next) = (agent.clone(), agent.clone());
        Choice::new(agent.as_str(), provider_label(agent), move || if !own {
            self.choose_agent(&next);
            self.c.back_to_prompt();
        })
        .lead(move |_| logo(&mark))
        .title(if !own && asking { "Loading its models" } else { "Runs on its default model" })
        .selected(own && self.picked.with(|p| p.selected.is_none()))
        .disabled(!own && v.agents.blocked.is_some())
    }

    /// All of one agent's, the older ones apart.
    fn all_of(self, v: &View, entry: &AgentCatalog) -> Vec<Choice> {
        let own = Some(&entry.agent) == v.provider.as_ref();
        let picked = self.picked.get();
        let mut items = vec![];
        // A custom ID stays there to pick, but a hidden model isn't offered again.
        if let Some(s) = picked.selected.as_ref().filter(|s| own && picked.shown.is_none() && !v.hidden.contains(&s.id)) {
            items.push(self.model_item(v, &ModelChoice { agent: entry.agent.clone(), model: s.clone(), effort: None }, None));
        }
        items.extend(models_of(entry).map(|m| self.model_item(v, &ModelChoice { agent: entry.agent.clone(), model: m.clone(), effort: None }, None)));
        let more = entry.list.more.len();
        if more > 0 && items.len() > more {
            let at = items.len() - more;
            let older = items.remove(at);
            items.insert(at, older.apart());
        }
        if items.is_empty() {
            items.push(self.agent_item(v, &entry.agent));
        }
        if own && models_of(entry).next().is_none() && v.models.is_some() && let Some(error) = &v.models_error {
            let c = self.c;
            items.push(Choice::new("retry", "Load models again", move || if c.hero { c.app.retry_probe() } else { c.app.retry_models(&c.id()) }).title(error.clone()).stay());
        }
        items
    }

    /// What it opens with.
    fn usual(self, v: &View) -> Vec<Choice> {
        let all = self.catalogs(v);
        // With one agent there is nothing to choose between first.
        if let [only] = &all[..] {
            return self.all_of(v, only);
        }
        let picked = self.picked.get();
        let current = v.provider.as_ref().zip(picked.selected.as_ref().map(|s| s.id.as_str()));
        let recent = self.recent(v, &all);
        let usual = self.c.app.settings.with(|s| usual_models(&all, &s.pinned_models, &recent, current));
        let mut items: Vec<Choice> = usual.pins.iter().map(|choice| self.mixed(self.model_item(v, choice, None), &choice.agent).unmarked()).collect();
        for entry in &all {
            if models_of(entry).next().is_none() {
                items.extend(self.all_of(v, entry).into_iter().map(|item| if item.is("retry") { item } else { self.mixed(item, &entry.agent) }));
            } else {
                items.extend(usual.others.iter().filter(|c| c.agent == entry.agent).map(|c| self.mixed(self.model_item(v, c, None), &entry.agent)));
            }
        }
        if v.agents.providers.as_ref().is_some_and(|p| !p.iter().any(ready)) {
            let (app, connection) = (self.c.app, v.connection_id.clone());
            let item = Choice::new("recheck", "Check again", move || app.refresh_providers(&connection)).lead(|ink| icon(icons::REFRESH_CW, 14.0).color(ink)).stay();
            items.push(if items.is_empty() { item } else { item.apart() });
        }
        items
    }

    fn account_items(self, v: &View) -> Vec<Choice> {
        let (accounts, used) = self.account(v);
        let c = self.c;
        accounts.into_iter().map(|entry| {
            let own = used.as_ref().is_some_and(|u| u.id == entry.id);
            let id = entry.id.clone();
            let text = match (&entry.label, &entry.email) {
                (Some(_), Some(email)) => format!("{}, {email}", entry.name),
                _ => entry.name.clone(),
            };
            let item = Choice::new(format!("account:{}", entry.id), text, move || if !own {
                if c.hero { c.app.pick_draft_account(&c.id(), Some(&id)) } else { c.app.change_account(&c.id(), &id) }
            })
            .quiet(entry.name.clone(), "")
            .title(entry.email.clone().unwrap_or_else(|| entry.name.clone()))
            .selected(own)
            .disabled(entry.signed_in == Some(false));
            match held_up(&entry, now()) {
                Some(held) => item.hint(held),
                None => item,
            }
        }).collect()
    }

    fn found(self, v: &View, needle: &str) -> Vec<Choice> {
        let all = self.catalogs(v);
        let picked = self.picked.get();
        let running = picked.level.as_ref().map(|l| l.as_str()).or(picked.fallback());
        let mut items: Vec<Choice> = search_models(&all, needle, &self.recent(v, &all)).iter().take(MATCHES).map(|choice| {
            let level = choice.effort.clone().flatten();
            let item = self.model_item(v, choice, level.as_ref().map(|l| effort_label(l.as_str())));
            // At another level it isn't what runs now.
            let item = if level.is_some() && level.as_ref().map(|l| l.as_str()) != running { item.selected(false) } else { item };
            self.mixed(item, &choice.agent)
        }).collect();
        items.extend(self.account_items(v).into_iter().filter(|i| i.text().to_lowercase().contains(&needle.to_lowercase())).map(|i| if i.hints() { i } else { i.hint("Account") }));
        let listed = picked.offered.all().any(|m| m.id.eq_ignore_ascii_case(needle));
        if let Some(provider) = v.provider.clone().filter(|_| v.models_change && !needle.contains(js::is_space) && !listed) {
            let title = format!("As a model ID for {}", provider_label(&provider));
            let choice = ModelChoice { agent: provider, model: Arc::new(ModelInfo { id: needle.to_owned(), display_name: needle.to_owned(), ..ModelInfo::default() }), effort: None };
            items.push(Choice::new("custom", needle, move || {
                self.choose(&choice);
                self.c.back_to_prompt();
            }).quiet(format!("Use \u{201c}{needle}\u{201d}"), "").title(title));
        }
        items
    }

    fn levels(self, stays: bool) -> Vec<Choice> {
        let p = self.picked.get();
        let mut items = vec![];
        if p.efforts {
            let auto = Choice::new("default", "Default", move || self.set_effort(None)).selected(p.level.is_none());
            items.push(match p.fallback() {
                Some(level) => auto.hint(effort_label(level)),
                None => auto,
            });
            for level in &p.levels {
                let own = level.clone();
                items.push(Choice::new(level.as_str(), effort_label(level.as_str()), move || self.set_effort(Some(&own))).selected(p.level.as_ref() == Some(level)));
            }
        }
        if p.can_go_fast {
            let (c, fast) = (self.c, p.fast);
            let item = Choice::new("fast", "Fast", move || c.app.change_fast_mode(&c.id(), !fast)).title("May use more credits").stay().selected(fast);
            items.push(if p.efforts { item.apart() } else { item });
        }
        _ = stays;
        items
    }

    fn joined(self) -> bool {
        self.c.compact.get() && self.picked.with(|p| p.has_levels())
    }

    fn tabs(self, tab: Signal<Option<String>>) -> Vec<ChoiceTab> {
        let v = self.c.view.get();
        let all = self.catalogs(&v);
        let mut out = vec![];
        if all.len() > 1 {
            for entry in &all {
                let agent = entry.agent.clone();
                let mut one = ChoiceTab::new(agent.as_str(), provider_label(&agent), {
                    let agent = agent.clone();
                    move |_| logo(&agent)
                });
                one.quiet = Some(&agent) != v.provider.as_ref() && v.agents.blocked.is_some();
                if let Some(short) = self.c.app.plans.with(|p| p.get(&agent).and_then(|w| running_out(agent_limit(w)))) {
                    one.title = Some(format!("{}\n{}: {}", provider_label(&agent), short.label, short.text));
                    one.tone = Some(short.tone);
                }
                out.push(one);
            }
        }
        // These are the chat's, not of another agent being looked at.
        let away = tab.with(|t| t.as_ref().is_some_and(|t| all.iter().any(|e| e.agent.as_str() == *t) && v.provider.as_ref().is_none_or(|p| p.as_str() != *t)));
        let (accounts, used) = self.account(&v);
        if !accounts.is_empty() {
            let name = used.as_ref().map_or_else(|| "No account".to_owned(), |a| a.name.clone());
            let shown = name.clone();
            let mut one = ChoiceTab::new(ACCOUNTS, format!("Account: {name}"), move |ink| words(shown.clone(), META).color(ink).one_line().ellipsis(Ellipsis::End));
            (one.end, one.away) = (true, away);
            if let Some(held) = used.and_then(|a| held_up(&a, now())) {
                one.title = Some(format!("Account: {name}\n{held}"));
                one.tone = Some(Tone::Warning);
            }
            out.push(one);
        }
        if self.joined() {
            let p = self.picked.get();
            let (label, fast) = (if p.efforts { p.level_label() } else { "Speed".into() }, p.fast);
            let mut one = ChoiceTab::new(LEVELS, p.says(), move |ink| row().align(Align::Center).gap(4.0).child(words(label.clone(), META).color(ink)).children(fast.then(fast_mark)));
            (one.end, one.away) = (true, away);
            out.push(one);
        }
        out
    }

    fn heading(self, tab: Option<&str>) -> String {
        let v = self.c.view.get();
        match tab {
            Some(ACCOUNTS) if !self.account(&v).0.is_empty() => format!("{} account", agent_label(v.provider.as_ref(), "")),
            Some(LEVELS) if self.joined() => if self.picked.with(|p| p.efforts) { "Reasoning" } else { "Speed" }.into(),
            Some(agent) => self.catalogs(&v).iter().find(|e| e.agent.as_str() == agent).map_or_else(|| "Search models".into(), |e| provider_label(&e.agent).to_owned()),
            None => "Search models".into(),
        }
    }

    fn show(self, anchor: El, opener: Opener) {
        let c = self.c;
        let v = c.now();
        c.app.load_models_on(&v.connection_id, Some(&v.project_id));
        if v.connection_id == LOCAL_CONNECTION_ID {
            c.app.load_plans();
        }
        c.app.picker_opened(&v.connection_id);
        let (query, tab) = (signal(String::new()), signal(None::<String>));
        self.choosing.set(true);
        let items = move || {
            let v = c.view.get();
            let needle = query.with(|q| js::trim(q).to_owned());
            if !needle.is_empty() {
                return self.found(&v, &needle);
            }
            match tab.get().as_deref() {
                Some(ACCOUNTS) if !self.account(&v).0.is_empty() => {
                    let mut items = self.account_items(&v);
                    let (app, provider) = (c.app, v.provider.clone());
                    items.push(Choice::new("add-account", "Add account", move || app.open_accounts(provider.as_ref())).apart());
                    items
                }
                Some(LEVELS) if self.joined() => self.levels(true),
                Some(agent) => match self.catalogs(&v).iter().find(|e| e.agent.as_str() == agent) {
                    Some(entry) => self.all_of(&v, entry),
                    None => self.usual(&v),
                },
                None => self.usual(&v),
            }
        };
        let note = move || c.view.with(|v| {
            if !v.models_change && v.provider.is_some() {
                return Some("The model can\u{2019}t change in a running chat".to_owned());
            }
            // In one line where it is the usual reason.
            v.agents.blocked.as_ref().map(|why| if why.starts_with("Wait for this chat to finish") { "Other agents: once this chat is done".into() } else { why.clone() })
        });
        let empty = move || if c.app.models_on(&c.view.with(|v| v.connection_id.clone())).loading { "Loading models\u{2026}" } else { "No model matches" }.to_owned();
        let menu = menu_in(c, ChoiceMenu::new(anchor, "Model", items))
            .search(move || tab.with(|t| self.heading(t.as_deref())), empty, query)
            .note(note)
            .tabs("Show", move || self.tabs(tab), tab)
            .on_close(move |how| {
                self.choosing.set(false);
                closed(c, opener, how);
            });
        opener.shown(menu.open());
    }
}

fn fast_mark() -> El {
    icon(icons::ZAP, 12.0).color(|| tokens().amber).shrink(0.0)
}

pub(crate) fn model(c: Ctx) -> El {
    let picked = memo(move || {
        let v = c.view.get();
        let offered = own_catalog(c, &v).map(|o| o.offered).unwrap_or_default();
        let shown = find_model(&offered, v.model.as_deref()).cloned().or_else(|| if v.model.is_none() { offered.fallback.clone() } else { None });
        let selected = shown.clone().or_else(|| v.model.as_ref().map(|id| Arc::new(ModelInfo { id: id.clone(), display_name: format_model_name(id), ..ModelInfo::default() })));
        let levels = effort_levels(&offered, shown.as_deref());
        let codex = v.provider == Some(ProviderId::Codex);
        Arc::new(Picked {
            level: v.effort.clone().filter(|e| levels.contains(e)),
            efforts: v.efforts && !levels.is_empty(),
            fast: codex && fast_mode_enabled(v.fast, shown.as_deref()),
            can_go_fast: codex && shown.as_ref().is_none_or(|s| s.supports_fast_mode != Some(false)),
            offered, shown, selected, levels,
        })
    });
    let m = Models { c, picked, choosing: signal(false) };
    effect(move || if let Some(p) = c.view.with(|v| v.provider.clone().filter(|_| v.agents.accounts)) {
        untrack(|| c.app.load_standing(&p));
    });
    let shut = move || c.view.with(|v| v.waiting.is_some()) || !c.hero && c.submitting.get();
    let label = memo(move || picked.with(|p| match &p.selected {
        Some(s) => model_name(s).to_string(),
        None => c.view.with(|v| match &v.provider {
            Some(p) => provider_label(p).to_owned(),
            None if v.agents.providers.is_none() => "Finding agents\u{2026}".into(),
            None => "Choose an agent".into(),
        }),
    }));
    let named = memo(move || picked.with(|p| p.selected.is_some()));
    let opener = Opener::new();
    let anchor: Signal<Option<El>> = signal(None);
    let toggle = move || {
        if opener.spent() {
            return;
        }
        if opener.open.peek() {
            opener.close();
        } else if let Some(e) = anchor.peek() {
            m.show(e, opener);
        }
    };
    let chosen = trigger(shut, toggle, opener.open, move |_| {
        let ink = || tokens().foreground;
        let provider = memo(move || c.view.with(|v| v.provider.clone()));
        let level = move || if m.joined() && picked.with(|p| p.efforts) { Some(picked.with(|p| p.level_label())) } else { None };
        vec![
            row().shrink(0.0).swap(provider, |p: Option<ProviderId>| p.as_ref().map_or_else(row, |p| row().pad_each(0.0, 0.0, 6.0, 0.0).child(brand(p, 16.0)))),
            row().min_w(0.0).max_w(220.0).clip().swap(move || (label.get(), named.get()), move |(label, named): (String, bool)| {
                let (family, version) = if named { name_parts(&label) } else { (label, String::new()) };
                let line = row().gap(4.0).min_w(0.0).child(words(family, META).color(ink).one_line().ellipsis(Ellipsis::End));
                if version.is_empty() { line } else { line.child(words(version, META).color(|| tokens().muted).one_line().shrink(0.0)) }
            }),
            row().shrink(0.0).child_if(move || level().is_some(), move || words(move || level().unwrap_or_default(), META).color(|| tokens().muted).one_line().pad_each(6.0, 0.0, 0.0, 0.0)),
            row().shrink(0.0).child_if(move || m.joined() && picked.with(|p| p.fast), || row().pad_each(6.0, 0.0, 0.0, 0.0).child(fast_mark())),
        ]
    });
    anchor.set(Some(chosen));
    opener.watch(chosen);
    chosen
        .label(move || {
            let name = label.get();
            let name = if named.get() { let (a, b) = name_parts(&name); js::trim(&format!("{a} {b}")).to_owned() } else { name };
            format!("Model: {name}{}", if m.joined() { format!(", {}", picked.with(|p| p.says())) } else { String::new() })
        })
        .title(move || c.view.with(|v| {
            let account = m.account(v).1.map(|a| format!("Account: {}", a.name));
            let about = picked.with(|p| p.shown.as_ref().and_then(|s| s.description.clone())).or_else(|| v.model.clone());
            [v.provider.as_ref().map(|p| provider_label(p).to_owned()), account, about].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")
        }));
    // `/model`, its shortcut and the palette.
    let first = Cell::new(true);
    effect(move || {
        c.choose_model.get();
        if !first.replace(false) && !untrack(shut) {
            untrack(toggle);
        }
    });

    let thinking = Opener::new();
    let level = move || {
        let at: Signal<Option<El>> = signal(None);
        let e = trigger(shut, move || {
            if thinking.spent() {
                return;
            }
            if thinking.open.peek() {
                return thinking.close();
            }
            let Some(anchor) = at.peek() else { return };
            thinking.shown(menu_in(c, ChoiceMenu::new(anchor, "Reasoning", move || m.levels(false))).on_close(move |how| closed(c, thinking, how)).open());
        }, thinking.open, move |feel| {
            let ink = move || if feel.hover() { tokens().foreground } else { tokens().muted };
            vec![
                words(move || picked.with(|p| if p.efforts { p.level_label() } else { "Speed".into() }), META).color(ink).one_line(),
                row().child_if(move || picked.with(|p| p.fast), || row().pad_each(6.0, 0.0, 0.0, 0.0).child(fast_mark())),
            ]
        });
        at.set(Some(e));
        thinking.watch(e);
        e.label(move || picked.with(|p| p.says()))
    };
    row().align(Align::Center).min_w(0.0).child(chosen).child_if(move || picked.with(|p| p.has_levels()) && !c.compact.get(), level)
}

// ---- dictation ----

/// The microphone, and while it listens a wave that follows the voice.
fn glyph(c: Ctx, ink: Ink) -> El {
    use klein_app::DictationPhase::*;
    let phase = memo(move || if c.dictating() { c.app.dictation.with(|d| d.phase) } else { Idle });
    let on = memo(move || phase.get() != Idle);
    let listens = memo(move || phase.get() == Recording);
    let to = move |a: f32, b: f32| move || if on.get() { b } else { a };
    let seen = eased(to(1.0, 0.0), 0.12, EASE_CSS);
    let (grown, lit) = (eased(to(0.55, 1.0), 0.32, Curve(0.2, 1.4, 0.4, 1.0)), eased(to(0.0, 1.0), 0.1, EASE_CSS));
    // Both numbers are a damped spring's: it follows syllables and settles back to silence.
    let (heard, time) = (signal(0.0f32), signal(0.0f32));
    let wave = canvas(move |p| {
        let (t, level) = (time.get() * 1000.0, heard.get());
        let (grown, lit, ink) = (grown.get(), lit.get(), ink.get());
        if lit <= 0.0 {
            return;
        }
        let x = |x: f32| 9.0 + (x - 9.0) * grown;
        let stroke = || Stroke { cap: Cap::Round, join: Join::Round, ..Stroke::new(1.6) };
        let settling = !listens.get() && on.get();
        let mut line = Path::new().move_to(x(1.0), 8.0);
        if listens.get() && reduced_motion() {
            line = Path::svg("M1 8H3C6 8 5 3 7 3S9 13 11 13S12 8 15 8H17").unwrap_or(line);
        } else if level >= 0.005 && listens.get() {
            let mut at = 1.0f32;
            while at < 16.0 {
                let angle = std::f32::consts::PI * at / 16.0;
                line = line.line_to(x(at + 1.0), 8.0 + 6.0 * level * angle.sin().powi(2) * (4.0 * angle - t * 0.014).sin());
                at += 0.5;
            }
            line = line.line_to(x(17.0), 8.0);
        } else {
            line = line.line_to(x(17.0), 8.0);
        }
        p.stroke(&line, stroke(), ink.a(lit * if settling { 0.35 } else { 1.0 }));
        if settling {
            // A glint goes to and fro while it is being made ready or written out.
            let turn = (t / 1100.0) % 2.0;
            let way = if turn > 1.0 { 2.0 - turn } else { turn };
            let way = if reduced_motion() { 0.0 } else { klein_look::motion::EASE_IN_OUT.at(way) };
            let start = 1.0 + 11.0 * way;
            p.stroke(&Path::new().move_to(x(start), 8.0).line_to(x(start + 5.0), 8.0), stroke(), ink.a(lit));
        }
    })
    .size(18.0, 16.0);
    let runs = row().child_if(on, move || {
        let (level, speed) = (Cell::new(0.0f32), Cell::new(0.0f32));
        on_frame(move |dt| {
            let dt = dt.clamp(0.0, 0.032);
            let target = if listens.peek() { c.app.dictation_level().clamp(0.0, 1.0) } else { 0.0 };
            speed.set(speed.get() + ((target - level.get()) * 650.0 - speed.get() * 34.0) * dt);
            level.set(level.get() + speed.get() * dt);
            heard.set(level.get());
            time.update(|t| *t += dt);
        });
        col()
    });
    col().size(18.0, 16.0).center().click_through()
        .child(row().pin(Some(1.0), Some(0.0), None, None).child(icon(icons::MICROPHONE, 16.0).color(ink).opacity(seen)))
        .child(wave)
        .child(runs)
}

pub(crate) fn dictate(c: Ctx) -> El {
    let label = move || if c.dictating() { c.app.dictation.with(|d| d.label()) } else { "Dictate message" }.to_owned();
    SendButton::new()
        .wide(30.0)
        .paint(move |ink| glyph(c, ink))
        .name(label)
        .tip(move || if c.dictating() { String::new() } else {
            format!("Dictate in English with Whisper and \"S1-mini\" by \"Superwhisper\"  {}", c.app.keys(&MenuCommand::Dictate))
        })
        .disabled(move || !c.can_dictate())
        .on_click(move || c.dictate())
        .el()
}

// ---- queue and send ----

fn queue(c: Ctx) -> El {
    let off = move || c.view.with(|v| v.disabled) || c.busy.get() || c.submitting.get();
    let alt = keys("Alt+Enter");
    let only = alt.trim_end_matches("Enter").trim_end_matches('+').to_owned();
    let e = item_button(Kind::Trigger, off, move || c.submit(How::Queue), move |feel| {
        let ink = move || if feel.hover() { tokens().foreground } else { tokens().muted };
        vec![
            row().child_if(move || !c.compact.get(), move || words("Queue", Type::new(size::TEXT_META, 16.0).weight(450.0)).color(ink).pad_each(0.0, 0.0, 4.0, 0.0)),
            row().align(Align::Center)
                .child_if(move || c.joins(), move || words(only.clone(), Type::new(size::TEXT_MICRO, 16.0)).color(|| tokens().muted).pad_each(0.0, 0.0, 2.0, 0.0))
                .child(col().swap(c.compact, |compact: bool| icon(icons::CORNER_DOWN_LEFT, if compact { 14.0 } else { 12.0 }).color(|| tokens().muted))),
        ]
    });
    effect(move || {
        let compact = c.compact.get();
        e.pad(if compact { 4.0 } else { 6.0 }, 0.0).min_w(if compact { 28.0 } else { 0.0 });
    });
    e.h(28.0).gap(0.0).center().shrink(0.0).radius(size::RADIUS_SM)
        .label("Queue message")
        .title(move || if c.joins() { format!("Queue for after this turn  {alt}\nAdd to this turn  Enter") } else { "Queue for after this turn  Enter".into() })
}

fn send_button(c: Ctx) -> El {
    SendButton::new()
        .wide(30.0)
        .paint(|ink| icon(icons::ARROW_UP, 16.0).color(ink))
        .tip(format!("Send  Enter\nSend and go to the next chat  {}", keys("CmdOrCtrl+Enter")))
        .disabled(move || c.view.with(|v| v.disabled) || c.busy.get() || c.submitting.get() || !c.has_message())
        .on_click(move || c.submit(How::Plain))
        .el()
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Last {
    Stop,
    Dictate,
    Send,
}

/// What is at the line's end: a running agent keeps Stop where it is, so what is being dictated shows in Queue's place.
pub(crate) fn sending(c: Ctx) -> Vec<El> {
    let running = memo(move || c.view.with(|v| v.running));
    let speaks = memo(move || c.dictating());
    let beside = memo(move || if !running.get() { None } else if speaks.get() { Some(true) } else if c.has_message() { Some(false) } else { None });
    let last = memo(move || if running.get() { Last::Stop } else if speaks.get() || (!c.has_draft() && !c.submitting.get()) { Last::Dictate } else { Last::Send });
    vec![
        row().shrink(0.0).swap(beside, move |beside| match beside {
            Some(true) => row().pad_each(2.0, 0.0, 0.0, 0.0).child(dictate(c)),
            Some(false) => row().pad_each(2.0, 0.0, 0.0, 0.0).child(queue(c)),
            None => row(),
        }),
        row().shrink(0.0).pad_each(6.0, 0.0, 0.0, 0.0).swap(last, move |last| match last {
            Last::Stop => SendButton::new().wide(30.0).stop(true).on_click(move || c.app.interrupt(&c.id())).el(),
            Last::Dictate => dictate(c),
            Last::Send => send_button(c),
        }),
    ]
}
