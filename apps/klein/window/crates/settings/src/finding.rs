//! The search field of Settings: it leads to the section that fits best, marks what it finds there and steps through it.

use crate::{SECTIONS, models::Models, search};
use hayai::*;
use klein_app::{App, SettingsSection, SettingsTarget};
use klein_kit::*;
use klein_look::{Type, found, icons, size, tokens, words};
use klein_model::{composer_extras::EFFORT_LEVELS, find::match_label, model_list::reported_efforts};
use klein_wire::ReasoningEffort;
use std::{cell::Cell, rc::Rc, time::Duration};

/// Which match is to be shown next.
#[derive(Clone, Copy, PartialEq)]
enum Pick {
    /// The one that fits best.
    Best,
    First,
    Last,
    At(usize),
}

#[derive(Clone)]
pub struct Finding {
    app: App,
    section: Signal<SettingsSection>,
    query: Signal<String>,
    needle: Signal<String>,
    listed: Rc<std::cell::RefCell<Vec<search::Entry>>>,
    matching: Signal<Vec<SettingsSection>>,
    page: found::Page,
    view: Signal<Option<El>>,
    /// How many there are on the page, and which one is at hand.
    here: Signal<(usize, usize)>,
    pick: Rc<Cell<Pick>>,
    /// The next marking brings its match into view.
    scroll: Rc<Cell<bool>>,
    queued: Rc<Cell<bool>>,
    input: Signal<Option<El>>,
    alive: crate::ui::Alive,
}

/// The levels of effort that the agents' models report.
pub fn efforts(app: App) -> Vec<ReasoningEffort> {
    app.draft_models.with(|drafts| app.tabs.with(|tabs| {
        let all = drafts.values().map(|d| &d.models[..]).chain(tabs.iter().map(|t| t.models.as_deref().unwrap_or_default()));
        reported_efforts(all, &EFFORT_LEVELS)
    }))
}

impl Finding {
    pub fn new(app: App, section: Signal<SettingsSection>, models: Models) -> Finding {
        let query = signal(String::new());
        let needle = memo(move || query.with(|q| q.trim().to_lowercase()));
        let (entries, listed) = (signal(0u32), Rc::new(std::cell::RefCell::new(vec![])));
        let levels = memo(move || efforts(app));
        let list = listed.clone();
        effect(move || {
            let themes = crate::themes::offered(app);
            let now = app.settings.with(|s| app.pets.with(|p| app.connections.with(|c| app.mobile_status.with(|m| models.found.with(|f| search::entries(&search::Known {
                settings: s, themes: &themes, pets: p, efforts: &levels.get(), terminal: app.default_terminal.get().as_deref(), editor: app.default_editor.get().as_deref(),
                mobile: m, connections: c, models: f, platform: &app.platform.get(),
            }))))));
            *list.borrow_mut() = now;
            untrack(|| entries.update(|n| *n = n.wrapping_add(1)));
        });
        let list = listed.clone();
        let matching = memo(move || {
            entries.get();
            needle.with(|n| search::sections(&list.borrow(), n).0)
        });
        let page = found::Page::new(needle);
        let me = Finding {
            app, section, query, needle, listed, matching, page, view: signal(None), here: signal((0, 0)), pick: Rc::new(Cell::new(Pick::Best)), scroll: Rc::default(), queued: Rc::default(), input: signal(None),
            alive: crate::ui::Alive::here(),
        };
        let again = me.clone();
        effect(move || {
            again.needle.with(|_| ());
            again.page.changed().get();
            again.view.get();
            again.later();
        });
        me
    }

