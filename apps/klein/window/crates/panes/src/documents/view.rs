//! A PDF: its pages under a toolbar. Pages render as they scroll into view; text can be selected, and a box dragged over a
//! formula or diagram; either goes to the composer with "Ask about this".

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::{App, DocumentAsk, PdfPicture};
use klein_kit::{At, Bar, Button, Entry, IconButton, Kind, Menu, MenuItem, Size, TextField, Tip, Variant, item_button, scrollbar, spinner};
use klein_look::motion::{self, Appear, Moves};
use klein_look::surface::{FROST, Surfaces};
use klein_look::{Type, fade, icon, icons, size, tokens, words};
use klein_model::document_links::{DocumentMatch, DocumentPlace, Region, ZOOM_MAX, ZOOM_MIN, Zoom, region_between, step_zoom};
use klein_wire::{Bytes, FileLinkAction};

use super::text::{Grain, Place, Selected, Texts, holds, marks};
use super::{Document, OneLine, Open, PANEL_X, error_line, find, name_button, thumbs, tool, toolbar};
use crate::scroll::scrollbar_across;
use crate::within::Within;

/// Space around and between the pages.
const PAD: f64 = 16.0;
const GAP: f64 = 12.0;
/// A page's picture never gets more pixels than this (a 4x zoom on a big poster would).
const MAX_PIXELS: f64 = 24_000_000.0;
/// Nor more on a side: that is as much as graphics cards take.
const MAX_SIDE: f64 = 8192.0;
/// A box smaller than this was a click.
const MIN_REGION: f64 = 8.0;
/// Logical pixels per point of a PDF.
const POINT: f64 = 96.0 / 72.0;
const THUMBS_KEY: &str = "klein.documents.thumbnails";

/// How the pages lie at the scale there is.
#[derive(Clone, PartialEq, Debug)]
pub(super) struct Layout {
    pub scale: f64,
    /// Where each page begins, and where all end.
    pub tops: Vec<f64>,
    /// As wide as the pane, without its scrollbar.
    width: f64,
    /// As wide as the widest page wants it.
    content: f64,
    /// Whether the pages are higher than the pane.
    tall: bool,
}

impl Layout {
    fn new(doc: &Document, zoom: Zoom, room: (f32, f32)) -> Layout {
        let widest = doc.sizes.iter().map(|size| size.width).fold(1.0, f64::max);
        let at = |width: f64| {
            let scale = match zoom {
                Zoom::Fixed(scale) => scale,
                Zoom::Fit if width > 0.0 => ((width - PAD * 2.0) / widest).max(ZOOM_MIN),
                Zoom::Fit => 1.0,
            };
            let mut tops = Vec::with_capacity(doc.sizes.len() + 1);
            let mut y = PAD;
            for size in &doc.sizes {
                tops.push(y);
                y += size.height * scale + GAP;
            }
            tops.push(y - GAP + PAD);
            Layout { scale, tops, width, content: widest * scale + PAD * 2.0, tall: false }
        };
        // Whole pixels, rounded down: a fractional width laid out a pixel too wide scrolls sideways.
        let whole = at(f64::from(room.0).floor());
        if whole.high() <= f64::from(room.1) {
            return whole;
        }
        Layout { tall: true, ..at((f64::from(room.0) - f64::from(size::SCROLLBAR)).floor().max(0.0)) }
    }
    pub fn high(&self) -> f64 {
        self.tops.last().copied().unwrap_or_default()
    }
    fn wide(&self) -> f64 {
        if self.sideways() { self.content } else { self.width }
    }
    fn sideways(&self) -> bool {
        self.content > self.width + 1.0
    }
    /// The page at a height, from 1.
    fn page_at(&self, y: f64) -> usize {
        self.tops[..self.tops.len() - 1].partition_point(|top| *top <= y).max(1)
    }
    /// A page's box.
    fn page(&self, doc: &Document, page: usize) -> Rect {
        let size = doc.sizes[page - 1];
        let (wide, high) = (size.width * self.scale, size.height * self.scale);
        let left = ((self.content.max(self.width) - wide) / 2.0).max(PAD);
        Rect { x: left as f32, y: self.tops[page - 1] as f32, w: wide as f32, h: high as f32 }
    }
}

/// What "Ask about this" would ask about.
#[derive(Clone, PartialEq, Debug)]
enum Pending {
    /// With its box on the page, in logical pixels.
    Text { page: usize, text: String, at: Rect },
    Region { page: usize, region: Region },
}

impl Pending {
    fn page(&self) -> usize {
        match self {
            Pending::Text { page, .. } | Pending::Region { page, .. } => *page,
        }
    }
}

/// One document on screen.
pub(super) struct View {
    pub app: App,
    pub doc: Signal<Rc<Document>>,
    pub texts: Signal<Rc<Texts>>,
    zoom: Signal<Zoom>,
    pub layout: Signal<Rc<Layout>>,
    /// The one being read.
    pub page: Signal<usize>,
    pub scroller: El,
    room: Signal<(f32, f32)>,
    /// Where the reader is, as a page and a part of it: a zoom, or the pane changing width (a fitted page grows), puts them
    /// back there.
    reading: Cell<Option<(usize, f64)>>,
    region_mode: Signal<bool>,
    drag: Signal<Option<(usize, Region)>>,
    pending: Signal<Option<Pending>>,
    asking: Signal<bool>,
    ask_error: Signal<Option<String>>,
    selected: Signal<Option<Selected>>,
    pub find_open: Signal<bool>,
    pub matches: Signal<Option<Rc<Vec<DocumentMatch>>>>,
    pub active: Signal<usize>,
    pub within: Within,
}

