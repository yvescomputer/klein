//! What a key becomes on another computer's screen (`remote-screen.test.tsx`).

use klein_model::remote_keys::{
    Modifiers, RemoteKeyEvent, RemoteKeyOptions, RemoteKeys, avc_codec,
};
use klein_wire::RemoteClientMessage;

const NONE: Modifiers = Modifiers {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    alt_graph: false,
};
const CTRL: Modifiers = Modifiers { ctrl: true, ..NONE };
const ALT: Modifiers = Modifiers { alt: true, ..NONE };
const SHIFT: Modifiers = Modifiers {
    shift: true,
    ..NONE
};
const META: Modifiers = Modifiers { meta: true, ..NONE };
const CTRL_SHIFT: Modifiers = Modifiers {
    ctrl: true,
    ..SHIFT
};
const ALT_GR: Modifiers = Modifiers {
    ctrl: true,
    alt: true,
    alt_graph: true,
    ..NONE
};

struct Keyboard(RemoteKeys);

impl Keyboard {
    fn new(mac: bool, swap: bool) -> Self {
        Self(RemoteKeys::new(RemoteKeyOptions { mac, swap }))
    }

    fn down(&mut self, key: &str, code: &str, modifiers: Modifiers) -> bool {
        self.0.down(&RemoteKeyEvent {
            key: key.to_owned(),
            code: code.to_owned(),
            modifiers,
            ..Default::default()
        })
    }

    fn repeat(&mut self, key: &str, modifiers: Modifiers, code: &str) {
        let (key, code) = (key.to_owned(), code.to_owned());
        self.0.down(&RemoteKeyEvent {
            key,
            code,
            modifiers,
            repeat: true,
            ..Default::default()
        });
    }

    fn up(&mut self, key: &str, code: &str) {
        self.0.up(key, code);
    }

    fn log(&mut self) -> Vec<String> {
        let said = |message| match message {
            RemoteClientMessage::Key(key) => {
                format!("{}{}", if key.down { "+" } else { "-" }, key.code)
            }
            RemoteClientMessage::Text(text) => format!("\"{}\"", text.text),
            other => panic!("neither a key nor text: {other:?}"),
        };
        self.0.take_messages().into_iter().map(said).collect()
    }
}

#[test]
fn sends_characters_as_the_text_this_keyboard_makes_of_them() {
    let mut keys = Keyboard::new(false, false);
    keys.down("Shift", "ShiftLeft", SHIFT);
    // German Shift-7, and a letter with an accent of its own.
    assert!(keys.down("/", "Digit7", SHIFT));
    keys.up("/", "Digit7");
    keys.up("Shift", "ShiftLeft");
    keys.down("ö", "Semicolon", NONE);
    keys.down("Q", "KeyQ", SHIFT);
    assert_eq!(keys.log(), ["\"/\"", "\"ö\"", "\"Q\""]);
    assert!(!keys.0.holding());
}

#[test]
fn types_what_alt_gr_and_option_make_and_leaves_dead_keys() {
    let mut linux = Keyboard::new(false, false);
    linux.down(
        "AltGraph",
        "AltRight",
        Modifiers {
            alt_graph: true,
            ..NONE
        },
    );
    linux.down("@", "KeyQ", ALT_GR);
    assert_eq!(linux.log(), ["\"@\""]);
    let mut mac = Keyboard::new(true, false);
    mac.down("Alt", "AltLeft", ALT);
    mac.down("@", "KeyL", ALT);
    mac.up("Alt", "AltLeft");
    assert_eq!(mac.log(), ["\"@\""]);
    assert!(!mac.down("Dead", "KeyU", ALT));
    assert!(!linux.down("Process", "KeyA", NONE));
}

#[test]
fn sends_chords_by_the_character_on_a_us_keyboard() {
    let mut keys = Keyboard::new(false, false);
    keys.down("Control", "ControlLeft", CTRL);
    // Z sits on KeyY on a German keyboard.
    keys.down("z", "KeyY", CTRL);
    keys.up("z", "KeyY");
    // Shift-7 there is a slash; here its Shift would make a question mark.
    keys.down("Shift", "ShiftLeft", CTRL_SHIFT);
    keys.down("/", "Digit7", CTRL_SHIFT);
    keys.up("/", "Digit7");
    keys.up("Shift", "ShiftLeft");
    // A plus without Shift there needs one on a US keyboard.
    keys.down("+", "BracketRight", CTRL);
    keys.up("+", "BracketRight");
    // Another script: the key in that place.
    keys.down("с", "KeyC", CTRL);
    keys.up("с", "KeyC");
    keys.up("Control", "ControlLeft");
    let expected = "+ControlLeft +KeyZ -KeyZ +Slash -Slash +ShiftLeft +Equal -Equal -ShiftLeft +KeyC -KeyC -ControlLeft";
    assert_eq!(keys.log().join(" "), expected);
}

