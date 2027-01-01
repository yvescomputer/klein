//! `shared/search-snippet.ts`.

use crate::js;

/// A message's match with a little room either side, on one line, ellipsed where cut. Search lists it, and opening the
/// result finds the message by it. `at` and `length` count UTF-16 units, as the service does.
pub fn search_snippet(text: &str, at: usize, length: usize) -> String {
    let all = js::length(text);
    let start = at.saturating_sub(36);
    let end = all.min(at + length + 84);
    let body = js::one_line(&text[js::byte_at(text, start)..js::byte_at(text, end)]);
    format!(
        "{}{body}{}",
        if start > 0 { "\u{2026}" } else { "" },
        if end < all { "\u{2026}" } else { "" }
    )
}
