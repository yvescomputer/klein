//! Markdown as elements. Blocks and what is in them are kept by their place, so a reply that grows only changes its end.

use crate::{
    Html,
    code::{code_block, code_text},
    html::{Element, Node, is_block, parse},
    inline::{Inline, Mark, Piece, Setting, What, Wrap},
    lines::{Leaf, in_words, lines, mask},
    markdown::{BlockCache, markdown_blocks},
};
use hayai::*;
use klein_kit::{Bar, scrollbar_x};
use klein_look::{
    Lab, Tokens, Type,
    motion::{self, eased},
    scale, size, tokens,
};
use std::{cell::RefCell, rc::Rc};

/// The colours text comes in.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Ink {
    #[default]
    Text,
    Muted,
    Secondary,
    /// A task that is done.
    Done,
    Violet,
    Green,
    Amber,
    Blue,
    Teal,
    Rose,
    Slate,
    Orange,
    Black,
    /// A formula that could not be read.
    Error,
}
impl Ink {
    pub fn of(self, tokens: &Tokens) -> Color {
        match self {
            Ink::Text => tokens.foreground,
            Ink::Muted => tokens.muted,
            Ink::Secondary => tokens.secondary,
            Ink::Done => Lab::mix(tokens.exact.foreground, 0.62, tokens.exact.background).into(),
            Ink::Violet => tokens.violet,
            Ink::Green => tokens.green,
            Ink::Amber => tokens.amber,
            Ink::Blue => tokens.blue,
            Ink::Teal => tokens.teal,
            Ink::Rose => tokens.rose,
            Ink::Slate => tokens.slate,
            Ink::Orange => tokens.orange,
            Ink::Black => rgb(0x000000),
            Ink::Error => rgb(0xCC0000),
        }
    }
}

/// How the prose around everything else is set.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Look {
    pub ty: Type,
    pub ink: Ink,
}
impl Look {
    /// A reply.
    pub const REPLY: Look = Look { ty: Type::PROSE, ink: Ink::Text };
    /// What an agent says between its work.
    pub const NARRATION: Look = Look { ty: Type::UI.line(21.0), ink: Ink::Secondary };
    /// What it thinks.
    pub const THINKING: Look = Look { ty: Type::UI.line(21.0), ink: Ink::Muted };
}

/// A picture or page an agent made, shown in its reply.
#[derive(Clone, PartialEq, Debug)]
pub struct Viz {
    /// The `klein-viz:` address, or what was written when it is none.
    pub source: String,
    pub title: String,
    pub wide: bool,
}
impl Viz {
    /// What stands for it where it can't be shown.
    pub fn elsewhere(&self) -> String {
        format!("[{}: shown on the computer the chat runs on]", if self.title.is_empty() { "Visualization" } else { &self.title })
    }
}

/// What the buttons over a code block are about.
#[derive(Clone)]
pub struct CodeTools {
    /// The code as it is written.
    pub text: Rc<dyn Fn() -> String>,
    /// Whether long lines are broken. The button sets it.
    pub wrapped: Signal<bool>,
    /// Whether the pointer or the keyboard is on the block. Buttons that are on or just did something show anyway.
    pub near: Signal<bool>,
}

/// What a text needs others for. Everything left out is then not offered.
#[derive(Clone)]
pub struct Hooks {
    /// Opens a file, with its line or page after a `#`. Without it a link to a file is just its text.
    pub open_file: Option<Rc<dyn Fn(&str)>>,
    /// Shows what can be done with a file, at a place in the window.
    pub file_menu: Option<Rc<dyn Fn(&str, (f32, f32))>>,
    /// Opens a page on the web.
    pub open_web: Rc<dyn Fn(&str)>,
    /// Shows a picture large: its name and its `data:` address.
    pub view_image: Option<Rc<dyn Fn(&str, &str)>>,
    /// Shows a visualization; without it, words say where it can be seen.
    pub viz: Option<Rc<dyn Fn(&Viz) -> El>>,
    /// The buttons in the head of a code block, from the left.
    pub code_tools: Rc<dyn Fn(CodeTools) -> Vec<El>>,
    /// Told the title of the link the pointer is on, and where in the window that is.
    pub link_tip: Option<Rc<dyn Fn(Option<String>, (f32, f32))>>,
}
impl Default for Hooks {
    fn default() -> Hooks {
        Hooks {
            open_file: None, file_menu: None, open_web: Rc::new(|url| request(Request::OpenUrl(url.to_owned()))), view_image: None, viz: None,
            code_tools: Rc::new(crate::code::tools), link_tip: None,
        }
    }
}

