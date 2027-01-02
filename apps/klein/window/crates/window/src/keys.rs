//! The keys of the whole window. Electron's menu had them; here the window has no menu, so they are its own.

use hayai::*;
use klein_app::App;
use klein_list::web_key;
use klein_model::shared::ipc::accelerator;
use klein_model::shortcuts::{Keys, held_shortcut};
use klein_wire::MenuCommand;

const COMMANDS: [MenuCommand; 18] = [
    MenuCommand::NewTab, MenuCommand::CloseTab, MenuCommand::ReopenTab, MenuCommand::Search, MenuCommand::Find, MenuCommand::ToggleHistory,
    MenuCommand::OpenProject, MenuCommand::NextTab, MenuCommand::PrevTab, MenuCommand::NextAttention, MenuCommand::Help, MenuCommand::Settings,
    MenuCommand::Review, MenuCommand::Run, MenuCommand::Checklist, MenuCommand::ChooseModel, MenuCommand::Dictate, MenuCommand::PinChat,
];
/// Where the size of everything is kept: steps of a fifth, as a browser counts them.
const ZOOM_KEY: &str = "klein:zoom-level";
const ZOOM_MOST: f64 = 9.0;
const ZOOM_LEAST: f64 = -8.0;

/// An accelerator as Hayai writes it. There "ctrl" is Command on a Mac, and "control" is Control everywhere.
fn strokes(accelerator: &str) -> String {
    let own = accelerator.to_lowercase();
    if let Some(rest) = own.strip_prefix("cmdorctrl+") { format!("ctrl+{rest}") } else { own.replace("ctrl+", "control+") }
}

/// A key as the rules for keys read it: by what it types and by where it is.
pub fn keys_of(key: &KeyEvent) -> Keys {
    let code = match key.key {
        Key::Char(c) if c.is_ascii_digit() => format!("Digit{c}"),
        Key::Char(c) if c.is_ascii_alphabetic() => format!("Key{}", c.to_ascii_uppercase()),
        Key::Char('[') => "BracketLeft".into(),
        Key::Char(']') => "BracketRight".into(),
        _ => web_key(key),
    };
    let own = web_key(key);
    // A modifier that goes down counts as held already in a browser; Hayai tells of it before.
    let down = |name: &str, held: bool| if own == name { key.down } else { held };
    Keys {
        ctrl: down("Control", key.mods.ctrl), meta: down("Meta", key.mods.meta), shift: down("Shift", key.mods.shift), alt: down("Alt", key.mods.alt),
        key: own, code, repeat: key.repeat,
    }
}

/// A key that repeats and would do with every repeat what is meant once: a row of chats made or closed, a dictation begun
/// and stopped.
fn held_down(keys: &Keys) -> bool {
    let command = if cfg!(target_os = "macos") { keys.meta } else { keys.ctrl };
    // Where letters aren't Latin, shortcuts go by where the key is.
    let latin = keys.key.len() == 1 && keys.key.as_bytes()[0].is_ascii_alphabetic();
    let letter = if latin { keys.key.to_uppercase() } else { keys.code.trim_start_matches("Key").to_owned() };
    keys.repeat && command && !keys.alt && matches!(letter.as_str(), "T" | "W") || held_shortcut(keys, &MenuCommand::Dictate)
}

/// A key of the window, which also has to hear of what the composer does not let through. Whether it was one of its own.
pub fn pressed(app: App, key: &KeyEvent) -> bool {
    let keys = keys_of(key);
    app.look_at_keys(keys.ctrl);
    if !key.down {
        app.key_went_up(&keys.key);
        return false;
    }
    app.key_went_down(&keys);
    held_down(&keys) || app.tab_key(&keys)
}

fn zoom_to(app: App, level: f64) {
    let level = level.clamp(ZOOM_LEAST, ZOOM_MOST);
    app.keep.set(ZOOM_KEY, &level.to_string());
    set_zoom(1.2_f32.powf(level as f32));
}
fn zoom_by(app: App, by: f64) {
    let now = app.keep.get(ZOOM_KEY).and_then(|level| level.parse().ok()).unwrap_or(0.0);
    zoom_to(app, now + by);
}
/// As large as it was last time.
pub fn restore_zoom(app: App) {
    zoom_by(app, 0.0);
}

/// Hears every key and press of the window on its outermost element.
pub fn listen(app: App, root: El) -> El {
    for command in COMMANDS {
        let keys = strokes(accelerator(&command));
        root.shortcut(&keys, move || app.menu_command(command.clone()));
    }
    for keys in ["ctrl+=", "ctrl++", "ctrl+shift+="] {
        root.shortcut(keys, move || zoom_by(app, 0.5));
    }
    root.shortcut("ctrl+-", move || zoom_by(app, -0.5)).shortcut("ctrl+0", move || zoom_to(app, 0.0));
    root.shortcut("ctrl+r", move || app.reload()).shortcut("ctrl+shift+r", move || app.restart_klein());
    root.shortcut("ctrl+shift+w", move || app.close_window()).shortcut("ctrl+q", move || app.quit());
    let full = if cfg!(target_os = "macos") { "control+ctrl+f" } else { "f11" };
    root.shortcut(full, move || {
        if let Some(window) = root.window() {
            let on = window_state(window).peek().fullscreen;
            request(Request::Fullscreen(window, !on));
        }
    });
    // Only the wheel that scrolls nothing comes here.
    root.on_scroll(move |_, _| {
        app.pointer_used();
        false
    });
    root.on_event(move |event| {
        match event {
            Event::Key(key) => {
                return pressed(app, key);
            }
            Event::Down(press) => {
                app.look_at_keys(press.mods.ctrl);
                app.pointer_used();
            }
            _ => {}
        }
        false
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_accelerators_for_hayai() {
        assert_eq!(strokes("CmdOrCtrl+Shift+T"), "ctrl+shift+t");
        assert_eq!(strokes("Ctrl+Shift+Tab"), "control+shift+tab");
        assert_eq!(strokes("F1"), "f1");
        assert!(COMMANDS.iter().all(|command| !accelerator(command).is_empty()));
    }
}
