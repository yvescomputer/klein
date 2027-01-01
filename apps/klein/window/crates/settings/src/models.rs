//! Settings, Models: what a new chat runs, and which models the menus offer.

use crate::{chats::{Agents, ready}, ui::*};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, motion, size, tokens, words};
use klein_model::{
    composer_extras::effort_label, model_list::{effort_levels, find_model, mixes_providers, model_name}, shared::model_names::format_model_name,
    model_picker::{AgentCatalog, ModelChoice, catalog, model_facts, models_of, search_models},
    shared::ipc::{LOCAL_CONNECTION_ID, PROVIDER_LABELS, provider_label},
};
use klein_wire::{ModelInfo, ProviderId, ProviderModels, ReasoningEffort};
use serde_json::json;
use std::{cell::Cell, collections::{HashMap, HashSet}, rc::Rc, sync::Arc};

/// What an agent answered when it was asked for its models.
#[derive(Clone, PartialEq)]
pub enum Entry {
    Loading,
    Failed(String),
    Models(ProviderModels),
}
pub type Catalog = HashMap<String, Entry>;

/// The answers, kept while Settings is open. Asking starts agents, so it waits until the page is opened.
#[derive(Clone, Copy)]
pub struct Models {
    app: App,
    agents: Signal<Agents>,
    pub found: Signal<Catalog>,
}
impl Models {
    pub fn new(app: App, active: impl Fn() -> bool + 'static) -> Models {
        let me = Models { app, agents: signal(Agents::Looking), found: signal(Catalog::new()) };
        let (active, asked) = (memo(active), Cell::new(false));
        let gone = Alive::here();
        effect(move || {
            let looking = me.agents.with(|a| *a == Agents::Looking);
            if !looking {
                asked.set(false);
            }
            if !active.get() || !looking || asked.replace(true) {
                return;
            }
            let gone = gone.clone();
            untrack(|| app.detect_providers(LOCAL_CONNECTION_ID).then(move |answer| {
                if !gone.is() {
                    return;
                }
                let Ok(all) = answer else { return me.agents.set(Agents::Failed) };
                for a in all.iter().filter(|a| ready(a)) {
                    me.load(&a.provider, gone.clone());
                }
                me.agents.set(Agents::Found(Rc::new(all)));
            }));
        });
        me
    }
    fn load(self, provider: &ProviderId, gone: Alive) {
        let key = provider.as_str().to_string();
        let project = self.app.projects.with(|all| all.iter().find(|p| p.connection_id.is_none()).map_or(String::new(), |p| p.id.clone()));
        self.found.update(|f| _ = f.insert(key.clone(), Entry::Loading));
        self.app.probe_models(LOCAL_CONNECTION_ID, provider, &project).then(move |answer| if gone.is() {
            self.found.update(|f| _ = f.insert(key, match answer {
                Ok(m) => Entry::Models(m),
                Err(e) => Entry::Failed(if e.is_empty() { "Couldn\u{2019}t load models.".into() } else { e }),
            }));
        });
    }

    pub fn page(self) -> El {
        #[derive(Clone, Copy, PartialEq, Eq, Hash)]
        enum State { Looking, Failed, Found }
        let state = memo(move || self.agents.with(|a| match a {
            Agents::Looking => State::Looking,
            Agents::Failed => State::Failed,
            Agents::Found(_) => State::Found,
        }));
        col().swap(state, move |s| match s {
            State::Looking => row().align(Align::Center).gap(8.0).role(Role::Status).children([spinner(14.0), words("Finding providers\u{2026}", note_type()).color(|| tokens().muted)]),
            State::Failed => SettingsRow::new("Couldn\u{2019}t find providers").el(Button::new("Try again").on_click(move || self.agents.set(Agents::Looking)).el()),
            State::Found => self.list(),
        })
    }

