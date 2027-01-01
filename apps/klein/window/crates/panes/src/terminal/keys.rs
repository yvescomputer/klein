//! What a terminal sends for keys, the mouse and pasted text, as xterm.js does it.

use alacritty_terminal::term::TermMode;
use hayai::*;

/// What a key does in a terminal.
#[derive(Clone, PartialEq, Debug)]
pub enum Pressed {
    Send(String),
    PageUp,
    PageDown,
    SelectAll,
    Nothing,
}

/// What Alt and a key that isn't a letter send, without and with Shift, by its place on a US keyboard.
const OTHERS: &[(char, char)] = &[
    ('0', ')'), ('1', '!'), ('2', '@'), ('3', '#'), ('4', '$'), ('5', '%'), ('6', '^'), ('7', '&'), ('8', '*'), ('9', '('), (';', ':'),
    ('=', '+'), (',', '<'), ('-', '_'), ('.', '>'), ('/', '?'), ('`', '~'), ('[', '{'), ('\\', '|'), (']', '}'), ('\'', '"'),
];

pub fn press(key: &KeyEvent, mode: TermMode) -> Pressed {
    let m = key.mods;
    let held = u8::from(m.shift) | u8::from(m.alt) << 1 | u8::from(m.ctrl) << 2 | u8::from(m.meta) << 3;
    let application = mode.contains(TermMode::APP_CURSOR);
    let typed = || key.text.clone().filter(|text| !text.is_empty() && !text.chars().any(char::is_control));
    let send = |text: &str| Pressed::Send(text.to_owned());
    // Cursor keys, and what goes with them.
    let moves = |letter: char, plain: &str| match held {
        0 => Pressed::Send(format!("\x1b{plain}{letter}")),
        _ => Pressed::Send(format!("\x1b[1;{}{letter}", held + 1)),
    };
    let cursor = |letter| moves(letter, if application { "O" } else { "[" });
    let numbered = |number: u8| match held {
        0 => Pressed::Send(format!("\x1b[{number}~")),
        _ => Pressed::Send(format!("\x1b[{number};{}~", held + 1)),
    };
    match key.key {
        Key::Backspace => Pressed::Send(format!("{}{}", if m.alt { "\x1b" } else { "" }, if m.ctrl { '\x08' } else { '\x7f' })),
        Key::Tab => send(if m.shift { "\x1b[Z" } else { "\t" }),
        Key::Enter => send(if m.alt { "\x1b\r" } else { "\r" }),
        Key::Escape => send(if m.alt { "\x1b\x1b" } else { "\x1b" }),
        Key::Left | Key::Right | Key::Up | Key::Down if m.meta => Pressed::Nothing,
        Key::Left => cursor('D'),
        Key::Right => cursor('C'),
        Key::Up => cursor('A'),
        Key::Down => cursor('B'),
        Key::Home => cursor('H'),
        Key::End => cursor('F'),
        Key::Insert if m.shift || m.ctrl => Pressed::Nothing,
        Key::Insert => send("\x1b[2~"),
        Key::Delete => numbered(3),
        Key::PageUp if m.shift => Pressed::PageUp,
        Key::PageDown if m.shift => Pressed::PageDown,
        Key::PageUp if m.ctrl => numbered(5),
        Key::PageDown if m.ctrl => numbered(6),
        Key::PageUp => send("\x1b[5~"),
        Key::PageDown => send("\x1b[6~"),
        Key::F(number @ 1..=4) => moves(char::from(b'O' + number), "O"),
        Key::F(number @ 5..=12) => numbered([15, 17, 18, 19, 20, 21, 23, 24][usize::from(number) - 5]),
        Key::Space if m.ctrl && !m.shift && !m.alt && !m.meta => send("\0"),
        Key::Space if m.alt && !m.meta => send(if m.ctrl { "\x1b\0" } else { "\x1b " }),
        Key::Char(letter) => {
            let (letter, upper) = (letter.to_ascii_lowercase(), letter.to_ascii_uppercase());
            if m.ctrl && !m.shift && !m.alt && !m.meta {
                let code = match letter {
                    'a'..='z' => letter as u8 - b'a' + 1,
                    '3'..='7' => letter as u8 - b'3' + 27,
                    '8' => 127,
                    '[' => 27,
                    '\\' => 28,
                    ']' => 29,
                    '_' => 31,
                    '@' => 0,
                    _ => return Pressed::Nothing,
                };
                return Pressed::Send(char::from(code).to_string());
            }
            // Ctrl and Alt together are AltGr on some systems: then the key types something.
            if let Some(text) = typed().filter(|_| m.ctrl && m.alt) {
                return Pressed::Send(text);
            }
            if m.alt && !m.meta && !cfg!(target_os = "macos") {
                if let Some((plain, shifted)) = OTHERS.iter().find(|(plain, _)| *plain == letter) {
                    return Pressed::Send(format!("\x1b{}", if m.shift { shifted } else { plain }));
                }
                return match letter {
                    'a'..='z' if m.ctrl => Pressed::Send(format!("\x1b{}", char::from(letter as u8 - b'a' + 1))),
                    'a'..='z' => Pressed::Send(format!("\x1b{}", if m.shift { upper } else { letter })),
                    _ => Pressed::Nothing,
                };
            }
            if m.ctrl && m.shift {
                return match letter {
                    '-' | '_' => send("\x1f"),
                    '2' | '@' => send("\0"),
                    _ => Pressed::Nothing,
                };
            }
            if m.meta {
                return if letter == 'a' && cfg!(target_os = "macos") { Pressed::SelectAll } else { Pressed::Nothing };
            }
            typed().map_or(Pressed::Nothing, Pressed::Send)
        }
        _ if m.ctrl || m.meta => Pressed::Nothing,
        _ => typed().map_or(Pressed::Nothing, Pressed::Send),
    }
}

