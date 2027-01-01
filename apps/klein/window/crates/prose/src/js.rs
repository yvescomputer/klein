//! What the TypeScript sources lean on and Rust does otherwise: its regular expressions and its white space.

use regress::{Match, Regex};

/// A regular expression written as in TypeScript, compiled once.
macro_rules! re {
    ($source:expr) => {
        $crate::js::re!($source, "")
    };
    ($source:expr, $flags:expr) => {{
        static RE: std::sync::LazyLock<regress::Regex> = std::sync::LazyLock::new(|| $crate::js::regex($source, $flags));
        &*RE
    }};
}
pub(crate) use re;

pub(crate) fn regex(source: &str, flags: &str) -> Regex {
    Regex::with_flags(source, flags).unwrap_or_else(|error| panic!("{error}: {source}"))
}

/// What a group caught, if it took part.
pub(crate) fn group<'t>(text: &'t str, found: &Match, index: usize) -> Option<&'t str> {
    found.group(index).map(|range| &text[range])
}

/// `text.replace(re, …)` with the flag `g`.
pub(crate) fn replace_all(text: &str, re: &Regex, mut with: impl FnMut(&Match, &mut String)) -> String {
    let (mut out, mut from) = (String::with_capacity(text.len()), 0);
    for found in re.find_iter(text) {
        out.push_str(&text[from..found.start()]);
        with(&found, &mut out);
        from = found.end();
    }
    out.push_str(&text[from..]);
    out
}

/// The white space `\s` and `trim()` mean.
pub(crate) fn is_space(char: char) -> bool {
    matches!(char, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}
pub(crate) fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}
