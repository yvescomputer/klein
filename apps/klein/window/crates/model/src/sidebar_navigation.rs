//! `sidebar-navigation.ts`: the keyboard in the sidebar's list.

/// Every visible list needs an entry point, even when the current chat is in another list, filtered out, or inside a
/// collapsed family.
pub fn tab_stop_id<'a>(rows: &'a [String], active_id: Option<&str>) -> Option<&'a str> {
    rows.iter()
        .find(|row| Some(row.as_str()) == active_id)
        .or(rows.first())
        .map(String::as_str)
}

/// A key pressed on a chat's row. `key` is named as a browser names it: "ArrowDown", "Enter", " ", "e".
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RowKey<'a> {
    pub key: &'a str,
    pub shift: bool,
    /// Alt, Ctrl or the system key is held.
    pub other_modifier: bool,
    /// Held down and repeating, or part of text being composed.
    pub repeat: bool,
}

/// Which single-letter actions a row has.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RowActions {
    pub archive: bool,
    pub snooze: bool,
    pub mark_unread: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowCommand {
    Archive,
    Snooze,
    MarkUnread,
    Next,
    Previous,
    First,
    Last,
    Open,
    /// Archive too, with the focus going to the row after it, or before.
    Close,
    /// The context menu, under the row.
    Menu,
}

/// Arrows and Home/End move focus along the list, Enter or Space opens the chat, Delete or E archives it, and Shift+F10
/// or the menu key opens its context menu. S snoozes and U marks unread when available.
pub fn row_command(pressed: RowKey, actions: RowActions) -> Option<RowCommand> {
    if !pressed.shift && !pressed.other_modifier && !pressed.repeat {
        match pressed.key.to_lowercase().as_str() {
            "e" if actions.archive => return Some(RowCommand::Archive),
            "s" if actions.snooze => return Some(RowCommand::Snooze),
            "u" if actions.mark_unread => return Some(RowCommand::MarkUnread),
            _ => {}
        }
    }
    Some(match pressed.key {
        "ArrowDown" => RowCommand::Next,
        "ArrowUp" => RowCommand::Previous,
        "Home" => RowCommand::First,
        "End" => RowCommand::Last,
        "Enter" | " " => RowCommand::Open,
        "Delete" => RowCommand::Close,
        "ContextMenu" => RowCommand::Menu,
        "F10" if pressed.shift => RowCommand::Menu,
        _ => return None,
    })
}

/// The row that takes the focus once the one at `index` leaves the list. `nested` tells which rows are drawn under
/// another: a filed parent takes those with it (`whole_family`). `None` when no row is left.
pub fn focus_after_triage(nested: &[bool], index: usize, whole_family: bool) -> Option<usize> {
    let next = (index + 1..nested.len()).find(|at| !whole_family || !nested[*at]);
    next.or(index.checked_sub(1))
        .filter(|_| index < nested.len())
}

/// The digit that opens each listed row with Ctrl or Command: 1 to 8 from the top, 9 on the last.
pub fn row_digit(index: usize, rows: usize) -> Option<usize> {
    match index {
        0..8 => Some(index + 1),
        _ => (index + 1 == rows).then_some(9),
    }
}
