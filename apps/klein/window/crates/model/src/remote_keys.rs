//! `remote-keys.ts`: what a keyboard event means to another computer. Characters travel as text, so its layout doesn't
//! matter; keys that act, and chords, travel as keys named after a US keyboard. Shift and Option are held back until a
//! chord needs them: for a character, this computer's layout has used them already, and Shift on its own would only get
//! in the way there.

use indexmap::IndexMap;
use klein_wire::{RemoteClientMessage, RemoteClientMessageKey, RemoteClientMessageText};

use crate::js::{self, re};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RemoteKeyOptions {
    /// This computer is a Mac: Option types characters, and Command hides the key-ups under it.
    pub mac: bool,
    /// Control and Command trade places, so Copy is the same keys on both ends.
    pub swap: bool,
}

/// The modifiers down during an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Modifiers {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
    pub alt_graph: bool,
}

/// A key going down, named as in a browser.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemoteKeyEvent {
    pub key: String,
    pub code: String,
    pub repeat: bool,
    pub composing: bool,
    pub modifiers: Modifiers,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Control,
    Alt,
    Shift,
    Meta,
}

const KINDS: [(Kind, &str); 4] = [
    (Kind::Control, "ControlLeft"),
    (Kind::Alt, "AltLeft"),
    (Kind::Shift, "ShiftLeft"),
    (Kind::Meta, "MetaLeft"),
];

fn kind_of(code: &str) -> Option<Kind> {
    let name = code
        .strip_suffix("Left")
        .or_else(|| code.strip_suffix("Right"))?;
    Some(match name {
        "Control" => Kind::Control,
        "Alt" => Kind::Alt,
        "Shift" => Kind::Shift,
        "Meta" => Kind::Meta,
        _ => return None,
    })
}

impl Modifiers {
    fn has(self, kind: Kind) -> bool {
        match kind {
            Kind::Control => self.ctrl,
            Kind::Alt => self.alt,
            Kind::Shift => self.shift,
            Kind::Meta => self.meta,
        }
    }
}

fn is_modifier(key: &str) -> bool {
    let known = [
        "Control",
        "Alt",
        "Shift",
        "Meta",
        "OS",
        "Super",
        "AltGraph",
        "CapsLock",
        "NumLock",
        "ScrollLock",
        "Fn",
        "FnLock",
        "Hyper",
    ];
    known.contains(&key)
}

/// Named keys whose name is also their code.
fn is_acting(key: &str) -> bool {
    re!(r"^(?:Backspace|Tab|Enter|Escape|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|PrintScreen|Pause|ContextMenu|F(?:[1-9]|1\d|2[0-4]))$")
        .is_match(key)
}

/// Where a US keyboard has a character: its code, and whether it takes Shift.
fn on_us_keyboard(key: &str) -> Option<(String, bool)> {
    const KEYS: [(&str, char, char); 22] = [
        ("Backquote", '`', '~'),
        ("Digit1", '1', '!'),
        ("Digit2", '2', '@'),
        ("Digit3", '3', '#'),
        ("Digit4", '4', '$'),
        ("Digit5", '5', '%'),
        ("Digit6", '6', '^'),
        ("Digit7", '7', '&'),
        ("Digit8", '8', '*'),
        ("Digit9", '9', '('),
        ("Digit0", '0', ')'),
        ("Minus", '-', '_'),
        ("Equal", '=', '+'),
        ("BracketLeft", '[', '{'),
        ("BracketRight", ']', '}'),
        ("Backslash", '\\', '|'),
        ("Semicolon", ';', ':'),
        ("Quote", '\'', '"'),
        ("Comma", ',', '<'),
        ("Period", '.', '>'),
        ("Slash", '/', '?'),
        ("Space", ' ', ' '),
    ];
    let mut chars = key.chars();
    let char = chars.next().filter(|_| chars.next().is_none())?;
    if char.is_ascii_alphabetic() {
        return Some((
            format!("Key{}", char.to_ascii_uppercase()),
            char.is_ascii_uppercase(),
        ));
    }
    let (code, plain, _) = KEYS
        .iter()
        .find(|(_, plain, shifted)| char == *plain || char == *shifted)?;
    Some(((*code).to_owned(), char != *plain))
}

#[derive(Debug, Clone, Copy, Default)]
struct Held {
    /// Whether the other computer knows.
    sent: bool,
    used: bool,
}