/// Pasted text, as it goes to the shell.
pub fn pasted(text: &str, mode: TermMode) -> String {
    let text = text.replace("\r\n", "\r").replace('\n', "\r");
    if !mode.contains(TermMode::BRACKETED_PASTE) {
        return text;
    }
    // Text that brings the end of the paste with it would go on as if typed.
    format!("\x1b[200~{}\x1b[201~", text.replace("\x1b[201~", ""))
}

/// What the mouse did, for programs that want to know.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mouse {
    Down(PointerButton),
    Up(PointerButton),
    /// With the button that is held, if one is.
    Move(Option<PointerButton>),
    Wheel { up: bool },
}

/// The report of it, if the program asked for this kind. Columns and rows count from 0.
pub fn mouse(what: Mouse, col: usize, row: usize, mods: Mods, mode: TermMode) -> Option<Vec<u8>> {
    let wanted = match what {
        Mouse::Move(None) => mode.contains(TermMode::MOUSE_MOTION),
        Mouse::Move(Some(_)) => mode.intersects(TermMode::MOUSE_MOTION | TermMode::MOUSE_DRAG),
        _ => mode.intersects(TermMode::MOUSE_MODE),
    };
    if !wanted {
        return None;
    }
    let number = |button| match button {
        PointerButton::Left => Some(0),
        PointerButton::Middle => Some(1),
        PointerButton::Right => Some(2),
        _ => None,
    };
    let sgr = mode.contains(TermMode::SGR_MOUSE);
    let mut code = match what {
        Mouse::Down(button) => number(button)?,
        // The old way doesn't say which one was let go.
        Mouse::Up(button) => if sgr { number(button)? } else { 3 },
        Mouse::Move(held) => 32 + held.map_or(Some(3), number)?,
        Mouse::Wheel { up } => if up { 64 } else { 65 },
    };
    code += u32::from(mods.shift) * 4 + u32::from(mods.alt) * 8 + u32::from(mods.ctrl) * 16;
    if sgr {
        let end = if matches!(what, Mouse::Up(_)) { 'm' } else { 'M' };
        return Some(format!("\x1b[<{code};{};{}{end}", col + 1, row + 1).into_bytes());
    }
    let place = |at: usize| u8::try_from(at + 33).ok();
    Some(vec![0x1b, b'[', b'M', u8::try_from(code + 32).ok()?, place(col)?, place(row)?])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(key: Key, held: &str, text: Option<&str>, mode: TermMode) -> Pressed {
        let mods = Mods { shift: held.contains('s'), ctrl: held.contains('c'), alt: held.contains('a'), meta: held.contains('m') };
        press(&KeyEvent { key, text: text.map(str::to_owned), mods, down: true, repeat: false }, mode)
    }

    #[test]
    fn keys_send_what_xterm_sends() {
        let plain = TermMode::empty();
        for (key, held, text, want) in [
            (Key::Char('a'), "", Some("a"), "a"),
            (Key::Char('a'), "s", Some("A"), "A"),
            (Key::Char('c'), "c", None, "\x03"),
            (Key::Char('b'), "a", Some("b"), "\x1bb"),
            (Key::Char('b'), "as", Some("B"), "\x1bB"),
            (Key::Char('.'), "a", Some("."), "\x1b."),
            (Key::Char('['), "c", None, "\x1b"),
            (Key::Char('q'), "ca", Some("@"), "@"),
            (Key::Space, "", Some(" "), " "),
            (Key::Space, "c", None, "\0"),
            (Key::Backspace, "", None, "\x7f"),
            (Key::Backspace, "c", None, "\x08"),
            (Key::Tab, "s", None, "\x1b[Z"),
            (Key::Up, "", None, "\x1b[A"),
            (Key::Left, "c", None, "\x1b[1;5D"),
            (Key::Home, "", None, "\x1b[H"),
            (Key::Delete, "s", None, "\x1b[3;2~"),
            (Key::F(1), "", None, "\x1bOP"),
            (Key::F(4), "s", None, "\x1b[1;2S"),
            (Key::F(5), "", None, "\x1b[15~"),
            (Key::F(12), "c", None, "\x1b[24;5~"),
            (Key::PageDown, "", None, "\x1b[6~"),
        ] {
            assert_eq!(sent(key, held, text, plain), Pressed::Send(want.to_owned()), "{key:?} {held}");
        }
        assert_eq!(sent(Key::Up, "", None, TermMode::APP_CURSOR), Pressed::Send("\x1bOA".to_owned()));
        assert_eq!(sent(Key::PageUp, "s", None, plain), Pressed::PageUp);
        assert_eq!(sent(Key::Char('k'), "cs", None, plain), Pressed::Nothing);
    }

    #[test]
    fn a_paste_cannot_end_itself() {
        assert_eq!(pasted("a\r\nb\nc", TermMode::empty()), "a\rb\rc");
        assert_eq!(pasted("a\x1b[201~b", TermMode::BRACKETED_PASTE), "\x1b[200~ab\x1b[201~");
    }

    #[test]
    fn the_mouse_is_told_to_those_who_ask() {
        let (left, none) = (PointerButton::Left, Mods::default());
        let say = |what, mode| mouse(what, 4, 2, none, mode).map(|bytes| String::from_utf8(bytes).unwrap());
        assert_eq!(say(Mouse::Down(left), TermMode::empty()), None);
        let sgr = TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE;
        assert_eq!(say(Mouse::Down(left), sgr).unwrap(), "\x1b[<0;5;3M");
        assert_eq!(say(Mouse::Up(left), sgr).unwrap(), "\x1b[<0;5;3m");
        assert_eq!(say(Mouse::Move(Some(left)), sgr), None);
        assert_eq!(say(Mouse::Move(Some(left)), TermMode::MOUSE_DRAG | TermMode::SGR_MOUSE).unwrap(), "\x1b[<32;5;3M");
        assert_eq!(say(Mouse::Move(None), TermMode::MOUSE_MOTION | TermMode::SGR_MOUSE).unwrap(), "\x1b[<35;5;3M");
        assert_eq!(say(Mouse::Wheel { up: false }, sgr).unwrap(), "\x1b[<65;5;3M");
        assert_eq!(say(Mouse::Up(left), TermMode::MOUSE_REPORT_CLICK).unwrap(), "\x1b[M#%#");
    }
}
