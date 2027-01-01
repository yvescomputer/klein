//! Code: what `highlight` found as coloured lines, and the box a block of it stands in.

use crate::{
    Ink,
    fonts::{self, Under},
    html::{Element, Node, parse},
    view::{BAR, CodeTools, Env},
};
use hayai::*;
use klein_look::{
    Type, icons,
    motion::{self, eased},
    scale, size, tokens, words,
};
use std::{ops::Range, rc::Rc, time::Duration};

/// How a part of code differs from the rest.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Tint {
    pub ink: Ink,
    pub strong: bool,
    pub italic: bool,
}

/// A line of code and its coloured parts.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct CodeLine {
    pub text: String,
    pub parts: Vec<(Range<usize>, Tint)>,
}

/// Highlighted code.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct Code {
    pub lines: Vec<CodeLine>,
}

/// What the stylesheet gives the classes of highlight.js.
fn tint(classes: &str, around: Tint, meta: bool) -> Tint {
    let mut all = classes.split(' ');
    let name = all.next().unwrap_or("");
    let ink = match name.strip_prefix("hljs-").unwrap_or("") {
        "comment" | "quote" => Ink::Muted,
        "string" if meta => Ink::Green,
        "keyword" | "selector-tag" | "doctag" | "section" => Ink::Violet,
        "string" | "regexp" | "addition" | "attribute" => Ink::Green,
        "number" | "literal" | "symbol" | "bullet" => Ink::Amber,
        "title" | "name" => Ink::Blue,
        "type" | "built_in" | "selector-class" | "selector-id" | "template-tag" => Ink::Teal,
        "attr" | "property" | "variable" | "template-variable" | "params" => Ink::Text,
        "deletion" => Ink::Rose,
        "meta" => Ink::Slate,
        "emphasis" => return Tint { italic: true, ..around },
        "strong" => return Tint { strong: true, ..around },
        _ => return around,
    };
    Tint { ink, ..around }
}

impl Code {
    /// Plain lines.
    pub fn plain(text: &str) -> Code {
        Code { lines: text.split('\n').map(|line| CodeLine { text: line.to_owned(), parts: Vec::new() }).collect() }
    }
    /// What `highlight` returns as html.
    pub fn from_html(html: &str) -> Code {
        Code::read(&parse(html))
    }
    /// The text of a file, coloured by its language when that is known.
    pub fn of(text: &str, language: Option<&str>) -> Code {
        match language.and_then(|language| crate::highlight(language, text)) {
            Some(found) => Code::from_html(&found.html),
            None => Code::plain(text),
        }
    }
    pub(crate) fn read(nodes: &[Node]) -> Code {
        let mut code = Code { lines: vec![CodeLine::default()] };
        code.nodes(nodes, Tint::default(), false);
        code
    }
    fn nodes(&mut self, nodes: &[Node], tinted: Tint, meta: bool) {
        for node in nodes {
            match node {
                Node::Text(text) => {
                    for (at, piece) in text.split('\n').enumerate() {
                        if at > 0 {
                            self.lines.push(CodeLine::default());
                        }
                        let line = self.lines.last_mut().expect("there is a line from the start");
                        let from = line.text.len();
                        line.text.push_str(piece);
                        if tinted != Tint::default() && !piece.is_empty() {
                            match line.parts.last_mut() {
                                Some((range, same)) if range.end == from && *same == tinted => range.end = line.text.len(),
                                _ => line.parts.push((from..line.text.len(), tinted)),
                            }
                        }
                    }
                }
                Node::Element(element) => {
                    let classes = element.get("class").unwrap_or("");
                    self.nodes(&element.children, tint(classes, tinted, meta), meta || classes.starts_with("hljs-meta"));
                }
            }
        }
    }
    pub fn text(&self) -> String {
        self.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n")
    }
}