    fn list(self) -> El {
        let app = self.app;
        let hidden = setting(app, |s| s.hidden_models.clone());
        let catalogs = memo(move || self.found.with(|f| hidden.with(|h| Rc::new(PROVIDER_LABELS.iter().filter_map(|(p, _)| match f.get(p.as_str()) {
            Some(Entry::Models(m)) => Some((catalog(p.clone(), &m.models, h.get(p.as_str()).map_or(&[], Vec::as_slice)), m.effort_supported)),
            _ => None,
        }).collect::<Vec<_>>()))));
        let (wanted, level) = (setting(app, |s| s.default_model.clone()), setting(app, |s| s.default_effort.clone()));
        let selected = memo(move || wanted.with(|w| w.as_ref().and_then(|w| catalogs.with(|c| {
            c.iter().find(|(c, _)| c.agent == w.provider).and_then(|(c, _)| find_model(&c.offered, Some(&w.model)).map(|m| ModelChoice { agent: c.agent.clone(), model: m.clone(), effort: None }))
        }))));
        let pending = move || wanted.with(|w| w.as_ref().is_some_and(|w| self.found.with(|f| f.get(w.provider.as_str()) == Some(&Entry::Loading))));
        let levels_for = move |choice: &ModelChoice| catalogs.with(|c| c.iter().find(|(c, _)| c.agent == choice.agent).filter(|c| c.1).map_or(vec![], |(c, _)| effort_levels(&c.offered, Some(&choice.model))));
        let all = memo(move || crate::finding::efforts(app));
        let choices = memo(move || {
            let chosen = selected.get();
            let mut levels = chosen.as_ref().map_or_else(|| all.get(), levels_for);
            if let Some(l) = level.get().filter(|l| chosen.is_none() && !levels.contains(l)) {
                levels.push(l);
            }
            levels
        });
        let pick = move |choice: Option<ModelChoice>| {
            let now = level.peek();
            let requested = choice.as_ref().and_then(|c| c.effort.clone()).unwrap_or(now);
            let fits = match (&choice, &requested) {
                (Some(c), Some(l)) => levels_for(c).contains(l),
                _ => true,
            };
            put_all(app, &[
                ("defaultModel", choice.map_or(json!(null), |c| json!({ "provider": c.agent, "model": c.model.id }))),
                ("defaultEffort", json!(requested.filter(|_| fits))),
            ]);
        };
        let none = memo(move || choices.with(Vec::is_empty));
        let effort = row().w(260.0).justify(Justify::End).swap(none, move |none| if none {
            words("Unavailable", note_type()).color(|| tokens().muted)
        } else {
            let options = move || std::iter::once((None, "Auto".to_string())).chain(choices.get().into_iter().map(|l| { let name = effort_label(l.as_str()); (Some(l), name) })).collect::<Vec<_>>();
            Select::new(options, move || level.get().filter(|l| choices.with(|c| c.contains(l))), move |l: Option<ReasoningEffort>| put(app, "defaultEffort", l)).label("Reasoning effort").el().grow()
        });
        col().children([
            settings_group([
                SettingsRow::new("Default model").hint(move || if wanted.with(Option::is_some) && selected.with(Option::is_none) && !pending() { "Unavailable. New chats use a fallback.".into() } else { String::new() })
                    .el(row().child(self.picker(catalogs, selected, pick))),
                SettingsRow::new("Reasoning effort").divided().el(effort),
            ]),
            settings_subhead("Providers"),
        ]).children(PROVIDER_LABELS.iter().map(|(p, label)| self.provider(p.clone(), label, catalogs, selected)))
    }

