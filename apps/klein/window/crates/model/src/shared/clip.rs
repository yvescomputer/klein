//! `shared/clip.ts`.

use crate::js;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Split<'a> {
    pub head: &'a str,
    pub tail: &'a str,
    pub hidden_lines: usize,
}

/// The start and end of a long tool output, and how many lines fell between them: the end is where test summaries and
/// errors are. Cuts snap to line breaks when one is near. `None` when the text fits. `head` and `tail` count UTF-16
/// units.
pub fn split_middle(text: &str, head: usize, tail: usize) -> Option<Split<'_>> {
    let length = js::length(text);
    if length <= head + tail {
        return None;
    }
    let end = js::byte_at(text, head);
    let cut = text[..end + usize::from(text[end..].starts_with('\n'))]
        .rfind('\n')
        .filter(|cut| js::units_at(text, *cut) * 2 >= head)
        .unwrap_or(end);
    let start = js::byte_at(text, length - tail);
    let resume = text[start..]
        .find('\n')
        .map(|at| start + at)
        .filter(|at| js::units_at(text, *at) * 2 + tail <= length * 2)
        .map_or(start, |at| at + 1);
    let middle = &text[cut..resume.max(cut)];
    let middle = middle.strip_prefix('\n').unwrap_or(middle);
    let middle = middle.strip_suffix('\n').unwrap_or(middle);
    Some(Split {
        head: &text[..cut],
        tail: &text[resume..],
        hidden_lines: if middle.is_empty() {
            0
        } else {
            middle.split('\n').count()
        },
    })
}

/// `split_middle` as one string, with a marker where the middle was.
pub fn clip_middle(text: &str, head: usize, tail: usize) -> String {
    let Some(split) = split_middle(text, head, tail) else {
        return text.to_owned();
    };
    let lines = if split.hidden_lines == 1 {
        "1 line".to_owned()
    } else {
        format!("{} lines", split.hidden_lines)
    };
    format!(
        "{}\n\u{2026} {lines} hidden \u{2026}\n{}",
        split.head, split.tail
    )
}
