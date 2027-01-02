//! Terminal output as styled runs of text, without the escape codes.

use crate::Ink;
use hayai::*;
use klein_look::{Type, fade, tokens};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AnsiColor {
    Black,
    Red,
    Green,
    Yellow,
    Blue,
    Magenta,
    Cyan,
    White,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct AnsiStyle {
    pub color: Option<AnsiColor>,
    pub bold: bool,
    pub dim: bool,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct AnsiSegment {
    pub text: String,
    pub style: AnsiStyle,
}

impl AnsiColor {
    /// Basic colour `index`; bright ones are the same eight.
    fn at(index: i32) -> AnsiColor {
        use AnsiColor::*;
        [Black, Red, Green, Yellow, Blue, Magenta, Cyan, White][index as usize % 8]
    }
    /// In Klein's palette rather than the terminal's.
    pub fn ink(self) -> Ink {
        match self {
            AnsiColor::Black => Ink::Muted,
            AnsiColor::Red => Ink::Rose,
            AnsiColor::Green => Ink::Green,
            AnsiColor::Yellow => Ink::Amber,
            AnsiColor::Blue => Ink::Blue,
            AnsiColor::Magenta => Ink::Violet,
            AnsiColor::Cyan => Ink::Teal,
            AnsiColor::White => Ink::Text,
        }
    }
}

/// Control characters a terminal acts on rather than prints, and stray escapes. Tabs and new lines stay.
fn control(char: char) -> bool {
    matches!(char, '\0'..='\x08' | '\x0b' | '\x0c' | '\x0e'..='\x1f' | '\x7f')
}

/// A progress line drawn again with "\r" shows only its last state, with the colours the text before set.
fn collapse_returns(text: &str) -> String {
    let mut text = text.to_owned();
    while text.contains("\r\n") {
        text = text.replace("\r\n", "\n");
    }
    let lines = text.split('\n').map(|line| {
        if !line.contains('\r') {
            return line.to_owned();
        }
        let mut parts: Vec<&str> = line.split('\r').collect();
        while parts.len() > 1 && parts.last() == Some(&"") {
            parts.pop();
        }
        let last = parts.pop().unwrap_or("");
        let mut out = String::new();
        let before = parts.concat();
        let mut rest = before.as_str();
        while let Some(at) = rest.find("\x1b[") {
            let code = &rest[at + 2..];
            let end = code.find(|char: char| !matches!(char, '0'..='9' | ';' | ':')).unwrap_or(code.len());
            if code[end..].starts_with('m') {
                out.push_str(&rest[at..at + 3 + end]);
            }
            rest = &code[end..];
        }
        out + last
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// The length of an escape sequence other than CSI at the start of `text`, which begins with ESC.
fn other_escape(text: &str) -> usize {
    let bytes = text.as_bytes();
    let run = |from: usize, of: fn(u8) -> bool| from + bytes[from.min(bytes.len())..].iter().take_while(|byte| of(**byte)).count();
    match bytes.get(1) {
        None => 1,
        Some(b']') => {
            let end = run(2, |byte| byte != 0x07 && byte != 0x1b);
            match bytes.get(end) {
                None => end,
                Some(0x07) => end + 1,
                _ if bytes.get(end + 1) == Some(&b'\\') => end + 2,
                _ => 2,
            }
        }
        Some(b' '..=b'/') => {
            let end = run(1, |byte| matches!(byte, b' '..=b'/'));
            if matches!(bytes.get(end), Some(b'0'..=b'~')) { end + 1 } else { 1 }
        }
        Some(b'@'..=b'Z' | b'\\'..=b'_') => 2,
        _ => 1,
    }
}

/// Applies the parameters of `ESC [ … m`.
fn apply(params: &str, style: &mut AnsiStyle) {
    enum Expect {
        Code,
        /// What kind of colour follows, and whether it is that of the letters.
        Kind(bool),
        Index(bool),
        Skip(u8),
    }
    let mut expect = Expect::Code;
    for param in params.split([';', ':']) {
        // Other bytes than digits make it none.
        let code: i32 = if param.is_empty() { 0 } else { param.parse().unwrap_or(-1) };
        expect = match expect {
            Expect::Kind(front) => match code {
                5 => Expect::Index(front),
                2 => Expect::Skip(3),
                _ => Expect::Code,
            },
            Expect::Index(front) => {
                if front && (0..16).contains(&code) {
                    style.color = Some(AnsiColor::at(code));
                }
                Expect::Code
            }
            Expect::Skip(1) => Expect::Code,
            Expect::Skip(left) => Expect::Skip(left - 1),
            Expect::Code => {
                match code {
                    0 => *style = AnsiStyle::default(),
                    1 => style.bold = true,
                    2 => style.dim = true,
                    22 => (style.bold, style.dim) = (false, false),
                    30..=37 => style.color = Some(AnsiColor::at(code - 30)),
                    90..=97 => style.color = Some(AnsiColor::at(code - 90)),
                    39 => style.color = None,
                    _ => {}
                }
                match code {
                    38 => Expect::Kind(true),
                    48 => Expect::Kind(false),
                    _ => Expect::Code,
                }
            }
        };
    }
}

/// Splits terminal output into styled segments and drops every escape sequence it can't show. Output read a piece at a time
/// passes the style one piece ends with on as the next one's `start`.
pub fn parse_ansi(raw: &str, start: AnsiStyle) -> (Vec<AnsiSegment>, AnsiStyle) {
    let collapsed;
    let text = if raw.contains('\r') {
        collapsed = collapse_returns(raw);
        &collapsed
    } else {
        raw
    };
    let (mut segments, mut style) = (Vec::<AnsiSegment>::new(), start);
    let mut push = |piece: &str, style: AnsiStyle| {
        let piece = if piece.contains(control) { piece.replace(control, "") } else { piece.to_owned() };
        match segments.last_mut() {
            _ if piece.is_empty() => {}
            Some(last) if last.style == style => last.text.push_str(&piece),
            _ => segments.push(AnsiSegment { text: piece, style }),
        }
    };
    let mut rest = text;
    while let Some(at) = rest.find('\x1b') {
        push(&rest[..at], style);
        rest = &rest[at..];
        if let Some(code) = rest.strip_prefix("\x1b[") {
            let params = code.bytes().take_while(|byte| matches!(byte, b'0'..=b'?')).count();
            let end = params + code[params..].bytes().take_while(|byte| matches!(byte, b' '..=b'/')).count();
            match code.as_bytes().get(end) {
                // Cut off: hidden until the rest arrives.
                None => {
                    rest = "";
                    break;
                }
                Some(b'@'..=b'~') => {
                    if code.as_bytes()[end] == b'm' && end == params {
                        apply(&code[..params], &mut style);
                    }
                    rest = &code[end + 1..];
                    continue;
                }
                _ => {}
            }
        }
        rest = &rest[other_escape(rest)..];
    }
    push(rest, style);
    (segments, style)
}

/// Terminal output as one text, in lines of 20 that wrap.
pub fn ansi_text(segments: impl Fn() -> Vec<AnsiSegment> + 'static) -> El {
    rich(move || {
        let tokens = tokens();
        segments().iter().fold(Rich::new(), |rich, AnsiSegment { text, style }| {
            let color = style.color.map_or(tokens.foreground, |color| color.ink().of(&tokens));
            let color = if style.dim { fade(color, 0.65) } else { color };
            rich.span(text, SpanStyle { color: Some(color), weight: style.bold.then_some(600.0), ..Default::default() })
        })
    }).text_as(move || TextStyle { tab: 8.0, ..Type::CODE.style(tokens().foreground) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(text: &str) -> Vec<(String, AnsiStyle)> {
        parse_ansi(text, AnsiStyle::default()).0.into_iter().map(|segment| (segment.text, segment.style)).collect()
    }
    const PLAIN: AnsiStyle = AnsiStyle { color: None, bold: false, dim: false };
    fn colored(color: AnsiColor) -> AnsiStyle {
        AnsiStyle { color: Some(color), ..PLAIN }
    }

    fn text(raw: &str) -> String {
        parts(raw).into_iter().map(|part| part.0).collect()
    }
    fn part(text: &str, style: AnsiStyle) -> (String, AnsiStyle) {
        (text.to_owned(), style)
    }

    #[test]
    fn plain_output_is_one_segment() {
        assert_eq!(parts("line 1\nline 2\n"), [part("line 1\nline 2\n", PLAIN)]);
    }

    #[test]
    fn colours_become_segments() {
        use AnsiColor::*;
        assert_eq!(parts("\x1b[31mred\x1b[0m ok\n"), [part("red", colored(Red)), part(" ok\n", PLAIN)]);
        let pass = AnsiStyle { bold: true, ..colored(Green) };
        assert_eq!(parts("\x1b[1;92mPASS\x1b[22m done\x1b[39m"), [part("PASS", pass), part(" done", colored(Green))]);
        assert_eq!(parts("\x1b[38;5;3mwarn\x1b[m"), [part("warn", colored(Yellow))]);
        assert_eq!(parts("\x1b[38;2;10;20;30mrgb\x1b[0m"), [part("rgb", PLAIN)]);
    }

    #[test]
    fn moves_titles_and_control_characters_go() {
        assert_eq!(text("\x1b[2K\x1b[1Gbuilding\x1b]0;title\x07 done\x1b(B\x07"), "building done");
        assert_eq!(text("tab\tkept\n"), "tab\tkept\n");
    }

    #[test]
    fn a_sequence_cut_off_is_hidden() {
        assert_eq!(text("progress \x1b[3"), "progress ");
        assert_eq!(text("link \x1b]8;;http"), "link ");
    }

    #[test]
    fn a_line_drawn_again_shows_its_last_state() {
        assert_eq!(text("10%\r50%\r100%\ndone\r\n"), "100%\ndone\n");
        assert_eq!(text("working 3/9\r"), "working 3/9");
        assert_eq!(parts("\x1b[32m10%\r50%\x1b[0m\n"), [part("50%", colored(AnsiColor::Green)), part("\n", PLAIN)]);
    }

    #[test]
    fn a_style_carries_over() {
        let (_, style) = parse_ansi("ok\n\x1b[33mwarn: one\n", PLAIN);
        assert_eq!(style, colored(AnsiColor::Yellow));
        let (segments, end) = parse_ansi("two\x1b[0m\nplain\n", style);
        assert_eq!(segments.len(), 2);
        assert_eq!((segments[0].text.as_str(), segments[0].style, segments[1].text.as_str(), end), ("two", style, "\nplain\n", PLAIN));
    }

    #[test]
    fn an_empty_last_parameter_is_a_reset() {
        assert_eq!(parts("\x1b[1;ma"), [("a".to_owned(), PLAIN)]);
    }

    #[test]
    fn extended_colours() {
        assert_eq!(parts("\x1b[38;5;9ma\x1b[38;5;200mb\x1b[38;2;1;2;31mc\x1b[48;5;2;1md"), [
            ("abc".to_owned(), colored(AnsiColor::Red)),
            ("d".to_owned(), AnsiStyle { bold: true, ..colored(AnsiColor::Red) }),
        ]);
    }

    #[test]
    fn a_long_log() {
        let plain = (0..20_000).map(|i| format!("[INFO] Building module-{i}.ts (14ms) OK")).collect::<Vec<_>>().join("\n");
        assert_eq!(parts(&plain).len(), 1);
        let colored = (0..20_000).map(|i| format!("\x1b[32m[PASS]\x1b[0m \x1b[1mtest/suite-{i}.test.ts\x1b[0m \x1b[2m(12ms)\x1b[0m")).collect::<Vec<_>>().join("\n");
        assert_eq!(parts(&colored).len(), 20_000 * 6 - 1);
    }
}