pub(crate) struct Env {
    pub hooks: Hooks,
}

/// Where a block stands, which decides the room above it.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Within {
    Reply,
    Item,
    Quote,
    Details,
}

#[derive(Clone, PartialEq, Debug)]
enum Block {
    /// Text without an element of its own.
    Words(Vec<Node>),
    Element(Rc<Element>),
}

#[derive(Clone, PartialEq, Debug)]
struct Kid {
    block: Block,
    gap: f32,
    setting: Setting,
    /// The text is still being written, and this is its end.
    caret: bool,
}

impl Kid {
    fn tag(&self) -> &str {
        match &self.block {
            Block::Words(_) => "",
            Block::Element(element) if element.is("code-block") => "code",
            Block::Element(element) => &element.tag,
        }
    }
    fn children(&self) -> &[Node] {
        match &self.block {
            Block::Words(nodes) => nodes,
            Block::Element(element) => &element.children,
        }
    }
}

fn heading(tag: &str) -> bool {
    matches!(tag, "h1" | "h2" | "h3" | "h4")
}
fn framed(element: &Element) -> bool {
    element.is("code-block") || element.is("table-wrap") || element.tag == "pre"
}

fn gap(within: Within, before: Option<&Block>, block: &Block, size: f32) -> f32 {
    let tag = |block: &Block| match block {
        Block::Words(_) => String::new(),
        Block::Element(element) => element.tag.clone(),
    };
    let (own, last) = (tag(block), before.map(tag));
    // Margins next to each other become one.
    let rule = |tag: &str| if tag == "hr" { 24.0 } else { 0.0 };
    let (Some(before), Some(last)) = (before, last) else {
        return if within == Within::Item && matches!(own.as_str(), "ul" | "ol") { size * 0.3 } else { 0.0 };
    };
    let frame = |block: &Block| matches!(block, Block::Element(element) if framed(element));
    let gap = match within {
        // An element right after bare text is the first one, as far as the stylesheet can tell.
        _ if matches!(block, Block::Words(_)) => 0.0,
        Within::Item if matches!(own.as_str(), "ul" | "ol") => size * 0.3,
        Within::Item | Within::Quote if last.is_empty() => 0.0,
        Within::Item | Within::Quote => size * 0.6,
        Within::Details => size * 0.5,
        Within::Reply if frame(before) || frame(block) => 16.0,
        Within::Reply if heading(&last) => 8.0,
        Within::Reply if heading(&own) => 24.0,
        Within::Reply => 12.0,
    };
    gap.max(rule(&last)).max(rule(&own))
}

/// Splits what an element holds into blocks: text and what is in lines goes together.
fn kids(nodes: &[Node], within: Within, setting: Setting, caret: bool) -> Vec<Kid> {
    let mut blocks: Vec<Block> = Vec::new();
    let mut open = false;
    for node in nodes {
        match node {
            Node::Element(element) if is_block(&element.tag) => {
                blocks.push(Block::Element(element.clone()));
                open = false;
            }
            _ => match blocks.last_mut().filter(|_| open) {
                Some(Block::Words(words)) => words.push(node.clone()),
                _ if node.is_blank() => {}
                _ => {
                    blocks.push(Block::Words(vec![node.clone()]));
                    open = true;
                }
            },
        }
    }
    let gaps: Vec<f32> = (0..blocks.len()).map(|at| gap(within, at.checked_sub(1).map(|before| &blocks[before]), &blocks[at], setting.ty.size)).collect();
    let last = blocks.len().wrapping_sub(1);
    blocks.into_iter().zip(gaps).enumerate().map(|(at, (block, gap))| Kid { block, gap, setting, caret: caret && at == last }).collect()
}

