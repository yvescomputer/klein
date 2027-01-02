//! The demo's chat list made by hand, to try the tool on something that is almost right:
//!   cargo run -p klein-parity --example sidebar -- <ref-dir> --part chat --state navigation --region 0,0,280,900

use hayai::*;
use klein_look::{Type, icon, icons, mix, tokens, words};
use klein_parity::Stage;

/// What to get wrong, so that a test can see it found.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Slip {
    None,
    /// The rows under "Chats" stand lower.
    Lower(f32),
    /// "Done" is missing.
    NoDone,
    /// Read titles are as strong as unread ones.
    Bold,
    /// States have the colour of the lines under them.
    Grey,
    /// "Search chats" is called "Search".
    Name,
    /// The chosen row is this much narrower.
    Narrow(f32),
    /// The filter has the icon of the search.
    Icon,
}

fn head(name: &'static str) -> El {
    row().h(28.0).pad_each(12.0, 4.0, 0.0, 0.0).align(Align::Start).child(words(name, Type::new(12.5, 20.0).body()).color(|| tokens().muted))
}

fn button(name: &'static str, label: &'static str, with: El) -> El {
    row().h(30.0).pad(12.0, 5.0).gap(10.0).align(Align::Center).role(Role::Button).label(label).on_click(|| ())
        .children([with.color(|| tokens().secondary), words(name, Type::new(13.5, 20.0)).color(|| tokens().foreground)])
}

type State = Option<(&'static str, fn() -> Color)>;

/// A chat: its title, its state with the colour of it, and the line under them.
fn chat(title: &'static str, state: State, line: Option<&'static str>, chosen: bool, slip: Slip) -> El {
    let unread = state.is_some() || title.starts_with("Composer");
    let strong = unread || slip == Slip::Bold;
    // What does not fit fades out over the last 16 points.
    let fading = |el: El, wide: bool| col().grow().min_w(0.0).clip().child(el.one_line().ellipsis(Ellipsis::None)).fade_edges(0.0, if wide { 16.0 } else { 0.0 }, 0.0, 0.0);
    let title_el = words(title, Type::UI.weight(if strong { 500.0 } else { 400.0 })).color(move || if unread { tokens().foreground } else { mix(tokens().foreground, 0.46, tokens().muted) });
    let mut top = vec![fading(title_el, title.starts_with("Add") || title.starts_with("Reconnect"))];
    if let Some((says, color)) = state {
        top.push(words(says, Type::new(12.5, 20.0).body()).color(move || if slip == Slip::Grey { tokens().muted } else { color() }));
    }
    let mut all = vec![row().h(20.0).gap(if state.is_some() { 4.0 } else { 0.0 }).children(top)];
    if let Some(l) = line {
        let color = move || if chosen { tokens().secondary } else { tokens().muted };
        all.push(row().h(18.0).children([fading(words(l, Type::META).color(color), l.starts_with("stream"))]));
    }
    // The title reaches 4 points into the gap or the edge.
    let right = if state.is_some() { 12.0 } else { 8.0 };
    let el = col().h(if line.is_some() { 50.0 } else { 30.0 }).pad_each(12.0, 5.0, right, 5.0).gap(1.0).radius(8.0).role(Role::Tab).selected(chosen).label(format!("{title}{}{}", state.map_or("", |s| s.0), line.unwrap_or_default())).on_click(|| ()).children(all);
    if let (true, Slip::Narrow(by)) = (chosen, slip) { el.w(264.0 - by).align_self(Align::Start) } else { el }.bg(move || if chosen { tokens().sidebar_selected } else { Color::CLEAR })
}

fn group(name: &'static str, rows: Vec<El>) -> El {
    col().children([head(name), col().role(Role::TabList).label(name).children(rows)])
}

pub fn sidebar(slip: Slip) -> El {
    klein_look::install();
    let state = |name, color: fn() -> Color| Some((name, color));
    let filter = if slip == Slip::Icon { icons::SEARCH } else { icons::LIST_FILTER };
    let search = col().child(button("Search", if slip == Slip::Name { "Search" } else { "Search chats" }, icon(icons::SEARCH, 16.0)))
        .child(row().center().size(24.0, 24.0).pin(None, Some(3.0), Some(6.0), None).role(Role::Button).label("Filter chats").on_click(|| ()).child(icon(filter, 14.0).color(|| tokens().secondary)));
    let needs = group("Needs you", vec![
        chat("Add retry logic to the fetch helper", state("Approval", || tokens().amber), Some("pnpm vitest run --reporter dot"), true, slip),
        chat("Plan the settings sync", state("Question", || tokens().amber), Some("Where should settings sync to?"), false, slip),
        chat("Windows shim spawning", state("Failed", || tokens().rose), Some("stream disconnected before the turn completed"), false, slip),
    ]);
    let done = group("Done", vec![chat("Composer morph timing", None, None, false, slip)]);
    let chats = group("Chats", ["Reconnect cursor after a dropped socket", "Why does the sidebar scroll jump?", "Pearl input focus ring"].map(|t| chat(t, None, None, false, slip)).into());
    let lower = if let Slip::Lower(by) = slip { by } else { 0.0 };
    let projects = row().h(30.0).pad(12.0, 5.0).align(Align::Center).role(Role::Button).label("Projects2").on_click(|| ()).children([
        words("Projects", Type::new(13.5, 20.0)).color(|| tokens().muted).grow(), words("2", Type::new(12.5, 20.0)).color(|| tokens().muted),
    ]);
    let list = col().size(280.0, 900.0).role(Role::Group).label("Chats").children([
        col().h(48.0),
        col().h(70.0).pad(8.0, 0.0).children([button("New chat", "New chat", icon(icons::SQUARE_PEN, 16.0)), search]),
        col().grow().pad(8.0, 0.0).gap(14.0).children([needs, if slip == Slip::NoDone { col().h(58.0) } else { done }, chats.offset(move || (0.0, lower))]),
        col().h(46.0).pad_each(8.0, 6.0, 8.0, 10.0).child(projects),
    ]);
    let toggle = row().center().size(28.0, 28.0).pin(Some(14.0), Some(10.0), None, None).role(Role::Button).label("Sidebar").on_click(|| ()).child(icon(icons::PANEL_LEFT, 16.0).color(|| tokens().muted));
    row().fill().bg(|| tokens().background).children([list, toggle])
}

#[allow(dead_code)]
fn main() -> std::process::ExitCode {
    klein_parity::main(|_: &Stage| sidebar(Slip::None))
}
