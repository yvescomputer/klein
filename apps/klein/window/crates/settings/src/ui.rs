//! What the pages are made of beyond the kit.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, found::{self, Mark}, icons::Icon, marks, size, tokens, words};
use klein_model::settings_patch::SettingsPatch;
use klein_wire::{ProviderId, Settings};
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};

/// 66 characters, each as wide as a nought.
pub const NOTE: f32 = 513.15;

pub fn note_type() -> Type {
    Type::new(size::TEXT_META, 20.0).body()
}
/// A quiet sentence under or over what it is about.
pub fn note<M>(s: impl Prop<String, M>) -> El {
    below_note(words(s, note_type()).color(|| tokens().muted))
}
pub fn below_note(text: El) -> El {
    col().pad_each(0.0, 0.0, 0.0, 6.0).child(text.max_w(NOTE))
}
/// What a page or a part of it is about.
pub fn blurb<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::UI).color(|| tokens().muted).max_w(NOTE)
}
/// Something needs the user. An `alert` is read out at once.
pub fn attention<M>(s: impl Prop<String, M>, alert: bool) -> El {
    let text = words(s, Type::META).color(|| tokens().amber).max_w(NOTE);
    if alert {
        text.role(Role::Alert);
    }
    col().pad_each(0.0, 4.0, 0.0, 8.0).child(text)
}
/// What went wrong in amber, while there is something.
pub fn failure(s: Signal<Option<String>>) -> El {
    when(move || s.with(Option::is_some), move || attention(move || s.get().unwrap_or_default(), true))
}

/// There only while `on`, without a gap around it when it is not.
pub fn when(on: impl Fn() -> bool + 'static, build: impl Fn() -> El + 'static) -> El {
    let on = memo(on);
    col().visible(on).child_if(on, build)
}

/// Several controls of a row.
pub fn buttons(all: impl IntoIterator<Item = El>) -> El {
    row().align(Align::Center).justify(Justify::End).gap(4.0).children(all)
}

/// The mark of an agent in its colours.
pub fn agent_mark(provider: &ProviderId, size: f32) -> El {
    marks::agent_brand(provider.as_str()).and_then(|b| marks::brand_icon_in_color(b, size)).unwrap_or_else(col).color(|| tokens().foreground).shrink(0.0)
}

/// An icon before the words of a button that turns while `on`.
pub fn turning(i: Icon, on: impl Fn() -> bool + 'static, ink: Ink) -> El {
    let on = memo(on);
    row().size(14.0, 14.0).shrink(0.0).swap(on, move |on| if on { spin(i) } else { klein_look::icon(i, 14.0) }.color(ink.clone()))
}
fn spin(i: Icon) -> El {
    let e = klein_look::icon(i, 14.0);
    let t = klein_kit::ambient::clock(|| true);
    if reduced_motion() { e } else { e.rotate(move || ((t.get() / 0.9).fract() * 360.0) as f32) }
}

/// A setting in the workspace. Each change is on screen at once and saved a moment later; what fails waits for the next save, and every page says so.
pub fn put(app: App, name: &str, value: impl serde::Serialize) {
    app.set_setting(name, value);
}
pub fn put_all(app: App, all: &[(&str, Value)]) {
    let mut patch = SettingsPatch::new();
    for (name, value) in all {
        patch.insert((*name).into(), value.clone());
    }
    app.patch_settings(&patch);
}
/// One setting, as a signal that changes only with it.
pub fn setting<T: PartialEq + Clone + 'static>(app: App, read: impl Fn(&Settings) -> T + 'static) -> Signal<T> {
    memo(move || app.settings.with(|s| read(s)))
}
/// A switch for a setting.
pub fn switch(app: App, name: &'static str, read: impl Fn(&Settings) -> bool + 'static) -> El {
    toggle(setting(app, read), false, move |on| put(app, name, json!(on)))
}

/// The amber around a card that a search found.
pub fn found_around(card: El, radius: f32) -> El {
    let Some(mark) = found::item(card) else { return card };
    let part = move || match mark.get() {
        Mark::None => 0.0,
        Mark::Match => 0.08,
        Mark::Current => 0.17,
    };
    card.child(col().click_through().pin(Some(-6.0), Some(-6.0), Some(-6.0), Some(-6.0)).radius(radius + 6.0).border(6.0, move || Color::from(tokens().exact.amber.fade(part()))))
}
/// The wash behind something that is as wide as the page while the search is at it.
pub fn found_behind(e: El) -> El {
    if let Some(mark) = found::item(e) {
        e.child(col().click_through().pin(Some(-10.0), Some(0.0), Some(-10.0), Some(0.0)).bg(move || if mark.get() == Mark::Current { tokens().hover } else { Color::CLEAR }));
    }
    e
}

/// True until what this was made in is gone, for answers that come late.
#[derive(Clone)]
pub struct Alive(Rc<Cell<bool>>);
impl Alive {
    pub fn here() -> Alive {
        let on = Rc::new(Cell::new(true));
        let off = on.clone();
        on_cleanup(move || off.set(false));
        Alive(on)
    }
    pub fn is(&self) -> bool {
        self.0.get()
    }
}

/// "1 chat", "2 chats".
pub fn count(n: f64, one: &str, many: &str) -> String {
    if n == 1.0 { format!("1 {one}") } else { format!("{n} {many}") }
}
