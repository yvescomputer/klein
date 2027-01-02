//! What stands in the lines of a paragraph, and how Hayai is told to set it as Chromium does.

use crate::{
    Ink, fonts::{self, Under},
    html::{Element, Node},
    tex::Of,
};
use hayai::*;
use klein_look::{Face, Tokens, Type, fade};
use std::ops::Range;

/// How part of a text differs from the rest of its paragraph.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Mark {
    /// 0: that of the paragraph.
    pub weight: f32,
    pub italic: bool,
    pub strike: bool,
    pub under: bool,
    pub face: Option<Face>,
    /// Multiple of the paragraph's size.
    pub size: f32,
    /// How far it is raised, in logical pixels.
    pub rise: f32,
    pub chip: Chip,
    pub ink: Option<Ink>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Chip {
    None,
    Code,
    Key,
    Mark,
}

impl Mark {
    pub const PLAIN: Mark = Mark { weight: 0.0, italic: false, strike: false, under: false, face: None, size: 1.0, rise: 0.0, chip: Chip::None, ink: None };
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum What {
    Words(String),
    Math { tex: String, display: bool, of: Of },
    Image { source: String, alt: String },
    /// The picture before the name of an image on the web.
    ImageIcon,
    Viz { source: String, title: String, wide: bool },
    Caret,
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Piece {
    pub what: What,
    pub look: Mark,
    /// Which of the links it is part of.
    pub link: Option<usize>,
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Link {
    pub href: String,
    /// The file it opens, when it is none on the web.
    pub file: Option<String>,
    pub title: String,
}

/// The inline content of a block.
#[derive(Clone, PartialEq, Debug, Default)]
pub(crate) struct Inline {
    pub pieces: Vec<Piece>,
    pub links: Vec<Link>,
}

struct Reader {
    out: Inline,
    /// Whether a space here would stand next to another, or at the start of a line.
    after_space: bool,
    keep: bool,
}

impl Inline {
    /// Reads the nodes of a block. `keep`: white space stays as it is, as in `<pre>`.
    pub fn read(nodes: &[Node], keep: bool, size: f32) -> Inline {
        let mut reader = Reader { out: Inline::default(), after_space: true, keep };
        reader.nodes(nodes, Mark::PLAIN, None, size);
        if !keep {
            reader.trim();
        }
        reader.out.pieces.retain(|piece| !matches!(&piece.what, What::Words(text) if text.is_empty()));
        reader.out
    }
}

impl Reader {
    /// The space at the end of a line goes.
    fn trim(&mut self) {
        if let Some(Piece { what: What::Words(text), .. }) = self.out.pieces.last_mut()
            && text.ends_with(' ')
        {
            text.pop();
        }
    }

    fn nodes(&mut self, nodes: &[Node], look: Mark, link: Option<usize>, size: f32) {
        for node in nodes {
            match node {
                Node::Text(text) => self.words(text, look, link),
                Node::Element(element) => self.element(element, look, link, size),
            }
        }
    }

    fn words(&mut self, text: &str, look: Mark, link: Option<usize>) {
        let mut words = String::with_capacity(text.len());
        if self.keep {
            words.push_str(text);
        } else {
            for char in text.chars() {
                // A space that does not break is a letter.
                if matches!(char, ' ' | '\t' | '\n' | '\r' | '\x0c') {
                    if !std::mem::replace(&mut self.after_space, true) {
                        words.push(' ');
                    }
                } else {
                    self.after_space = false;
                    words.push(char);
                }
            }
        }
        match self.out.pieces.last_mut() {
            Some(Piece { what: What::Words(last), look: before, link: to }) if *before == look && *to == link => last.push_str(&words),
            _ => self.out.pieces.push(Piece { what: What::Words(words), look, link }),
        }
    }

    fn object(&mut self, what: What, look: Mark, link: Option<usize>) {
        self.after_space = false;
        self.out.pieces.push(Piece { what, look, link });
    }

    fn element(&mut self, element: &Element, mut look: Mark, mut link: Option<usize>, size: f32) {
        let own = size * look.size;
        match element.tag.as_str() {
            "strong" | "b" => look.weight = 600.0,
            "em" | "i" => look.italic = true,
            "del" | "s" | "strike" => look.strike = true,
            "ins" | "u" => look.under = true,
            "small" => look.size /= 1.2,
            "sub" => (look.rise, look.size) = (look.rise - own / 5.0, look.size / 1.2),
            "sup" => (look.rise, look.size) = (look.rise + own / 3.0 + 1.0, look.size / 1.2),
            "code" => (look.face, look.size, look.chip) = (Some(Face::Mono), look.size * 0.88, Chip::Code),
            "kbd" => (look.size, look.chip) = (look.size * 0.84, Chip::Key),
            "mark" => (look.chip, look.ink) = (Chip::Mark, Some(Ink::Black)),
            "br" => {
                if !self.keep {
                    self.trim();
                }
                self.keep_words("\n", look, link);
                return;
            }
            "wbr" => return self.keep_words("\u{200b}", look, link),
            "img" => {
                let (source, alt) = (element.get("src").unwrap_or("").to_owned(), element.get("alt").unwrap_or("").to_owned());
                return self.object(What::Image { source, alt }, look, link);
            }
            "a" => {
                let get = |name| element.get(name).unwrap_or("").to_owned();
                self.out.links.push(Link { href: get("href"), file: element.get("data-file").map(str::to_owned), title: get("title") });
                link = Some(self.out.links.len() - 1);
                if element.is("markdown-image-link") {
                    self.object(What::ImageIcon, look, link);
                }
            }
            "span" if element.is("math") => {
                let tex = element.get("data-tex").unwrap_or("").to_owned();
                return self.object(What::Math { tex, display: element.is("math-display"), of: Of::Whole }, look, link);
            }
            "span" if element.is("viz-slot") => {
                let get = |name| element.get(name).unwrap_or("").to_owned();
                return self.object(What::Viz { source: get("data-viz-src"), title: get("data-viz-title"), wide: element.get("data-viz-wide").is_some() }, look, link);
            }
            _ => {}
        }
        self.nodes(&element.children, look, link, size);
    }

    fn keep_words(&mut self, text: &str, look: Mark, link: Option<usize>) {
        self.out.pieces.push(Piece { what: What::Words(text.to_owned()), look, link });
        self.after_space = true;
    }
}

/// How a block sets its text.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Setting {
    pub ty: Type,
    pub ink: Ink,
    pub wrap: Wrap,
    /// 0 start, 0.5 centre, 1 end.
    pub align: f32,
    /// Off: long words stand out, as in the head of a table.
    pub breaks: bool,
}

/// `text-wrap`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Wrap {
    Plain,
    Pretty,
    Balance,
}

/// A box behind a part of the text.
#[derive(PartialEq)]
pub(crate) struct Back {
    pub range: Range<usize>,
    pub chip: Chip,
    /// Up and down from the letters' foot, in pixels of the screen, and how far over the sides.
    pub above: f32,
    pub below: f32,
}

#[derive(Clone, PartialEq)]
pub(crate) struct Part {
    pub range: Range<usize>,
    pub style: SpanStyle,
    pub link: Option<usize>,
    /// The piece an element stands for.
    pub object: Option<usize>,
}

/// A paragraph as Hayai is told to set it.
#[derive(PartialEq)]
pub(crate) struct Set {
    pub text: String,
    pub base: TextStyle,
    pub parts: Vec<Part>,
    pub backs: Vec<Back>,
}

/// The size of an element in a line: width, and up and down from the letters' foot, in logical pixels.
pub(crate) type Extent = (f32, f32, f32);

impl Set {
    pub fn new(inline: &Inline, setting: &Setting, scale: f32, tokens: &Tokens, files: bool, object: impl Fn(&Piece) -> Extent) -> Set {
        let Type { size, line, weight, tracking, italic, tabular, face } = setting.ty;
        let whole = |own: f32| (own * (line / size) * scale).round();
        let (top, bottom) = fonts::reach(size, line, scale);
        let spacing = tracking * size;
        let color = setting.ink.of(tokens);
        let base = TextStyle {
            font: fonts::font(face, whole(size), top, None), size, weight, italic, tracking, line_height: line / size, tabular, color, align: setting.align,
            wrap: setting.breaks, ellipsis: Ellipsis::None, tab: 4.0, ..Default::default()
        };
        let (mut text, mut parts, mut backs) = (String::new(), Vec::new(), Vec::new());
        for (index, Piece { what, look, link: at }) in inline.pieces.iter().enumerate() {
            let from = text.len();
            let to = at.and_then(|at| inline.links.get(at)).filter(|link| files || link.file.is_none());
            let What::Words(words) = what else {
                let (width, above, below) = object(&inline.pieces[index]);
                text.push('\u{fffc}');
                let style = SpanStyle { object: Some((width, above + below)), stand: Some(above), ..Default::default() };
                parts.push(Part { range: from..text.len(), style, link: to.and(*at), object: Some(index) });
                continue;
            };
            text.push_str(words);
            let own = size * look.size;
            let run_face = look.face.unwrap_or(face);
            let (mut above, mut below) = fonts::reach(own, line, scale);
            (above, below) = (above + look.rise * scale, below - look.rise * scale);
            // A run has one box to reach with: to the side it reaches out of the line, if it does.
            let rise = look.rise * scale;
            let top = if below > bottom { whole(own) - rise - below } else if above > top { above - rise } else { top - rise };
            let line = match to {
                Some(_) => Some(Under::fixed(3.0, 1.0, own)),
                None => (look.under || look.strike).then(|| Under::auto(own * scale)),
            };
            let pad = match look.chip {
                Chip::Code => own * 0.32,
                Chip::Key => own * 0.36 + 1.0,
                _ => 0.0,
            };
            let ink = match to {
                Some(_) => Some(tokens.computer_accent_text),
                None => look.ink.map(|ink| ink.of(tokens)),
            };
            let underline = match to {
                Some(_) => Some(Underline { color: Some(fade(tokens.computer_accent_text, 0.32)), dotted: false }),
                None => look.under.then(Underline::default),
            };
            let style = SpanStyle {
                font: Some(fonts::font(run_face, whole(own), top, line)), size: Some(own), weight: (look.weight > 0.0).then_some(look.weight.max(weight)),
                italic: look.italic.then_some(true), tracking: Some(spacing / own), color: ink, pad, underline, strike: look.strike, rise: look.rise / own, ..Default::default()
            };
            if look.chip != Chip::None {
                let (above, below) = klein_look::extent(own * scale, scale);
                let more = match look.chip {
                    Chip::Code => own * 0.1,
                    Chip::Key => own * 0.04 + 1.0,
                    _ => 0.0,
                } * scale;
                backs.push(Back { range: from..text.len(), chip: look.chip, above: above + more, below: below + more });
            }
            parts.push(Part { range: from..text.len(), style, link: to.and(*at), object: None });
        }
        Set { text, base, parts, backs }
    }