    /// The pages to list: all, or while a search is on those with a match.
    pub fn sections(&self) -> Vec<Section> {
        let only = self.searching().then(|| (self.matching.get(), self.section.get(), self.here.get().0 > 0));
        SECTIONS.iter().filter(|s| only.as_ref().is_none_or(|(all, current, here)| all.contains(&s.0) || (*here && s.0 == *current)))
            .map(|(_, id, group, label, icon)| Section { id: (*id).into(), label: (*label).into(), group: Some((*group).into()), icon: *icon }).collect()
    }
    /// Something was found.
    pub fn searching(&self) -> bool {
        self.needle.with(|n| !n.is_empty()) && self.any()
    }
    fn any(&self) -> bool {
        self.here.get().0 > 0 || self.matching.with(|m| !m.is_empty())
    }
    /// Shows a section. Its best match comes into view.
    pub fn go(&self, section: SettingsSection) {
        self.pick.set(Pick::Best);
        self.scroll.set(true);
        if section == self.section.peek() {
            self.later();
        } else {
            self.app.settings_target.set(SettingsTarget::Section(section));
        }
    }
    /// The query was changed.
    fn typed(&self) {
        self.pick.set(Pick::Best);
        self.scroll.set(true);
        let first = search::sections(&self.listed.borrow(), &self.query.peek()).1;
        if let Some(s) = first.filter(|s| *s != self.section.peek()) {
            self.app.settings_target.set(SettingsTarget::Section(s));
        }
        self.later();
    }
    fn clear(&self) {
        self.query.set(String::new());
        self.typed();
    }
    pub fn forget(&self) {
        if !self.query.peek().is_empty() {
            self.query.set(String::new());
            self.pick.set(Pick::Best);
        }
    }
    /// Escape empties the field first. True when it did.
    pub fn escape(&self) -> bool {
        let here = self.input.peek().is_some_and(|e| e.is_focused());
        if here && !self.query.peek().is_empty() {
            self.clear();
            return true;
        }
        false
    }
    /// Ctrl+F goes to the field from anywhere on the page.
    pub fn keys(&self, view: El) {
        let me = self.clone();
        view.shortcut("ctrl+f", move || if let Some(e) = me.input.peek() {
            _ = e.focus();
            e.editing().select(0..me.query.peek().len());
        });
    }

    /// Something was searched for that is in the fields for adding a computer, which are shown then.
    pub fn asks_for_setup(&self) -> Signal<bool> {
        let needle = self.needle;
        memo(move || needle.with(|n| {
            ["code", "manual", "klein://", "token", "certificate", "address"].iter().any(|s| n.contains(s))
                || ["server", "computer", "connection"].iter().any(|s| n.contains(&format!("add {s}")) || n.contains(&format!("add a {s}")))
        }))
    }

    /// Builds the page with what is found on it marked.
    pub fn page(&self, view: El, build: impl FnOnce() -> El) -> El {
        self.view.set(Some(view));
        self.page.build(build)
    }

    /// Marks the page once it is laid out.
    fn later(&self) {
        if self.queued.replace(true) {
            return;
        }
        let me = self.clone();
        after(Duration::ZERO, move || {
            me.queued.set(false);
            if me.alive.is() {
                me.mark();
            }
        });
    }
    fn mark(&self) {
        let all = self.page.matches();
        if all.is_empty() {
            self.here.set((0, 0));
            self.page.show(&[], None);
            return;
        }
        let best = || (0..all.len()).rev().max_by_key(|i| all[*i].tier).unwrap_or(0);
        let at = match self.pick.get() {
            Pick::Best => best(),
            Pick::First => 0,
            Pick::Last => all.len() - 1,
            Pick::At(i) => i.min(all.len() - 1),
        };
        self.here.set((all.len(), at));
        let opened = self.page.show(&all, Some(at));
        if self.scroll.replace(false) || opened {
            let (me, el) = (self.clone(), all[at].el);
            // What was opened has to be laid out first.
            let wait = if opened { Duration::from_millis(20) } else { Duration::ZERO };
            after(wait, move || if me.alive.is() { me.bring(el) });
        }
    }
    fn bring(&self, el: El) {
        let Some(view) = self.view.peek() else { return };
        el.reveal();
        let (b, v) = (el.bounds(), view.bounds());
        let (top, bottom) = (v.y + 16.0, v.y + v.h - 16.0);
        if b.h > 0.0 && (b.y < top || b.y + b.h > bottom) {
            let to = view.scroll_position().1 + b.y - (top + (bottom - top - b.h).max(0.0) / 2.0);
            view.scroll_to(None, Some(to.max(0.0)), false);
        }
    }

