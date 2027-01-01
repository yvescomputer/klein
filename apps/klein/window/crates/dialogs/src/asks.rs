//! Questions over the window: a name, yes or no, and what a new pet is to look like.

use crate::common::{follow, note};
use hayai::*;
use klein_app::{App, PresetDialog, Rename, presets::suggest_preset_name};
use klein_kit::{Button, ConfirmDialog, Dialog, InputDialog, TextField, Variant, dialog_actions, dialog_title};
use klein_look::{themes::{builtin_themes, find_theme}, tokens};
use std::rc::Rc;

pub fn watch(app: App) {
    follow(app, move || app.confirm.get(), move || app.dismiss_confirm(), move |c, done| {
        let run = c.run.clone();
        let mut d = ConfirmDialog::new(c.title, c.body, c.confirm_label, move || run(app)).list(c.list).cancel_first(c.cancel_default || c.danger);
        if c.danger {
            d = d.danger();
        }
        if c.acknowledge {
            d = d.acknowledge();
        }
        d.on_close(move || done()).open()
    });
    follow(app, move || app.rename.get(), move || app.dismiss_rename(), move |asked, done| {
        let (title, initial) = match &asked {
            Rename::Chat { initial, .. } => ("Rename chat", initial.clone()),
            Rename::Project { initial, .. } => ("Rename project", initial.clone()),
        };
        InputDialog::new(title, initial, "Rename", move |name| {
            // The dialog is closed by now, and with that nobody asks any more.
            app.rename.set(Some(asked.clone()));
            app.finish_rename(&name);
        }).on_close(move || done()).open()
    });
    follow(app, move || app.preset_dialog.get(), move || app.preset_dialog.set(None), move |asked, done| {
        let settings = app.settings.peek();
        let (title, verb, initial) = match &asked {
            PresetDialog::Save => ("Save preset", "Save", suggest_preset_name(&theme_name(app, &settings.color_theme), &settings.presets)),
            PresetDialog::Rename(id) => ("Rename preset", "Rename", settings.presets.iter().find(|p| p.id == *id).map_or(String::new(), |p| p.name.clone())),
        };
        let d = InputDialog::new(title, initial, verb, {
            let asked = asked.clone();
            move |name| {
                app.preset_dialog.set(Some(asked.clone()));
                app.finish_preset(&name);
            }
        }).on_close(move || done());
        if asked == PresetDialog::Save { d.allow_unchanged().open() } else { d.open() }
    });
    follow(app, move || app.hatch_open.get().then_some(()), move || app.hatch_open.set(false), move |(), done| hatch(app, move || done()));
}

/// What a new pet is called and looks like. Claude draws it in a chat.
fn hatch(app: App, done: impl Fn() + 'static) -> Overlay {
    Dialog::new("New pet").compact().on_close(done).open(move |close| {
        let (name, looks) = (signal(String::new()), signal(String::new()));
        let c = close.clone();
        let start = Rc::new(move || {
            let (name, looks) = (name.peek().trim().to_string(), looks.peek().trim().to_string());
            c.now();
            app.hatch_pet(&name, &looks).then(|_| ());
        });
        let (enter, keys) = (start.clone(), start.clone());
        col().gap(12.0).children([
            dialog_title("New pet"),
            note("Claude draws it in a new chat with the hatch-pet skill, which takes a while. It shows up in Settings when it's done.").color(|| tokens().muted),
            TextField::new(name).label("Name").hint("Name (optional)").autofocus().on_submit(move |_| enter()).el(),
            TextField::area(looks, 4).label("What it looks like").hint("What it looks like: a sleepy capybara in a raincoat, pixel art. Or leave it to Claude.").el().on_key(move |k| {
                if !k.down {
                    return false;
                }
                let send = k.key == Key::Enter && (k.mods.ctrl || k.mods.meta);
                if send {
                    keys();
                }
                send
            }),
            dialog_actions([
                Button::new("Cancel").on_click(close.act()).el(),
                Button::new("Start in Claude").variant(Variant::Primary).on_click(move || start()).el(),
            ]),
        ])
    })
}

/// The theme that is on, or Klein's while that one is missing or broken.
fn theme_name(app: App, id: &str) -> String {
    let own = app.themes.with(|all| all.iter().find(|t| t.id == id && (t.light.is_some() || t.dark.is_some())).map(|t| t.name.clone()));
    own.unwrap_or_else(|| find_theme(&builtin_themes(), id).name)
}
