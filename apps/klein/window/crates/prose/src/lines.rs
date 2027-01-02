//! A paragraph as an element: its text with what stands in it, the boxes behind code and keys, and its links.

use crate::{
    Ink, Look, Viz, view::Env,
    inline::{Chip, Extent, Inline, Link, Piece, Set, Setting, What, Wrap},
    tex::{Formula, Of},
};
use hayai::{PointerButton, *};
use klein_look::{fade, motion::Moves, scale, size, tokens};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

/// A text and how it is set.
#[derive(Clone, PartialEq)]
pub(crate) struct Leaf {
    pub inline: Rc<Inline>,
    pub setting: Setting,
}

/// A 24 grid in lines 2 wide, as the stylesheet has them in its masks.
pub(crate) fn mask(paths: &str) -> El {
    hayai::icon(&format!(r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{paths}</svg>"#))
}
const PICTURE: &str = r#"<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>"#;

/// The picture in a `data:` address.
pub fn data_picture(source: &str) -> Option<Picture> {
    thread_local!(static SEEN: RefCell<HashMap<String, Option<Picture>>> = RefCell::default());
    SEEN.with_borrow_mut(|seen| {
        if seen.len() > 64 {
            seen.clear();
        }
        seen.entry(source.to_owned()).or_insert_with(|| {
            let (head, data) = source.split_once(',')?;
            let bytes = if head.ends_with(";base64") { base64(data)? } else { percent(data) };
            Some(picture(bytes))
        }).clone()
    })
}
/// The bytes of base64, also of the kind made for addresses. `None` for anything else.
pub fn base64(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut held, mut bits) = (Vec::with_capacity(text.len() * 3 / 4), 0_u32, 0);
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ if byte.is_ascii_whitespace() => continue,
            _ => return None,
        };
        held = held << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    Some(out)
}
fn percent(text: &str) -> Vec<u8> {
    let (bytes, mut out, mut at) = (text.as_bytes(), Vec::new(), 0);
    while at < bytes.len() {
        let code = (bytes[at] == b'%').then(|| text.get(at + 1..at + 3)).flatten().and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    out
}

fn image_size(source: &str, room: f32) -> (f32, f32) {
    let Some((w, h)) = data_picture(source).and_then(|picture| picture.size()) else { return (16.0, 16.0) };
    let (w, h) = (w as f32, h as f32);
    let part = if room > 0.0 { (room / w).min(1.0) } else { 1.0 };
    (w * part, h * part)
}

/// The part of the size that the middle of small letters is over their foot, for `vertical-align: middle`.
const MIDDLE: f32 = 0.2996;

/// How much larger than the text around it a formula is.
const LARGER: f32 = 1.21;
/// The room after each letter of the text, in ems of a formula in it.
fn track(piece: &Piece, setting: &Setting) -> f32 {
    setting.ty.tracking / (piece.look.size * LARGER)
}

fn extent(piece: &Piece, setting: &Setting, room: f32) -> Extent {
    let size = setting.ty.size * piece.look.size;
    match &piece.what {
        What::Caret => (5.0, size * 0.88, size * 0.12),
        What::ImageIcon => (size * 1.3, size * 0.86, size * 0.14),
        What::Image { source, .. } => {
            let (w, h) = image_size(source, room);
            (w, h / 2.0 + size * MIDDLE, h / 2.0 - size * MIDDLE)
        }
        What::Math { tex, display, of } => Formula::get(tex, *display, track(piece, setting)).map_or((0.0, 0.0, 0.0), |formula| formula.extent(*of, size * LARGER, room)),
        What::Words(_) | What::Viz { .. } => (0.0, 0.0, 0.0),
    }
}

fn element(piece: &Piece, leaf: &Leaf, room: f32, env: &Rc<Env>) -> Option<(El, String, f32)> {
    let size = leaf.setting.ty.size * piece.look.size;
    let (w, above, below) = extent(piece, &leaf.setting, room);
    let ink = leaf.setting.ink;
    Some(match &piece.what {
        What::Caret => {
            let bar = row().size(2.0, size).radius(1.0).bg(move || tokens().muted).breathe(1.2);
            (row().size(w, above + below).pad_each(3.0, 0.0, 0.0, 0.0).child(bar).label("").unselectable(), String::new(), above)
        }
        What::ImageIcon => {
            let icon = mask(PICTURE).color(move || tokens().muted).size(size, size).shrink(0.0);
            (row().size(w, above + below).child(icon), String::new(), above)
        }
        What::Image { source, alt } => {
            let picture = data_picture(source)?;
            let (env, from, name) = (env.clone(), source.clone(), alt.clone());
            let framed = row().size(w, above + below).children([
                image(picture).fit(Fit::Fill).fill().radius(size::RADIUS_LG),
                row().fill().radius(size::RADIUS_LG).border(1.0, move || tokens().image_edge),
            ]);
            let shown = framed.cursor(Cursor::ZoomIn).role(Role::Image).label(alt.clone());
            let shown = if env.hooks.view_image.is_some() {
                shown.on_click(move || if let Some(view) = &env.hooks.view_image { view(&name, &from) })
            } else {
                shown
            };
            (shown, String::new(), above)
        }
        What::Math { tex, display, of } => {
            let formula = Formula::get(tex, *display, track(piece, &leaf.setting))?;
            // Copied once, whatever parts it is in.
            let source = match of {
                Of::Whole => format!("$${tex}$$"),
                Of::Part { line: 0, at: 0 } => format!("${tex}$"),
                Of::Part { .. } => String::new(),
            };
            (formula.draw(*of, size * LARGER, room, move || ink.of(&tokens())).label(source.clone()), source, above)
        }
        What::Words(_) | What::Viz { .. } => return None,
    })
}

/// What a link does when it is pressed.
fn follow(link: &Link, env: &Env) {
    match &link.file {
        Some(file) => if let Some(open) = &env.hooks.open_file { open(file) },
        None => (env.hooks.open_web)(&link.href),
    }
}

fn written(set: &Set, leaf: &Leaf, room: f32, env: &Rc<Env>) -> Rich {
    let mut rich = Rich::new();
    let mut at = 0;
    let add = |rich: Rich, part: &crate::inline::Part| match part.object.and_then(|piece| match leaf.inline.pieces.get(piece) {
        Some(piece) => element(piece, leaf, room, env),
        None => Some((row().size(part.style.object.map_or(0.0, |size| size.0), 0.0), String::new(), 0.0)),
    }) {
        Some((el, words, above)) => rich.element_for(el, &words, Some(above)),
        None => rich.span(&set.text[part.range.clone()], part.style),
    };
    while at < set.parts.len() {
        let link = set.parts[at].link;
        let end = at + set.parts[at..].iter().take_while(|part| part.link == link).count();
        let parts = &set.parts[at..end];
        at = end;
        rich = match link {
            Some(link) => {
                let (to, env) = (leaf.inline.links[link].clone(), env.clone());
                rich.linked(move || follow(&to, &env), |rich| parts.iter().fold(rich, add))
            }
            None => parts.iter().fold(rich, add),
        };
    }
    rich
}

fn laid(set: &Set, width: f32, scale: f32) -> TextLayout {
    with_text(|system| system.rich_paragraph(&set.text, &set.base, &set.spans(), scale, width * scale).in_width(width * scale))
}

/// A text as it is set where nothing limits its width.
pub(crate) fn set_of(leaf: &Leaf, room: f32, scale: f32) -> Set {
    Set::new(&leaf.inline, &leaf.setting, scale, &tokens(), true, |piece| extent(piece, &leaf.setting, room))
}

pub(crate) fn lines(leaf: Signal<Leaf>, env: &Rc<Env>) -> El {
    let place = col();
    let measured = place.measured();
    // Only where it matters: most texts are the same at any width.
    let width = memo(move || {
        let needs = leaf.with(|leaf| leaf.setting.wrap != Wrap::Plain || leaf.inline.pieces.iter().any(|piece| match &piece.what {
            What::Words(words) => words.contains(['/', '|', '}', '%', '-']),
            What::Image { .. } | What::Math { .. } => true,
            _ => false,
        }));
        if needs { measured.get().0 } else { 0.0 }
    });
    let over = signal(None::<usize>);
    let files = env.hooks.open_file.is_some();
    let set = memo(move || {
        let (leaf, room, scale) = (leaf.get(), width.get(), scale().get());
        let mut set = Set::new(&leaf.inline, &leaf.setting, scale, &tokens(), files, |piece| extent(piece, &leaf.setting, room));
        set.wrap(leaf.setting.wrap, room, scale);
        Rc::new(set)
    });
    let env = env.clone();
    let words = {
        let env = env.clone();
        rich(move || written(&set.get(), &leaf.get(), width.get(), &env)).text_as(move || set.get().base)
    };
    #[cfg(test)]
    crate::reference::note(words, move || set.with(|set| (set.text.clone(), set.base, set.spans())));
    let boxes = memo(move || set.with(|set| !set.backs.is_empty()));
    let marked = crate::found::findable(words, move || set.with(|set| crate::found::Set { text: set.text.clone(), base: set.base, spans: set.spans() }));
    let place = place.child_if(move || boxes.get(), move || canvas(move |painter| backs(&set.get(), painter)).fill().click_through()).child(marked);

    let at = move |x: f32, y: f32| -> Option<usize> {
        let set = set.peek();
        if set.parts.iter().all(|part| part.link.is_none()) {
            return None;
        }
        let scale = scale().peek();
        let text = laid(&set, measured.peek().0, scale);
        let (x, y) = (x * scale, y * scale);
        let line = text.line_rect(text.line_at(y));
        if y < line.y || y >= line.y + line.h || x < line.x || x >= line.x + line.w {
            return None;
        }
        let place = text.hit(x, y);
        let byte = if place.upstream { place.byte.checked_sub(1)? } else { place.byte };
        set.parts.iter().find(|part| part.range.contains(&byte))?.link
    };
    let (left, menu) = (env.clone(), env.clone());
    words.on_event(move |event| match event {
        Event::Move(point) => {
            let now = at(point.x, point.y);
            if over.peek() != now {
                over.set(now);
                if let Some(tip) = &env.hooks.link_tip {
                    tip(now.map(|link| leaf.with(|leaf| leaf.inline.links[link].title.clone())), (point.wx, point.wy));
                }
            }
            false
        }
        _ => false,
    });
    // Around the words: letting go of any button over them would open the link, too.
    place.on_event(move |event| match event {
        Event::Down(point) if point.button == PointerButton::Right => {
            let link = at(point.x, point.y).map(|link| leaf.with(|leaf| leaf.inline.links[link].clone()));
            match (link.and_then(|link| link.file), &menu.hooks.file_menu) {
                (Some(file), Some(show)) => {
                    show(&file, (point.wx, point.wy));
                    true
                }
                _ => false,
            }
        }
        _ => false,
    });
    words.on_hover(move |on| if !on && over.peek().is_some() {
        over.set(None);
        if let Some(tip) = &left.hooks.link_tip {
            tip(None, (0.0, 0.0));
        }
    });
    place
}

fn backs(set: &Set, painter: &mut Painter) {
    let (scale, tokens) = (scale().get(), tokens());
    let text = laid(set, painter.w(), scale);
    for back in &set.backs {
        for part in text.selection(back.range.clone()) {
            let foot = text.line_baseline(text.line_at(part.y + part.h / 2.0));
            let style = set.parts.iter().find(|one| one.range.start == back.range.start).map(|one| one.style).unwrap_or_default();
            let (rise, pad) = (style.rise * style.size.unwrap_or(0.0), style.pad);
            let (x, y) = (part.x / scale - pad, (foot - back.above) / scale - rise);
            let (w, h) = (part.w / scale + 2.0 * pad, (back.above + back.below) / scale);
            let look = match back.chip {
                Chip::Code => BoxLook { fill: fade(tokens.foreground, 0.07).into(), radii: [size::RADIUS_XS; 4], ..Default::default() },
                Chip::Key => BoxLook { radii: [size::RADIUS_XS; 4], border: Some((1.0, tokens.border)), ..Default::default() },
                Chip::Mark => BoxLook { fill: rgb(0xFFFF00).into(), ..Default::default() },
                Chip::None => continue,
            };
            painter.shape(x, y, w, h, look);
        }
    }
}

/// The formulas that cannot be drawn and the visualizations nothing shows, as words; and formulas in a line in the parts
/// that may stand in different ones.
pub(crate) fn in_words(inline: &mut Inline, setting: &Setting) {
    for mut piece in std::mem::take(&mut inline.pieces) {
        match &piece.what {
            What::Math { tex, display, .. } => match Formula::get(tex, *display, track(&piece, setting)) {
                None => {
                    piece.look.ink = Some(Ink::Error);
                    piece.what = What::Words(tex.clone());
                }
                Some(_) if *display => {}
                Some(formula) => {
                    for (line, parts) in formula.lines().into_iter().enumerate() {
                        if line > 0 {
                            inline.pieces.push(Piece { what: What::Words("\n".into()), ..piece.clone() });
                        }
                        inline.pieces.extend((0..parts).map(|at| Piece { what: What::Math { tex: tex.clone(), display: false, of: Of::Part { line, at } }, ..piece.clone() }));
                    }
                    continue;
                }
            },
            What::Viz { source, title, wide } => {
                let viz = Viz { source: source.clone(), title: title.clone(), wide: *wide };
                piece.what = What::Words(viz.elsewhere());
            }
            _ => {}
        }
        inline.pieces.push(piece);
    }
}

impl Look {
    pub(crate) fn setting(&self) -> Setting {
        Setting { ty: self.ty, ink: self.ink, wrap: Wrap::Plain, align: 0.0, breaks: true }
    }
}
