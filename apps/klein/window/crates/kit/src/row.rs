//! A setting: what it is at the left, and its control at the right.

use crate::base::*;
use hayai::*;
use std::cell::Cell;
use klein_look::{Type, found::{self, Mark}, size, tokens, words};

/// `settings_row(SettingsRow::new("Notifications").hint("…"), |label| segmented(…).labelled_by(label))`
#[must_use]
pub struct SettingsRow {
    title: El,
    hint: Option<(Signal<String>, Option<El>)>,
    more: Option<Signal<String>>,
    divided: Signal<bool>,
    slim: bool,
    loose: bool,
}
impl SettingsRow {
    pub fn new<M>(title: impl Prop<String, M>) -> SettingsRow {
        SettingsRow::of(found::title(words(title, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground)))
    }
    /// With a title that is more than a text.
    pub fn of(title: El) -> SettingsRow {
        SettingsRow { title, hint: None, more: None, divided: signal(false), slim: false, loose: false }
    }
    /// One line, or none while it is empty. What it can cost or expose belongs here, and not under Learn more.
    pub fn hint<M>(self, v: impl Prop<String, M>) -> SettingsRow {
        SettingsRow { hint: Some((live(v, String::new()), None)), ..self }
    }
    /// A hint that is more than a text, and what it says.
    pub fn hint_of(self, said: impl Into<String>, hint: El) -> SettingsRow {
        SettingsRow { hint: Some((signal(said.into()), Some(hint))), ..self }
    }
    /// The rest of the explanation, folded until asked for.
    pub fn more<M>(self, v: impl Prop<String, M>) -> SettingsRow {
        SettingsRow { more: Some(live(v, String::new())), ..self }
    }
    /// A line between it and the row right above. The first has none, nor has one after a disclosure.
    pub fn divided(self) -> SettingsRow {
        SettingsRow { divided: signal(true), ..self }
    }
    /// The same where what is above it comes and goes.
    pub fn divided_if(self, on: Signal<bool>) -> SettingsRow {
        SettingsRow { divided: on, ..self }
    }

    /// 40 high, for one of many.
    pub fn slim(self) -> SettingsRow {
        SettingsRow { slim: true, ..self }
    }

    /// Right on the page rather than in a group. Electron widens such a row by 10 at both sides while a search has found it.
    pub fn loose(self) -> SettingsRow {
        SettingsRow { loose: true, ..self }
    }

    /// With the control, which gets its name and its description from the row.
    pub fn el(self, control: El) -> El {
        let title = self.title;
        // A button says itself what it does.
        let mut role = Role::None;
        control.semantics(|s| role = s.role);
        if role != Role::Button {
            control.labelled_by(title);
        }
        let label = col().gap(1.0).shrink(1.0).min_w(0.0).child(title);
        if let Some((h, el)) = self.hint {
            control.describe(h);
            let el = el.unwrap_or_else(|| small(h));
            label.child(col().pad_each(0.0, 2.0, 0.0, 0.0).child(el).visible(move || h.with(|h| !h.is_empty())));
        }
        if let Some(m) = self.more {
            label.child(learn_more(m));
        }
        let (high, room) = if self.slim { (40.0, 6.0) } else { (48.0, 12.0) };
        let divided = self.divided;
        let e = row().align(Align::Center).justify(Justify::Between).min_h(high);
        let control = row().align(Align::Center).justify(Justify::End).gap(8.0).shrink(0.0).max_w(280.0).child(control);
        // In a narrow window the control goes under what it is for when that would have less than 155 left.
        let (all, wide, own) = (window_size(this_window()), e.measured(), control.measured());
        let narrow = memo(move || all.get().0 <= 850.0);
        let wraps = Cell::new(false);
        effect(move || {
            if !wraps.get() && !narrow.get() {
                _ = e.gap(16.0);
                return;
            }
            if !wraps.replace(true) {
                e.wrap().gap_xy(16.0, 8.0);
                label.shrink(0.0);
            }
            let (wide, left) = (wide.get().0, wide.get().0 - 16.0 - own.get().0);
            if wide > 0.0 {
                // A little less than there is, or rounding alone would wrap it.
                label.w(if narrow.get() && left < 155.0 { wide } else { (left - 0.1).max(0.0) });
            }
        });
        let line = col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(|| tokens().hairline).visible(divided);
        e.child(line);
        let (loose, mark) = (self.loose, found::item(e));
        effect(move || {
            let out = if loose && mark.is_some_and(|m| m.get() != Mark::None) { -10.0 } else { 0.0 };
            e.pad_each(out, if divided.get() { room + 1.0 } else { room }, out, room);
            line.pin(Some(out), Some(0.0), Some(out), None);
        });
        if let Some(mark) = mark {
            let wash = col().click_through().bg(move || if mark.get() == Mark::Current { tokens().hover } else { Color::CLEAR });
            e.child(wash);
            effect(move || {
                let out = if loose && mark.get() != Mark::None { -20.0 } else { -10.0 };
                wash.pin(Some(out), Some(0.0), Some(out), Some(0.0));
            });
        }
        e.children([label, control])
    }
}

fn small(s: Signal<String>) -> El {
    // 62 characters, each as wide as a nought.
    words(s, Type::META).color(|| tokens().muted).max_w(482.05)
}

/// A row with a shape of its own that the search of a page finds: it is washed while the match at hand is in it.
pub fn findable(row: El) -> El {
    if let Some(mark) = found::item(row) {
        row.child(col().click_through().pin(Some(-10.0), Some(0.0), Some(-10.0), Some(0.0)).bg(move || if mark.get() == Mark::Current { tokens().hover } else { Color::CLEAR }));
    }
    row
}

/// Words that unfold an explanation.
pub fn learn_more<M>(text: impl Prop<String, M>) -> El {
    let (text, open) = (live(text, String::new()), signal(false));
    let head = row();
    let feel = Feel::of(head, signal(false));
    let ink = memo(move || if feel.hover() { tokens().foreground } else { tokens().secondary });
    head.role(Role::Button).label("Learn more").expanded(open).on_click(move || open.update(|o| *o = !*o)).child(underlined("Learn more", Type::META, ink, 3.0, move || feel.hover()));
    col().align(Align::Start).children([ring(head, 0.0, 1.0, move || feel.key()), col().pad_each(0.0, 2.0, 0.0, 0.0).child(small(text)).visible(open)])
}

/// Rows that belong together.
pub fn settings_group(rows: impl IntoIterator<Item = El>) -> El {
    col().children(rows)
}

/// Names the group after it.
pub fn settings_subhead<M>(s: impl Prop<String, M>) -> El {
    col().pad_each(0.0, 36.0, 0.0, 4.0).child(found::title(words(s, Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground).role(Role::Heading)))
}
