//! The field: one editor for plain typing and for Vim's keys, with what its text names drawn as chips.

use hayai::*;
use hayai::PointerButton;
use klein_look::{icon, *};
use klein_look::icons::{self, Icon};
use klein_look::marks::{agent_brand, brand_icon, brand_svg, model_brand};
use klein_model::shared::mentions::MentionRange;
use klein_model::shared::passages::{PassageRange, Span, outside_passages, passage_parts, passage_remains};
use klein_model::shared::references::inline_label;
use klein_wire::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ops::Range;

use crate::actions::{How, Suggestion};
use crate::state::*;
use crate::vim::Mode;

const TEXT: Type = Type::new(14.0, 22.0);
/// How wide an "@" is in it, which is the room a chip's icon has.
const AT: f32 = 13.4;

/// What a mention is, as a drawing: its maker's mark, a computer, a chat, a file; on a passage, the reply to it.
fn mention_drawing(reference: &Reference) -> Result<Icon, &'static str> {
    Ok(match reference {
        Reference::PassageReference(_) => icons::REPLY,
        Reference::Mention(Mention::Machine(_)) => icons::MONITOR,
        Reference::Mention(Mention::File(f)) => if f.directory == Some(true) { icons::FOLDER } else { icons::FILE },
        Reference::Mention(Mention::Model(m)) => {
            let brand = match &m.model {
                Some(model) if m.agent.as_str() != "claude" => model_brand(m.agent.as_str(), Some(&format!("{model} {}", m.name))),
                _ => agent_brand(m.agent.as_str()),
            };
            return Err(brand.unwrap_or_default());
        }
        _ => icons::MESSAGES_SQUARE,
    })
}
pub(crate) fn mention_icon(reference: &Reference, size: f32) -> El {
    match mention_drawing(reference) {
        Ok(i) => icon(i, size),
        Err(brand) => brand_icon(brand, size).unwrap_or_else(|| col().size(size, size)),
    }
}
/// The same as the text of a drawing, which is made once.
fn mention_svg(reference: &Reference) -> &'static str {
    thread_local!(static MADE: RefCell<HashMap<&'static str, &'static str>> = RefCell::default());
    match mention_drawing(reference) {
        Err(brand) => brand_svg(brand).unwrap_or_default(),
        Ok(i) => MADE.with_borrow_mut(|all| *all.entry(i.name).or_insert_with(|| i.svg(12.0, 12.0, false).leak())),
    }
}

