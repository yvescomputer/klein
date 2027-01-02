//! `shortcuts.ts`: the keys a tab shortcut has no menu item for, and the digits shown while Ctrl is held.

use klein_wire::MenuCommand;

use crate::shared::ipc::{accelerator, format_accelerator};

/// A menu command's keys as this machine writes them (Ctrl+K, or the Mac's symbols), for hints and tooltips.
pub fn keys_for(command: &MenuCommand, platform: &str) -> String {
    format_accelerator(accelerator(command), platform)
}

/// Longer than Ctrl is down for in Ctrl+C and the like.
pub const HOLD_MS: f64 = 500.0;

/// A key going down, named as in a browser: `key` is what it types ("a", "PageDown"), `code` which key it is ("KeyA").
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keys {
    pub key: String,
    #[serde(default)]
    pub code: String,
    #[serde(rename = "ctrlKey", default)]
    pub ctrl: bool,
    #[serde(rename = "metaKey", default)]
    pub meta: bool,
    #[serde(rename = "shiftKey", default)]
    pub shift: bool,
    #[serde(rename = "altKey", default)]
    pub alt: bool,
    #[serde(default)]
    pub repeat: bool,
}

/// A tab shortcut with no menu item to carry it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabShortcut {
    New,
    /// The first is 0.
    Nth(usize),
    Last,
    /// The next (1) or the previous (-1).
    Step(i32),
}

fn is_latin(key: &str) -> bool {
    matches!(key.as_bytes(), [byte] if byte.is_ascii_alphabetic())
}

fn is_digit(key: &str) -> Option<u8> {
    matches!(key.as_bytes(), [b'1'..=b'9']).then(|| key.as_bytes()[0] - b'0')
}

/// Ctrl+N, Ctrl+1 to 8, Ctrl+9 (last) and Ctrl+PageDown and PageUp. Layouts differ in what those keys type: AZERTY needs
/// Shift for digits and Cyrillic or Greek have no "n", so digits go by physical key, and N does too when the key typed no
/// Latin letter. Dvorak and Colemak still get Ctrl+N where they type an N.
pub fn tab_shortcut(event: &Keys) -> Option<TabShortcut> {
    // AltGr reports Ctrl+Alt on some systems, and types characters there.
    if !(event.meta || event.ctrl) || event.alt {
        return None;
    }
    if event.ctrl && !event.shift && matches!(event.key.as_str(), "PageDown" | "PageUp") {
        return Some(TabShortcut::Step(if event.key == "PageDown" {
            1
        } else {
            -1
        }));
    }
    let typed = || is_digit(&event.key).filter(|_| !event.shift);
    match event
        .code
        .strip_prefix("Digit")
        .and_then(is_digit)
        .or_else(typed)
    {
        Some(9) => return Some(TabShortcut::Last),
        Some(digit) => return Some(TabShortcut::Nth(usize::from(digit) - 1)),
        None => {}
    }
    let new =
        event.key.eq_ignore_ascii_case("n") || (event.code == "KeyN" && !is_latin(&event.key));
    (!event.shift && new).then_some(TabShortcut::New)
}

/// A held Shift+Ctrl menu shortcut repeating. The menu runs its command on every repeat, unless the page has handled the
/// key.
pub fn held_shortcut(event: &Keys, command: &MenuCommand) -> bool {
    if !event.repeat || !event.shift || event.alt || !(event.meta || event.ctrl) {
        return false;
    }
    let letter = accelerator(command).rsplit('+').next().unwrap_or_default();
    event.key.to_uppercase() == letter
        || (event.code == format!("Key{letter}") && !is_latin(&event.key))
}

/// Whether Ctrl (Command on a Mac) is held by itself, waiting for the key that goes with it. Any other key, a click or
/// leaving the window ends it, except the digits it is held for.
#[derive(Debug, Clone, Default)]
pub struct ShortcutHeld {
    due: Option<f64>,
    held: bool,
}

impl ShortcutHeld {
    pub fn held(&self) -> bool {
        self.held
    }

    /// When to call `tick`, if it waits for that.
    pub fn due(&self) -> Option<f64> {
        self.due
    }

    pub fn key_down(&mut self, event: &Keys, mac: bool, now: f64) {
        if event.key == if mac { "Meta" } else { "Control" } {
            if event.repeat {
                return;
            }
            self.due = None;
            let other = event.shift || event.alt || if mac { event.ctrl } else { event.meta };
            if !other {
                self.due = Some(now + HOLD_MS);
            }
        } else if matches!(
            tab_shortcut(event),
            Some(TabShortcut::Nth(_) | TabShortcut::Last)
        ) {
            self.due = None;
        } else {
            self.stop();
        }
    }

    pub fn key_up(&mut self, key: &str, mac: bool) {
        if key == if mac { "Meta" } else { "Control" } {
            self.stop();
        }
    }

    /// A press of the pointer, a turn of the wheel, or the window losing the focus.
    pub fn stop(&mut self) {
        *self = Self::default();
    }

    /// Time passed. Nothing shows over an open dialog.
    pub fn tick(&mut self, now: f64, modal_open: bool) {
        if self.due.is_some_and(|due| due <= now) {
            self.due = None;
            self.held |= !modal_open;
        }
    }
}