    /// The next match or the one before: on this page, then on those of the other sections that have one.
    fn step(&self, on: bool) {
        if self.needle.with(String::is_empty) {
            return;
        }
        let (n, at) = self.here.peek();
        let next = if on { at + 1 } else { at.wrapping_sub(1) };
        if n > 0 && next < n {
            return self.pick(Pick::At(next));
        }
        let (all, current) = (self.matching.peek(), self.section.peek());
        let place = all.iter().position(|s| *s == current);
        let to = match place {
            None => all.first(),
            Some(i) if on => all.get((i + 1) % all.len()),
            Some(i) => all.get((i + all.len() - 1) % all.len()),
        };
        if let Some(to) = to.filter(|s| **s != current) {
            self.pick.set(if on { Pick::First } else { Pick::Last });
            self.scroll.set(true);
            self.app.settings_target.set(SettingsTarget::Section(*to));
        } else if n > 0 {
            self.pick(Pick::At(if on { 0 } else { n - 1 }));
        }
    }
    fn pick(&self, p: Pick) {
        self.pick.set(p);
        self.scroll.set(true);
        self.later();
    }

    /// The field, and below it what was found and how to go through it.
    pub fn field(&self) -> El {
        let (me, all) = (self.clone(), window_size(this_window()));
        let narrow = memo(move || all.get().0 <= 620.0);
        let typed = self.clone();
        let input = TextField::new(self.query).inline().centred().label("Search settings").hint("Search settings\u{2026}").autofocus().on_change(move |_| typed.typed()).el();
        self.input.set(Some(input));
        let keys = self.clone();
        input.on_key(move |k| {
            if k.down && k.key == Key::Enter {
                keys.step(!k.mods.shift);
                return true;
            }
            false
        });
        let e = col().radius(size::RADIUS_MD).bg(|| tokens().well).role(Role::Group).label("Search settings");
        let (focus, over) = (input.focused(), signal(false));
        let edge = klein_look::motion::eased(move || if focus.get() { tokens().focus_ring } else { tokens().border }, klein_look::motion::FAST, klein_look::motion::EASE);
        _ = over;
        effect(move || _ = e.border(if focus.get() { 2.0 } else { 1.0 }, edge));
        let has = self.needle;
        let some = memo(move || has.with(|n| !n.is_empty()));
        let inner = row().align(Align::Center).min_h(32.0).children([
            row().w(20.0).shrink(0.0).child(klein_look::icon(icons::SEARCH, 14.0).color(|| tokens().muted)), input.h(30.0).grow().min_w(0.0),
        ]);
        let under = memo(move || some.get() && !narrow.get());
        let beside = memo(move || some.get() && narrow.get());
        let (a, b) = (me.clone(), me);
        inner.child_if(beside, move || a.actions(true));
        e.pad_each(12.0, 0.0, 5.0, 0.0).child(inner).child_if(under, move || b.actions(false))
    }
    fn actions(&self, beside: bool) -> El {
        let me = self.clone();
        let label = memo(move || {
            let (n, at) = me.here.get();
            let sections = me.matching.with(Vec::len);
            if n > 0 {
                match_label(Some(at), n)
            } else if sections > 0 {
                crate::ui::count(sections as f64, "section", "sections")
            } else {
                "No matches".into()
            }
        });
        let button = |name: &'static str, tip: &'static str, icon, off: bool, act: fn(&Finding)| {
            let (me, any) = (self.clone(), self.clone());
            let b = IconButton::painted(name, move |ink| klein_look::icon(icon, 14.0).color(ink)).size(Size::Sm).tip(tip).disabled(move || off && !any.any()).on_click(move || act(&me));
            b.el().keep_focus()
        };
        let count = words(label, Type::new(size::TEXT_META, 20.0).body().tabular()).color(|| tokens().muted).one_line().live(Say::Polite);
        let e = row().align(Align::Center).shrink(0.0);
        if beside {
            e.child(row().pad_each(0.0, 0.0, 4.0, 0.0).child(count));
        } else {
            e.pad_each(0.0, 1.0, 0.0, 5.0).child(count.grow());
        }
        e.children([
            button("Previous match", "Previous match  Shift+Enter", icons::CHEVRON_UP, true, |m| m.step(false)),
            button("Next match", "Next match  Enter", icons::CHEVRON_DOWN, true, |m| m.step(true)),
            button("Clear search", "Clear  Esc", icons::X, false, |m| {
                m.clear();
                if let Some(e) = m.input.peek() {
                    _ = e.focus();
                }
            }),
        ])
    }
}