#[derive(Clone)]
struct Chip {
    at: Range<usize>,
    icon: Option<(&'static str, usize)>,
    /// Characters that keep their place without being seen: a passage's quotation marks and arrow.
    hidden: Vec<usize>,
    note: Option<usize>,
    passage: bool,
}

fn chips_of(c: Ctx) -> Vec<Chip> {
    let all = c.references();
    c.chips.with(|ranges| ranges.iter().map(|r| {
        let reference = &all[r.reference];
        let Reference::PassageReference(p) = reference else {
            return Chip { at: r.start..r.end, icon: Some((mention_svg(reference), 0)), hidden: vec![], note: None, passage: false };
        };
        let (close, arrow) = passage_parts(p);
        Chip { at: r.start..r.end, icon: arrow.map(|a| (mention_svg(reference), a)), hidden: vec![0, close], note: arrow, passage: true }
    }).collect())
}

/// Colours the chips. The state from line to line is where the next one starts in the text.
fn highlight(c: Ctx, over: Option<(usize, bool)>) -> Highlight {
    let chips = chips_of(c);
    let t = tokens().exact;
    let ground = |part: f64| -> Color { t.foreground.fade(part).into() };
    let (plain, hover, down) = (ground(0.09), ground(0.17), ground(0.24));
    let (soft, ink, clear): (Color, Color, Color) = (t.foreground.fade(0.74).into(), t.foreground.into(), Color::CLEAR);
    let (radius, pad) = if c.vim_on.get() { (4.0, 0.0) } else { (3.0, 0.0) };
    Highlight::lines(move |from, line, _, look| {
        let from = from as usize;
        for chip in chips.iter().filter(|x| x.at.start >= from && x.at.end <= from + line.len()) {
            let back = match over {
                Some((at, pressed)) if at == chip.at.start => if pressed { down } else { hover },
                _ => plain,
            };
            let base = SpanStyle { background: Some(back), radius, pad, color: Some(if chip.passage { soft } else { ink }), ..SpanStyle::default() };
            let mut cuts: Vec<(usize, SpanStyle, usize)> = chip.hidden.iter().map(|at| (*at, SpanStyle { color: Some(clear), ..base.clone() }, 0)).collect();
            if let Some((svg, at)) = chip.icon {
                cuts.push((at, SpanStyle { object: Some((AT, 12.0)), ..base.clone() }, 1));
                look.signs.push(Sign { at: chip.at.start - from + at, icon: svg, color: if chip.passage { soft } else { ink } });
            }
            cuts.sort_by_key(|x| x.0);
            let start = chip.at.start - from;
            let end = chip.at.end - from;
            let mut at = start;
            let style = |at: usize| if chip.note.is_some_and(|n| at > start + n) { SpanStyle { color: Some(ink), ..base.clone() } } else { base.clone() };
            for (place, special, _) in cuts {
                let place = start + place;
                let Some(width) = line.get(place..end).and_then(|rest| rest.chars().next()).map(char::len_utf8) else { continue };
                if place > at {
                    look.spans.push(SpanRun { range: at..place, style: style(at) });
                }
                look.spans.push(SpanRun { range: place..place + width, style: special });
                at = place + width;
            }
            if at < end {
                look.spans.push(SpanRun { range: at..end, style: style(at) });
            }
        }
        (from + line.len() + 1) as u64
    })
}

fn hint(c: Ctx) -> String {
    if c.dictating() || !c.completion.with(String::is_empty) {
        return String::new();
    }
    let v = c.view.get();
    const ASK: &str = "Ask anything. @ to mention, / for commands";
    let agent = agent_label(v.provider.as_ref(), "the agent");
    if c.hero {
        let none = v.agents.providers.as_ref().is_some_and(|all| !all.iter().any(|p| p.installed));
        return if v.provider.is_none() && none { "Install or sign in to an agent to start" } else if v.no_folder { "Choose a folder to start" } else if v.provider.is_none() { "Pick an agent to start" } else { ASK }.into();
    }
    if v.disabled {
        v.disabled_reason.clone().unwrap_or_else(|| "No live session".into())
    } else if v.running {
        if v.joins { "Add to this turn\u{2026}" } else { "Queue a follow-up\u{2026}" }.into()
    } else if v.waiting == Some(Waiting::Starting) {
        format!("Ask a follow-up while {agent} starts\u{2026}")
    } else if v.history || v.waiting.is_some() {
        "Ask a follow-up\u{2026}".into()
    } else {
        ASK.into()
    }
}

fn bare(k: &KeyEvent) -> bool {
    !k.mods.shift && !k.mods.ctrl && !k.mods.alt && !k.mods.meta
}

/// A key as Vim names it. None: one that isn't for it.
fn vim_key(k: &KeyEvent) -> Option<String> {
    let name = match &k.key {
        Key::Escape => "Esc",
        Key::Enter => "CR",
        Key::Backspace => "BS",
        Key::Delete => "Del",
        Key::Insert => "Ins",
        Key::Left => "Left",
        Key::Right => "Right",
        Key::Up => "Up",
        Key::Down => "Down",
        Key::Home => "Home",
        Key::End => "End",
        Key::Char(c) if k.mods.ctrl && !k.mods.alt && !k.mods.meta && !k.mods.shift => return Some(format!("<C-{c}>")),
        Key::Char(_) | Key::Space if !k.mods.ctrl && !k.mods.meta => return k.text.clone().filter(|t| !t.is_empty()),
        _ => return None,
    };
    Some(format!("<{name}>"))
}

impl Ctx {
    fn passages(self) -> Vec<Range<usize>> {
        let all = self.references();
        self.mentions.with(|m| m.iter().filter(|r| matches!(all[r.reference], Reference::PassageReference(_))).map(|r| r.start..r.end).collect())
    }