pub(super) fn view(app: App, open: Open, within: Within) -> El {
    let Some(first) = open.doc.peek() else { return col() };
    let doc = signal(first.clone());
    let texts = signal(Texts::new(app, &first.id));
    let scroller = col().scroll_axes(true, true).scrollbars(Bars::Never).focusable().skip_tab().focus_ring(false).contain_scroll();
    // The scrollbars have a strip of their own beside the pages.
    let frame = col().grow().min_w(0.0).bg(|| tokens().card);
    let (around, room) = (frame.measured(), scroller.measured());
    let layout = memo(move || Rc::new(Layout::new(&doc.get(), open.zoom.get(), around.get())));
    effect(move || {
        let bar = |on: bool| if on { size::SCROLLBAR } else { 0.0 };
        layout.with(|layout| frame.pad_each(0.0, 0.0, bar(layout.tall), bar(layout.sideways())));
    });
    let view = Rc::new(View {
        app,
        doc,
        texts,
        zoom: open.zoom,
        layout,
        page: signal(1),
        scroller,
        room,
        reading: Cell::new(None),
        region_mode: signal(false),
        drag: signal(None),
        pending: signal(None),
        asking: signal(false),
        ask_error: signal(None),
        selected: signal(None),
        find_open: signal(false),
        matches: signal(None),
        active: signal(0),
        within: within.clone(),
    });
    within.part(scroller);

    // The same file, changed on disk.
    let own = view.clone();
    effect(move || {
        let Some(now) = open.doc.get() else { return };
        untrack(|| {
            if !Rc::ptr_eq(&now, &own.doc.peek()) && now.path == own.doc.peek().path {
                own.forget();
                own.matches.set(None);
                own.texts.set(Texts::new(app, &now.id));
                own.doc.set(now);
            }
        });
    });
    view.keep_reading(open);

    let stored = app.keep.get(THUMBS_KEY).as_deref() == Some("1");
    let strip = signal(stored);
    effect(move || app.keep.set(THUMBS_KEY, if strip.get() { "1" } else { "0" }));

    // Ctrl+F with the pane focused finds in the document, not in the chat.
    let (nudge, seen) = (app.document_find_nudge, Cell::new(app.document_find_nudge.peek()));
    let find_open = view.find_open;
    effect(move || {
        let now = nudge.get();
        if seen.replace(now) != now {
            find_open.set(true);
        }
    });

    let (modes, finds, own, other) = (view.clone(), view.clone(), view.clone(), view.clone());
    let failed = memo(move || open.error.get().is_some());
    let dismiss = move || IconButton::painted("Dismiss", |ink| icon(icons::X, 12.0).color(ink)).size(Size::Sm).on_click(move || open.error.set(None)).el();
    let pages = view.pages();
    let body = row().grow().min_h(0.0).child_if(strip, move || thumbs::thumbs(&other)).children([
        frame.children([scroller.child(pages).grow(), scrollbar(scroller, Bar::PAGE), scrollbar_across(scroller)]),
    ]);
    let keys = view.clone();
    col().fill().on_key(move |key| key.down && keys.key(key)).children([
        view.bar(open, strip),
        col().shrink(0.0).child_if(view.region_mode, move || modes.mode_row()),
        col().shrink(0.0).child_if(view.find_open, move || find::find_row(&finds)),
        col().shrink(0.0).child_if(failed, move || error_line(move || open.error.get().unwrap_or_default(), Some(dismiss()))),
        body.on_pinch(move |by| {
            // Hayai makes a wheel with Ctrl a little faster than Klein does.
            let now = own.layout.peek().scale;
            own.set_zoom(Zoom::Fixed((now * f64::from(by).powf(0.65)).clamp(ZOOM_MIN, ZOOM_MAX)));
        }),
    ])
}

