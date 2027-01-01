//! The themes as cards: each a small window in its colours, in the mode the window is in now or the one it has.

use crate::ui::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Lab, Type, motion, size, surface::stack, themes::{Mode, Theme, builtin_themes, find_theme, theme_tokens}, tokens, words};
use klein_wire::ThemeInfo;
use std::sync::Arc;

fn theme(info: &ThemeInfo) -> Option<Theme> {
    serde_json::to_value(info).ok().and_then(|v| serde_json::from_value(v).ok())
}
/// The theme `id` names among these, or Klein's.
pub fn theme_of(all: &[ThemeInfo], id: &str) -> Theme {
    all.iter().find(|t| t.id == id).and_then(theme).filter(|t| t.light.is_some() || t.dark.is_some()).unwrap_or_else(|| find_theme(&builtin_themes(), id))
}

/// What there is to choose from: Klein's own as long as the service hasn't said.
pub fn offered(app: App) -> Arc<Vec<ThemeInfo>> {
    thread_local!(static OWN: Arc<Vec<ThemeInfo>> = Arc::new(builtin_themes().iter().filter_map(|t| serde_json::from_value(serde_json::to_value(t).ok()?).ok()).collect()));
    let all = app.themes.get();
    if all.is_empty() { OWN.with(Arc::clone) } else { all }
}

/// The accent, then the colours code and badges are drawn in.
const SWATCHES: [&str; 6] = ["--accent", "--p-rose", "--p-amber", "--p-green", "--p-teal", "--p-violet"];

fn meta(t: &ThemeInfo) -> String {
    if t.error.is_some() {
        return "Couldn't read".into();
    }
    if t.source.as_str() == "omarchy" {
        return t.following.as_ref().map_or_else(|| "Follows your desktop".into(), |f| format!("Follows {f}"));
    }
    match (&t.light, &t.dark) {
        (Some(_), Some(_)) => "Light and dark",
        (None, Some(_)) => "Dark only",
        _ => "Light only",
    }.into()
}

/// A small window in the theme: the sidebar around the chat, its text, and its colours. `ring` is what goes around it.
pub fn preview(t: &Theme, dark: bool, around: impl Fn() -> Vec<Shadow> + 'static) -> El {
    let mode = t.mode(if dark { Mode::Dark } else { Mode::Light });
    let e = row().h(76.0).radius(size::RADIUS_MD).semantics(|s| s.hidden = true);
    let Some(palette) = t.palette(mode) else { return e.border(1.0, || tokens().border) };
    let all = theme_tokens(palette, mode);
    let lab = |hex: &str| Lab::hex(u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0));
    let of = |name: &str| all.iter().find(|x| x.0 == name).map(|x| lab(&x.1));
    let (paper, ink) = (lab(&palette.background), of("--foreground").unwrap_or_else(|| lab(&palette.foreground)));
    let color = move |c: Lab| Color::from(c);
    let line = |part: f32, c: Lab| row().children([col().h(4.0).w(Len::Part(part)).radius(2.0).bg(color(c)).opacity(0.85)]);
    let chat = col().grow().min_w(0.0).gap(4.0).pad(8.0, 6.0).radius_each(size::RADIUS_SM, 0.0, 0.0, 0.0).bg(color(paper)).children([
        row().justify(Justify::End).pad_each(0.0, 0.0, 0.0, 2.0).child(col().h(8.0).w(Len::Part(0.42)).radius(4.0).bg(color(ink.mix(0.09, paper)))),
        line(0.78, ink),
        line(0.52, of("--muted").unwrap_or(ink)),
        col().grow(),
        row().gap(4.0).children(SWATCHES.iter().filter_map(|n| of(n)).map(|c| col().size(7.0, 7.0).radius(3.5).bg(color(c)))),
    ]);
    // Its corners cut what is in it, and not the ring around it.
    let inner = row().fill().radius(size::RADIUS_MD).clip().bg(color(of("--strip").unwrap_or(paper))).pad_each(28.0, 8.0, 0.0, 0.0).child(chat);
    e.shadows(around).child(inner)
}

/// A card with a preview over its name. What is around the preview says whether it is the one, under the pointer or has the keyboard.
pub fn card(off: bool, selected: impl Fn() -> bool + Copy + 'static, act: impl Fn() + 'static, face: impl FnOnce(Box<dyn Fn() -> Vec<Shadow>>) -> El, name: Signal<String>, under: Option<El>) -> El {
    let (e, off) = (col(), signal(off));
    let feel = Feel::of(e, off);
    let part = motion::eased(move || if feel.hover() { 1.0 } else { 0.0 }, motion::FAST, motion::EASE);
    let around = move || {
        let t = tokens();
        let ring = |spread: f32, color: Color| Shadow { color, x: 0.0, y: 0.0, blur: 0.0, spread };
        if feel.key() {
            return stack(&[ring(2.0, t.popover), ring(4.0, t.focus_ring)]);
        }
        if selected() {
            return stack(&[ring(2.0, t.popover), ring(3.5, t.foreground)]);
        }
        vec![ring(1.0, klein_look::mix(t.exact.foreground.mix(0.3, t.exact.shade).into(), part.get(), t.border))]
    };
    let ink = fading(move || if selected() || feel.hover() { tokens().foreground } else { tokens().secondary });
    let text = words(name, Type::new(size::TEXT_META, 18.0)).color(ink).one_line();
    e.on_click(act).disabled(off).label(name).opacity(if off.peek() { size::DISABLED_OPACITY } else { 1.0 });
    e.children([face(Box::new(around)), col().pad_each(0.0, 8.0, 0.0, 0.0).child(found_title(text))]).children(under);
    found_around(e, size::RADIUS_MD)
}
fn found_title(e: El) -> El {
    klein_look::found::title(e)
}

pub fn under<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::new(size::TEXT_MICRO, 16.0)).color(|| tokens().muted).one_line()
}

/// The cards side by side, as many as fit.
pub fn card_grid() -> El {
    grid(Columns::Fill(128.0)).gap_xy(16.0, 12.0)
}

pub fn picker(app: App, title: El) -> El {
    let chosen = memo(move || {
        let id = app.settings.with(|s| s.color_theme.clone());
        if offered(app).iter().any(|t| t.id == id && t.error.is_none()) { id } else { "klein".into() }
    });
    let e = card_grid().labelled_by(title);
    e.dynamic(move || {
        let dark = tokens().dark;
        offered(app).iter().map(|info| {
            let (broken, own) = (info.error.is_some(), info.id.clone());
            let picked = info.id.clone();
            let on = memo(move || chosen.with(|c| *c == own));
            let about = meta(info);
            let c = card(broken, move || on.get(), move || put(app, "colorTheme", &picked), |around| match theme(info) {
                Some(t) => preview(&t, dark, around),
                None => col().h(76.0),
            }, signal(info.name.clone()), broken.then(|| under(about.clone())));
            let tip = match &info.error {
                Some(e) => format!("{}: {e}", info.file.as_ref().unwrap_or(&info.name)),
                None => [Some(info.name.clone()), Some(about.clone()), info.file.clone()].into_iter().flatten().collect::<Vec<_>>().join(" \u{b7} "),
            };
            titled(c.role(Role::Radio).checked(on).label(format!("{} {about}", info.name)), tip)
        }).collect()
    });
    col().pad_each(0.0, 12.0, 0.0, 16.0).child(radio_keys(e))
}
