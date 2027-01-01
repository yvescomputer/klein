//! Find in chat: counts the matches in a conversation and steps through them.
//!
//! It is the transcript that draws them, so the bar and it know each other by this much:
//!
//! ```ignore
//! let find = FindBar::new(app, Transcript { active, aside, segments, ready, start, picked, show, settle, taken_over, closed });
//! thread.child(find.el());               // pins itself to the top right corner
//! find.matches(); find.shown();          // what to mark, and the one to mark and bring into view
//! window.on_key(move |k| find.key(k));   // Escape and the keys that step, pressed in the transcript
//! ```

use crate::common::here;
use hayai::*;
use klein_app::App;
use klein_kit::{IconButton, TextField};
use klein_look::{Type, icons, motion, size, surface::popover_surface, tokens, words};
use klein_model::find::{FindMatch, FindOrigin, FindPlace, Segments, find_matches, fresh_query, match_from, match_label, place_index, step_match};
use std::{cell::{Cell, RefCell}, collections::HashMap, rc::Rc, time::Duration};

/// New output is searched this often at most. A new query is searched at once.
const AGAIN: Duration = Duration::from_millis(150);

/// What the bar asks of the transcript it searches.
pub struct Transcript {
    /// The chat is the one on screen. Only that one answers the keys.
    pub active: Signal<bool>,
    /// The chat has its changes beside it (`data-aside`).
    pub aside: Signal<bool>,
    /// The text of the conversation, as `find_segments` gives it. Asked only while something is looked for, and followed.
    pub segments: Box<dyn Fn() -> Segments>,
    /// The turns have all their text. The first match waits for it.
    pub ready: Signal<bool>,
    /// Where a search starts: the first segment on screen under the bar, or the end while following the newest output.
    pub start: Box<dyn Fn() -> FindOrigin>,
    /// What is selected in the transcript, if anything.
    pub picked: Box<dyn Fn() -> Option<String>>,
    /// Bring this one into view: open what it is behind, and stop following the newest output.
    pub show: Box<dyn Fn(&Shown)>,
    /// Nothing is to be brought into view any more.
    pub settle: Box<dyn Fn()>,
    /// The reader typed, stepped or closed it, so what it was opened at does not count any more.
    pub taken_over: Box<dyn Fn()>,
    /// It closed. The keyboard goes back to the message.
    pub closed: Box<dyn Fn()>,
}

/// The match on show. By its place and not its number, so that new output does not move it.
#[derive(Clone, PartialEq, Debug)]
pub struct Shown {
    pub place: FindPlace,
    /// Another number for each time it is to be brought into view.
    pub request: u64,
}

#[derive(Default)]
struct Search {
    /// The query whose first match has been shown.
    searched: String,
    origin: Option<FindOrigin>,
    /// The segment it was opened at, until the search has come to it.
    awaited: Option<String>,
    requests: u64,
}

#[derive(Clone, Copy)]
pub struct FindBar {
    app: App,
    open: Signal<bool>,
    query: Signal<String>,
    search: Signal<String>,
    segments: Signal<Rc<Segments>>,
    matches: Signal<Rc<Vec<FindMatch>>>,
    shown: Signal<Option<Shown>>,
    index: Signal<Option<usize>>,
    focus: Signal<u32>,
    state: Signal<Rc<RefCell<Search>>>,
    host: Signal<Rc<Transcript>>,
}