impl View {
    /// Follows the scrolling, and holds the place when the layout changes.
    fn keep_reading(self: &Rc<Self>, open: Open) {
        let (own, at) = (self.clone(), self.scroller.scrolled());
        let (last, jumped) = (Cell::new(0.0f64), Cell::new(None::<u64>));
        effect(move || {
            let (layout, top, room) = (own.layout.get(), f64::from(at.get().1), own.room.get());
            let jump = open.jump.get();
            if room.0 <= 0.0 {
                return;
            }
            untrack(|| {
                // A requested page, once there is a width to lay the pages out at.
                if let Some(jump) = jump
                    && jumped.get() != Some(jump.nonce)
                {
                    jumped.set(Some(jump.nonce));
                    last.set(layout.scale);
                    own.go_to(jump.page as usize);
                    return;
                }
                let moved = last.replace(layout.scale) != layout.scale;
                if let Some((page, part)) = own.reading.get().filter(|_| moved) {
                    let page = page.min(own.doc.peek().sizes.len());
                    let y = layout.tops[page - 1] + part * own.doc.peek().sizes[page - 1].height * layout.scale;
                    own.scroller.scroll_to(None, Some(y as f32), false);
                    return;
                }
                own.reading.set(Some(own.place_of(top)));
                // The page being read: the top one, until less than half of it is left on screen (or a third of the screen,
                // for pages taller than it).
                let first = layout.page_at(top);
                let high = own.doc.peek().sizes[first - 1].height * layout.scale;
                own.turn_to(layout.page_at(top + (f64::from(room.1) / 3.0).min(high / 2.0)));
            });
        });

        // The page (and zoom) each file was left at.
        let (own, app) = (self.clone(), self.app);
        let timer = Cell::new(None::<Timer>);
        effect(move || {
            let (page, zoom, path) = (own.page.get(), own.zoom.get(), own.doc.get().path.clone());
            let next = after(Duration::from_millis(400), move || {
                app.keep_document_place(&path, &DocumentPlace { page: page as u64, zoom });
            });
            if let Some(old) = timer.replace(Some(next)) {
                old.stop();
            }
        });
    }
    fn turn_to(&self, page: usize) {
        if self.page.peek() != page {
            self.page.set(page);
        }
    }
    fn place_of(&self, top: f64) -> (usize, f64) {
        let layout = self.layout.peek();
        let page = layout.page_at(top);
        let high = self.doc.peek().sizes[page - 1].height * layout.scale;
        (page, (top - layout.tops[page - 1]) / high.max(1.0))
    }
    pub fn go_to(&self, page: usize) {
        let layout = self.layout.peek();
        let page = page.clamp(1, self.doc.peek().sizes.len());
        let furthest = (layout.high() - f64::from(self.room.peek().1)).max(0.0);
        let top = (layout.tops[page - 1] - PAD / 2.0).clamp(0.0, furthest);
        self.scroller.scroll_to(None, Some(top as f32), false);
        // Held even if the layout changes before the scroll lands.
        self.reading.set(Some(self.place_of(top)));
        self.turn_to(page);
    }
    /// To a page with a hit, only when it's off screen: stepping through hits on one page doesn't jump about.
    pub fn show_page(&self, page: usize) {
        let layout = self.layout.peek();
        let (top, high) = (f64::from(self.scroller.scroll_position().1), f64::from(self.room.peek().1));
        if layout.tops[page - 1] > top + high || layout.tops[page] < top {
            self.go_to(page);
        }
    }
    /// Puts something on a page into the middle.
    pub fn show_part(&self, page: usize, part: Rect) {
        let (layout, room) = (self.layout.peek(), self.room.peek());
        let middle = layout.tops[page - 1] + f64::from(part.y + part.h / 2.0) * layout.scale;
        let y = (middle as f32 - room.1 / 2.0).clamp(0.0, (layout.high() as f32 - room.1).max(0.0));
        self.scroller.scroll_to(None, Some(y), false);
    }
    fn set_zoom(&self, zoom: Zoom) {
        self.reading.set(Some(self.place_of(f64::from(self.scroller.scroll_position().1))));
        self.zoom.set(zoom);
    }
    /// Zooming keeps the page being read where it was on screen.
    fn change_zoom(&self, zoom: Zoom) {
        self.forget();
        self.set_zoom(match zoom {
            Zoom::Fit => Zoom::Fit,
            Zoom::Fixed(scale) => Zoom::Fixed(scale.clamp(ZOOM_MIN, ZOOM_MAX)),
        });
    }
    /// Nothing is selected any more.
    fn forget(&self) {
        self.pending.set(None);
        self.selected.set(None);
    }

    // ---- keys ----

    fn key(self: &Rc<Self>, key: &KeyEvent) -> bool {
        let command = key.mods.command();
        match key.key {
            Key::Escape => {
                if self.pending.peek().is_some() || self.drag.peek().is_some() || self.selected.peek().is_some() {
                    self.forget();
                    self.drag.set(None);
                } else if self.region_mode.peek() {
                    self.region_mode.set(false);
                } else {
                    return false;
                }
            }
            Key::Char('=' | '+') if command => self.change_zoom(Zoom::Fixed(step_zoom(self.layout.peek().scale, true))),
            Key::Char('-') if command => self.change_zoom(Zoom::Fixed(step_zoom(self.layout.peek().scale, false))),
            Key::Char('0') if command => self.change_zoom(Zoom::Fit),
            Key::Enter if command && self.pending.peek().is_some() => self.ask(),
            _ if !self.scroller.is_focused() && command => return false,
            Key::Char('c') if command => return self.copy(),
            _ if command || key.mods.alt => return false,
            // Page by page, as slides read, rather than by a screenful.
            Key::PageDown => self.go_to(self.page.peek() + 1),
            Key::PageUp => self.go_to(self.page.peek().saturating_sub(1)),
            Key::Home => self.go_to(1),
            Key::End => self.go_to(usize::MAX),
            _ => return false,
        }
        true
    }
    fn copy(&self) -> bool {
        let Some(text) = self.selected_text() else { return false };
        request(Request::CopyText(text));
        true
    }
    fn selected_text(&self) -> Option<String> {
        let texts = self.texts.peek();
        let (from, to) = texts.range(&self.selected.peek()?)?;
        Some(texts.between(from, to))
    }

