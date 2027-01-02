//! `shared/passages.ts`: passages of the agent's replies, quoted in a prompt's own text where the user put them. The
//! composer and the sent message draw a passage's label as a pill; the agent reads the whole passage there.

use klein_wire::{PassageReference, Reference};

use super::references::passage_of;
use crate::js::{self, re};

/// One unit in the text, so nothing in it is a place to break a line.
const NBSP: &str = "\u{a0}";
/// Between the passage and the comment on it.
const ARROW: char = '\u{2192}';

/// Where a passage's label is, in bytes, and which of the references it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassageRange {
    pub start: usize,
    pub end: usize,
    pub reference: usize,
}

/// Text as a pill shows it: one line, cut at a word near `max` UTF-16 units.
pub fn short_passage(text: &str, max: usize) -> String {
    let line = js::one_line(text);
    if js::length(&line) <= max {
        return line;
    }
    let cut = js::head(&line, max);
    let cut = match cut.rfind(' ') {
        Some(space) if js::units_at(cut, space) as f64 > max as f64 * 0.6 => &cut[..space],
        _ => cut,
    };
    format!(
        "{}\u{2026}",
        cut.trim_end_matches(|char: char| js::is_space(char) || ".,;:!?-".contains(char))
    )
}

/// How long a pill's text gets.
pub const SHORT: usize = 36;

/// The passage, and the comment on it, as the prompt's text has them. Never the label of a different one in `taken`.
pub fn passage_reference(
    text: &str,
    note: Option<&str>,
    taken: &[PassageReference],
) -> PassageReference {
    let passage = js::trim(text);
    let said = note.map(js::trim).unwrap_or_default();
    let about = if said.is_empty() {
        String::new()
    } else {
        format!(" {ARROW} {}", short_passage(said, SHORT))
    };
    let labelled = |count: usize| {
        let again = if count > 1 {
            format!(" ({count})")
        } else {
            String::new()
        };
        let label = format!(
            "\u{201c}{}{again}\u{201d}{about}",
            short_passage(passage, SHORT)
        );
        re!(r"\s").replace_all(&label, NBSP).into_owned()
    };
    let used = |label: &str| {
        taken.iter().any(|other| {
            other.label == label
                && (other.text != passage || other.note.as_deref().unwrap_or_default() != said)
        })
    };
    let label = (1..)
        .map(labelled)
        .find(|label| !used(label))
        .expect("labels never run out");
    PassageReference {
        text: passage.to_owned(),
        note: (!said.is_empty()).then(|| said.to_owned()),
        label,
    }
}

/// Where a label's parts are, in bytes: the mark that closes the passage and, with a comment, the arrow to it.
pub fn passage_parts(passage: &PassageReference) -> (usize, Option<usize>) {
    let label = &passage.label;
    let arrow = passage
        .note
        .as_ref()
        .and_then(|note| js::length(label).checked_sub(js::length(&short_passage(note, SHORT)) + 2))
        .map(|units| js::byte_at(label, units))
        .filter(|at| label[*at..].starts_with(ARROW));
    match arrow {
        // Before it come a space and the closing mark.
        Some(arrow) => (
            label[..arrow]
                .char_indices()
                .rev()
                .nth(1)
                .map_or(0, |(at, _)| at),
            Some(arrow),
        ),
        None => (
            label.char_indices().next_back().map_or(0, |(at, _)| at),
            None,
        ),
    }
}

/// Where each passage's label is in the text, in order; a label that starts like another wins by being longer.
pub fn find_passages(text: &str, references: &[Reference]) -> Vec<PassageRange> {
    let mut passages: Vec<(usize, &str)> = references
        .iter()
        .enumerate()
        .filter_map(|(at, reference)| Some((at, passage_of(reference)?.label.as_str())))
        .collect();
    passages.sort_by_key(|(_, label)| std::cmp::Reverse(js::length(label)));
    let mut found = Vec::new();
    if passages.is_empty() {
        return found;
    }
    let mut at = 0;
    while let Some(next) = text[at..].find('\u{201c}') {
        at += next;
        match passages
            .iter()
            .find(|(_, label)| text[at..].starts_with(label))
        {
            Some((reference, label)) => {
                found.push(PassageRange {
                    start: at,
                    end: at + label.len(),
                    reference: *reference,
                });
                at += label.len();
            }
            None => at += '\u{201c}'.len_utf8(),
        }
    }
    found
}

/// The text with each passage replaced.
pub fn replace_passages(
    text: &str,
    references: &[Reference],
    replace: impl Fn(&PassageReference) -> String,
) -> String {
    replace_passages_and_words(text, references, replace, str::to_owned)
}

