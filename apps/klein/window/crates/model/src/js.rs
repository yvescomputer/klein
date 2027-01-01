//! What JavaScript's strings and numbers do that Rust's don't, where Klein's service and the saved data depend on it.
//!
//! Lengths and places that cross the wire count UTF-16 units. Inside this crate places in a text are bytes, unless a
//! name says otherwise.

use regex::Regex;
use std::borrow::Cow;

/// A pattern compiled once.
macro_rules! re {
    ($source:expr) => {{
        static PATTERN: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| $crate::js::regex($source));
        &*PATTERN
    }};
}
pub(crate) use re;

/// White space as `\s` and `trim` have it: with the byte order mark, without U+0085.
pub fn is_space(char: char) -> bool {
    char == '\u{feff}' || (char.is_whitespace() && char != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_space)
}

pub fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}

/// A letter or number of any script: `[\p{L}\p{N}]`.
pub fn is_letter_or_number(char: char) -> bool {
    if char.is_ascii() {
        return char.is_ascii_alphanumeric();
    }
    re!(r"[\p{L}\p{N}]").is_match(char.encode_utf8(&mut [0; 4]))
}

pub fn is_blank(text: &str) -> bool {
    trim(text).is_empty()
}

/// Runs of white space made one space, and none at the ends.
pub fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split(is_space).filter(|word| !word.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// A string's `length`.
pub fn length(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.chars().map(char::len_utf16).sum()
    }
}

/// The byte where `units` UTF-16 units end. Inside an emoji it is where that starts; past the end, the end.
pub fn byte_at(text: &str, units: usize) -> usize {
    if text.is_ascii() {
        return units.min(text.len());
    }
    let mut seen = 0;
    for (at, char) in text.char_indices() {
        seen += char.len_utf16();
        if seen > units {
            return at;
        }
    }
    text.len()
}

/// How many UTF-16 units come before a byte.
pub fn units_at(text: &str, byte: usize) -> usize {
    length(&text[..byte.min(text.len())])
}

/// The first `units` UTF-16 units, never half an emoji.
pub fn head(text: &str, units: usize) -> &str {
    &text[..byte_at(text, units)]
}

/// The nearest place at or before `at` where a character starts.
pub fn floor(text: &str, at: usize) -> usize {
    text.floor_char_boundary(at)
}

/// A regular expression with JavaScript's meaning of `\s`, `\d`, `\w`, `\b` and `.`. It must be valid.
pub fn regex(source: &str) -> Regex {
    const SPACE: &str =
        r"\t-\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
    let mut out = String::with_capacity(source.len() * 2);
    let mut chars = source.chars();
    let mut inside = false;
    while let Some(char) = chars.next() {
        match char {
            '\\' => match chars.next() {
                Some('s') => out.push_str(&format!("[{SPACE}]")),
                Some('S') => out.push_str(&format!("[^{SPACE}]")),
                Some('d') => out.push_str("[0-9]"),
                Some('w') => out.push_str("[0-9A-Za-z_]"),
                Some('W') => out.push_str("[^0-9A-Za-z_]"),
                Some('b') => out.push_str(r"(?-u:\b)"),
                Some('/') => out.push('/'),
                Some(next) => {
                    out.push('\\');
                    out.push(next);
                }
                None => out.push('\\'),
            },
            '[' if !inside => {
                inside = true;
                out.push('[');
            }
            '[' => out.push_str(r"\["),
            ']' => {
                inside = false;
                out.push(']');
            }
            '.' if !inside => out.push_str(r"[^\n\r\u{2028}\u{2029}]"),
            _ => out.push(char),
        }
    }
    Regex::new(&out).expect("a pattern written in this crate")
}

/// A number as a template string writes it.
pub fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    let size = value.abs();
    if (1e-6..1e21).contains(&size) || value.is_nan() {
        return value.to_string();
    }
    let text = format!("{value:e}");
    if text.contains("e-") {
        text
    } else {
        text.replace('e', "e+")
    }
}

/// `toFixed`, which rounds a tie by the number's exact binary value, up.
pub fn fixed(value: f64, digits: usize) -> String {
    // Only a tie written out exactly in binary differs: Rust rounds those to even.
    let text = format!("{value:.digits$}");
    let scale = 10f64.powi(digits as i32);
    let scaled = value.abs() * scale;
    if scaled.fract() == 0.5 && scaled / scale == value.abs() {
        let up = (scaled.floor() + 1.0) / scale;
        return format!("{:.digits$}", up.copysign(value));
    }
    text
}

/// `Math.round`: a half goes up, also below zero.
pub fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// Whether `if (text)` is true of it.
pub fn truthy(text: &Option<String>) -> bool {
    text.as_ref().is_some_and(|text| !text.is_empty())
}