    /// The composer's menu with a search, and the provider beside every model.
    fn picker(self, catalogs: Signal<Rc<Vec<(AgentCatalog, bool)>>>, selected: Signal<Option<ModelChoice>>, pick: impl Fn(Option<ModelChoice>) + Clone + 'static) -> El {
        let app = self.app;
        let wanted = setting(app, |s| s.default_model.clone());
        let name = memo(move || selected.with(|s| s.as_ref().map(|s| model_name(&s.model).into_owned())).or_else(|| wanted.with(|w| w.as_ref().map(|w| format_model_name(&w.model)))).unwrap_or_else(|| "Automatic".into()));
        let provider = memo(move || wanted.with(|w| w.as_ref().map(|w| w.provider.clone())));
        let (open, query, menu) = (signal(false), signal(String::new()), Rc::new(Cell::new(None::<Overlay>)));
        let e = row().align(Align::Center).gap(8.0).size(260.0, size::CONTROL_HEIGHT).pad(11.0, 0.0).radius(size::CONTROL_RADIUS).bg(|| tokens().well);
        let feel = Feel::of(e, signal(false));
        let focus = e.focused();
        e.border(1.0, fading(move || if focus.get() { tokens().focus_ring } else if feel.hover() || open.get() { field_edge() } else { tokens().border }));
        let turn = motion::eased(move || if open.get() { 180.0 } else { 0.0 }, motion::BASE, motion::EASE);
        e.children([
            row().shrink(0.0).child_if(memo(move || provider.with(Option::is_some)), move || row().swap(move || provider.get().map(|p| p.as_str().to_string()), |p: Option<String>| p.map_or_else(col, |p| agent_mark(&ProviderId::from(p.as_str()), 16.0)))).visible(move || provider.with(Option::is_some)),
            words(name, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().grow().min_w(0.0),
            row().w(12.0).shrink(0.0).child(klein_look::icon(icons::CHEVRON_DOWN, 14.0).color(|| tokens().muted).shrink(0.0).rotate(turn)),
        ]);
        let label = move || format!("Default model, {}{}", provider.get().map_or(String::new(), |p| format!("{}, ", provider_label(&p))), name.get());
        let loading = memo(move || self.found.with(|f| f.values().any(|e| *e == Entry::Loading)));
        let items = move || {
            let needle = query.get().trim().to_string();
            let all = catalogs.get();
            let models = all.iter().flat_map(|(c, _)| models_of(c).map(|m| ModelChoice { agent: c.agent.clone(), model: m.clone(), effort: None }));
            let matches = if needle.is_empty() { models.collect() } else { search_models(&all.iter().map(|c| c.0.clone()).collect::<Vec<_>>(), &needle, &[]) };
            let now = selected.get();
            let row = |choice: ModelChoice| {
                let (agent, model) = (choice.agent.clone(), choice.model.clone());
                let label = model_name(&model).into_owned();
                let own = now.as_ref().is_some_and(|n| n.agent == agent && n.model.id == model.id);
                let named = match &choice.effort {
                    Some(Some(l)) => format!("{label} \u{b7} {}", effort_label(l.as_str())),
                    _ => label.clone(),
                };
                let (facts, hint) = (model_facts(&agent, &model), model.provider.as_ref().map_or_else(|| provider_label(&agent).to_string(), |p| format!("{} \u{b7} {p}", provider_label(&agent))));
                let (pick, mark) = (pick.clone(), agent.clone());
                Choice::new(format!("{}:{}", agent.as_str(), model.id), named, move || pick(Some(choice.clone()))).lead(move |_| agent_mark(&mark, 16.0)).hint(hint).title(facts).selected(own)
            };
            let mut out: Vec<Choice> = matches.into_iter().enumerate().map(|(i, c)| {
                let r = row(c);
                if i == 0 && needle.is_empty() { r.apart() } else { r }
            }).collect();
            if needle.is_empty() {
                let pick = pick.clone();
                out.insert(0, Choice::new("automatic", "Automatic", move || pick(None)).hint("Last used provider").selected(wanted.with(Option::is_none)));
            }
            out
        };
        let items = Rc::new(items);
        let over = e.hovered();
        e.role(Role::Button).label(label).expanded(open).on_click(move || {
            if open.peek() {
                if let Some(o) = menu.take() { o.close() }
                return;
            }
            query.set(String::new());
            open.set(true);
            let items = items.clone();
            menu.set(Some(ChoiceMenu::new(e, "Default model", move || items()).align_end().width(344.0)
                .search("Search models or providers", if loading.peek() { "Loading models\u{2026}" } else { "No models found" }, query).keeps(move || over.peek()).on_close(move |_| open.set(false)).open()));
        });
        titled(e, move || provider.get().map_or_else(|| name.get(), |p| format!("{} \u{b7} {}", provider_label(&p), name.get())))
    }

    fn provider(self, p: ProviderId, label: &'static str, catalogs: Signal<Rc<Vec<(AgentCatalog, bool)>>>, selected: Signal<Option<ModelChoice>>) -> El {
        let app = self.app;
        let own = p.clone();
        let list = memo(move || catalogs.with(|c| c.iter().find(|(c, _)| c.agent == own).map(|(c, _)| {
            let shown: HashSet<&str> = models_of(c).map(|m| m.id.as_str()).collect();
            let all: Vec<(Arc<ModelInfo>, bool)> = c.offered.primary.iter().chain(&c.offered.more).map(|m| (m.clone(), shown.contains(m.id.as_str()))).collect();
            (Rc::new(all), mixes_providers(&c.offered))
        }).filter(|(l, _)| !l.is_empty())));
        let some = memo(move || list.with(Option::is_some));
        let open = signal(false);
        let alive = Alive::here();
        col().swap(some, move |some: bool| {
            if !some {
                return self.standing(p.clone(), label, alive.clone());
            }
            let hint = move || list.with(|l| l.as_ref().map(|(l, _)| format!("{} of {} shown", l.iter().filter(|m| m.1).count(), l.len())));
            let p = p.clone();
            disclosure_marked(agent_mark(&p, 16.0), label, hint, open, move || {
                let rows = col();
                let ids = memo(move || list.with(|l| l.as_ref().map_or(vec![], |(l, _)| l.iter().enumerate().map(|(i, m)| (i, m.0.clone())).collect::<Vec<_>>())));
                rows.each(ids, |(_, m)| m.id.clone(), move |m| {
                    let (i, model) = m.peek();
                    let (id, of) = (model.id.clone(), p.clone());
                    let on = { let id = id.clone(); memo(move || list.with(|l| l.as_ref().is_some_and(|(l, _)| l.iter().any(|m| m.0.id == id && m.1)))) };
                    let current = { let (id, of) = (id.clone(), of.clone()); move || selected.with(|s| s.as_ref().is_some_and(|s| s.agent == of && s.model.id == id)) };
                    let said = { let (id, current) = (id.clone(), current.clone()); move || if current() { "Hiding the default switches new chats to Automatic".to_string() } else { id.clone() } };
                    let t = toggle(on, false, move |shown| {
                        let mut all = app.settings.peek().hidden_models.clone();
                        let mut own = all.get(of.as_str()).cloned().unwrap_or_default();
                        own.retain(|x| *x != id);
                        if !shown {
                            own.push(id.clone());
                        }
                        if own.is_empty() { _ = all.shift_remove(of.as_str()) } else { _ = all.insert(of.as_str().to_string(), own) }
                        let mut patch = vec![("hiddenModels", json!(all))];
                        if !shown && untrack(&current) {
                            patch.push(("defaultModel", json!(null)));
                        }
                        put_all(app, &patch);
                    });
                    let maker = move || list.with(|l| l.as_ref().filter(|l| l.1).and_then(|(l, _)| l.get(i)).and_then(|m| m.0.provider.clone()).unwrap_or_default());
                    let r = SettingsRow::new(model_name(&model).into_owned()).hint(maker).slim();
                    (if i > 0 { r.divided() } else { r }).el(titled(t, said))
                });
                rows
            })
        })
    }
    /// A provider without models to list: why, and a way to ask again.
    fn standing(self, p: ProviderId, label: &'static str, alive: Alive) -> El {
        let title = row().align(Align::Center).gap(10.0).children([agent_mark(&p, 16.0), klein_look::found::title(words(label, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground))]);
        let (key, of) = (p.as_str().to_string(), p.clone());
        let failed = memo(move || self.found.with(|f| match f.get(&key) {
            Some(Entry::Failed(e)) => Some(e.clone()),
            _ => None,
        }));
        let key = p.as_str().to_string();
        let text = move || self.agents.with(|a| {
            let status = a.of(&p);
            if !status.is_some_and(|s| s.installed) {
                "Not installed"
            } else if !status.is_some_and(ready) {
                "Signed out"
            } else if self.found.with(|f| f.get(&key) == Some(&Entry::Loading)) {
                "Loading\u{2026}"
            } else {
                "No models"
            }.to_string()
        });
        let text = memo(text);
        SettingsRow::of(title).divided().el(row().swap(failed, move |failed: Option<String>| match failed {
            Some(e) => {
                let (of, alive) = (of.clone(), alive.clone());
                Button::new("Retry").size(Size::Sm).name(format!("Retry {label}")).tip(e).on_click(move || self.load(&of, alive.clone())).el()
            }
            None => words(text, note_type()).color(|| tokens().muted),
        }))
    }
}
fn field_edge() -> Color {
    let t = tokens();
    t.exact.foreground.mix(0.20, t.exact.shade).into()
}