#[test]
fn holds_shift_and_alt_for_keys_that_act_and_repeats_nothing() {
    let mut keys = Keyboard::new(false, false);
    keys.down("Shift", "ShiftLeft", SHIFT);
    keys.down("ArrowLeft", "ArrowLeft", SHIFT);
    keys.repeat("ArrowLeft", SHIFT, "ArrowLeft");
    assert!(keys.0.holding());
    keys.up("ArrowLeft", "ArrowLeft");
    keys.up("Shift", "ShiftLeft");
    keys.down("Alt", "AltLeft", ALT);
    keys.down("Tab", "Tab", ALT);
    keys.up("Tab", "Tab");
    keys.up("Alt", "AltLeft");
    assert_eq!(
        keys.log().join(" "),
        "+ShiftLeft +ArrowLeft -ArrowLeft -ShiftLeft +AltLeft +Tab -Tab -AltLeft"
    );
}

#[test]
fn trades_command_and_control() {
    let mut keys = Keyboard::new(false, true);
    keys.down("Control", "ControlLeft", CTRL);
    keys.down("c", "KeyC", CTRL);
    keys.up("c", "KeyC");
    keys.up("Control", "ControlLeft");
    keys.down("Meta", "MetaLeft", META);
    keys.up("Meta", "MetaLeft");
    assert_eq!(
        keys.log().join(" "),
        "+MetaLeft +KeyC -KeyC -MetaLeft +ControlLeft -ControlLeft"
    );
}

#[test]
fn taps_each_key_under_command_on_a_mac() {
    let mut keys = Keyboard::new(true, false);
    keys.down("Meta", "MetaLeft", META);
    keys.down("z", "KeyZ", META);
    keys.repeat("z", META, "KeyZ");
    keys.up("Meta", "MetaLeft");
    assert_eq!(
        keys.log().join(" "),
        "+MetaLeft +KeyZ -KeyZ +KeyZ -KeyZ -MetaLeft"
    );
    assert!(!keys.0.holding());
}

#[test]
fn lets_go_of_a_modifier_before_typing_and_of_one_released_elsewhere() {
    let mut keys = Keyboard::new(false, false);
    keys.down("Control", "ControlLeft", CTRL);
    keys.down("€", "KeyE", ALT_GR);
    keys.down("Enter", "Enter", NONE);
    assert_eq!(
        keys.log(),
        ["+ControlLeft", "-ControlLeft", "\"€\"", "+Enter"]
    );
}

#[test]
fn knows_of_a_modifier_that_went_down_before() {
    let mut keys = Keyboard::new(false, false);
    keys.down("c", "KeyC", CTRL);
    keys.up("c", "KeyC");
    // Which of the two it was shows only now.
    keys.up("Control", "ControlRight");
    assert_eq!(
        keys.log(),
        ["+ControlLeft", "+KeyC", "-KeyC", "-ControlLeft"]
    );
    keys.0.before_click(SHIFT);
    keys.up("Shift", "ShiftLeft");
    assert_eq!(keys.log(), ["+ShiftLeft", "-ShiftLeft"]);
    keys.down("Enter", "Enter", ALT_GR);
    assert_eq!(keys.log(), ["+Enter"]);
    let mut swapped = Keyboard::new(false, true);
    swapped.down("v", "KeyV", CTRL);
    assert_eq!(swapped.log(), ["+MetaLeft", "+KeyV"]);
}

#[test]
fn passes_a_lone_modifier_on_and_one_held_for_a_click() {
    let mut keys = Keyboard::new(false, false);
    keys.down("Alt", "AltLeft", ALT);
    keys.up("Alt", "AltLeft");
    keys.down("Shift", "ShiftRight", SHIFT);
    keys.0.before_click(SHIFT);
    keys.up("Shift", "ShiftRight");
    assert_eq!(
        keys.log(),
        ["+AltLeft", "-AltLeft", "+ShiftRight", "-ShiftRight"]
    );
}

#[test]
fn reads_the_codec_from_a_keyframe() {
    let frame = [0, 0, 0, 1, 9, 0x10, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0];
    assert_eq!(avc_codec(&frame).as_deref(), Some("avc1.42c01f"));
    assert_eq!(avc_codec(&[0, 0, 1, 0x41, 1, 2, 3, 4]), None);
}
