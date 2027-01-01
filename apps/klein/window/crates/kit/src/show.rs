//! What only shows something: spinners, dots, bars, badges, notices, keys.

use crate::{ambient, base::live, button::*, tooltip::Tip};
use hayai::*;
use klein_look::{Type, Typed, fade, icons, mix, size, tokens, words};
use std::rc::Rc;

/// `Loader2` going round once in 0.9 seconds. The colour is set like that of an icon.
pub fn spinner(size: f32) -> El {
    let clock = ambient::clock(|| true);
    // One turn starts where the last one ended, so that it never runs back.
    klein_look::icon(icons::LOADER2, size).color(|| tokens().foreground).shrink(0.0).rotate(move || ((clock.get() / 0.9).fract() * 360.0) as f32).semantics(|s| s.hidden = true)
}

/// Words with a sheen going over them every 2.2 seconds: what an agent does now.
pub fn shimmer<M>(s: impl Prop<String, M>, t: Type) -> El {
    let s = live(s, String::new());
    let clock = ambient::clock(|| true);
    let plain = || {
        let t = tokens();
        t.exact.muted.mix(0.45, t.exact.foreground)
    };
    let e = rich(move || {
        let (s, now) = (s.get(), clock.get());
        let (live, bright) = (plain(), tokens().exact.foreground);
        if reduced_motion() {
            return Rich::new().text(&s);
        }
        // A gradient twice as wide as the text goes over it and repeats. Each letter takes the colour at its middle.
        let n = s.chars().count().max(1) as f64;
        let shift = (now / 2.2).fract() * 2.0;
        s.chars().enumerate().fold(Rich::new(), |r, (i, c)| {
            let x = (i as f64 + 0.5) / n;
            let along = ((x - shift + 2.0).rem_euclid(2.0)) / 2.0;
            let lit = (1.0 - (along - 0.5).abs() / 0.2).max(0.0);
            r.colored(c.encode_utf8(&mut [0; 4]), bright.mix(lit, live).into())
        })
    });
    e.typed(t).color(move || Color::from(plain())).one_line()
}

/// How a connection is.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Conn {
    Connected,
    /// Also while connecting again.
    Connecting,
    /// With `error` there is a reason for it.
    Closed { error: bool },
    Blocked,
}
/// A dot of 6 that says it in a colour. Decoration: the words beside it say the same.
pub fn conn_dot<M>(status: impl Prop<Conn, M>) -> El {
    let status = live(status, Conn::Connected);
    let clock = ambient::clock(move || status.get() == Conn::Connecting);
    let pulse = move || {
        if status.get() != Conn::Connecting || reduced_motion() {
            return 1.0;
        }
        // `shimmer`: down to 45 % and back.
        let t = ((clock.get() / 1.2).fract() * 2.0) as f32;
        let k = klein_look::motion::EASE_IN_OUT.at(if t > 1.0 { 2.0 - t } else { t });
        1.0 - 0.55 * k
    };
    col().size(6.0, 6.0).radius(3.0).shrink(0.0).opacity(pulse).semantics(|s| s.hidden = true).bg(move || {
        let t = tokens();
        match status.get() {
            Conn::Connected => t.green,
            Conn::Connecting | Conn::Closed { error: true } => t.amber,
            Conn::Closed { error: false } => t.muted,
            Conn::Blocked => t.rose,
        }
    })
}

/// How full a bar is: plain, getting full, full.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Usage {
    #[default]
    Low,
    Mid,
    High,
}
/// How much of something is used, 0 to 1. Name it with `label`. 3 high in menus, 6 on a page.
pub fn usage_bar<M, N>(part: impl Prop<f32, M>, level: impl Prop<Usage, N>, high: f32) -> El {
    let (part, level) = (live(part, 0.0), live(level, Usage::Low));
    let fill = col().pin(Some(0.0), Some(0.0), None, Some(0.0)).radius(high / 2.0).w(move || Len::Part(part.get().clamp(0.0, 1.0))).bg(move || {
        let t = tokens();
        match level.get() {
            Usage::Low => t.foreground,
            Usage::Mid => t.amber,
            Usage::High => t.rose,
        }
    });
    col().h(high).radius(high / 2.0).clip().bg(|| tokens().faint).role(Role::Progress).number(move || (part.get() as f64 * 100.0, 0.0, 100.0)).child(fill)
}

/// Why a chat needs the user.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Attention {
    Approval,
    Question,
    Done,
    Failed,
    Stopped,
}
impl Attention {
    pub fn label(self) -> &'static str {
        match self {
            Attention::Approval => "Approval",
            Attention::Question => "Question",
            Attention::Done => "Done",
            Attention::Failed => "Failed",
            Attention::Stopped => "Stopped",
        }
    }
    /// What a screen reader says.
    pub fn description(self) -> &'static str {
        match self {
            Attention::Approval => "Waiting on your approval",
            Attention::Question => "Waiting on your answer",
            Attention::Done => "Finished since you last looked",
            Attention::Failed => "Failed since you last looked",
            Attention::Stopped => "Stopped since you last looked",
        }
    }
    fn tone(self) -> Color {
        let t = tokens();
        match self {
            Attention::Approval | Attention::Question => t.amber,
            Attention::Done => t.green,
            Attention::Failed => t.rose,
            Attention::Stopped => t.muted,
        }
    }
}
pub fn attention_badge(kind: Attention) -> El {
    row().shrink(0.0).role(Role::Image).label(kind.description()).child(words(kind.label(), Type::new(size::TEXT_META, 20.0).body()).color(move || kind.tone()).one_line())
}