    /// Gives the key to Vim, and does what it says. False: it isn't Vim's.
    fn vim_press(self, key: &str) -> bool {
        let vim = self.vim.peek();
        let value = self.value.peek();
        let (s, head) = untrack(|| (self.editing().selection(), self.editing().cursor()));
        let from = if head == s.start { s.end } else { s.start };
        let was = vim.mode();
        let Some(turn) = vim.key(key, &value, (from, head), &untrack(|| self.passages())) else { return false };
        let locked = self.now().disabled || self.submitting.peek();
        let buffer = self.editing().buffer();
        if let Some((range, text)) = turn.edit.filter(|_| !locked) {
            buffer.replace(range, &text);
        }
        for _ in 0..turn.history.unsigned_abs().min(1000) {
            let did = if locked { false } else if turn.history < 0 { buffer.undo() } else { buffer.redo() };
            if !did {
                break;
            }
        }
        let now = buffer.peek().to_string();
        if let Some((from, to)) = turn.select {
            self.editing().select(floor(&now, from)..floor(&now, to));
        } else if turn.history != 0 {
            let at = floor(&now, untrack(|| self.editing().cursor()));
            self.editing().select(at..at);
        }
        if was != vim.mode() || key == "<Esc>" {
            self.insert_mode.set(vim.inserts());
            self.vim_label.set(vim.label().into());
        }
        self.vim_line.set(vim.line());
        true
    }

    /// Ctrl+S, in either mode: sets the message aside.
    fn stash_press(self, k: &KeyEvent) -> bool {
        if k.key != Key::Char('s') || k.mods.shift || k.mods.alt || k.mods.ctrl == k.mods.meta {
            return false;
        }
        if !k.repeat && !self.now().disabled && !self.submitting.peek() {
            self.stash_draft();
        }
        true
    }
    /// The keys of the drawer of messages set aside. A held Enter after restoring must never send the restored message.
    pub(crate) fn drawer_press(self, k: &KeyEvent) -> bool {
        if !k.repeat {
            self.held_key.set(None);
        }
        if self.held_key.peek().is_some_and(|key| key == k.key) {
            return true;
        }
        let Some(at) = self.stash_at.peek() else { return false };
        if k.mods.alt || k.mods.shift {
            return false;
        }
        let all = self.stash.peek();
        let command = k.mods.ctrl || k.mods.meta;
        let message = all.get(at);
        match (&k.key, message) {
            (Key::Escape, _) => {
                self.stash_at.set(None);
                self.field.focus();
            }
            (Key::Down, Some(_)) if !command => self.stash_at.set(Some((at + 1) % all.len())),
            (Key::Up, Some(_)) if !command => self.stash_at.set(Some((at + all.len() - 1) % all.len())),
            (Key::Enter, Some(m)) if !command => {
                self.held_key.set(Some(Key::Enter));
                if !k.repeat {
                    self.restore_stashed(m.clone());
                }
            }
            (Key::Backspace, Some(m)) if command => {
                self.held_key.set(Some(Key::Backspace));
                if !k.repeat {
                    self.delete_stashed(&m.id);
                }
            }
            _ => return false,
        }
        true
    }

