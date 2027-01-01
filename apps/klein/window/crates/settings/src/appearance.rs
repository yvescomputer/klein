//! Settings, Appearance: mode and background, the theme, saved looks, and the pet.

use crate::{pets, presets, themes, ui::*};
use hayai::*;
use klein_app::{App, presets::backdrop_active};
use klein_kit::*;
use klein_look::{Type, found, icons, size, themes::Mode, tokens, words};
use klein_wire::ThemeSetting;

pub fn page(app: App) -> El {
    let theme = memo(move || app.themes.with(|all| app.settings.with(|s| themes::theme_of(all, &s.color_theme))));
    let forced = memo(move || theme.with(|t| t.forced_mode().map(|m| m == Mode::Dark)));
    let only = move || forced.get().map_or(String::new(), |dark| format!("{} only comes in {}.", theme.with(|t| t.name.clone()), if dark { "dark" } else { "light" }));
    let mode = row().swap(forced, move |forced| match forced {
        Some(dark) => words(if dark { "Dark" } else { "Light" }, note_type()).color(|| tokens().muted),
        None => segmented([(ThemeSetting::System, "System"), (ThemeSetting::Light, "Light"), (ThemeSetting::Dark, "Dark")].map(|(v, l)| Segment::new(v, l)), move || app.settings.with(|s| s.theme.clone()), false, move |m| put(app, "theme", m)),
    });
    let has = setting(app, |s| !s.backdrop.image.is_empty());
    let background = row().align(Align::Center).children([
        Button::new(move || if has.get() { "Change\u{2026}".to_string() } else { "Choose\u{2026}".into() }).name(move || if has.get() { "Change background".to_string() } else { "Choose background".into() })
            .icon(icons::IMAGE, 14.0).on_click(move || app.backgrounds_open.set(true)).el(),
        when(move || has.get(), move || row().pad_each(8.0, 0.0, 0.0, 0.0).child(toggle(setting(app, |s| backdrop_active(&s.backdrop)), false, move |on| {
            let mut b = app.settings.peek().backdrop.clone();
            b.enabled = on;
            app.change_backdrop(&b);
        }).label("Background"))),
    ]);
    let title = found::title(words("Theme", Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground).role(Role::Heading));
    let folder = Button::new("Open themes folder").icon(icons::FOLDER_OPEN, 14.0).size(Size::Sm).variant(Variant::Ghost).tip("Add a theme JSON file or Omarchy colors.toml here. Changes appear immediately.")
        .on_click(move || app.open_themes_folder().then(|_| ())).el();
    col().children([
        settings_group([SettingsRow::new("Mode").hint(only).el(mode), SettingsRow::new("Background").divided().el(background)]),
        // Its words end where the rows do, and not its wash.
        row().align(Align::Center).justify(Justify::Between).gap(8.0).pad_each(0.0, 36.0, 0.0, 0.0).children([col().pad_each(0.0, 0.0, 0.0, 4.0).child(title), col().grow().h(28.0).child(folder.pin(None, Some(0.0), Some(-10.0), None))]),
        themes::picker(app, title),
        presets::page(app),
        pets::page(app),
    ])
}
