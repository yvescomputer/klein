//! Reads Hayai's tree and picture.

use crate::seen::*;
use hayai::{Rect, Role, testing::{Found, TestApp}};

/// The ARIA role that says the same, or nothing for what people are not told about.
pub fn role(r: Role) -> &'static str {
    match r {
        Role::Button | Role::Toggle => "button",
        Role::Link => "link",
        Role::Checkbox => "checkbox",
        Role::Radio => "radio",
        Role::RadioGroup => "radiogroup",
        Role::Switch => "switch",
        Role::Slider => "slider",
        Role::SpinButton => "spinbutton",
        Role::Progress => "progressbar",
        Role::TextInput => "textbox",
        Role::ComboBox => "combobox",
        Role::List => "list",
        Role::ListItem => "listitem",
        Role::ListBox => "listbox",
        Role::ListBoxOption => "option",
        Role::Tree => "tree",
        Role::TreeItem => "treeitem",
        Role::Tab => "tab",
        Role::TabList => "tablist",
        Role::TabPanel => "tabpanel",
        Role::Toolbar => "toolbar",
        Role::MenuBar => "menubar",
        Role::Menu => "menu",
        Role::MenuItem => "menuitem",
        Role::MenuItemCheckbox => "menuitemcheckbox",
        Role::MenuItemRadio => "menuitemradio",
        Role::Dialog => "dialog",
        Role::AlertDialog => "alertdialog",
        Role::Alert => "alert",
        Role::Status => "status",
        Role::Tooltip => "tooltip",
        Role::Image => "img",
        Role::Table => "table",
        Role::Row => "row",
        Role::Cell => "cell",
        Role::ColumnHeader => "columnheader",
        Role::Separator => "separator",
        Role::Heading => "heading",
        Role::Region => "region",
        Role::Group | Role::Label | Role::Paragraph => "group",
        Role::None | Role::ScrollArea | Role::Window => "",
    }
}

pub fn shot(app: &mut TestApp, size: (f32, f32)) -> Shot {
    let picture = app.picture();
    let window = Rect { x: 0.0, y: 0.0, w: size.0, h: size.1 };
    let all = app.elements();
    let mut items = vec![];
    // The scroll areas around the element at hand, by depth: they cut off what is outside.
    let mut clips: Vec<(usize, Rect)> = vec![];
    for (i, f) in all.iter().enumerate() {
        let r = app.on_screen(f.el);
        clips.retain(|c| c.0 < f.depth);
        let seen = cut(r, clips.last().map_or(window, |c| c.1));
        if matches!(f.role, Role::ScrollArea | Role::List | Role::ListBox) {
            clips.push((f.depth, seen));
        }
        let leaf = all.get(i + 1).is_none_or(|n| n.depth <= f.depth);
        let item = |kind, name: &str| Item {
            kind, role: role(f.role).into(), name: name.into(), holes: vec![], rect: r, seen, ink: seen, others: vec![], class: String::new(),
            hidden: area(seen) < 1.0, covered: false, field: false, moving: false, css: None, labelled: false,
        };
        let is = app.semantics(f.el);
        let typed = is.text.as_ref().map(|t| t.text.as_str()).filter(|t| !t.trim().is_empty());
        if let Some(words) = f.text.as_deref().or(typed).filter(|t| !t.trim().is_empty()) {
            items.push(item(Kind::Text, words));
        }
        if is.hidden && crate::dom::is_control(role(f.role)) {
            // Only for the pointer, as what has `aria-hidden` and no role in Electron.
            continue;
        }
        if crate::dom::is_control(role(f.role)) || f.role == Role::ListItem {
            items.push(item(Kind::Control, &heard(app, &all, i)));
        } else if is.label.is_some() {
            items.push(item(Kind::Group, &f.name));
        } else if leaf && f.text.is_none() && typed.is_none() && r.w > 2.0 && r.h > 2.0 {
            items.push(item(Kind::Icon, ""));
        }
    }
    Shot { size, items, picture }
}

/// What the control at `at` is called, as Hayai tells it to the system: without what is hidden from people who listen, such as words
/// that are there only to be measured.
fn heard(app: &TestApp, all: &[Found], at: usize) -> String {
    let f = &all[at];
    let inner = inside(all, f);
    if app.semantics(f.el).label.is_some() || app.semantics(f.el).labelled_by.is_some() || f.text.is_some() || !inner.iter().any(|f| app.semantics(f.el).hidden) {
        return f.name.clone();
    }
    let (mut out, mut skip) = (vec![], None::<usize>);
    for f in inner {
        if skip.is_some_and(|depth| f.depth > depth) {
            continue;
        }
        let is = app.semantics(f.el);
        skip = (is.hidden || is.label.is_some()).then_some(f.depth);
        if !is.hidden {
            out.extend(is.label.clone().or_else(|| f.text.clone()));
        }
    }
    if out.is_empty() { f.name.clone() } else { out.join(" ") }
}

/// The elements in another one, which is not among them.
pub fn inside<'a>(all: &'a [Found], outer: &Found) -> &'a [Found] {
    let Some(at) = all.iter().position(|f| f.el == outer.el) else { return &[] };
    let rest = &all[at + 1..];
    &rest[..rest.iter().position(|f| f.depth <= outer.depth).unwrap_or(rest.len())]
}