    // ---- the toolbar ----

    fn bar(self: &Rc<Self>, open: Open, strip: Signal<bool>) -> El {
        let (app, doc, layout, zoom) = (self.app, self.doc.peek(), self.layout, self.zoom);
        let part = |el: El| self.within.part(el);
        let name = signal(None::<El>);
        let (path, menu_path) = (doc.path.clone(), doc.path.clone());
        let menu = move || {
            let Some(button) = name.peek() else { return };
            let (at, outside, folder) = (button.bounds(), menu_path.clone(), menu_path.clone());
            let close = move || {
                open.doc.set(None);
                open.error.set(None);
                app.close_document();
            };
            let entries: [Entry; 3] = [
                MenuItem::new("Open with default app", move || app.open_document_externally(&outside, &FileLinkAction::App)).into(),
                MenuItem::new("Show in folder", move || app.open_document_externally(&folder, &FileLinkAction::Folder)).into(),
                MenuItem::new("Close document", close).divided().into(),
            ];
            Menu::new(At::Point(at.x, at.y + at.h + 4.0), entries).open();
        };
        let button = part(name_button(&doc.name, path, None, Some(icons::CHEVRON_DOWN), menu));
        name.set(Some(button));
        let pages_name = move || if strip.get() { "Hide pages".to_owned() } else { "Show pages".to_owned() };
        let step = |label: &'static str, glyph, larger: bool| {
            let own = self.clone();
            let off = move || if larger { layout.get().scale >= ZOOM_MAX } else { layout.get().scale <= ZOOM_MIN };
            part(tool(label, glyph).disabled(off).on_click(move || own.change_zoom(Zoom::Fixed(step_zoom(own.layout.peek().scale, larger)))).el())
        };
        let own = self.clone();
        let fit = move || zoom.get() == Zoom::Fit;
        let wide = item_button(Kind::Trigger, false, move || own.change_zoom(if own.zoom.peek() == Zoom::Fit { Zoom::Fixed(1.0) } else { Zoom::Fit }), move |feel| {
            let ink = move || if feel.hover() { tokens().foreground } else { tokens().muted };
            let label = words(move || format!("{}%", (layout.get().scale * 100.0).round()), Type::new(size::TEXT_META, 20.0).tabular()).color(ink);
            vec![row().align(Align::Center).child_if(fit, move || row().pad_each(0.0, 0.0, 4.0, 0.0).child(icon(icons::MOVE_HORIZONTAL, 12.0).color(ink))), label]
        });
        wide.radius(size::RADIUS_SM).gap(0.0).h(28.0).min_w(52.0).pad(4.0, 0.0).justify(Justify::Center).shrink(0.0).label("Fit width");
        wide.title(move || if fit() { "Fitted to the width: click for 100%".to_owned() } else { "Fit to width".to_owned() });
        let (own, finds, region) = (self.clone(), self.find_open, self.region_mode);
        let select = tool("Select a region", icons::SQUARE_DASHED_MOUSE_POINTER).pressed(region);
        let select = select.tip(move || if region.get() { "Stop selecting regions  Esc".to_owned() } else { "Select a region: drag a box over a formula or figure".to_owned() });
        let select = select.on_click(move || {
            region.update(|on| *on = !*on);
            own.forget();
        });
        let busy = move || row().shrink(0.0).pad_each(0.0, 0.0, 4.0, 0.0).child(spinner(14.0).color(|| tokens().muted));
        let rule = || col().w(5.0).shrink(0.0);
        toolbar().children([
            part(tool(pages_name, icons::PANEL_LEFT).pressed(strip).on_click(move || strip.update(|on| *on = !*on)).el()),
            button,
            col().grow(),
        ]).child_if(open.loading, busy).children([
            self.page_field(),
            rule(),
            step("Zoom out", icons::ZOOM_OUT, false),
            part(wide),
            step("Zoom in", icons::ZOOM_IN, true),
            rule(),
            part(select.el()),
            part(tool("Find in document", icons::SEARCH).pressed(finds).on_click(move || finds.update(|on| *on = !*on)).el()),
        ])
    }

    /// "3 / 12". The number can be typed over.
    fn page_field(self: &Rc<Self>) -> El {
        let (doc, page) = (self.doc, self.page);
        let text = signal(page.peek().to_string());
        let set = Type::new(size::TEXT_META, 20.0).tabular();
        let go = self.clone();
        let digits = move |typed: &str| {
            let only: String = typed.chars().filter(char::is_ascii_digit).collect();
            if only != typed {
                text.set(only);
            }
        };
        let field = TextField::new(text).inline().typed(set).label("Page").on_change(digits).on_submit(move |typed| {
            if let Ok(wanted @ 1..) = typed.parse::<usize>() {
                go.go_to(wanted);
            }
            // The keyboard goes back to the pages, whose keys are then at hand.
            go.scroller.focus();
        });
        let field = field.el();
        let on = field.focused();
        effect(move || {
            let (on, page) = (on.get(), page.get());
            untrack(|| {
                // Typing isn't disturbed by a page that goes by.
                if !on || text.peek().is_empty() {
                    text.set(page.to_string());
                }
            });
        });
        let began = Cell::new(false);
        effect(move || {
            let now = on.get();
            if now && !began.replace(now) {
                untrack(|| _ = field.editing().select(0..text.peek().len()));
            }
            began.set(now);
        });
        let back = self.scroller;
        field.on_key(move |key| {
            let out = key.down && key.key == Key::Escape;
            if out {
                back.focus();
            }
            out
        });
        let count = move || doc.with(|doc| doc.sizes.len());
        // `size` letters wide, as a browser counts them.
        let wide = move || (count().to_string().len() as f32 * 7.25 + 10.0).max(26.0);
        let edge = klein_kit::fading(move || if on.get() { tokens().exact.accent.mix(0.8, tokens().exact.foreground).into() } else { Color::CLEAR });
        field.h(24.0).w(wide).pad(5.0, 0.0).text_align(0.5).radius(size::RADIUS_SM).border(1.0, edge);
        field.bg(move || if on.get() { tokens().background } else { tokens().well });
        self.within.part(field);
        row().align(Align::Center).gap(4.0).pad(4.0, 0.0).shrink(0.0).children([field, words(move || format!("/ {}", count()), set).color(|| tokens().muted)])
    }

    /// Region mode stays on for one box after another; this says so, and how to stop.
    fn mode_row(self: &Rc<Self>) -> El {
        let own = self.clone();
        let done = Button::new("Done").size(Size::Sm).tip("Back to selecting text  Esc").on_click(move || {
            own.region_mode.set(false);
            own.forget();
            own.drag.set(None);
        });
        let line = col().h(1.0).pin(Some(0.0), None, Some(0.0), Some(0.0)).bg(|| tokens().hairline);
        let says = words("Drag a box over a formula or figure to ask about it.", Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted).ellipsis_line().grow();
        let row = row().align(Align::Center).gap(8.0).h(40.0).pad_each(PANEL_X, 0.0, 14.0, 1.0).role(Role::Status);
        row.children([icon(icons::SQUARE_DASHED_MOUSE_POINTER, 14.0).color(|| tokens().accent).shrink(0.0), says, self.within.part(done.el()), line])
    }

    // ---- the pages ----

    fn pages(self: &Rc<Self>) -> El {
        let (layout, room, at) = (self.layout, self.room, self.scroller.scrolled());
        // What is a screen away is drawn already.
        let shown = memo(move || {
            let (layout, top, high) = (layout.get(), f64::from(at.get().1), f64::from(room.get().1));
            (layout.page_at((top - high).max(0.0)), layout.page_at(top + high * 2.0))
        });
        let own = self.clone();
        let content = col().shrink(0.0).w(move || layout.get().wide() as f32).h(move || layout.get().high() as f32);
        let number = self.doc;
        // By document as well: another version of the file is drawn anew.
        content.each(
            move || {
                let (first, last) = shown.get();
                let id = number.get().id.clone();
                (first..=last).map(|page| (id.clone(), page)).collect::<Vec<_>>()
            },
            Clone::clone,
            move |of| own.page(of.peek().1),
        );
        self.pointer(content);
        content
    }

    fn page(self: &Rc<Self>, page: usize) -> El {
        let (doc, texts, layout) = (self.doc.peek(), self.texts.peek(), self.layout);
        let of = doc.clone();
        let place = memo(move || {
            let layout = layout.get();
            // A layout for fewer pages may come before this one goes.
            (page < layout.tops.len()).then(|| layout.page(&of, page)).unwrap_or_default()
        });
        let scale = move || layout.get().scale as f32;
        let drawn = draw_page(self.app, doc, page, move || layout.get().scale);

        let (own, read) = (self.clone(), texts.clone());
        let lit = marks(move || read.get(page), scale, move || own.lit(page));
        let waits = self.clone();
        texts.want(page, move || waits.texts.peek().get(page).map_or((), |_| ()));

        let holder = col().fill().radius(2.0).clip().click_through();
        let own = self.clone();
        holder.children([canvas(move |to| {
            if let Some(shown) = drawn.get() {
                to.picture(&shown, 0.0, 0.0, to.w(), to.h(), 0.0);
            }
        })
        .fill(), lit.fill(), col().fill().dynamic(move || own.boxes(page))]);

        let own = self.clone();
        let asked = memo(move || own.pending.get().filter(|pending| pending.page() == page));
        let own = self.clone();
        let el = col().bg(rgb(0xFFFFFF)).radius(2.0).role(Role::Group).label(format!("Page {page}")).child(holder);
        el.shadows(|| {
            let t = tokens();
            let edge = if t.dark { rgb(0xFFFFFF).a(0.06) } else { rgb(0x000000).a(0.08) };
            klein_look::surface::stack(&[Shadow { color: edge, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }, t.elevation_2[0], t.elevation_2[1]])
        });
        effect(move || {
            let at = place.get();
            el.pin(Some(at.x), Some(at.y), None, None).w(at.w).h(at.h);
        });
        let is_asked = memo(move || asked.get().is_some());
        el.child(col().fill().dynamic(move || if is_asked.get() { vec![untrack(|| own.bubble(asked, place))] } else { Vec::new() }))
    }

    /// The boxes over a page's text: what is selected, and what was found.
    fn lit(&self, page: usize) -> Vec<(Rect, Color)> {
        let (texts, t) = (self.texts.get(), tokens());
        let (weak, strong) = (t.exact.amber.fade(0.38).into(), t.exact.orange.fade(0.62).into());
        let mut all = Vec::new();
        if let Some(hits) = self.matches.get() {
            let active = self.active.get();
            let first = hits.partition_point(|hit| hit.page < page);
            for (at, hit) in hits.iter().enumerate().skip(first).take_while(|(_, hit)| hit.page == page) {
                all.extend(texts.boxes_of(hit).into_iter().map(|part| (part, if at == active { strong } else { weak })));
            }
        }
        if let Some((from, to)) = self.selected.get().and_then(|selected| texts.range(&selected)) {
            let tint = t.exact.accent.fade(0.30).into();
            all.extend(texts.boxes(page, from, to).into_iter().map(|part| (part, tint)));
        }
        all
    }

    /// The box being dragged on a page, or the one that was.
    fn boxes(&self, page: usize) -> Vec<El> {
        let held = self.drag.get().filter(|(of, _)| *of == page).map(|(_, region)| (region, false));
        let settled = match self.pending.get() {
            Some(Pending::Region { page: of, region }) if of == page => Some((region, true)),
            _ => None,
        };
        let doc = self.doc.peek();
        let layout = self.layout.get();
        if page >= layout.tops.len() {
            return Vec::new();
        }
        let at = layout.page(&doc, page);
        held.into_iter().chain(settled).map(|(region, settled)| {
            let size = |part: f64, of: f32| part as f32 * of;
            let frame = col().w(size(region.width, at.w)).h(size(region.height, at.h)).pin(Some(size(region.x, at.w)), Some(size(region.y, at.h)), None, None).radius(3.0);
            if settled {
                // Dims the rest of its page and nothing else.
                frame.add_shadow(Shadow { color: rgb(0x000000).a(0.12), x: 0.0, y: 0.0, blur: 0.0, spread: 9999.0 });
            }
            frame.bg(|| fade(tokens().accent, 0.10)).border(1.5, || tokens().accent)
        }).collect()
    }

    // ---- selecting text, and dragging a region ----

    fn pointer(self: &Rc<Self>, content: El) {
        #[derive(Clone, Copy, PartialEq)]
        enum Held {
            Text,
            Region(usize, (f64, f64)),
        }
        let (own, held) = (self.clone(), Cell::new(None::<Held>));
        // The place on a page under a point of the content, in the page's own pixels, and in parts of it.
        let on = {
            let own = self.clone();
            move |page: usize, x: f32, y: f32| {
                let (layout, doc) = (own.layout.peek(), own.doc.peek());
                let at = layout.page(&doc, page);
                let scale = layout.scale as f32;
                (((x - at.x) / scale, (y - at.y) / scale), (f64::from((x - at.x) / at.w), f64::from((y - at.y) / at.h)))
            }
        };
        let under = {
            let own = self.clone();
            move |x: f32, y: f32| {
                let (layout, doc) = (own.layout.peek(), own.doc.peek());
                let page = layout.page_at(f64::from(y));
                holds(layout.page(&doc, page), x, y).then_some(page)
            }
        };
        let letter = {
            let (own, on) = (self.clone(), on.clone());
            move |x: f32, y: f32| {
                let page = own.layout.peek().page_at(f64::from(y));
                let (at, _) = on(page, x, y);
                let (item, byte) = own.texts.peek().now(page)?.place(at.0, at.1)?;
                Some(Place { page, item, byte })
            }
        };
        let look = Cell::new(Cursor::Arrow);
        let cursor = {
            let (own, on, under) = (self.clone(), on.clone(), under.clone());
            move |x: f32, y: f32| {
                let page = under(x, y);
                let now = match page {
                    Some(_) if own.region_mode.peek() => Cursor::Crosshair,
                    Some(page) if own.texts.peek().now(page).is_some_and(|words| words.on(on(page, x, y).0.0, on(page, x, y).0.1)) => Cursor::Text,
                    _ => Cursor::Arrow,
                };
                if look.replace(now) != now {
                    content.cursor(now);
                }
            }
        };
        content.on_event(move |event| match event {
            Event::Down(at) if at.button == PointerButton::Right => {
                // The page's own menu for text (main/context-menu.ts).
                let Some(text) = own.selected_text().filter(|text| !text.trim().is_empty()) else { return false };
                let copy = MenuItem::new("Copy", move || request(Request::CopyText(text.clone())));
                Menu::new(At::Point(at.wx, at.wy), [copy.into()]).open();
                true
            }
            Event::Down(at) if at.button == PointerButton::Left => {
                own.scroller.focus();
                if own.region_mode.peek() {
                    let Some(page) = under(at.x, at.y) else { return true };
                    let (_, point) = on(page, at.x, at.y);
                    own.pending.set(None);
                    own.ask_error.set(None);
                    own.drag.set(Some((page, region_between(point, point))));
                    held.set(Some(Held::Region(page, point)));
                    return true;
                }
                own.pending.set(None);
                let Some(place) = letter(at.x, at.y) else {
                    own.selected.set(None);
                    return true;
                };
                let grain = match at.clicks % 3 {
                    1 => Grain::Letter,
                    2 => Grain::Word,
                    _ => Grain::Run,
                };
                let anchor = match own.selected.peek() {
                    Some(before) if at.mods.shift => before.anchor,
                    _ => place,
                };
                own.selected.set(Some(Selected { anchor, head: place, grain }));
                held.set(Some(Held::Text));
                true
            }
            Event::Move(at) => {
                match held.get() {
                    Some(Held::Region(page, from)) if own.drag.peek().is_some() => {
                        own.drag.set(Some((page, region_between(from, on(page, at.x, at.y).1))));
                    }
                    Some(Held::Text) => {
                        if let (Some(place), Some(before)) = (letter(at.x, at.y), own.selected.peek())
                            && before.head != place
                        {
                            own.selected.set(Some(Selected { head: place, ..before }));
                        }
                        // Past an edge the pages follow.
                        let (top, high) = (own.scroller.scroll_position().1, own.room.peek().1);
                        let past = (at.y - top - high).max(0.0) + (at.y - top).min(0.0);
                        own.scroller.drift(0.0, past * 8.0);
                    }
                    _ => cursor(at.x, at.y),
                }
                held.get().is_some()
            }
            Event::Up(at) => {
                match held.take() {
                    Some(Held::Region(page, from)) if own.drag.peek().is_some() => {
                        own.drag.set(None);
                        let region = region_between(from, on(page, at.x, at.y).1);
                        let (size, scale) = (own.doc.peek().sizes[page - 1], own.layout.peek().scale);
                        if region.width * size.width * scale >= MIN_REGION && region.height * size.height * scale >= MIN_REGION {
                            own.pending.set(Some(Pending::Region { page, region }));
                        }
                    }
                    Some(Held::Text) => {
                        own.scroller.drift(0.0, 0.0);
                        own.offer();
                    }
                    _ => {}
                }
                true
            }
            Event::Cancel => {
                held.set(None);
                own.scroller.drift(0.0, 0.0);
                own.drag.set(None);
                true
            }
            _ => false,
        });
    }

    /// Offers to ask about what was just selected.
    fn offer(&self) {
        let texts = self.texts.peek();
        let Some((from, to)) = self.selected.peek().and_then(|selected| texts.range(&selected)) else {
            self.selected.set(None);
            return;
        };
        let text = texts.between(from, to).trim().to_owned();
        let boxes = texts.boxes(from.page, from, to);
        let (Some(first), Some(last)) = (boxes.first(), boxes.last()) else { return };
        if text.is_empty() {
            return;
        }
        let scale = self.layout.peek().scale as f32;
        let left = first.x.min(last.x);
        let right = (first.x + first.w).max(last.x + last.w);
        let at = Rect { x: left * scale, y: first.y * scale, w: (right - left) * scale, h: (last.y + last.h - first.y) * scale };
        self.ask_error.set(None);
        self.pending.set(Some(Pending::Text { page: from.page, text, at }));
    }

    // ---- asking ----

    fn bubble(self: &Rc<Self>, asked: Signal<Option<Pending>>, page: Signal<Rect>) -> El {
        let (asking, error) = (self.asking, self.ask_error);
        let (own, other) = (self.clone(), self.clone());
        let lead = move |ink: klein_kit::Ink| {
            row().swap(asking, move |busy| if busy { spinner(14.0).color(ink) } else { icon(icons::MESSAGE_SQUARE_PLUS, 14.0).color(ink) })
        };
        let ask = Button::new("Ask about this").size(Size::Sm).variant(Variant::Primary).disabled(asking).lead(lead);
        let ask = ask.tip("Put it in the message, with the file and page").on_click(move || own.ask());
        let dismiss = IconButton::painted("Dismiss", |ink| icon(icons::X, 12.0).color(ink)).size(Size::Xs).on_click(move || other.forget());
        let radius = size::CONTROL_RADIUS + 3.0;
        let buttons = [self.within.part(ask.el()), self.within.part(dismiss.el())];
        let row = row().align(Align::Center).pad(3.0, 3.0).cast(|t| t.popover_shadow).frosted(FROST, radius, |t| t.popover).children(buttons);
        let failed = memo(move || error.get().is_some());
        let why = move || {
            let line = words(move || error.get().unwrap_or_default(), Type::MICRO).color(|| tokens().danger).text_align(0.5);
            col().max_w(240.0).pad(8.0, 4.0).bg(|| tokens().popover).radius(size::RADIUS_SM).cast(|t| t.popover_shadow).role(Role::Alert).child(line)
        };
        let all = col().align(Align::Center).gap(4.0).child(row).child(col().child_if(failed, why));
        let room = all.measured();
        effect(move || {
            let (Some(pending), page, (wide, high)) = (asked.get(), page.get(), room.get()) else { return };
            let (x, y, above) = bubble_place(&pending, page.w, page.h);
            all.pin(Some(x - wide / 2.0), Some(if above { y - high } else { y }), None, None);
        });
        // A press on it isn't one on the page.
        all.on_event(|event| matches!(event, Event::Down(_))).cursor(Cursor::Arrow).appear_sharp(Appear::In, motion::FAST)
    }

    fn ask(self: &Rc<Self>) {
        let Some(pending) = self.pending.peek().filter(|_| !self.asking.peek()) else { return };
        self.asking.set(true);
        self.ask_error.set(None);
        let own = self.clone();
        let done = move |answer: Result<(), String>| {
            own.asking.set(false);
            match answer {
                Ok(()) => own.forget(),
                Err(why) => own.ask_error.set(Some(why)),
            }
        };
        let (app, doc) = (self.app, self.doc.peek());
        let path = doc.path.clone();
        match pending {
            Pending::Text { page, text, .. } => app.ask_about(DocumentAsk::Text { path, page: page as u64, text }).then(done),
            Pending::Region { page, region } => {
                // At a size a model can read: around 1600 pixels across, never under twice the page's size.
                let across = region.width * doc.sizes[page - 1].width / POINT;
                let scale = (1600.0 / across.max(1.0)).clamp(2.0, 8.0) / POINT;
                let part = [region.x, region.y, region.width, region.height];
                let name = doc.name.clone();
                app.pdf_render(&doc.id, page, scale, Some(part)).then(move |drawn| match drawn {
                    Err(why) => done(Err(why)),
                    Ok(drawn) => background(move || png_of(&drawn), move |image| match image {
                        Some(image) => app.ask_about(DocumentAsk::Region { path, name, page: page as u64, image }).then(done),
                        None => done(Err("That region couldn't be captured.".to_owned())),
                    }),
                });
            }
        }
    }
}

