//! `shared/profanity.ts`: stars over swear words in what is sent, as the `obscenity` package finds them. Letters are
//! read through numbers, signs and look-alikes, and repeated ones count once.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::App;
use crate::censor_words::{FINE, LOOKALIKES, PATTERNS};

const LEET: [(char, &str); 10] = [
    ('a', "@4"),
    ('c', "("),
    ('e', "3"),
    ('g', "6"),
    ('i', "1|!"),
    ('l', "/"),
    ('o', "0"),
    ('s', "$5"),
    ('t', "7"),
    ('z', "2"),
];

#[derive(Debug)]
enum Piece {
    Letter(char),
    Any,
    Maybe(Vec<Piece>),
}

#[derive(Debug)]
struct Pattern {
    starts: bool,
    ends: bool,
    pieces: Vec<Piece>,
}

fn pieces(text: &str) -> Vec<Piece> {
    let mut out = Vec::new();
    let mut letters = text.chars();
    while let Some(letter) = letters.next() {
        out.push(match letter {
            '?' => Piece::Any,
            '[' => {
                let inner: String = letters
                    .by_ref()
                    .take_while(|letter| *letter != ']')
                    .collect();
                Piece::Maybe(pieces(&inner))
            }
            letter => Piece::Letter(letter),
        });
    }
    out
}

fn parse(text: &str) -> Pattern {
    let inner = text.strip_prefix('|').unwrap_or(text);
    Pattern {
        starts: text.starts_with('|'),
        ends: inner.ends_with('|'),
        pieces: pieces(inner.strip_suffix('|').unwrap_or(inner)),
    }
}

struct Words {
    patterns: Vec<Pattern>,
    fine: Vec<Vec<char>>,
    letters: HashMap<char, char>,
    leet: HashMap<char, char>,
}

fn words() -> &'static Words {
    static WORDS: OnceLock<Words> = OnceLock::new();
    let map = |pairs: &[(char, &str)]| {
        pairs
            .iter()
            .flat_map(|(letter, others)| others.chars().map(|other| (other, *letter)))
            .collect()
    };
    WORDS.get_or_init(|| Words {
        patterns: PATTERNS.iter().map(|text| parse(text)).collect(),
        fine: FINE.iter().map(|text| text.chars().collect()).collect(),
        letters: map(&LOOKALIKES),
        leet: map(&LEET),
    })
}

/// A text as it is searched: each letter, and where it was.
struct Read {
    letters: Vec<char>,
    at: Vec<usize>,
}

fn read(text: &[char], map: impl Fn(char) -> char, most: impl Fn(char) -> usize) -> Read {
    let mut out = Read {
        letters: Vec::new(),
        at: Vec::new(),
    };
    let (mut last, mut left) = (None, 0);
    for (at, letter) in text.iter().enumerate() {
        let letter = map(*letter).to_ascii_lowercase();
        if last != Some(letter) {
            last = Some(letter);
            left = most(letter);
        }
        if left > 0 {
            left -= 1;
            out.letters.push(letter);
            out.at.push(at);
        }
    }
    out
}

fn is_edge(text: &[char], at: usize) -> bool {
    let word = |at: Option<usize>| {
        at.and_then(|at| text.get(at))
            .is_some_and(|letter| letter.is_ascii_alphanumeric() || *letter == '_')
    };
    word(at.checked_sub(1)) != word(Some(at))
}

/// Where the rest of a pattern ends from here, the longer way first.
fn ends(pieces: &[Piece], text: &[char], at: usize, done: &dyn Fn(usize) -> bool) -> Option<usize> {
    let Some((first, rest)) = pieces.split_first() else {
        return done(at).then_some(at);
    };
    match first {
        Piece::Letter(letter) if text.get(at) != Some(letter) => None,
        Piece::Any if at >= text.len() => None,
        Piece::Letter(_) | Piece::Any => ends(rest, text, at + 1, done),
        Piece::Maybe(inner) => {
            let with =
                ends(inner, text, at, &|_| true).and_then(|after| ends(rest, text, after, done));
            with.or_else(|| ends(rest, text, at, done))
        }
    }
}

struct Found {
    start: usize,
    /// The last letter of it.
    end: usize,
    length: usize,
}

fn swearing(text: &[char]) -> Vec<Found> {
    let words = words();
    let fine = read(
        text,
        |letter| letter,
        |letter| if letter == ' ' { 1 } else { usize::MAX },
    );
    let mut kept: Vec<(usize, usize)> = Vec::new();
    for word in &words.fine {
        let mut from = 0;
        while let Some(at) = fine.letters[from..]
            .windows(word.len())
            .position(|part| part == word.as_slice())
        {
            let start = from + at;
            kept.push((fine.at[start], fine.at[start + word.len() - 1]));
            from = start + word.len();
        }
    }
    let as_letter = |letter: char| {
        let letter = words.letters.get(&letter).copied().unwrap_or(letter);
        words.leet.get(&letter).copied().unwrap_or(letter)
    };
    let most = |letter: char| {
        if matches!(letter, 'b' | 'e' | 'o' | 'l' | 's' | 'g') {
            2
        } else {
            1
        }
    };
    let read = read(text, as_letter, most);
    let letters = &read.letters;
    let mut found = Vec::new();
    for pattern in &words.patterns {
        let mut from = 0;
        while from < letters.len() {
            let starts = !pattern.starts || is_edge(letters, from);
            let done = |end: usize| !pattern.ends || is_edge(letters, end);
            let Some(end) = starts
                .then(|| ends(&pattern.pieces, letters, from, &done))
                .flatten()
            else {
                from += 1;
                continue;
            };
            let (start, last) = (read.at[from], read.at[end - 1]);
            if !kept.iter().any(|(a, b)| *a <= start && last <= *b) {
                found.push(Found {
                    start,
                    end: last,
                    length: end - from,
                });
            }
            from = end;
        }
    }
    found
}

/// Replaces swear words and slurs with stars.
pub fn censor(text: &str) -> String {
    let letters: Vec<char> = text.chars().collect();
    let mut found = swearing(&letters);
    found.sort_by_key(|found| (found.start, found.end));
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for word in found {
        if from > word.end {
            continue;
        }
        if word.start > from {
            out.extend(&letters[from..word.start]);
        }
        out.extend(std::iter::repeat_n('*', word.length));
        from = word.end + 1;
    }
    out.extend(&letters[from..]);
    out
}

impl App {
    /// What goes out of something typed: without swear words, where Settings wants that.
    pub fn censored(self, text: &str) -> String {
        if self.settings.peek().censor_swear_words {
            censor(text)
        } else {
            text.to_owned()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the package makes of the same texts.
    #[test]
    fn finds_what_obscenity_finds() {
        let texts: Vec<(String, String)> =
            serde_json::from_str(include_str!("../tests/swearing.json")).unwrap();
        for (text, wanted) in texts {
            assert_eq!(censor(&text), wanted, "{text}");
        }
    }

    #[test]
    fn leaves_everything_else_alone() {
        for text in [
            "",
            "A class assesses the title of a document.",
            "pnpm test && git push \u{1f600}",
        ] {
            assert_eq!(censor(text), text);
        }
    }
}