    /// Something is said over the field that Escape puts away. True when there was.
    fn dismiss(self) -> bool {
        let image = untrack(|| self.shown_image_warning());
        let sign_in = untrack(|| self.shows_sign_in());
        let dictation = untrack(|| self.dictation_error()).is_some();
        if !(self.picking.peek() || self.attach_note.peek().is_some() || self.send_note.peek().is_some() || dictation || image.is_some() || sign_in) {
            return false;
        }
        if self.picking.peek() {
            self.abandon_pick();
        }
        self.attach_note.set(None);
        self.send_note.set(None);
        self.app.dismiss_dictation_error();
        if let Some((_, key)) = image {
            self.hidden_image.set(Some(key));
        }
        if sign_in {
            self.dismiss_sign_in();
        }
        true
    }
    pub(crate) fn shown_image_warning(self) -> Option<(String, String)> {
        self.image_warning().filter(|(_, key)| !key.is_empty() && self.hidden_image.with(|h| h.as_ref() != Some(key)))
    }
    pub(crate) fn shows_sign_in(self) -> bool {
        // Said once: a start that failed for the sign-in has the same steps under the box.
        self.hero && !crate::errors::start_wants_sign_in(self) && self.view.with(|v| v.provider.as_ref().is_some_and(|p| {
            v.agents.providers.as_ref().is_some_and(|all| all.iter().any(|s| s.provider == *p && s.installed && s.authenticated == Some(false)))
                && !self.app.sign_in_dismissed.with(|all| all.get(&v.connection_id).is_some_and(|d| d.contains(p.as_str())))
        }))
    }
    pub(crate) fn dismiss_sign_in(self) {
        let v = self.now();
        if let Some(p) = &v.provider {
            self.app.dismiss_sign_in(&v.connection_id, p);
        }
    }

    /// The composer's own keys. True: the field has nothing to do with it any more.
    fn press(self, k: &KeyEvent) -> bool {
        let changed = k.mods.shift || k.mods.ctrl || k.mods.alt || k.mods.meta;
        // Changed Tabs go elsewhere. They must never accept a suggestion or hold the user while the files load.
        if k.key == Key::Tab && changed {
            return false;
        }
        let open = self.menu_open.peek();
        let all: Vec<Suggestion> = if open { untrack(|| self.suggested()) } else { vec![] };
        let enter = k.key == Key::Enter && !k.mods.shift;
        if !all.is_empty() {
            let at = self.selected.peek().min(all.len() - 1);
            match k.key {
                Key::Down => self.selected.set((at + 1) % all.len()),
                Key::Up => self.selected.set((at + all.len() - 1) % all.len()),
                Key::Enter if enter => self.pick(&all[at], false),
                Key::Tab => self.pick(&all[at], true),
                _ => return self.press_on(k, open, enter),
            }
            return true;
        }
        self.press_on(k, open, enter)
    }
    fn press_on(self, k: &KeyEvent, open: bool, enter: bool) -> bool {
        // A mention whose first rows are still loading isn't sent half typed.
        if open && (enter || k.key == Key::Tab) && self.token.with_peek(|t| t.as_ref().is_some_and(|t| !t.command)) && !untrack(|| self.files_current()) {
            return true;
        }
        // A chip goes, and is passed, as one.
        if !open && bare(k) {
            let s = untrack(|| self.editing().selection());
            if s.is_empty() {
                let (before, after) = self.chips.with_peek(|all| (all.iter().find(|r| r.end == s.start).cloned(), all.iter().find(|r| r.start == s.start).cloned()));
                match (&k.key, before, after) {
                    (Key::Backspace, Some(r), _) | (Key::Delete, _, Some(r)) => {
                        self.replace(r.start, r.end, "");
                        return true;
                    }
                    (Key::Left, Some(MentionRange { start: at, .. }), _) | (Key::Right, _, Some(MentionRange { end: at, .. })) => {
                        self.editing().select(at..at);
                        return true;
                    }
                    _ => {}
                }
            }
        }
        if open && k.key == Key::Escape {
            self.dismissed.set(self.token.peek().map(|t| (t.command, t.start)));
            return true;
        }
        // Paging is the conversation's unless the prompt scrolls itself, and so is Ctrl+Home or End while there is no draft
        // to move through.
        if !self.hero && !open && !k.mods.shift && !k.mods.alt {
            let paging = matches!(k.key, Key::PageUp | Key::PageDown) && !self.overflows();
            let jumping = matches!(k.key, Key::Home | Key::End) && (k.mods.ctrl || k.mods.meta) && self.value.with_peek(String::is_empty);
            if paging || jumping {
                let keys = self.thread_keys.peek();
                return keys.is_some_and(|f| {
                    f(k.key.clone());
                    true
                });
            }
        }
        if k.key == Key::Escape && self.dismiss() {
            return true;
        }
        if matches!(k.key, Key::Up | Key::Down) && bare(k) && self.walk_history(k.key == Key::Up) {
            return true;
        }
        if enter {
            // While dictating it says "done speaking", so half a message never goes out.
            if untrack(|| self.dictating()) {
                if !k.repeat {
                    self.app.finish_dictation();
                }
            } else {
                self.submit(if k.mods.ctrl || k.mods.meta { How::Away } else if k.mods.alt { How::Queue } else { How::Plain });
            }
            return true;
        }
        false
    }
    fn overflows(self) -> bool {
        untrack(|| self.field.content_size().get().1 > self.field.placed().get().h + 1.0)
    }