fn flow(all: impl Fn() -> Vec<Kid> + 'static, env: &Rc<Env>) -> El {
    let env = env.clone();
    // A block that becomes another kind is made anew: a paragraph that turns out to be a table.
    let items = move || all().into_iter().enumerate().collect::<Vec<_>>();
    col().each(items, |(at, kid)| (*at, kid.tag().to_owned()), move |kid| {
        let kid = memo(move || kid.with(|kid| kid.1.clone()));
        let place = col().child(block(kid, &env));
        let gap = memo(move || kid.with(|kid| kid.gap));
        effect(move || _ = place.pad_each(0.0, gap.get(), 0.0, 0.0));
        place
    })
}

fn leaf(nodes: &[Node], setting: Setting, caret: bool, raw: bool) -> Leaf {
    let mut inline = Inline::read(nodes, raw, setting.ty.size);
    in_words(&mut inline, &setting);
    if caret {
        inline.pieces.push(Piece { what: What::Caret, look: Mark::PLAIN, link: None });
    }
    Leaf { inline: Rc::new(inline), setting }
}

fn heading_type(tag: &str, ty: Type) -> Option<Type> {
    let (size, line, weight, tracking) = match tag {
        "h1" => (18.0, 26.0, 600.0, -0.008),
        "h2" => (16.0, 24.0, 600.0, -0.008),
        "h3" | "h4" => (14.0, 22.0, 600.0, -0.008),
        "h5" => (ty.size * 0.83, ty.line, 700.0, ty.tracking / 0.83),
        "h6" => (ty.size * 0.67, ty.line, 700.0, ty.tracking / 0.67),
        _ => return None,
    };
    Some(Type { size, line, weight, tracking, ..ty })
}

fn block(kid: Signal<Kid>, env: &Rc<Env>) -> El {
    let first = kid.peek();
    let tag = first.tag().to_owned();
    match tag.as_str() {
        "ul" | "ol" => items(kid, tag == "ol", env),
        "blockquote" => {
            let inside = flow(move || kid.with(|kid| {
                let ink = if kid.setting.ink == Ink::Text { Ink::Muted } else { kid.setting.ink };
                kids(kid.children(), Within::Quote, Setting { ink, ..kid.setting }, false)
            }), env);
            let end = ending(kid, env);
            col().pad_each(20.0, 0.0, 0.0, 0.0).children([inside, end])
        }
        "hr" => row().h(1.0).bg(move || tokens().hairline),
        "code" => code_block(memo(move || kid.with(|kid| match &kid.block {
            Block::Element(element) => element.clone(),
            Block::Words(_) => unreachable!("words are not a code block"),
        })), env),
        "pre" => {
            let text = code_text(memo(move || kid.with(|kid| Rc::new(crate::code::Code::read(kid.children())))), signal(false));
            col().bg(move || tokens().card).radius(size::CARD_RADIUS).child(text.pad_each(16.0, 14.0, 16.0, 14.0))
        }
        "table" => table(kid, env),
        "div" if first.children().iter().any(|node| node.element().is_some_and(|element| element.tag == "table")) => {
            table(memo(move || kid.with(|kid| {
                let table = kid.children().iter().find_map(Node::element).filter(|element| element.tag == "table");
                Kid { block: table.map_or(Block::Words(Vec::new()), |table| Block::Element(table.clone())), ..kid.clone() }
            })), env)
        }
        "div" if matches!(&first.block, Block::Element(element) if element.is("viz-block")) => viz(kid, env),
        "details" => details(kid, env),
        "div" => flow(move || kid.with(|kid| kids(kid.children(), Within::Details, kid.setting, kid.caret)).into_iter().map(|kid| Kid { gap: 0.0, ..kid }).collect(), env),
        _ => {
            let formula = matches!(&first.block, Block::Element(element) if element.is("math-block"));
            let leaf = memo(move || kid.with(|kid| {
                let (raw, math, tag) = match &kid.block {
                    Block::Element(element) => (element.is("markdown-raw"), element.is("math-block"), element.tag.as_str()),
                    Block::Words(_) => (false, false, ""),
                };
                let (wrap, ty) = match heading_type(tag, kid.setting.ty) {
                    Some(ty) => (if heading(tag) { Wrap::Balance } else { Wrap::Plain }, ty),
                    None => (if tag == "p" { Wrap::Pretty } else { Wrap::Plain }, kid.setting.ty),
                };
                let plain = leaf(kid.children(), Setting { wrap, ty, breaks: !math, ..kid.setting }, kid.caret && !math, raw);
                if !math || !drawn(&plain) {
                    return plain;
                }
                // Only the formula gives the line its height.
                let setting = Setting { ty: Type { line: plain.setting.ty.size * 0.5, ..plain.setting.ty }, align: 0.5, ..plain.setting };
                Leaf { setting, ..plain }
            }));
            let text = lines(leaf, env);
            if formula {
                // One that is wider than the reply scrolls. One that TeX makes no sense of stands as text.
                let pad = move || leaf.with(|leaf| leaf.setting.ty.size * if drawn(leaf) { 1.15 } else { 0.15 });
                let gap = || row().h(pad).shrink(0.0);
                return horizontal(row().child(col().grow().children([gap(), text, gap()])));
            }
            text
        }
    }
}

