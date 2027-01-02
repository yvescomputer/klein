//! `palette-rank.ts`: how well a query fits a row of the command palette, and how the rows group into sections.

use indexmap::IndexMap;
use std::collections::HashSet;

use crate::js::{self, is_letter_or_number};

/// A palette row, as far as ranking reads it.
pub trait Rankable {
    fn group(&self) -> &str;
    fn label(&self) -> &str;
    /// Extra text to match at a lower weight, such as the chat's project.
    fn keywords(&self) -> &str {
        ""
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PaletteSection<T> {
    pub group: String,
    pub items: Vec<T>,
    /// Rows matched but not shown, so the section can say how many.
    pub more: usize,
}

/// Rows shown per section; the command list is short and always shown whole.
pub const SECTION_LIMIT: usize = 12;
const UNCAPPED: &str = "Commands";

/// Whether a word starts after this character.
fn starts_word(before: Option<char>) -> bool {
    // TypeScript looked at half of a letter outside the basic plane, which is none.
    before.is_none_or(|before| before.len_utf16() == 2 || !is_letter_or_number(before))
}

/// Whether `term` is spelled by letters of `text` that each start a word or follow the previous matched letter: "nc" fits
/// "New chat", "ocha" fits "Open chat", but "new" doesn't fit "What's in our latest commit".
fn initials(term: &str, text: &str) -> bool {
    let (term, text): (Vec<char>, Vec<char>) = (term.chars().collect(), text.chars().collect());
    fn walk(
        term: &[char],
        text: &[char],
        from: usize,
        whole: bool,
        failed: &mut HashSet<(usize, usize)>,
    ) -> bool {
        let Some((letter, rest)) = term.split_first() else {
            return true;
        };
        if failed.contains(&(rest.len(), from)) {
            return false;
        }
        let fits = |at: usize| {
            (!whole && at == from) || starts_word(at.checked_sub(1).map(|before| text[before]))
        };
        for at in from..text.len() {
            if text[at] == *letter && fits(at) && walk(rest, text, at + 1, false, failed) {
                return true;
            }
        }
        failed.insert((rest.len(), from));
        false
    }
    walk(&term, &text, 0, true, &mut HashSet::new())
}

/// How well one search term fits `text`, in tiers so a better kind of match always wins: the whole text, a prefix, a
/// word's start, anywhere inside, then a word-initial spelling. Within a tier, earlier and shorter text ranks higher. 0
/// means no match; scattered letters don't count.
pub fn term_score(term: &str, text: &str) -> f64 {
    let (needle, haystack) = (term.to_lowercase(), text.to_lowercase());
    if needle.is_empty() {
        return 1.0;
    }
    if haystack.is_empty() {
        return 0.0;
    }
    if haystack == needle {
        return 5_000.0;
    }
    let length = js::length(&haystack).min(400) as f64;
    let less = |byte: usize| (js::units_at(&haystack, byte) * 4).min(400) as f64 + length;
    if haystack.starts_with(&needle) {
        return 4_000.0 - less(0);
    }
    let mut first = None;
    for (at, _) in haystack
        .char_indices()
        .filter(|(at, _)| haystack[*at..].starts_with(&needle))
    {
        if starts_word(haystack[..at].chars().next_back()) {
            return 3_000.0 - less(at);
        }
        first = first.or(Some(at));
    }
    match first {
        Some(at) => 2_000.0 - less(at),
        None if initials(&needle, &haystack) => 1_000.0 - less(0),
        None => 0.0,
    }
}

/// A row's score for a whole query: every space-separated term has to match the label or the keywords, so "klein fix"
/// finds klein's chats about a fix. A keyword match counts a tier below the same match in the label.
pub fn palette_score(query: &str, row: &impl Rankable) -> f64 {
    let terms: Vec<&str> = query
        .split(js::is_space)
        .filter(|term| !term.is_empty())
        .collect();
    if terms.is_empty() {
        return 1.0;
    }
    let mut total = 0.0;
    for term in &terms {
        // Capped at the prefix tier first, so an exact keyword can't outrank a label that starts with the term.
        let keyword = term_score(term, row.keywords()).min(4_000.0) - 1_000.0;
        let value = term_score(term, row.label()).max(keyword);
        if value <= 0.0 {
            return 0.0;
        }
        total += value;
    }
    total / terms.len() as f64
}

/// The rows to show, one section per group so each heading appears once. With nothing typed the caller's order stands;
/// with a query, sections are ordered by their best row and rows by score.
pub fn rank_palette<T: Rankable>(rows: Vec<T>, query: &str) -> Vec<PaletteSection<T>> {
    let typed = !js::is_blank(query);
    let mut groups: IndexMap<String, Vec<(f64, T)>> = IndexMap::new();
    for row in rows {
        let value = palette_score(query, &row);
        if value > 0.0 {
            groups
                .entry(row.group().to_owned())
                .or_default()
                .push((value, row));
        }
    }
    let mut ordered: Vec<(String, Vec<(f64, T)>)> = groups.into_iter().collect();
    if typed {
        for (_, list) in &mut ordered {
            list.sort_by(|(a, _), (b, _)| b.total_cmp(a));
        }
        ordered.sort_by(|(_, a), (_, b)| b[0].0.total_cmp(&a[0].0));
    }
    let section = |(group, list): (String, Vec<(f64, T)>)| {
        let limit = if group == UNCAPPED {
            usize::MAX
        } else {
            SECTION_LIMIT
        };
        let more = list.len().saturating_sub(limit);
        PaletteSection {
            group,
            items: list.into_iter().take(limit).map(|(_, row)| row).collect(),
            more,
        }
    };
    ordered.into_iter().map(section).collect()
}

/// A line without Markdown's markers.
fn without_markers(text: &str) -> String {
    let text: String = text
        .chars()
        .filter(|char| !matches!(char, '*' | '`' | '#' | '>'))
        .collect();
    let words = text
        .split(js::is_space)
        .map(|word| word.trim_matches('_'))
        .filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join(" ")
}

/// A content hit's snippet as a one-line hint: Markdown markers dropped, and started a few words before the match so the
/// hint's ellipsis can't cut it off.
pub fn hit_hint(snippet: &str, query: &str) -> String {
    let text = without_markers(snippet);
    let lower = text.to_lowercase();
    let Some(at) = lower
        .find(&without_markers(query).to_lowercase())
        .map(|at| js::units_at(&lower, at))
    else {
        return text;
    };
    if at <= 16 {
        return text;
    }
    // Back up to the first word that starts within a dozen characters of the match.
    let near = js::byte_at(&text, at - 13);
    let found = js::byte_at(&text, at);
    let from = text[near..]
        .find(' ')
        .map(|space| near + space)
        .filter(|space| *space < found);
    format!("\u{2026}{}", &text[from.map_or(found, |space| space + 1)..])
}