    /// Tab writes out the rest of what is suggested, as an edit Undo takes back.
    fn accept(self, k: &KeyEvent) -> bool {
        let rest = self.completion.peek();
        let s = untrack(|| self.editing().selection());
        let end = self.value.with_peek(String::len);
        if rest.is_empty() || k.key != Key::Tab || !bare(k) || self.submitting.peek() || self.now().disabled || s != (end..end) {
            return false;
        }
        self.replace(end, end, &rest);
        self.prediction.set(None);
        true
    }

    fn field_press(self, k: &KeyEvent) -> bool {
        // Everything in the drawer comes before Vim and the prompt's own keys.
        if self.drawer_press(k) || self.stash_press(k) {
            return true;
        }
        let off = self.now().disabled;
        if off {
            return false;
        }
        let suggests = !self.completion.with_peek(String::is_empty);
        if !self.vim_on.peek() {
            if self.accept(k) {
                return true;
            }
            if suggests && k.key == Key::Escape {
                self.prediction.set(None);
                return true;
            }
            if k.key == Key::Enter && k.mods.shift {
                if !self.submitting.peek() {
                    self.editing().insert("\n");
                }
                return true;
            }
            return self.press(k);
        }
        if self.submitting.peek() {
            return false;
        }
        let vim = self.vim.peek();
        if vim.line().is_none() {
            if k.key == Key::Escape {
                if suggests {
                    self.prediction.set(None);
                }
                return self.vim_press("<Esc>");
            }
            if vim.mode() == Mode::Insert {
                if k.key == Key::Enter && k.mods.shift {
                    self.editing().insert("\n");
                    return true;
                }
                if self.accept(k) || self.press(k) {
                    return true;
                }
            } else if k.key == Key::Enter && !k.mods.shift {
                return self.press(k);
            }
        }
        if k.key == Key::Tab && vim.line().is_none() {
            return false;
        }
        match vim_key(k) {
            Some(key) => self.vim_press(&key) || !vim.inserts(),
            // Copying and the window's own shortcuts.
            None => false,
        }
    }