    pub fn spans(&self) -> Vec<SpanRun> {
        self.parts.iter().map(|part| SpanRun { range: part.range.clone(), style: part.style }).collect()
    }

    /// Ends a line at a byte: nothing but room has the next word go on below, and copying stays as it was.
    fn end_line(&mut self, at: usize, room: f32) {
        let Some(index) = at.checked_sub(1).and_then(|last| self.parts.iter().position(|part| part.range.contains(&last))) else { return };
        let old = self.parts[index].clone();
        let mut new = Vec::new();
        if self.text[..at].ends_with(' ') {
            let own = old.style.size.unwrap_or(self.base.size);
            let wide = SpanStyle { tracking: Some(room / own), underline: None, ..old.style };
            new.extend([Part { range: old.range.start..at - 1, ..old.clone() }, Part { range: at - 1..at, style: wide, ..old.clone() }, Part { range: at..old.range.end, ..old }]);
        } else {
            // An element of nothing but width.
            const LONG: usize = '\u{fffc}'.len_utf8();
            self.text.insert(at, '\u{fffc}');
            let style = SpanStyle { object: Some((room, 0.0)), stand: Some(0.0), ..Default::default() };
            new.extend([Part { range: old.range.start..at, ..old.clone() }, Part { range: at..at + LONG, style, link: old.link, object: Some(ROOM) }]);
            new.push(Part { range: at + LONG..old.range.end + LONG, ..old });
            for part in &mut self.parts[index + 1..] {
                part.range = part.range.start + LONG..part.range.end + LONG;
            }
            for back in &mut self.backs {
                back.range.start += if back.range.start >= at { LONG } else { 0 };
                back.range.end += if back.range.end > at { LONG } else { 0 };
            }
        }
        self.parts.splice(index..=index, new.into_iter().filter(|part| !part.range.is_empty()));
    }