/// 1234567 as "1,234,567".
pub fn grouped(value: f64) -> String {
    let rounded = fixed(value, 3);
    let (whole, part) = rounded.split_once('.').unwrap_or((&rounded, ""));
    let (sign, digits) = whole
        .strip_prefix('-')
        .map_or(("", whole), |rest| ("-", rest));
    let mut out = sign.to_owned();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    let part = part.trim_end_matches('0');
    if !part.is_empty() {
        out.push('.');
        out.push_str(part);
    }
    out
}

/// A `-`, `_` and no `=` base64 text of a string.
pub fn base64_url(text: &str) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in text.as_bytes().chunks(3) {
        let bits = chunk
            .iter()
            .fold(0u32, |bits, byte| bits << 8 | u32::from(*byte))
            << (8 * (3 - chunk.len()));
        for place in 0..=chunk.len() {
            out.push(LETTERS[(bits >> (18 - 6 * place) & 63) as usize] as char);
        }
    }
    out
}

/// What `base64_url` wrote, or `None` for anything that isn't base64 of UTF-8.
pub fn from_base64_url(text: &str) -> Option<String> {
    let text: String = text
        .chars()
        .filter(|char| !matches!(char, ' ' | '\t' | '\n' | '\r' | '\u{c}'))
        .collect();
    let bare = if text.len().is_multiple_of(4) {
        text.strip_suffix("==")
            .or_else(|| text.strip_suffix('='))
            .unwrap_or(&text)
    } else {
        &text
    };
    if bare.len() % 4 == 1 {
        return None;
    }
    let mut bytes = Vec::with_capacity(bare.len() * 3 / 4);
    let (mut bits, mut held) = (0u32, 0);
    for byte in bare.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        };
        bits = bits << 6 | u32::from(value);
        held += 6;
        if held >= 8 {
            held -= 8;
            bytes.push((bits >> held) as u8);
            bits &= (1 << held) - 1;
        }
    }
    // A decoder drops the byte order mark in front.
    let text = String::from_utf8(bytes).ok()?;
    Some(
        text.strip_prefix('\u{feff}')
            .map(str::to_owned)
            .unwrap_or(text),
    )
}

/// `decodeURIComponent`, or `None` where that throws.
pub fn decode_uri(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let code = text.get(at + 1..at + 3)?;
            if !code.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(code, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A value the way `String(value)` writes it, for the plain ones.
pub fn string_of(value: &serde_json::Value) -> Cow<'_, str> {
    use serde_json::Value;
    match value {
        Value::Null => "null".into(),
        Value::Bool(value) => value.to_string().into(),
        Value::Number(value) => number(value.as_f64().unwrap_or_default()).into(),
        Value::String(text) => text.into(),
        // `join` leaves out null, which `String` writes.
        Value::Array(parts) => join(parts, ",").into(),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `Array.join`.
pub fn join(parts: &[serde_json::Value], between: &str) -> String {
    let parts: Vec<_> = parts
        .iter()
        .map(|part| {
            if part.is_null() {
                Cow::Borrowed("")
            } else {
                string_of(part)
            }
        })
        .collect();
    parts.join(between)
}

/// What could be equal by JavaScript's `===` after a trip through JSON: 1 is 1.0.
pub fn same_value(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    use serde_json::Value;
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_value(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| same_value(a, b)))
        }
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_as_javascript_does() {
        assert_eq!(length("a\u{1f600}b"), 4);
        assert_eq!(head("a\u{1f600}b", 2), "a");
        assert_eq!(head("a\u{1f600}b", 3), "a\u{1f600}");
        assert_eq!(units_at("a\u{1f600}b", 5), 3);
        assert_eq!(trim("\u{feff} a \n"), "a");
        assert_eq!(trim("\u{85}a"), "\u{85}a");
    }

    #[test]
    fn writes_numbers_as_javascript_does() {
        assert_eq!(number(5.0), "5");
        assert_eq!(number(0.1), "0.1");
        assert_eq!(number(1e21), "1e+21");
        assert_eq!(number(1.5e-7), "1.5e-7");
        assert_eq!(fixed(0.5, 0), "1");
        assert_eq!(fixed(2.5, 0), "3");
        assert_eq!(fixed(1.005, 2), "1.00");
        assert_eq!(fixed(1.25, 1), "1.3");
        assert_eq!(grouped(1_234_567.0), "1,234,567");
        assert_eq!(round(-0.5), 0.0);
    }

    #[test]
    fn base64_goes_both_ways() {
        for text in ["", "a", "ab", "abc", "/tmp/caf\u{e9} \u{1f600}?>"] {
            assert_eq!(from_base64_url(&base64_url(text)).as_deref(), Some(text));
        }
        assert_eq!(from_base64_url("*"), None);
    }
}