/// Facts joined with " · ", which are told apart by room instead of the dot.
pub fn facts<M>(s: impl Prop<String, M>, t: Type, ink: impl Fn() -> Color + Copy + 'static) -> El {
    let s = live(s, String::new());
    let all = move || s.get().split(" \u{b7} ").map(String::from).collect::<Vec<_>>();
    let one = memo(move || all().len() == 1);
    row().label(s).swap(one, move |one| if one { words(s, t).color(ink) } else { row().wrap().dynamic(move || {
        // `.fact-dot:first-child` has 8 before it, as the words around it are no elements, and the others 10.
        all().into_iter().enumerate().map(|(i, f)| row().pad_each([0.0, 8.0, 10.0][i.min(2)], 0.0, 0.0, 0.0).child(words(f, t).color(ink))).collect()
    }) })
}

/// A key, or several, such as "Ctrl+K". Chromium draws it with the font around it.
pub fn kbd<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::MICRO.tabular()).color(|| tokens().muted).one_line()
}

/// How much a notice matters.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Notice {
    #[default]
    Info,
    Warning,
    Error,
}
/// A line that tells something, in a tinted box when it went wrong. `times`: said so often in a row.
pub fn notice<M>(level: Notice, s: impl Prop<String, M>, times: u32) -> El {
    let tint = move || match level {
        Notice::Info => tokens().foreground,
        Notice::Warning => tokens().amber,
        Notice::Error => tokens().rose,
    };
    let loud = level != Notice::Info;
    let ink = move || if loud { mix(tokens().foreground, 0.88, tokens().background) } else { tokens().muted };
    let e = row().align(Align::Start).gap(8.0).radius(size::RADIUS_MD).role(if level == Notice::Error { Role::Alert } else { Role::Status });
    if loud {
        e.pad_each(12.0, 8.0, 8.0, 8.0).bg(move || fade(tint(), 0.07)).border(1.0, move || fade(tint(), 0.14));
        let i = if level == Notice::Error { icons::CIRCLE_ALERT } else { icons::TRIANGLE_ALERT };
        e.child(col().pad(0.0, 3.5).shrink(0.0).child(klein_look::icon(i, 14.0).color(tint)));
    } else {
        e.pad(0.0, 2.0);
    }
    e.child(words(s, Type::UI).color(ink).grow());
    if times > 1 {
        let pill = Type::MICRO.line(18.0).weight(500.0).tabular();
        e.child(col().pad_each(0.0, 1.0, 0.0, 0.0).shrink(0.0).child(row().pad(8.0, 0.0).radius(9.0).bg(move || fade(tint(), 0.14)).child(words(format!("\u{d7}{times}"), pill).color(tint))));
    }
    e
}

/// One of the pages of `page_links`.
pub fn page_links(children: impl IntoIterator<Item = El>) -> El {
    let e = row().children(children);
    let wide = window_size(this_window());
    effect(move || _ = e.gap((wide.get().0 * 0.012).clamp(7.0, 16.0)));
    col().children([e, col().h(1.0).bg(|| tokens().hairline)])
}
/// A link to a page of the same thing, with a line under the one shown. `menu`: it opens more of them.
pub fn page_link<M, N>(title: impl Prop<String, M>, current: impl Prop<bool, N>, menu: Option<Signal<bool>>, act: impl Fn() + 'static) -> El {
    let (title, current) = (live(title, String::new()), live(current, false));
    let act: Rc<dyn Fn()> = Rc::new(act);
    let a = act.clone();
    let e = item_button(Kind::Trigger, false, move || a(), |feel| {
        let ink = move || if feel.hover() || current.get() || menu.is_some_and(|m| m.get()) { tokens().foreground } else { tokens().muted };
        let mut all = vec![words(title, Type::new(size::TEXT_UI, 18.0).weight(450.0)).color(ink).one_line()];
        if menu.is_some() {
            all.push(klein_look::icon(icons::CHEVRON_DOWN, 14.0).color(ink));
        }
        all.push(col().click_through().pin(Some(5.0), None, Some(5.0), Some(-1.0)).h(1.0).radius(1.0).bg(move || if current.get() { tokens().foreground } else { Color::CLEAR }));
        all
    });
    e.radius(size::RADIUS_SM).gap(5.0).pad(5.0, 0.0).min_h(36.0).shrink(0.0).justify(Justify::Center).bg(Color::CLEAR).role(Role::Link).selected(current)
}

/// Something with a tooltip that is not a button.
pub fn titled<M>(el: El, s: impl Prop<String, M>) -> El {
    el.title(s)
}