impl FindBar {
    /// Belongs to where it is made: the transcript.
    pub fn new(app: App, host: Transcript) -> FindBar {
        let host = Rc::new(host);
        let (open, query) = (signal(false), signal(String::new()));
        let (search, segments): (_, Signal<Rc<Segments>>) = (signal(String::new()), signal(Rc::default()));
        let (shown, matches) = (signal(None::<Shown>), signal(Rc::new(vec![])));
        let positions = signal(Rc::new(HashMap::new()));
        effect(move || {
            let (all, needle) = (segments.get(), search.get());
            positions.set(Rc::new(all.iter().enumerate().map(|(i, s)| (s.id.clone(), i)).collect()));
            matches.set(Rc::new(find_matches(&all, &needle)));
        });
        let index = memo(move || shown.with(|s| matches.with(|m| positions.with(|p| place_index(s.as_ref().map(|s| &s.place), m, p)))));
        let me = FindBar { app, open, query, search, segments, matches, shown, index, focus: signal(0), state: signal(Rc::default()), host: signal(host.clone()) };

        // What is typed is searched at once; what an agent writes meanwhile, now and then.
        let wait = Rc::new(Cell::new(None::<Timer>));
        let (h, w, there) = (host.clone(), wait.clone(), here());
        effect(move || {
            let needle = if open.get() { query.get() } else { String::new() };
            if let Some(t) = w.take() {
                t.stop();
            }
            if needle.is_empty() {
                segments.set(Rc::default());
                search.set(needle);
                return;
            }
            let all = (h.segments)();
            if search.peek() != needle {
                segments.set(Rc::new(all));
                search.set(needle);
                return;
            }
            let there = there.clone();
            w.set(Some(after(AGAIN, move || if there() { segments.set(Rc::new(all)) })));
        });
        on_cleanup(move || if let Some(t) = wait.take() { t.stop() });

        // Only a new query moves the view. The matches changing under it don't.
        let h = host.clone();
        effect(move || {
            let (open, whole, query, search) = (open.get(), h.ready.get(), query.get(), search.get());
            let (all, found) = (segments.get(), matches.get());
            let state = me.state.peek();
            let mut s = state.borrow_mut();
            if !whole || !fresh_query(open, &query, &search, &s.searched) || s.awaited.as_ref().is_some_and(|a| !positions.with(|p| p.contains_key(a))) {
                return;
            }
            s.awaited = None;
            s.searched = search;
            let first = match_from(&found, &all, s.origin.as_ref().unwrap_or(&FindOrigin::End));
            drop(s);
            me.go(first, &all, &found);
        });
        let h = host.clone();
        effect(move || if let Some(s) = shown.get() && open.peek() { untrack(|| (h.show)(&s)) });

        // Find in chat, from the menu or its keys.
        let (first, active) = (Cell::new(true), host.active);
        effect(move || {
            app.find_nudge.get();
            if !first.replace(false) && active.peek() {
                untrack(|| me.open());
            }
        });
        me
    }

    fn go(self, to: Option<usize>, all: &Segments, found: &[FindMatch]) {
        let state = self.state.peek();
        let mut s = state.borrow_mut();
        let place = to.and_then(|i| found.get(i)).and_then(|m| Some(FindPlace { segment: all.get(m.segment)?.id.clone(), start: m.start }));
        let next = place.map(|place| {
            s.requests += 1;
            Shown { place, request: s.requests }
        });
        drop(s);
        self.shown.set(next);
    }

    pub fn is_open(self) -> bool {
        self.open.get()
    }
    /// What is looked for now, as it was searched: empty while closed.
    pub fn query(self) -> String {
        self.search.get()
    }
    pub fn segments(self) -> Rc<Segments> {
        self.segments.get()
    }
    /// All matches, in the order of `segments`.
    pub fn matches(self) -> Rc<Vec<FindMatch>> {
        self.matches.get()
    }
    /// The one on show, among `matches`.
    pub fn current(self) -> Option<FindMatch> {
        self.index.get().and_then(|i| self.matches.with(|m| m.get(i).copied()))
    }
    /// The same by its place, with a new number each time it is to be brought into view.
    pub fn shown(self) -> Option<Shown> {
        self.shown.get()
    }

    /// Opens it, or puts the keyboard into it again.
    pub fn open(self) {
        if !self.open.peek() {
            let host = self.host.peek();
            let state = self.state.peek();
            {
                let mut s = state.borrow_mut();
                s.origin = Some((host.start)());
                s.searched.clear();
            }
            // Text picked in the thread is what to look for, like a browser's find.
            if let Some(p) = (host.picked)().map(|p| p.trim().to_string()).filter(|p| !p.is_empty() && p.encode_utf16().count() <= 200 && !p.contains('\n')) {
                self.query.set(p);
            }
            self.shown.set(None);
            self.open.set(true);
        }
        self.focus.update(|n| *n += 1);
    }

    /// Comes up with what a search of all chats found. The keyboard stays where it is.
    pub fn open_at(self, query: &str, segment: &str) {
        let state = self.state.peek();
        {
            let mut s = state.borrow_mut();
            s.awaited = Some(segment.to_string());
            s.origin = Some(FindOrigin::Place(FindPlace { segment: segment.to_string(), start: 0 }));
            // The same query again is a new search; another one still in the field is not.
            s.searched = self.query.with(|q| if q == query { String::new() } else { q.clone() });
        }
        self.focus.set(0);
        self.shown.set(None);
        self.query.set(query.to_string());
        self.open.set(true);
    }

    pub fn close(self) {
        if !self.open.peek() {
            return;
        }
        let host = self.host.peek();
        (host.taken_over)();
        self.state.peek().borrow_mut().awaited = None;
        self.open.set(false);
        self.shown.set(None);
        (host.settle)();
        (host.closed)();
    }

    /// To the next match, or the one before with -1, around either end.
    pub fn step(self, direction: i32) {
        let (all, found) = (self.segments.peek(), self.matches.peek());
        let Some(next) = step_match(self.index.peek(), found.len(), direction) else { return };
        (self.host.peek().taken_over)();
        self.go(Some(next), &all, &found);
        self.state.peek().borrow_mut().origin = self.shown.peek().map(|s| FindOrigin::Place(s.place));
    }