fn drawn(leaf: &Leaf) -> bool {
    leaf.inline.pieces.iter().any(|piece| matches!(piece.what, What::Math { .. }))
}

/// The caret after an element that ends in a block: on a line of its own.
fn ending(kid: Signal<Kid>, env: &Rc<Env>) -> El {
    let env = env.clone();
    let on = memo(move || kid.with(|kid| kid.caret && !kids(kid.children(), Within::Item, kid.setting, false).is_empty()));
    col().child_if(move || on.get(), move || lines(memo(move || leaf(&[], kid.with(|kid| kid.setting), true, false)), &env))
}

fn viz(kid: Signal<Kid>, env: &Rc<Env>) -> El {
    let slot = memo(move || kid.with(|kid| {
        let element = kid.children().iter().find_map(Node::element)?.clone();
        let get = |name| element.get(name).unwrap_or("").to_owned();
        Some(Viz { source: get("data-viz-src"), title: get("data-viz-title"), wide: element.get("data-viz-wide").is_some() })
    }));
    let Some(show) = env.hooks.viz.clone() else {
        return lines(memo(move || kid.with(|kid| leaf(kid.children(), kid.setting, kid.caret, false))), env);
    };
    col().dynamic(move || slot.get().iter().map(|viz| show(viz)).collect())
}

// ---- Lists ----

#[derive(Clone, PartialEq)]
struct Item {
    element: Rc<Element>,
    number: usize,
    /// How many lists are around this one.
    setting: Setting,
    caret: bool,
    task: Option<bool>,
    done: bool,
}

fn checkbox(nodes: &[Node]) -> Option<(bool, bool)> {
    let input = nodes.iter().find(|node| !node.is_blank())?.element()?;
    match input.tag.as_str() {
        "input" => Some((input.get("checked").is_some(), true)),
        "p" => checkbox(&input.children).map(|(checked, _)| (checked, false)),
        _ => None,
    }
}

fn items(kid: Signal<Kid>, ordered: bool, env: &Rc<Env>) -> El {
    let env = env.clone();
    let all = move || kid.with(|kid| {
        let Block::Element(list) = &kid.block else { return Vec::new() };
        let start = list.get("start").and_then(|start| start.parse().ok()).unwrap_or(1);
        let items: Vec<_> = list.children.iter().filter_map(Node::element).filter(|element| element.tag == "li").collect();
        let last = items.len().wrapping_sub(1);
        items.iter().enumerate().map(|(at, element)| {
            let task = checkbox(&element.children);
            // Only a tight item: in a loose one the box is in a paragraph.
            let done = task == Some((true, true));
            let setting = Setting { ink: if done { Ink::Done } else { kid.setting.ink }, ..kid.setting };
            (at, Item { element: (*element).clone(), number: start + at, setting, caret: kid.caret && at == last, task: task.map(|task| task.0), done })
        }).collect::<Vec<_>>()
    });
    col().gap(4.0).each(all, |(at, _)| *at, move |item| item_el(memo(move || item.with(|item| item.1.clone())), ordered, &env))
}

thread_local!(static DEPTH: std::cell::Cell<usize> = const { std::cell::Cell::new(0) });