impl CodeLine {
    /// The line as part of a text with styles: for what sets code its own way, such as a diff.
    pub fn add_to(&self, mut rich: Rich) -> Rich {
        let (tokens, mut at) = (tokens(), 0);
        for (range, tint) in &self.parts {
            rich = rich.span(&self.text[at..range.start], SpanStyle::default());
            let style = SpanStyle {
                color: (tint.ink != Ink::Text).then(|| tint.ink.of(&tokens)), weight: tint.strong.then_some(600.0), italic: tint.italic.then_some(true), ..Default::default()
            };
            rich = rich.span(&self.text[range.clone()], style);
            at = range.end;
        }
        rich.span(&self.text[at..], SpanStyle::default())
    }
}

/// How many lines are one element. Lines that do not change are not set again while a block grows.
const TOGETHER: usize = 40;

/// Code in lines of 20, in the colours of its parts.
pub fn code_text(code: Signal<Rc<Code>>, wrapped: Signal<bool>) -> El {
    code_lines(code, wrapped, 4.0)
}

/// The same with a tab as wide as this many letters.
pub fn code_lines(code: Signal<Rc<Code>>, wrapped: Signal<bool>, tab: f32) -> El {
    let chunks = move || code.with(|code| code.lines.chunks(TOGETHER).map(<[CodeLine]>::to_vec).enumerate().collect::<Vec<_>>());
    col().each(chunks, |(at, _)| *at, move |chunk| {
        let lines = move || chunk.with(|(_, lines)| {
            lines.iter().enumerate().fold(Rich::new(), |rich, (at, line)| line.add_to(if at > 0 { rich.text("\n") } else { rich }))
        });
        let style = move || TextStyle { wrap: wrapped.get(), ellipsis: Ellipsis::None, tab, ..Type::CODE.style(tokens().foreground) };
        let text = rich(lines).text_as(style);
        #[cfg(test)]
        crate::reference::note(text, move || chunk.with(|(_, lines)| noted(lines, style())));
        crate::found::findable(text, move || crate::found::Set { text: chunk.with(|(_, lines)| lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n")), base: style(), spans: vec![] })
    })
}

/// The name of a language over a block. Its line is that of the prose around it, its font a smaller one.
fn language(name: impl Fn() -> String + 'static) -> El {
    let ty = Type::new(size::TEXT_META, 23.0);
    let style = move || {
        let (scale, tokens) = (scale().get(), tokens());
        let (above, _) = fonts::reach(ty.size, ty.line, scale);
        TextStyle { font: fonts::font(ty.face, ty.size * scale, (ty.line * scale).round(), above, Under::auto(ty.size * scale)), ellipsis: Ellipsis::None, wrap: false, ..ty.style(tokens.muted) }
    };
    let name = Rc::new(name);
    let words = name.clone();
    let text = text(move || words()).text_as(style);
    #[cfg(test)]
    crate::reference::note(text, move || {
        let name = name();
        let all = vec![SpanRun { range: 0..name.len(), style: SpanStyle::default() }];
        (name, style(), all)
    });
    text.unselectable()
}

pub(crate) fn code_block(element: Signal<Rc<Element>>, env: &Rc<Env>) -> El {
    let part = |element: &Element, tag: &str| element.children.iter().filter_map(Node::element).find(|one| one.tag == tag || one.is(tag)).cloned();
    let name = memo(move || element.with(|element| {
        let words = part(element, "code-head").and_then(|head| part(&head, "code-lang")).and_then(|name| match name.children.first() {
            Some(Node::Text(text)) => Some(text.to_string()),
            _ => None,
        });
        words.unwrap_or_default()
    }));
    let code = memo(move || element.with(|element| {
        let inner = part(element, "pre").and_then(|pre| part(&pre, "code"));
        Rc::new(inner.map_or_else(Code::default, |code| Code::read(&code.children)))
    }));
    let (wrapped, near) = (signal(false), signal(false));
    let tools = (env.hooks.code_tools)(CodeTools { text: Rc::new(move || code.peek().text()), wrapped, near });
    let head = row().h(32.0).pad_each(16.0, 4.0, 6.0, 0.0).align(Align::Center)
        .children([row().h(28.0).align(Align::Center).child(language(move || name.get())), row().grow()]).children(tools).unselectable();
    let body = col().scroll_x();
    let (room, full) = (body.measured(), body.content_size());
    // The bar that scrolls a long line takes room under it.
    let wide = memo(move || !wrapped.get() && full.get().0 > room.get().0 + 0.5);
    let lines = code_text(code, wrapped);
    effect(move || _ = lines.pad_each(16.0, 6.0, 16.0, 14.0 + if wide.get() { BAR } else { 0.0 }));
    // What scrolls has all the room it wants, so lines only break at a limit.
    effect(move || _ = lines.max_w(if wrapped.get() { room.get().0 } else { f32::INFINITY }));
    let block = col().bg(move || tokens().card).radius(size::CARD_RADIUS).clip().children([head, body.child(lines)]);
    let inside = block.focused_by_key();
    let over = signal(false);
    effect(move || near.set(over.get() || inside.get()));
    block.on_hover(move |on| over.set(on))
}

/// The buttons Klein has over a code block: one breaks long lines, the other copies the code.
pub(crate) fn tools(tools: CodeTools) -> Vec<El> {
    let CodeTools { text, wrapped, near } = tools;
    let copied = signal(false);
    let wrap = tool(icons::WRAP_TEXT, "Wrap", near, wrapped, signal(false)).on_click(move || wrapped.update(|on| *on = !*on)).label("Wrap lines");
    let copy = tool_with(move || if copied.get() { icons::CHECK } else { icons::COPY }, move || if copied.get() { "Copied" } else { "Copy" }.to_owned(), near, signal(false), copied)
        .on_click(move || {
            request(Request::CopyText(text()));
            copied.set(true);
            after(Duration::from_millis(1400), move || copied.set(false));
        })
        .label("Copy code");
    vec![wrap, copy]
}

fn tool(icon: icons::Icon, name: &'static str, near: Signal<bool>, pressed: Signal<bool>, copied: Signal<bool>) -> El {
    tool_with(move || icon, move || name.to_owned(), near, pressed, copied)
}
fn tool_with(icon: impl Fn() -> icons::Icon + 'static, name: impl Fn() -> String + 'static, near: Signal<bool>, pressed: Signal<bool>, copied: Signal<bool>) -> El {
    let over = signal(false);
    let ink = move || match () {
        _ if copied.get() => tokens().green,
        _ if over.get() || pressed.get() => tokens().foreground,
        _ => tokens().muted,
    };
    let fill = eased(move || match () {
        _ if over.get() => tokens().hover,
        _ if pressed.get() => tokens().selected,
        _ => Color::CLEAR,
    }, motion::FAST, motion::EASE);
    let shown = eased(move || if near.get() || pressed.get() || copied.get() { 1.0 } else { 0.0 }, motion::FAST, motion::EASE);
    row().h(28.0).pad(10.0, 0.0).gap(6.0).align(Align::Center).radius(size::RADIUS_MD).shrink(0.0).bg(move || fill.get()).opacity(move || shown.get())
        .children([
            row().size(13.0, 13.0).shrink(0.0).dynamic(move || vec![klein_look::icon(icon(), 13.0).color(ink)]),
            words(name, Type::new(size::TEXT_META, 16.0).weight(450.0)).color(ink).one_line(),
        ])
        .on_hover(move |on| over.set(on)).role(Role::Button)
}

#[cfg(test)]
fn noted(lines: &[CodeLine], style: TextStyle) -> crate::reference::Setup {
    let (mut all, mut spans) = (String::new(), Vec::new());
    for line in lines {
        let from = all.len();
        let mut at = 0;
        for range in line.parts.iter().map(|part| part.0.clone()).chain([line.text.len()..line.text.len()]) {
            // None without a letter, as in `add_to`: a text with such a span is refused.
            spans.extend([at..range.start, range.clone()].into_iter().filter(|range| !range.is_empty()).map(|range| SpanRun { range: from + range.start..from + range.end, style: SpanStyle::default() }));
            at = range.end;
        }
        all += &line.text;
        all.push('\n');
    }
    all.pop();
    (all, style, spans)
}