/// Where "Ask about this" sits: under what it is about, or over it near the page's foot.
fn bubble_place(pending: &Pending, wide: f32, high: f32) -> (f32, f32, bool) {
    let at = match pending {
        Pending::Text { at, .. } => *at,
        Pending::Region { region, .. } => {
            let part = |part: f64, of: f32| part as f32 * of;
            Rect { x: part(region.x, wide), y: part(region.y, high), w: part(region.width, wide), h: part(region.height, high) }
        }
    };
    let below = at.y + at.h + 8.0;
    let above = below + 40.0 > high && at.y > 48.0;
    let x = (at.x + at.w / 2.0).max(70.0).min((wide - 70.0).max(70.0));
    (x, if above { at.y - 8.0 } else { below.min(high - 8.0) }, above)
}

/// A page's picture, drawn by the service at the scale there is. The old one stays, stretched, until the new one is there.
pub(super) fn draw_page(app: App, doc: Rc<Document>, page: usize, scale: impl Fn() -> f64 + 'static) -> Signal<Option<Picture>> {
    let (shown, size) = (signal(None::<Picture>), doc.sizes[page - 1]);
    let wanted = memo(move || {
        let (scale, dots) = (scale(), f64::from(klein_look::scale().get()));
        let (wide, high) = (size.width * scale, size.height * scale);
        let density = dots.min((MAX_PIXELS / (wide * high).max(1.0)).sqrt()).min(MAX_SIDE / wide.max(high).max(1.0));
        scale * density
    });
    let here = Rc::new(Cell::new(true));
    let own = here.clone();
    on_cleanup(move || own.set(false));
    let draw = Rc::new(Drawing { app, doc, page, wanted, shown, here, busy: Cell::new(false), last: Cell::new(0.0) });
    effect(move || {
        wanted.get();
        untrack(|| draw.start());
    });
    shown
}

