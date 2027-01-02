//! Klein's own icons. What they look like is in `src/renderer/icons`, with the rules for new ones; `tools/generate.mjs`
//! brings them here.

pub use crate::generated::icons::*;
use crate::generated::actions::{ACTIONS, GROUPS};
use crate::marks::editor_icon;
use hayai::El;
use std::fmt::Write;

/// Up to six paths on a 24 grid, back to front.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Icon {
    pub name: &'static str,
    /// Filled at low strength: the body of the thing.
    pub tint: &'static str,
    /// A line further back, at half strength.
    pub quiet: &'static str,
    /// Quiet detail from 14 px up.
    pub fine: &'static str,
    /// Quiet detail from 18 px up.
    pub rich: &'static str,
    /// The line.
    pub line: &'static str,
    /// Solid: eyes, lights, points.
    pub dot: &'static str,
    /// Degrees to turn it about its centre.
    pub turn: f32,
    /// Mirrored left to right.
    pub flip: bool,
}

/// Small icons take a slightly finer line, so it doesn't fill them in.
pub fn line_width(size: f32) -> f32 {
    match size {
        s if s <= 12.0 => 1.25,
        s if s <= 15.0 => 1.35,
        s if s <= 24.0 => 1.5,
        s => 1.5 + (s - 24.0) * 0.02,
    }
}

impl Icon {
    pub(crate) const NONE: Icon = Icon { name: "", tint: "", quiet: "", fine: "", rich: "", line: "", dot: "", turn: 0.0, flip: false };

    /// As an svg of one colour. `size` is the one it is asked for in, which decides its line and detail, and `shown` the one
    /// the stylesheet then gives it. The line keeps its width in pixels at any size. `filled`: the tint fills in, for
    /// what is chosen or starred.
    pub fn svg(&self, size: f32, shown: f32, filled: bool) -> String {
        let mut s = format!(
            r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round"><g transform=""#,
            line_width(size) * 24.0 / shown,
        );
        if self.turn != 0.0 {
            _ = write!(s, "rotate({} 12 12) ", self.turn);
        }
        if self.flip {
            s.push_str("matrix(-1 0 0 1 24 0)");
        }
        s.push_str(r#"">"#);
        const SOLID: &str = r#"fill="currentColor" stroke="none""#;
        const QUIET: &str = r#"stroke-opacity="0.55""#;
        let tint = if filled { SOLID } else { r#"fill="currentColor" fill-opacity="0.16" stroke="none""# };
        for (d, from, look) in [(self.tint, 0.0, tint), (self.quiet, 0.0, QUIET), (self.fine, 14.0, QUIET), (self.rich, 18.0, QUIET), (self.line, 0.0, ""), (self.dot, 0.0, SOLID)] {
            if !d.is_empty() && size >= from {
                _ = write!(s, r#"<path {look} d="{d}"/>"#);
            }
        }
        s + "</g></svg>"
    }
}

/// An icon, `size` logical pixels wide. Its colour is set like that of text.
pub fn icon(i: Icon, size: f32) -> El {
    icon_shown(i, size, size)
}
/// An icon asked for in one size and shown in another by the stylesheet, such as a 12 px icon in a 14 px box.
pub fn icon_shown(i: Icon, size: f32, shown: f32) -> El {
    hayai::icon(&i.svg(size, shown, false)).size(shown, shown)
}
/// An icon with its body filled in: chosen, starred.
pub fn icon_filled(i: Icon, size: f32) -> El {
    hayai::icon(&i.svg(size, size, true)).size(size, size)
}

/// By the name in the TypeScript ("SquarePen").
pub fn by_name(name: &str) -> Option<Icon> {
    ALL.iter().find(|i| i.0 == name).map(|i| i.1)
}

// ---- Which icon an action has ----

/// What stands beside an action.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ActionIcon {
    Icon(Icon),
    /// The logo of the editor it opens, by its name.
    Editor(&'static str),
}
impl ActionIcon {
    pub fn el(self, size: f32) -> El {
        match self {
            ActionIcon::Icon(i) => icon(i, size),
            ActionIcon::Editor(name) => editor_icon(name, size).expect("only known editors get here"),
        }
    }
}

fn after<'a>(label: &'a str, start: &str) -> Option<&'a str> {
    label.get(..start.len()).filter(|s| s.eq_ignore_ascii_case(start)).map(|_| &label[start.len()..])
}

/// The picture for an action, from its label; None when it is a choice rather than an action.
pub fn action_icon(label: &str) -> Option<ActionIcon> {
    if let Some(name) = after(label, "open in ").and_then(crate::marks::known_editor) {
        return Some(ActionIcon::Editor(name));
    }
    let fits = |words: &[&str], whole: bool| words.iter().any(|w| after(label, w).is_some_and(|rest| !whole || rest.is_empty()));
    ACTIONS.iter().find(|(words, whole, _)| fits(words, *whole)).map(|a| ActionIcon::Icon(a.2))
}

/// Search mixes chats with commands, so each row says which it is.
pub fn search_icon(group: &str, label: &str) -> ActionIcon {
    if group == "Commands" {
        return action_icon(label).unwrap_or(ActionIcon::Icon(CHECK));
    }
    ActionIcon::Icon(GROUPS.iter().find(|g| g.0 == group).map_or(MESSAGE_SQUARE, |g| g.1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detail_comes_with_size() {
        let paths = |size| SQUARE_PEN.svg(size, size, false).matches("<path").count();
        assert!(paths(18.0) > paths(12.0));
        assert!(SQUARE_PEN.svg(16.0, 16.0, false).contains(r#"stroke-width="2.25""#));
        assert!(CHEVRON_RIGHT.svg(12.0, 12.0, false).contains("rotate(-90 12 12)"));
        assert_eq!(by_name("LoaderCircle"), Some(LOADER2));
    }

    #[test]
    fn actions_find_their_icon_by_their_words() {
        let is = |label: &str| action_icon(label);
        assert_eq!(is("New chat"), Some(ActionIcon::Icon(SQUARE_PEN)));
        assert_eq!(is("Remove project"), Some(ActionIcon::Icon(FOLDER_MINUS)));
        assert_eq!(is("Remove"), Some(ActionIcon::Icon(TRASH2)));
        assert_eq!(is("Open in Zed"), Some(ActionIcon::Editor("Zed")));
        assert_eq!(is("Open in Ed"), Some(ActionIcon::Icon(CODE_XML)));
        assert_eq!(is("Hide sidebar"), Some(ActionIcon::Icon(PANEL_LEFT)));
        assert_eq!(is("Open"), Some(ActionIcon::Icon(APP_WINDOW)));
        assert_eq!(is("Opener"), None);
        assert_eq!(is("Última semana"), None);
        assert_eq!(search_icon("Computers", "x"), ActionIcon::Icon(MONITOR));
        assert_eq!(search_icon("Chats", "x"), ActionIcon::Icon(MESSAGE_SQUARE));
    }
}
