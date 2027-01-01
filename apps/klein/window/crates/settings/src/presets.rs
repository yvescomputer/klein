//! Saved looks: a card applies its theme, mode, background and pet; its menu renames it, makes it the look on screen, or deletes it.

use crate::{themes::{card, card_grid, preview, theme_of}, ui::*};
use hayai::*;
use klein_app::{App, PresetDialog, presets::{PRESET_LIMIT, backdrop_active, preset_look, same_appearance}};
use klein_kit::*;
use klein_look::{Type, found, icons, motion, size, themes::{Mode, Theme}, tokens, words};
use klein_prose::data_picture;
use klein_wire::{AppearancePreset, BackdropEntry, BackdropRendering, ThemeSetting};
use std::{cell::Cell, collections::HashMap};

pub fn page(app: App) -> El {
    let full = setting(app, |s| s.presets.len() >= PRESET_LIMIT);
    let some = setting(app, |s| !s.presets.is_empty());
    let (library, alive, asked) = (signal(HashMap::<String, String>::new()), Alive::here(), Cell::new(false));
    effect(move || {
        if !some.get() || asked.replace(true) {
            return;
        }
        let alive = alive.clone();
        untrack(|| app.list_backdrops().then(move |answer| if alive.is() {
            library.set(answer.unwrap_or_default().into_iter().map(|e: BackdropEntry| (e.id, e.thumb)).collect());
        }));
    });
    // It has its button in a row, and heads cards as Theme does.
    let title = found::title(words("Presets", Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground));
    let save = Button::new("Save current").icon(icons::PLUS, 14.0).disabled(full).on_click(move || app.preset_dialog.set(Some(PresetDialog::Save))).el();
    let all = setting(app, |s| s.presets.clone());
    col().children([
        SettingsRow::of(title).loose().hint(move || if full.get() { format!("You can save up to {PRESET_LIMIT} presets.") } else { "Theme, mode, wallpaper and pet.".into() }).el(save),
        when(move || some.get(), move || {
            let g = card_grid();
            g.each(all, |p| p.id.clone(), move |p| one(app, p, library));
            col().pad_each(0.0, 12.0, 0.0, 16.0).child(g)
        }),
    ])
}

fn meta(p: &AppearancePreset, t: &Theme) -> String {
    let image = if !backdrop_active(&p.backdrop) { "No image" } else if p.backdrop.rendering == BackdropRendering::Ascii { "ASCII" } else { "Image" };
    format!("{} \u{b7} {image}", t.name)
}
/// Dark when the preset asks for it or follows a dark system. A theme with one mode wins.
fn dark(p: &AppearancePreset, t: &Theme, now: bool) -> bool {
    t.forced_mode().map_or_else(|| match p.theme {
        ThemeSetting::Dark => true,
        ThemeSetting::Light => false,
        _ => now,
    }, |m| m == Mode::Dark)
}

fn one(app: App, p: Signal<AppearancePreset>, library: Signal<HashMap<String, String>>) -> El {
    let on = memo(move || app.settings.with(|s| p.with(|p| same_appearance(p, s))));
    let theme = memo(move || app.themes.with(|all| p.with(|p| theme_of(all, &p.color_theme))));
    let name = memo(move || p.with(|p| p.name.clone()));
    let apply = move || {
        let s = app.settings.peek();
        let p = p.peek();
        if !same_appearance(&p, &s) {
            app.patch_settings(&preset_look(&p, &s));
        }
    };
    let thumb = memo(move || p.with(|p| if backdrop_active(&p.backdrop) { library.with(|l| l.get(&p.backdrop.image).filter(|t| !t.is_empty()).cloned()) } else { None }));
    let about = move || p.with(|p| theme.with(|t| meta(p, t)));
    let line = row().align(Align::Center).children([
        row().child_if(memo(move || thumb.with(Option::is_some)), move || match thumb.peek().and_then(|t| data_picture(&t)) {
            Some(pic) => row().pad_each(0.0, 0.0, 4.0, 0.0).child(image(pic).size(12.0, 12.0).radius(2.0).fit(Fit::Cover).semantics(|s| s.hidden = true)),
            None => col(),
        }),
        facts(about, Type::new(size::TEXT_MICRO, 16.0), || tokens().muted),
    ]);
    let open = signal(None::<Overlay>);
    on_cleanup(move || if let Some(o) = open.peek() { o.close() });
    let whole = col();
    let show = move |at: At, keyboard: bool| {
        let same = on.peek();
        let id = p.peek().id;
        let (rename, update, delete) = (id.clone(), id.clone(), id);
        let again = MenuItem::new("Update to current look", move || app.refresh_preset(&update)).disabled(same);
        let o = Menu::new(at, [
            Entry::Item(MenuItem::new("Rename\u{2026}", move || app.preset_dialog.set(Some(PresetDialog::Rename(rename.clone()))))),
            Entry::Item(if same { again.hint("Already this look") } else { again }),
            Entry::Separator,
            Entry::Item(MenuItem::new("Delete", move || app.delete_preset(&delete)).danger()),
        ]).keyboard(keyboard).on_close(move || open.set(None)).open();
        open.set(Some(o));
    };
    let by_key = move |e: El| e.on_key(move |k| {
        let menu = k.key == Key::F(10) && k.mods.shift;
        if k.down && menu {
            let b = e.bounds();
            show(At::Point(b.x + 8.0, b.y + b.h), true);
        }
        menu
    });
    let c = card(false, move || on.get(), apply, move |around| {
        // Drawn again with each change of theme or mode.
        let (around, face) = (std::rc::Rc::new(around), col());
        face.dynamic(move || {
            let around = around.clone();
            vec![theme.with(|t| preview(t, p.with(|p| dark(p, t, tokens().dark)), move || around()))]
        })
    }, name, Some(line));
    c.role(Role::Toggle).checked(on).label(move || format!("{} {}", name.get(), about()));
    by_key(c);
    let more = IconButton::painted(move || format!("Rename or delete {}", name.get()), |ink| klein_look::icon(icons::ELLIPSIS, 14.0).color(ink)).over_image().size(Size::Xs).on_click(move || ()).expanded(move || open.with(Option::is_some)).el();
    more.on_click(move || {
        let b = more.bounds();
        show(At::Point(b.x, b.y + b.h), false);
    });
    by_key(more);
    let (over, a, b) = (whole.hovered(), c.focused(), more.focused());
    let seen = motion::eased(move || if over.get() || a.get() || b.get() || open.with(Option::is_some) { 1.0 } else { 0.0 }, motion::FAST, motion::EASE);
    whole.on_right_click(move |e| show(At::Point(e.wx, e.wy), false)).children([c, more.pin(None, Some(7.0), Some(7.0), None).opacity(seen)])
}