    /// The chip under a point of the window.
    fn chip_at(self, x: f32, y: f32) -> Option<MentionRange> {
        let b = self.field.bounds();
        if x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h {
            return None;
        }
        let at = self.editing().byte_at(x, y);
        self.chips.with_peek(|all| all.iter().find(|r| at >= r.start && at < r.end).cloned())
    }
    /// Where a chip is in the window, on the line that `x, y` is on.
    fn chip_box(self, chip: &MentionRange, x: f32, y: f32) -> Rect {
        let b = self.field.bounds();
        let on = |x: f32| {
            let at = self.editing().byte_at(x, y);
            x > b.x && x < b.x + b.w && at >= chip.start && at < chip.end
        };
        let (mut left, mut right) = (x, x);
        while on(left - 1.0) {
            left -= 1.0;
        }
        while on(right + 1.0) {
            right += 1.0;
        }
        let scrolled = untrack(|| self.field.scrolled().get().1);
        let line = ((y - b.y + scrolled) / TEXT.line).floor();
        Rect { x: left, y: b.y - scrolled + line * TEXT.line + 2.0, w: right - left, h: 18.0 }
    }
    fn chip_pointer(self, e: &Event, over: Signal<Option<(usize, bool)>>, held: &Cell<Option<usize>>) -> bool {
        match e {
            Event::Move(p) => {
                let chip = self.chip_at(p.wx, p.wy);
                over.set(chip.map(|r| (r.start, held.get() == Some(r.start))));
                held.get().is_some()
            }
            // A press belongs to the chip: the caret stays where it was.
            Event::Down(p) if p.button == PointerButton::Left => {
                let Some(chip) = self.chip_at(p.wx, p.wy) else { return false };
                held.set(Some(chip.start));
                over.set(Some((chip.start, true)));
                self.field.focus();
                true
            }
            Event::Up(p) => {
                let Some(start) = held.take() else { return false };
                let chip = self.chip_at(p.wx, p.wy).filter(|r| r.start == start);
                over.set(chip.as_ref().map(|r| (r.start, false)));
                let Some(chip) = chip else { return true };
                let all = untrack(|| self.references());
                if let Reference::PassageReference(reference) = &all[chip.reference] {
                    self.passage.set(Some(OpenPassage { start, reference: reference.clone(), pill: self.chip_box(&chip, p.wx, p.wy) }));
                }
                true
            }
            Event::Cancel => {
                held.set(None);
                over.set(None);
                false
            }
            _ => false,
        }
    }

