//! Markdown, code, diffs, terminal colours and formulas as elements.

mod ansi;
mod code;
mod diff;
mod fonts;
pub mod found;
mod highlight;
mod html;
mod inline;
mod js;
mod lines;
mod markdown;
mod marked;
mod patch;
#[cfg(test)]
mod behaviour;
#[cfg(test)]
mod reference;
mod tex;
mod view;
mod wrap;

pub use diff::{ChangedFile, DiffLook, FileRow, FileStatus, MAX_ROWS, diff_in, diff_stat, diff_view, file_diff};
pub use highlight::{Highlighted, highlight, highlight_auto, known};
pub use lines::data_picture;
pub use markdown::{BlockCache, Html, escape_html, is_web, link_target, markdown_blocks, tame_html, without_codex_directives};
pub use ansi::{AnsiColor, AnsiSegment, AnsiStyle, ansi_text, parse_ansi};
pub use code::{Code, CodeLine, Tint, code_lines, code_text};
pub use patch::{DiffKind, DiffLine, parse_patch, patch_has_positions, patch_note, patch_search_text};
pub use lines::base64;
pub use view::{CodeTools, Hooks, Ink, Look, Viz, markdown};
