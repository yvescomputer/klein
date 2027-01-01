//! A setting: what it is at the left, and its control at the right.

use crate::base::*;
use hayai::*;
use klein_look::{Type, size, tokens, words};

/// `settings_row(SettingsRow::new("Notifications").hint("…"), |label| segmented(…).labelled_by(label))`
#[must_use]
pub struct SettingsRow {
    title: Signal<String>,
    hint: Option<Signal<String>>,
    more: Option<Signal<String>>,
    divided: bool,
}
impl SettingsRow {
    pub fn new<M>(title: impl Prop<String, M>) -> SettingsRow {
        SettingsRow { title: live(title, String::new()), hint: None, more: None, divided: false }
    }
    /// One line. What it can cost or expose belongs here, and not under Learn more.
    pub fn hint<M>(self, v: impl Prop<String, M>) -> SettingsRow {
        SettingsRow { hint: Some(live(v, String::new())), ..self }
    }
    /// The rest of the explanation, folded until asked for.
    pub fn more<M>(self, v: impl Prop<String, M>) -> SettingsRow {
        SettingsRow { more: Some(live(v, String::new())), ..self }
    }
    /// A line between it and the row right above. The first has none, nor has one after a disclosure.
    pub fn divided(self) -> SettingsRow {
        SettingsRow { divided: true, ..self }
    }

    /// With the control, which gets its name and its description from the row.
    pub fn el(self, control: El) -> El {
        let title = words(self.title, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground);
        control.labelled_by(title);
        let label = col().gap(1.0).shrink(1.0).min_w(0.0).child(title);
        if let Some(h) = self.hint {
            control.describe(h);
            label.child(col().pad_each(0.0, 2.0, 0.0, 0.0).child(small(h)));
        }
        if let Some(m) = self.more {
            label.child(learn_more(m));
        }
        let top = if self.divided { 13.0 } else { 12.0 };
        let e = row().align(Align::Center).justify(Justify::Between).gap(16.0).min_h(48.0).pad_each(0.0, top, 0.0, 12.0);
        if self.divided {
            e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(|| tokens().hairline));
        }
        e.children([label, row().align(Align::Center).justify(Justify::End).gap(8.0).shrink(0.0).max_w(280.0).child(control)])
    }
}

fn small(s: Signal<String>) -> El {
    // 62 characters, each as wide as a nought.
    words(s, Type::META).color(|| tokens().muted).max_w(482.05)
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
    col().pad_each(0.0, 36.0, 0.0, 4.0).child(words(s, Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground).role(Role::Heading))
}