/// The keys held here, as the other computer has them. Each call gives the messages to send.
#[derive(Debug, Clone, Default)]
pub struct RemoteKeys {
    pub options: RemoteKeyOptions,
    /// Modifiers held here, by code.
    modifiers: IndexMap<String, Held>,
    /// Keys held here, by the code of the event that pressed them: what was pressed there.
    pressed: IndexMap<String, Vec<String>>,
    text_id: u64,
    out: Vec<RemoteClientMessage>,
}

impl RemoteKeys {
    pub fn new(options: RemoteKeyOptions) -> Self {
        Self {
            options,
            ..Self::default()
        }
    }

    /// The messages to send, in order.
    pub fn take_messages(&mut self) -> Vec<RemoteClientMessage> {
        std::mem::take(&mut self.out)
    }

    /// Something is held down there: the viewer pings while it is.
    pub fn holding(&self) -> bool {
        !self.pressed.is_empty() || self.modifiers.values().any(|held| held.sent)
    }

    fn send(&mut self, code: String, down: bool) {
        self.out.push(RemoteClientMessageKey { code, down }.into());
    }

    /// False leaves the key to the text field, for dead keys and input methods.
    pub fn down(&mut self, event: &RemoteKeyEvent) -> bool {
        let (key, code, held) = (event.key.as_str(), event.code.as_str(), event.modifiers);
        if event.composing || key == "Process" || key == "Unidentified" {
            return false;
        }
        if is_modifier(key) {
            // AltGr is part of typing a character, never sent.
            if let Some(kind) = kind_of(code).filter(|_| key != "AltGraph" && !event.repeat) {
                self.modifiers.insert(code.to_owned(), Held::default());
                if matches!(kind, Kind::Control | Kind::Meta) {
                    self.send_modifiers(true);
                }
            }
            return true;
        }
        self.match_held(held);
        let chord = !held.alt_graph && (held.ctrl || held.meta || (held.alt && !self.options.mac));
        if !chord && key == "Dead" {
            return false;
        }
        let acting = is_acting(key);
        if !chord && !acting {
            if key.chars().nth(1).is_none() {
                self.text(key);
            }
            return true;
        }
        // A Mac says nothing when a key under Command goes up, so each is a tap.
        let tap = self.options.mac && held.meta;
        if event.repeat && !tap {
            return true;
        }
        let (target, shift) = if !acting {
            chord_key(event)
        } else {
            (
                if code == "NumpadEnter" { code } else { key }.to_owned(),
                held.shift,
            )
        };
        if target.is_empty() {
            return true;
        }
        self.send_modifiers(shift);
        let mut keys = vec![target];
        if shift && !held.shift {
            keys.insert(0, "ShiftLeft".to_owned());
        }
        for pressed in &keys {
            self.send(pressed.clone(), true);
        }
        let id = if code.is_empty() { key } else { code };
        self.pressed.insert(id.to_owned(), keys);
        if tap {
            self.let_go(id);
        }
        true
    }

    pub fn up(&mut self, key: &str, code: &str) {
        // One that `match_held` added may have been the other of the two.
        let own = match kind_of(code).filter(|_| !self.modifiers.contains_key(code)) {
            Some(kind) => self
                .modifiers
                .keys()
                .find(|held| kind_of(held) == Some(kind))
                .cloned(),
            None => Some(code.to_owned()),
        };
        if let Some((own, held)) = own.and_then(|own| self.modifiers.shift_remove_entry(&own)) {
            let there = self.there(&own);
            // Pressed and let go on its own: some apps wait for just that.
            if !held.sent && !held.used {
                self.send(there.clone(), true);
            }
            if held.sent || !held.used {
                self.send(there, false);
            }
            return;
        }
        self.let_go(if code.is_empty() { key } else { code });
    }