    /// The keys it answers outside of its field. F3 and Ctrl+G step, Shift going back; Ctrl+F opens it. Escape closes it: give
    /// it that key only from the transcript itself, or while nothing has the keyboard.
    pub fn key(self, k: &KeyEvent) -> bool {
        if !k.down || k.mods.alt || !self.host.peek().active.peek() || self.app.modal_open() {
            return false;
        }
        let command = if cfg!(target_os = "macos") { k.mods.meta && !k.mods.ctrl } else { k.mods.ctrl && !k.mods.meta };
        let letter = |c: char| matches!(k.key, Key::Char(x) if x.eq_ignore_ascii_case(&c));
        if command && !k.mods.shift && letter('f') {
            self.open();
        } else if (k.key == Key::F(3) && !k.mods.ctrl && !k.mods.meta) || (command && letter('g')) {
            if !self.open.peek() || self.query.with(String::is_empty) { self.open() } else { self.step(if k.mods.shift { -1 } else { 1 }) }
        } else if k.key == Key::Escape && self.open.peek() {
            self.close();
        } else {
            return false;
        }
        true
    }

    /// The bar while it is open, in the top right corner of what it is put into.
    pub fn el(self) -> El {
        // It leaves room for the scrollbar of the transcript, and as much at the left.
        let (e, aside) = (col(), self.host.peek().aside);
        effect(move || _ = e.pin(Some(22.0), Some(10.0), Some(if aside.get() { 20.0 } else { 22.0 }), None));
        // No height of its own, so that what is beside the bar can be pressed.
        e.h(0.0).align(Align::End).z(1).child_if(self.open, move || self.bar())
    }

    fn bar(self) -> El {
        let query = self.query;
        let input = TextField::new(query).inline().label("Find in chat").hint("Find in chat").on_change(move |_| {
            (self.host.peek().taken_over)();
            self.state.peek().borrow_mut().awaited = None;
        }).el().grow().min_w(0.0);
        input.on_key(move |k| {
            if !k.down {
                return false;
            }
            let go = k.key == Key::Enter;
            if go {
                self.step(if k.mods.shift { -1 } else { 1 });
            }
            go
        });
        effect(move || {
            if self.focus.get() > 0 {
                input.focus();
                untrack(|| input.editing().select(0..query.peek().len()));
            }
        });
        let (count, none) = (memo(move || self.matches.with(|m| m.len())), memo(move || self.matches.with(|m| m.is_empty())));
        let label = memo(move || {
            let n = count.get();
            let behind = query.with(|q| q.is_empty() || (n == 0 && self.search.with(|s| s != q)));
            if behind { String::new() } else { match_label(self.index.get(), n) }
        });
        let step = move |name: &'static str, tip: &'static str, icon, way| {
            // Clicking keeps the keyboard in the field, so Enter goes on stepping, as in a browser.
            IconButton::painted(name, move |ink| klein_look::icon(icon, 14.0).color(ink)).tip(tip).disabled(none).on_click(move || self.step(way)).el().keep_focus()
        };
        let e = popover_surface(size::RADIUS_LG).w(360.0).max_w(Len::Part(1.0)).h(44.0).on_event(|e| matches!(e, Event::Down(_)));
        let content = row().fill().align(Align::Center).gap(2.0).pad_each(14.0, 0.0, 8.0, 0.0).children([
            row().pad_each(0.0, 0.0, 6.0, 0.0).shrink(0.0).child(klein_look::icon(icons::SEARCH, 14.0).color(|| tokens().muted)),
            input,
            row().align(Align::Center).shrink(0.0).child_if(memo(move || label.with(|l| !l.is_empty())), move || {
                row().pad_each(6.0, 0.0, 8.0, 0.0).live(Say::Polite).child(words(label, Type::new(size::TEXT_META, 20.0).body().tabular()).color(|| tokens().muted).one_line())
            }).child(row().pad(4.0, 0.0).child(col().size(1.0, 16.0).bg(|| tokens().border))),
            step("Previous match", "Previous match  Shift+Enter", icons::CHEVRON_UP, -1),
            step("Next match", "Next match  Enter", icons::CHEVRON_DOWN, 1),
            IconButton::painted("Close find", |ink| klein_look::icon(icons::X, 14.0).color(ink)).tip("Close  Esc").on_click(move || self.close()).el(),
        ]);
        e.child(content).role(Role::Group).label("Find in chat").on_key(move |k| {
            if !k.down {
                return false;
            }
            let out = k.key == Key::Escape;
            if out {
                self.close();
            }
            out
        });
        if !reduced_motion() {
            e.play(motion::EASE.from(Motion::NONE.opacity(0.0).at(0.0, -4.0), motion::FAST));
        }
        e
    }
}