fn item_el(item: Signal<Item>, ordered: bool, env: &Rc<Env>) -> El {
    let first = item.peek();
    let em = first.setting.ty.size;
    let depth = DEPTH.get();
    DEPTH.set(depth + usize::from(!ordered));
    let inside = flow(move || item.with(|item| {
        let mut all = kids(&item.element.children, Within::Item, item.setting, false);
        // The caret stays in the line when the item ends with one.
        if item.caret && let Some(Kid { block: Block::Words(_), caret, .. }) = all.last_mut() {
            *caret = true;
        }
        all
    }), env);
    DEPTH.set(depth);
    let after = memo(move || item.with(|item| item.caret && !matches!(kids(&item.element.children, Within::Item, item.setting, false).last(), Some(Kid { block: Block::Words(_), .. }))));
    let (outer, inner) = if ordered { (1.6, 0.3) } else { (1.3, 0.2) };
    let env = env.clone();
    let body = col().grow().pad_each(em * (outer + inner), 0.0, 0.0, 0.0).child(inside)
        .child_if(move || after.get(), move || lines(memo(move || leaf(&[], item.with(|item| item.setting), true, false)), &env));
    let edge = em * outer;
    let sign = col().unselectable().click_through().pin(Some(0.0), Some(0.0), None, None).w(edge).dynamic(move || {
        let (task, number, line) = item.with(|item| (item.task, item.number, item.setting.ty));
        vec![match task {
            Some(checked) => tick(checked).pin(Some(edge - em * 1.3), Some((line.line - 14.0) / 2.0), None, None),
            None if ordered => number_el(number, line, edge),
            None => bullet(depth, line, edge),
        }]
    });
    row().children([sign, body])
}

/// Chromium draws the marks of lists itself, in whole pixels of the screen from the ascent of the font.
fn bullet(depth: usize, ty: Type, edge: f32) -> El {
    canvas(move |painter| {
        let scale = scale().get();
        let ascent = (ty.size * scale).round();
        let (two_thirds, near) = ((ascent * 2.0 / 3.0).floor(), |v: f32| v.floor() / scale);
        let side = near((two_thirds + 1.0) / 2.0);
        let (foot, _) = crate::fonts::reach(ty.size, ty.line, scale);
        let (x, y) = (near(edge * scale - two_thirds - 7.0), near(foot - ascent + 3.0 * (ascent - two_thirds) / 2.0) - 1.0 / scale);
        let (ink, half) = (tokens().muted, side / 2.0);
        match depth {
            0 => painter.circle(x + half, y + half, half, ink),
            1 => painter.ring(x + half, y + half, half + 0.5 / scale, 1.0 / scale, ink),
            _ => painter.rect(x, y, side, side, 0.0, ink),
        }
    }).size(edge, ty.line)
}

fn number_el(number: usize, ty: Type, edge: f32) -> El {
    let text = text(format!("{number}.\u{a0}")).text_as(move || TextStyle { wrap: false, align: 1.0, ellipsis: Ellipsis::None, ..ty.tabular().style(tokens().muted) });
    // A number that is too wide reaches out to the left.
    text.pin(None, Some(0.0), Some(0.0), None).min_w(edge)
}