/// One page being drawn. Only one picture of it is on its way at a time, however often the scale changes meanwhile.
struct Drawing {
    app: App,
    doc: Rc<Document>,
    page: usize,
    wanted: Signal<f64>,
    shown: Signal<Option<Picture>>,
    here: Rc<Cell<bool>>,
    busy: Cell<bool>,
    last: Cell<f64>,
}

impl Drawing {
    fn start(self: &Rc<Self>) {
        let scale = self.wanted.peek();
        if self.busy.get() || self.last.get() == scale {
            return;
        }
        self.busy.set(true);
        self.last.set(scale);
        let own = self.clone();
        self.app.pdf_render(&self.doc.id, self.page, scale, None).then(move |drawn| {
            let Ok(drawn) = drawn else { return own.busy.set(false) };
            let size = (drawn.width, drawn.height);
            background(move || colors(&drawn), move |ready| {
                own.busy.set(false);
                if !own.here.get() {
                    return;
                }
                own.shown.set(Some(picture(ImageSource::rgba(size.0, size.1, ready))));
                own.start();
            });
        });
    }
}

/// From blue, green, red and alpha on white paper.
fn colors(drawn: &PdfPicture) -> Vec<u8> {
    let mut pixels = drawn.pixels.to_vec();
    pixels.resize(drawn.width as usize * drawn.height as usize * 4, 255);
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    pixels
}
fn png_of(drawn: &PdfPicture) -> Option<Bytes> {
    let mut image = Vec::new();
    let mut to = png::Encoder::new(&mut image, drawn.width, drawn.height);
    to.set_color(png::ColorType::Rgba);
    to.set_depth(png::BitDepth::Eight);
    let mut writer = to.write_header().ok()?;
    writer.write_image_data(&colors(drawn)).ok()?;
    writer.finish().ok()?;
    Some(Bytes::from(image))
}
