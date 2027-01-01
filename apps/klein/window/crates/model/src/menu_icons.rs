//! `menu-icons.ts`: one picture per action, wherever it is offered: a row's menu, a project's menu, search. Matched on
//! the words people see, so a new item that reuses a verb gets its icon without asking.

use regex::{Regex, RegexBuilder};
use std::sync::OnceLock;

/// The words an action starts with, and its icon by the name it has in `icons/index.ts`.
const ACTIONS: &[(&str, &str)] = &[
    (r"^new chat", "SquarePen"),
    (r"^(new group|new folder)", "FolderPlus"),
    (r"^remove project", "FolderMinus"),
    (r"^(delete|remove|clean up)", "Trash2"),
    (r"^unpin", "PinOff"),
    (r"^pin", "Pin"),
    (r"^(rename|edit)", "Pencil"),
    (r"^archive", "Archive"),
    (r"^snooze", "Clock3"),
    (r"^(reopen|wake)", "Undo2"),
    (r"^stop", "CircleStop"),
    (r"^(close|quit|revoke)", "X"),
    (r"^tell me", "Bell"),
    (r"^(move or fork|show transfer)", "MonitorSmartphone"),
    (r"^fork", "GitFork"),
    (r"^(move to top level|bring to front)", "ArrowUpToLine"),
    (r"^move up", "ArrowUp"),
    (r"^move down", "ArrowDown"),
    (r"^move tab left", "ArrowLeft"),
    (r"^move tab right", "ArrowRight"),
    (r"^expand", "Maximize2"),
    (r"^collapse", "Minimize2"),
    (r"^regroup", "Shuffle"),
    (r"^(stack|unstack)", "Layers"),
    (r"^keep open", "Pin"),
    (r"^project settings", "FolderCog"),
    (r"^import", "Download"),
    (r"^(changes|review)", "GitCompare"),
    (r"^checklist", "ListChecks"),
    (r"^(run|open terminal)", "Terminal"),
    (r"^(open in your browser|browser)", "Globe"),
    (r"^open in ", "CodeXml"),
    (r"^open with", "ExternalLink"),
    (r"^(open folder|show in|files|browse)", "FolderOpen"),
    (r"^no project", "MessageSquare"),
    (r"^open chat", "MessagesSquare"),
    (r"^open the audit log", "FileText"),
    (r"^(copy|duplicate)", "Copy"),
    (r"^find", "Search"),
    (r"^(always allow|allow)", "ShieldCheck"),
    (r"^(update|reload|restart|reconnect)", "RefreshCw"),
    (r"^(manage connections|machine details)", "Network"),
    (r"^(switch to|this computer|computer)", "Monitor"),
    (r"^(connect mobile|mobile access)", "Smartphone"),
    (r"^(show|hide) sidebar", "PanelLeft"),
    (r"^interface", "LayoutTemplate"),
    (r"^settings", "Settings"),
    (r"^help", "CircleHelp"),
    (r"^usage", "Gauge"),
    (r"^klein mcp", "Plug"),
    (r"^change background", "Image"),
    (r"^save preset", "Palette"),
    (r"^install the cli", "Terminal"),
    (r"^show welcome", "BookOpen"),
    (r"^ask a side question", "MessageCircleQuestion"),
    (r"^go to next", "ArrowRight"),
    (r"^document", "FileText"),
    (r"^open$", "AppWindow"),
    (r"^show it on", "AppWindow"),
];

/// The editors with a logo of their own, by the names in `shared/editors.ts`.
pub const EDITOR_LOGOS: &[&str] = &[
    "Cursor",
    "Neovim",
    "VS Code",
    "VS Code Insiders",
    "VSCodium",
    "Zed",
    "Windsurf",
    "Sublime Text",
    "Vim",
    "Helix",
    "Emacs",
    "IntelliJ IDEA",
    "WebStorm",
    "PyCharm",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionIcon {
    Klein(&'static str),
    /// The logo of the editor an action opens.
    Editor(&'static str),
}

fn actions() -> &'static [(Regex, &'static str)] {
    static READ: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let read = |(words, icon): &(&str, &'static str)| {
        (
            RegexBuilder::new(words)
                .case_insensitive(true)
                .build()
                .expect("the patterns above are valid"),
            *icon,
        )
    };
    READ.get_or_init(|| ACTIONS.iter().map(read).collect())
}

/// The picture for an action, from its label; `None` when it is a choice rather than an action.
pub fn action_icon(label: &str) -> Option<ActionIcon> {
    let app = label
        .get(..8)
        .filter(|verb| verb.eq_ignore_ascii_case("open in "))
        .map(|_| &label[8..]);
    if let Some(name) = app.and_then(|app| EDITOR_LOGOS.iter().find(|name| **name == app)) {
        return Some(ActionIcon::Editor(name));
    }
    actions()
        .iter()
        .find(|(words, _)| words.is_match(label))
        .map(|(_, icon)| ActionIcon::Klein(icon))
}

/// Search mixes chats with commands, so each row says which it is.
pub fn search_icon(group: &str, label: &str) -> ActionIcon {
    ActionIcon::Klein(match group {
        "Commands" => return action_icon(label).unwrap_or(ActionIcon::Klein("Check")),
        "Computers" => "Monitor",
        "Presets" => "Palette",
        "Projects" | "Removed projects" => "Folder",
        "Settings" => "Settings",
        "Recently closed" => "RotateCcw",
        _ => "MessageSquare",
    })
}