    /// Characters, from a key or from the text field once a dead key or input method is done.
    pub fn text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        // Whatever is still held there would turn them into shortcuts.
        self.withdraw(|_| true);
        for held in self.modifiers.values_mut() {
            held.used = true;
        }
        let id = self.next_id() as f64;
        self.out.push(
            RemoteClientMessageText {
                id,
                text: text.to_owned(),
                enter: None,
                secret: None,
            }
            .into(),
        );
    }

    pub fn next_id(&mut self) -> u64 {
        self.text_id += 1;
        self.text_id
    }

    /// Before a click, which may be a Shift- or Option-click.
    pub fn before_click(&mut self, held: Modifiers) {
        self.match_held(held);
        self.send_modifiers(true);
    }

    /// The keyboard went elsewhere: nothing stays down there.
    pub fn release(&mut self) {
        self.modifiers.clear();
        self.pressed.clear();
    }

    fn there(&self, code: &str) -> String {
        let swapped = || {
            let to_meta = code
                .strip_prefix("Control")
                .map(|side| format!("Meta{side}"));
            to_meta.or_else(|| {
                code.strip_prefix("Meta")
                    .map(|side| format!("Control{side}"))
            })
        };
        self.options
            .swap
            .then(swapped)
            .flatten()
            .unwrap_or_else(|| code.to_owned())
    }

    fn send_modifiers(&mut self, shift: bool) {
        let mut turned = Vec::new();
        for (code, held) in &mut self.modifiers {
            held.used = true;
            let wanted = shift || kind_of(code) != Some(Kind::Shift);
            if held.sent != wanted {
                turned.push((code.clone(), wanted));
            }
            held.sent = wanted;
        }
        for (code, down) in turned {
            self.send(self.there(&code), down);
        }
    }

    fn withdraw(&mut self, which: impl Fn(&str) -> bool) {
        let mut gone = Vec::new();
        for (code, held) in &mut self.modifiers {
            if held.sent && which(code) {
                held.sent = false;
                gone.push(code.clone());
            }
        }
        for code in gone {
            self.send(self.there(&code), false);
        }
    }

    /// Modifiers let go of, or pressed, where this window didn't see it.
    fn match_held(&mut self, now: Modifiers) {
        let is_down = |code: &str| kind_of(code).is_some_and(|kind| now.has(kind));
        self.withdraw(|code| !is_down(code));
        self.modifiers.retain(|code, _| is_down(code));
        // AltGr can look like Control and Alt.
        if now.alt_graph {
            return;
        }
        for (kind, code) in KINDS {
            if now.has(kind)
                && !self
                    .modifiers
                    .keys()
                    .any(|held| kind_of(held) == Some(kind))
            {
                self.modifiers.insert(code.to_owned(), Held::default());
            }
        }
    }

    fn let_go(&mut self, id: &str) {
        for code in self.pressed.shift_remove(id).into_iter().flatten().rev() {
            self.send(code, false);
        }
    }
}

fn chord_key(event: &RemoteKeyEvent) -> (String, bool) {
    let shift = event.modifiers.shift;
    // Not on a US keyboard (another script, or what Option makes of it): the key in that place.
    let Some((code, shifted)) = on_us_keyboard(&event.key) else {
        return (event.code.clone(), shift);
    };
    // German Shift-7 is a slash: its Shift made the character, and isn't meant for the shortcut.
    let shift = if code.starts_with("Key") {
        shift
    } else {
        shifted || (shift && code == event.code)
    };
    (code, shift)
}

/// The video codec of a remote screen's picture, "avc1.64002a", from the settings a keyframe starts with.
pub fn avc_codec(data: &[u8]) -> Option<String> {
    let head = data
        .windows(7)
        .take(1_024)
        .find(|bytes| bytes[..3] == [0, 0, 1] && bytes[3] & 31 == 7)?;
    Some(format!(
        "avc1.{:02x}{:02x}{:02x}",
        head[4], head[5], head[6]
    ))
}

/// Dictated words as they go between `before` and `after`: a space where two words would touch, none inside brackets or
/// before a comma.
pub fn spaced(text: &str, before: &str, after: &str) -> String {
    let opens =
        |char: char| js::is_space(char) || "([{\u{201c}\u{2018}\u{ab}\u{bf}\u{a1}".contains(char);
    let mut last = before.chars().rev();
    let lead = match (last.next(), last.next()) {
        (None, _) => "",
        (Some(char), _) if opens(char) => "",
        (Some('"' | '\'' | '`'), word) if word.is_none_or(js::is_space) => "",
        _ => " ",
    };
    let closes = |char: char| {
        js::is_space(char) || ".,;:!?)]}\u{2019}\u{201d}\u{bb}\"'`\u{2026}".contains(char)
    };
    let trail = if after.chars().next().is_none_or(closes) {
        ""
    } else {
        " "
    };
    format!("{lead}{text}{trail}")
}