    /// Without Vim: an edit that cut into a passage takes the rest of it, and the cursor never stands in one.
    fn keep_passages_whole(self) {
        let c = self;
        let ranges = move || {
            let all = c.references();
            c.mentions.with(|m| m.iter().filter(|r| matches!(all[r.reference], Reference::PassageReference(_))).map(|r| PassageRange { start: r.start, end: r.end, reference: r.reference }).collect::<Vec<_>>())
        };
        // As they were before the edit: what follows the text has already moved on.
        let before = RefCell::new((c.value.peek(), untrack(ranges), untrack(|| c.references())));
        effect(move || {
            let value = c.value.get();
            let now = (value.clone(), ranges(), c.references());
            let (old, held, references) = before.replace(now);
            if old == value || c.vim_on.peek() || c.put.peek().as_ref() == Some(&value) {
                return;
            }
            if let Some(rest) = passage_remains(&old, &value, &held, &references) {
                c.soon(move |c| if c.value.peek() == value {
                    c.replace(rest.start, rest.end, "");
                });
            }
        });
        let editing = c.editing();
        let was = Cell::new(Span { start: 0, end: 0 });
        effect(move || {
            let s = editing.selection();
            let now = Span { start: s.start, end: s.end };
            let old = was.replace(now.clone());
            if c.vim_on.peek() {
                return;
            }
            let spans: Vec<Span> = untrack(|| c.passages()).into_iter().map(|r| Span { start: r.start, end: r.end }).collect();
            if let Some(out) = outside_passages(&spans, old, now) {
                was.set(out.clone());
                let back = untrack(|| editing.cursor()) == s.start;
                editing.select(if back { out.end..out.start } else { out.start..out.end });
            }
        });
    }
}

pub(crate) fn field(c: Ctx) -> El {
    let over = signal(None::<(usize, bool)>);
    let field = c.field;
    let off = move || c.view.with(|v| v.disabled);
    field
        .typed(TEXT)
        .color(move || if off() { tokens().exact.foreground.fade(0.75).into() } else { tokens().foreground })
        .hint(move || hint(c))
        .grow()
        .min_w(0.0)
        .focus_ring(false)
        .pad(4.0, 4.0)
        .caret_jumps()
        .label("Message")
        .read_only(move || off() || c.submitting.get())
        .disabled(off)
        .describe(move || {
            let rest = c.completion.get();
            if rest.is_empty() { String::new() } else { format!("Press Tab to complete: {}{rest}", c.value.get()) }
        })
        .on_key(move |k| k.down && (c.first.peek().is_some_and(|first| first(k)) || c.field_press(k)))
        .on_paste(move |p| c.vim.peek().line().is_none() && c.paste(&p));
    let held = Cell::new(None);
    field.on_event(move |e| {
        if matches!(e, Event::Down(_)) {
            // The field keeps a press for itself, and the window counts them: Ctrl is not held by itself any more.
            c.app.pointer_used();
        }
        c.chip_pointer(e, over, &held)
    });
    effect(move || {
        field.highlight(highlight(c, over.get()));
    });
    effect(move || {
        let t = tokens();
        field.hint_color(t.muted);
        field.selection_bg(t.exact.accent.fade(if c.vim_on.get() { 0.24 } else { 0.28 }).into());
        if c.vim_on.get() && !c.insert_mode.get() {
            // Vim's cursor covers the character it is on.
            field.caret(if field.focused().get() { t.exact.foreground.fade(0.5).into() } else { Color::CLEAR }, 8.0);
        } else {
            field.caret(t.foreground, if c.vim_on.get() { 2.0 } else { 1.0 });
        }
    });
    effect(move || {
        field.cursor(if over.get().is_some() { Cursor::Hand } else { Cursor::Text });
    });
    // Vim starts in normal mode each time it is turned on.
    let window = window_size(this_window());
    effect(move || {
        // A low window leaves the prompt less room.
        let high = window.get().1;
        let (least, most) = if c.vim_on.get() { (48.0, if high < 480.0 { (high * 0.5 - 104.0).max(24.0) } else { 200.0 }) } else { (46.0, if high < 480.0 { (high * 0.5 - 104.0).max(24.0) } else { 200.0 }) };
        field.min_h(f32::min(least, most) + 8.0).max_h(most + 8.0);
    });
    effect(move || {
        let on = c.vim_on.get();
        c.vim.peek().reset();
        c.insert_mode.set(!on);
        c.vim_label.set("Normal".into());
        c.vim_line.set(None);
    });
    c.keep_passages_whole();

    // The keyboard is the prompt's when its chat comes in front, when it is asked for, and when it can be typed in again.
    let asked = memo(move || (c.active.get(), c.app.focus_composer.get(), c.view.with(|v| v.disabled), c.vim_on.get()));
    effect(move || {
        let (active, _, disabled, _) = asked.get();
        if active && !disabled && c.app.modals.peek() == 0 {
            c.soon(|c| if c.active.peek() && c.app.modals.peek() == 0 {
                c.field.focus();
            });
        }
    });

    let completion = move || row()
        .pin(Some(4.0), Some(4.0), Some(4.0), None)
        .click_through()
        .semantics(|s| s.hidden = true)
        .child(rich(move || {
            let t = tokens();
            Rich::new()
            .span(&c.value.get(), SpanStyle { color: Some(Color::CLEAR), ..SpanStyle::default() })
            .span(&c.completion.get(), SpanStyle { color: Some(t.muted), ..SpanStyle::default() })
            .span("\u{2002}Tab", SpanStyle { color: Some(t.muted), size: Some(size::TEXT_MICRO), ..SpanStyle::default() })
        }).typed(TEXT).grow().min_w(0.0));
    let typing = row().grow().min_w(0.0).child(field).child_if(move || !c.completion.with(String::is_empty), completion);
    col()
        .grow()
        .min_w(0.0)
        .child(typing)
        // What is typed after `:` or `/`.
        .child_if(move || c.vim_line.with(Option::is_some), move || row().pad(4.0, 2.0).child(words(move || c.vim_line.get().unwrap_or_default(), Type::new(size::TEXT_MICRO, 16.0).mono().tracking(0.02)).color(move || tokens().foreground)))
}

/// What a mention says in words, for lists.
pub(crate) fn label_of(reference: &Reference) -> String {
    inline_label(reference).unwrap_or_default().to_owned()
}