/// The text with each passage replaced, and everything around them too.
pub fn replace_passages_and_words(
    text: &str,
    references: &[Reference],
    replace: impl Fn(&PassageReference) -> String,
    words: impl Fn(&str) -> String,
) -> String {
    let mut out = String::new();
    let mut at = 0;
    for range in find_passages(text, references) {
        out.push_str(&words(&text[at..range.start]));
        if let Some(passage) = passage_of(&references[range.reference]) {
            out.push_str(&replace(passage));
        }
        at = range.end;
    }
    out.push_str(&words(&text[at..]));
    out
}

/// A passage as the agent reads it, with the comment after it. It can't close its own tag early.
pub fn quote_passage(passage: &PassageReference) -> String {
    let text = re!(r"</?quote>").replace_all(&passage.text, "");
    match &passage.note {
        None => format!("<quote>{text}</quote>"),
        Some(note) => format!("<quote>{text}</quote> {note}"),
    }
}

fn with_note(text: &str, note: &Option<String>) -> String {
    match note {
        None => format!("\u{201c}{text}\u{201d}"),
        Some(note) => format!("\u{201c}{text}\u{201d} {note}"),
    }
}

/// A sent prompt as it is drawn: a short passage, then the whole comment. What find in chat looks through.
pub fn drawn_prompt(text: &str, references: &[Reference]) -> String {
    replace_passages(text, references, |passage| {
        with_note(&short_passage(&passage.text, SHORT), &passage.note)
    })
}

/// A sent prompt to copy or quote elsewhere, with its passages whole.
pub fn plain_prompt(text: &str, references: &[Reference]) -> String {
    replace_passages(text, references, |passage| {
        with_note(&passage.text, &passage.note)
    })
}

/// The references an edited prompt still has. A passage taken out of the text is gone; one whose comment was rewritten
/// stays, the comment now part of the text.
pub fn references_after_edit(text: &str, references: &[Reference]) -> Vec<Reference> {
    let kept = references.iter().filter_map(|reference| {
        let Some(passage) = passage_of(reference) else {
            return Some(reference.clone());
        };
        if text.contains(&passage.label) {
            return Some(reference.clone());
        }
        let close = passage_parts(passage).0;
        let end = passage.label[close..]
            .chars()
            .next()
            .map_or(close, |mark| close + mark.len_utf8());
        let quoted = &passage.label[..end];
        text.contains(quoted).then(|| {
            PassageReference {
                text: passage.text.clone(),
                note: None,
                label: quoted.to_owned(),
            }
            .into()
        })
    });
    kept.collect()
}

/// A part of a text, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

/// A selection that ends inside a pill, moved out of it: on in the direction it was going, so the arrow keys pass a
/// pill and take it whole. `None` when it's fine as it is.
pub fn outside_passages(ranges: &[Span], before: Span, now: Span) -> Option<Span> {
    let step = |at: usize, from: usize| {
        let Some(inside) = ranges
            .iter()
            .find(|range| at > range.start && at < range.end)
        else {
            return at;
        };
        let back = if at == from {
            at - inside.start < inside.end - at
        } else {
            at < from
        };
        if back { inside.start } else { inside.end }
    };
    let start = step(now.start, before.start);
    let end = if now.start == now.end {
        start
    } else {
        step(now.end, before.end)
    };
    (start != now.start || end != now.end).then(|| Span {
        start,
        end: start.max(end),
    })
}

/// What is left of a pill that an edit only cut into, in the text after it. A pill goes as one, so the rest goes too.
pub fn passage_remains(
    before: &str,
    after: &str,
    ranges: &[PassageRange],
    references: &[Reference],
) -> Option<Span> {
    if ranges.is_empty() {
        return None;
    }
    let same = |pairs: &mut dyn Iterator<Item = (char, char)>, most: usize| {
        let mut length = 0;
        for (a, _) in pairs.take_while(|(a, b)| a == b) {
            if length + a.len_utf8() > most {
                break;
            }
            length += a.len_utf8();
        }
        length
    };
    let shorter = before.len().min(after.len());
    let from = same(&mut before.chars().zip(after.chars()), shorter);
    let tail = same(
        &mut before.chars().rev().zip(after.chars().rev()),
        shorter - from,
    );
    let to = before.len() - tail;
    let cut: Vec<_> = ranges
        .iter()
        .filter(|range| from < range.end && to > range.start)
        .collect();
    let whole = cut
        .iter()
        .filter(|range| from <= range.start && to >= range.end)
        .count();
    let named: Vec<Reference> = ranges
        .iter()
        .filter_map(|range| references.get(range.reference).cloned())
        .collect();
    if cut.len() == whole || find_passages(after, &named).len() >= ranges.len() - whole {
        return None;
    }
    // Nothing typed over it is lost: only the ends that stuck out go.
    if after.len() - tail > from {
        return None;
    }
    let (first, last) = (cut.first()?, cut.last()?);
    Some(Span {
        start: from.min(first.start),
        end: from + last.end.saturating_sub(to),
    })
}