    /// Breaks the lines where Chromium does, for a width in logical pixels.
    pub fn wrap(&mut self, how: Wrap, width: f32, scale: f32) {
        if !self.base.wrap || width <= 0.0 || self.text.contains('\n') {
            return;
        }
        let (px, spans) = (width * scale, self.spans());
        let mut ends = with_text(|system| {
            let lines = system.rich_paragraph(&self.text, &self.base, &spans, scale, px);
            if lines.line_count() < 2 || lines.is_rtl(0) {
                return Vec::new();
            }
            let natural: Vec<usize> = (0..lines.line_count()).map(|line| lines.line_range(line).end).collect();
            let straight = system.rich_paragraph(&self.text, &self.base, &spans, scale, f32::INFINITY);
            let breaks = crate::wrap::Breaks::new(&self.text, px, |byte| straight.caret(byte).main.x);
            breaks.forced(how, &natural).into_iter().map(|at| (at, px)).collect()
        });
        // What there is room for after the last letter, so that an element there stays on the line.
        if ends.iter().any(|(at, _)| !self.text[..*at].ends_with(' ')) {
            with_text(|system| {
                let straight = system.rich_paragraph(&self.text, &self.base, &spans, scale, f32::INFINITY);
                let mut from = 0;
                for (at, room) in &mut ends {
                    *room = (px - (straight.caret(*at).main.x - straight.caret(from).main.x) - 1.0).max(0.0);
                    from = *at;
                }
            });
        }
        for (at, room) in ends.into_iter().rev() {
            let room = if self.text[..at].ends_with(' ') { width } else { room / scale };
            self.end_line(at, room);
        }
    }
}

/// The number of no piece: an element that only takes room.
pub(crate) const ROOM: usize = usize::MAX;