fn tick(checked: bool) -> El {
    let boxed = row().size(14.0, 14.0).radius(size::RADIUS_XS).center().role(Role::Checkbox).checked(checked).disabled(true).label(if checked { "Done" } else { "Not done" }).opacity(0.45);
    if checked {
        let sign = hayai::icon(r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>"#);
        boxed.bg(move || tokens().muted).child(sign.size(10.0, 10.0).color(move || tokens().background))
    } else {
        boxed.border(1.5, move || { let exact = tokens().exact; Color::from(Lab::mix(exact.foreground, 0.36, exact.shade)) })
    }
}

// ---- Details ----

fn details(kid: Signal<Kid>, env: &Rc<Env>) -> El {
    let first = kid.peek();
    let open = signal(matches!(&first.block, Block::Element(element) if element.get("open").is_some()));
    let over = signal(false);
    let summary = memo(move || kid.with(|kid| {
        let element = kid.children().iter().filter_map(Node::element).find(|element| element.tag == "summary").cloned();
        let ink = if over.get() { Ink::Text } else { Ink::Secondary };
        let setting = Setting { ink, ..kid.setting };
        match element {
            Some(element) => leaf(&element.children, setting, false, false),
            None => leaf(&[Node::Text("Details".into())], setting, false, false),
        }
    }));
    let turned = eased(move || if open.get() { 90.0 } else { 0.0 }, motion::FAST, motion::EASE);
    let chevron = mask(r#"<path d="m9 18 6-6-6-6"/>"#).color(move || Ink::of(if over.get() { Ink::Text } else { Ink::Secondary }, &tokens())).size(14.0, 14.0).opacity(0.7).rotate(move || turned.get()).shrink(0.0);
    let line = first.setting.ty.line;
    let head = row().align(Align::Center).gap(6.0).pad_each(4.0, 1.0, 8.0, 1.0).h(line + 2.0).radius(size::RADIUS_SM).children([chevron, lines(summary, env)])
        .bg(move || if over.get() { tokens().faint } else { Color::CLEAR }).cursor(Cursor::Hand).on_click(move || open.update(|open| *open = !*open)).on_hover(move |on| over.set(on))
        .role(Role::Button).unselectable();
    effect(move || _ = head.expanded(open.get()));
    let env = env.clone();
    col().child(row().h(line + 3.5).align(Align::Start).pad_each(0.0, 0.0, 0.0, 0.0).child(head.offset((-4.0, 0.0))))
        .child_if(move || open.get(), move || {
            flow(move || kid.with(|kid| {
                let rest: Vec<Node> = kid.children().iter().filter(|node| node.element().is_none_or(|element| element.tag != "summary")).cloned().collect();
                let mut all = kids(&rest, Within::Details, kid.setting, kid.caret);
                if let Some(first) = all.first_mut() {
                    first.gap = kid.setting.ty.size * 0.5;
                }
                all
            }), &env).pad_each(16.0, 0.0, 0.0, 0.0)
        })
}

// ---- Tables ----

#[derive(Clone, PartialEq)]
struct Row {
    head: bool,
    cells: Vec<Leaf>,
}

/// The width a cell wants, and the least it can do with.
fn wants(leaf: &Leaf) -> (f32, f32) {
    let scale = scale().get();
    let set = crate::lines::set_of(leaf, 0.0, scale);
    let spans = set.spans();
    with_text(|system| {
        let all = system.rich_paragraph(&set.text, &set.base, &spans, scale, f32::INFINITY);
        let most = all.width / scale;
        if !set.base.wrap {
            return (most, most);
        }
        let mut least = 0.0_f32;
        let mut from = 0;
        for end in set.text.match_indices([' ', '\n']).map(|(at, _)| at).chain([set.text.len()]) {
            if end > from {
                least = least.max((all.caret(end).main.x - all.caret(from).main.x) / scale);
            }
            from = end + 1;
        }
        (most, least)
    })
}

/// `table-layout: auto`: each column between what its words need and all it wants, in the same proportion.
fn columns(rows: &[Row], room: f32) -> Vec<f32> {
    let count = rows.iter().map(|row| row.cells.len()).max().unwrap_or(0);
    let mut all = vec![(0.0_f32, 0.0_f32); count];
    for row in rows {
        for (at, cell) in row.cells.iter().enumerate() {
            let pad = if at + 1 == count { 0.0 } else { 24.0 };
            let (most, least) = wants(cell);
            all[at] = (all[at].0.max(most + pad), all[at].1.max(least + pad));
        }
    }
    let (most, least) = all.iter().fold((0.0, 0.0), |sum, one| (sum.0 + one.0, sum.1 + one.1));
    let part = if most <= room { 1.0 } else if least >= room { 0.0 } else { (room - least) / (most - least) };
    all.iter().map(|(most, least)| least + (most - least) * part).collect()
}

fn table(kid: Signal<Kid>, env: &Rc<Env>) -> El {
    let rows = memo(move || kid.with(|kid| {
        let setting = Setting { wrap: Wrap::Plain, ty: Type { size: size::TEXT_UI, line: 20.0, tracking: klein_look::BODY_TRACKING / size::TEXT_UI, tabular: true, ..kid.setting.ty }, ..kid.setting };
        let head = Setting { ty: Type { size: size::TEXT_META, weight: 400.0, tracking: klein_look::BODY_TRACKING / size::TEXT_META, ..setting.ty }, ink: Ink::Muted, breaks: false, ..setting };
        let parts = kid.children().iter().filter_map(Node::element);
        let rows = parts.flat_map(|part| if part.tag == "tr" { vec![part.clone()] } else { part.children.iter().filter_map(Node::element).cloned().collect() });
        rows.filter(|row| row.tag == "tr").map(|row| {
            let cells: Vec<_> = row.children.iter().filter_map(Node::element).filter(|cell| matches!(cell.tag.as_str(), "td" | "th")).collect();
            Row {
                head: cells.iter().all(|cell| cell.tag == "th"),
                cells: cells.iter().map(|cell| leaf(&cell.children, if cell.tag == "th" { head } else { setting }, false, false)).collect(),
            }
        }).collect::<Vec<_>>()
    }));
    let outer = col();
    let room = outer.measured();
    let widths = memo(move || rows.with(|rows| columns(rows, room.get().0)));
    let env = env.clone();
    let listed = move || rows.get().into_iter().enumerate().collect::<Vec<_>>();
    let body = col().align(Align::Start).each(listed, |(at, row)| (*at, row.head), move |row| {
        let env = env.clone();
        let head = row.peek().1.head;
        let cells = move || row.with(|row| row.1.cells.iter().cloned().enumerate().collect::<Vec<_>>());
        let line = row_line(row_width(widths));
        let cells = hayai::row().align(Align::Start).pad_each(0.0, if head { 0.0 } else { 8.0 }, 0.0, 8.0).each(cells, |(at, _)| *at, move |cell| {
            let at = cell.peek().0;
            let last = memo(move || at + 1 == widths.with(Vec::len));
            let text = lines(memo(move || cell.with(|cell| cell.1.clone())), &env);
            let place = col().shrink(0.0).w(move || widths.with(|widths| widths.get(at).copied().unwrap_or(0.0))).child(text);
            effect(move || _ = place.pad_each(0.0, 0.0, if last.get() { 0.0 } else { 24.0 }, 0.0));
            place
        });
        col().align(Align::Start).children([cells, line])
    });
    outer.child(horizontal(row().child(body.shrink(0.0))))
}
fn row_width(widths: Signal<Vec<f32>>) -> Signal<f32> {
    memo(move || widths.with(|widths| widths.iter().sum()))
}
fn row_line(width: Signal<f32>) -> El {
    row().h(1.0).w(move || width.get()).bg(move || tokens().hairline)
}

/// Like a pre or table in the renderer, reserve the strip below the content only while it overflows.
pub(crate) fn horizontal(view: El) -> El {
    let view = view.scroll_x().scrollbars(Bars::Never);
    let (room, full) = (view.measured(), view.content_size());
    let strip = row().h(Bar::PAGE.strip).child(scrollbar_x(view, Bar::PAGE));
    col().child(view).child(strip.visible(move || full.get().0 > room.get().0 + 0.5))
}

// ---- All of it ----

/// Markdown that may grow. `streaming`: it is still being written, which shows a caret at its end and keeps what is unfinished
/// from jumping.
///
/// Give what is around it `.selectable()`; what should not be copied is left out by itself.
pub fn markdown(text: impl Fn() -> Rc<str> + 'static, streaming: impl Fn() -> bool + 'static, look: Look, hooks: Hooks) -> El {
    let env = Rc::new(Env { hooks });
    let cache = RefCell::new(BlockCache::default());
    let parsed: RefCell<Vec<(Html, Rc<[Node]>)>> = RefCell::default();
    let live = memo(streaming);
    let blocks = move || {
        let live = live.get();
        let all = markdown_blocks(&text(), live, Some(&mut cache.borrow_mut()));
        let mut parsed = parsed.borrow_mut();
        parsed.truncate(all.len());
        for (at, html) in all.into_iter().enumerate() {
            match parsed.get(at) {
                Some((old, _)) if Rc::ptr_eq(old, &html) || *old == html => {}
                Some(_) => parsed[at] = (html.clone(), parse(&html).into()),
                None => parsed.push((html.clone(), parse(&html).into())),
            }
        }
        let nodes: Vec<Node> = parsed.iter().flat_map(|(_, nodes)| nodes.iter().cloned()).collect();
        let mut kids = kids(&nodes, Within::Reply, look.setting(), live);
        // Never after a box.
        if let Some(Kid { block: Block::Element(element), caret, .. }) = kids.last_mut()
            && (framed(element) || element.tag == "table")
        {
            *caret = false;
        }
        kids
    };
    flow(blocks, &env)
}
