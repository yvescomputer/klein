//! The agent desktop, live: what the agent sees and does, its cursor, a ripple where it clicks and the window or element it
//! acts on. Once the user has taken over, the pointer and the keys over it go to the desktop's own seat; the user's real
//! cursor and keyboard focus stay theirs.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_look::motion::{EASE, FAST, LINEAR, eased};
use klein_look::surface::{FROST, Surfaces};
use klein_look::{Type, size, tokens, words};
use klein_wire::{ComputerActionPoint, ComputerActionRect, ComputerEvent, ComputerFrame, ComputerInput, ComputerInputDownOrUp, ComputerInputDownOrUpType, ComputerInputKey, ComputerInputMove, ComputerInputScroll, DomKey, PointerButton as Button};

use super::{META, Now};

/// The latest picture of a desktop, with its size and the agent's pointer that came with it.
#[derive(Clone, PartialEq)]
pub struct Shown {
    picture: Picture,
    size: (f64, f64),
    pointer: Option<(f64, f64)>,
}

pub fn frames(app: App, chat: &Rc<str>) -> Signal<Option<Shown>> {
    let (shown, chat) = (signal(None), chat.clone());
    app.on_computer_frame(move |frame: ComputerFrame| {
        if frame.chat_id == *chat {
            let pointer = frame.pointer.map(|at| (at.x, at.y));
            shown.set(Some(Shown { picture: picture(frame.image.to_vec()), size: (frame.width, frame.height), pointer }));
        }
    });
    shown
}

/// What the view needs of the pane it is in.
#[derive(Clone)]
pub struct Way {
    pub chat: Rc<str>,
    pub now: Now,
    pub mac: Signal<bool>,
    /// The user has it: taken over here or popped out.
    pub control: Signal<bool>,
    /// The workspace it was popped out to.
    pub popped: Signal<Option<f64>>,
}

/// A mark that fades after a moment: a click's ripple, or a box around what was acted on.
#[derive(Clone, PartialEq)]
struct Mark {
    number: u64,
    point: Option<ComputerActionPoint>,
    rect: Option<ComputerActionRect>,
}

pub fn live(way: &Way, frame: Signal<Option<Shown>>, hand_back: Signal<Option<El>>) -> El {
    let (app, mac, popped, state) = (way.now.app, way.mac, way.popped, way.now.state);
    // Popped out, the user's own pointer reaches the desktop: the view then only watches.
    let (control, focused) = (way.control, signal(false));
    let interactive = memo(move || control.get() && popped.get().is_none());
    let size = memo(move || {
        let desktop = state.with(|state| state.as_ref().and_then(|state| state.desktop.as_ref().map(|desktop| (desktop.width, desktop.height))));
        desktop.or_else(|| frame.with(|frame| frame.as_ref().map(|frame| frame.size))).filter(|size| size.0 > 0.0 && size.1 > 0.0)
    });

    let view = col().radius(size::RADIUS_MD).bg(|| tokens().card);
    effect(move || _ = view.aspect(size.get().map_or(0.0, |size| (size.0 / size.1) as f32)));
    let inside = view.measured();
    // Where a point of the desktop is in the view, inside its edge.
    let at = move |x: f64, y: f64| {
        let ((w, h), (wide, high)) = (size.get().unwrap_or((1.0, 1.0)), inside.get());
        ((x / w) as f32 * (wide - 2.0), (y / h) as f32 * (high - 2.0))
    };

    let screen = col().pin(Some(1.0), Some(1.0), Some(1.0), Some(1.0)).radius(size::RADIUS_MD - 1.0).clip();
    let there = memo(move || frame.with(Option::is_some));
    screen.child_if(there, move || {
        let shown = move || frame.with(|frame| frame.as_ref().map(|frame| frame.picture.clone())).map_or_else(|| ImageSource::rgba(1, 1, vec![0; 4]), ImageSource::from);
        image(shown).fill().fit(Fit::Fill).placeholder(Color::CLEAR).radius(size::RADIUS_MD - 1.0).semantics(|s| s.hidden = true)
    });
    screen.child(marks(way, at));
    let pointer = memo(move || if interactive.get() { None } else { frame.with(|frame| frame.as_ref().and_then(|frame| frame.pointer)) });
    screen.child_if(move || pointer.get().is_some(), move || cursor(pointer, at));
    screen.child_if(move || !there.get(), move || {
        let note = move || if mac.get() { "Looking at the window\u{2026}" } else { "Connecting to the agent desktop\u{2026}" }.to_owned();
        col().fill().center().click_through().child(words(note, META).color(|| tokens().muted))
    });

    let way = way.clone();
    let chat = way.chat.clone();
    let stalled = memo(move || app.computer_stalled.with(|all| all.get(&*chat).cloned()));
    view.border(1.0, || tokens().border).shadows(move || {
        let t = tokens();
        let ring = |spread: f32, color: Color| vec![Shadow { color, x: 0.0, y: 0.0, blur: 0.0, spread }];
        match (interactive.get(), focused.get()) {
            (false, _) => Vec::new(),
            (true, false) => ring(1.0, t.computer_accent),
            (true, true) => ring(3.0, t.exact.computer_accent.fade(0.35).into()),
        }
    });
    view.child(screen).child(col().fill().swap(interactive, move |on| if on { pad(&way, size, focused, hand_back) } else {
        col().grow().role(Role::Image).label(move || if mac.get() { "The window the agent works in, live" } else { "The agent desktop, live" }.to_owned())
    }));
    let says = move |text: String| {
        let line = klein_kit::facts(text, Type::META, || tokens().foreground);
        let badge = row().click_through().max_w(move_w(inside)).radius(size::RADIUS_SM).pad(10.0, 3.0).cast(|t| t.popover_shadow).frosted(FROST, size::RADIUS_SM, |t| t.glass).child(line.clip());
        row().click_through().pin(Some(0.0), None, Some(0.0), Some(9.0)).justify(Justify::Center).child(badge)
    };
    view.child(col().fill().click_through().dynamic(move || {
        let keys = move || if focused.get() { "Keys go to the desktop \u{b7} Ctrl+Alt+Esc returns to Klein" } else { "Focus the desktop to type into it" }.to_owned();
        let out = popped.get().map(|number| format!("Popped out to workspace {number}: the agent waits until you send it back"));
        stalled.get().into_iter().chain(interactive.get().then(keys)).chain(out).map(says).collect()
    }))
}

/// As wide as the view, but for 8 at each side.
fn move_w(inside: Signal<(f32, f32)>) -> f32 {
    (inside.get().0 - 18.0).max(0.0)
}

fn marks(way: &Way, at: impl Fn(f64, f64) -> (f32, f32) + Copy + 'static) -> El {
    let (marks, count, chat) = (signal(Vec::<Mark>::new()), Cell::new(0), way.chat.clone());
    way.now.app.on_computer(move |event| {
        let ComputerEvent::Action(event) = event else { return };
        let action = &event.action;
        if action.chat_id != *chat || (action.point.is_none() && action.rect.is_none()) {
            return;
        }
        let number = count.get() + 1;
        count.set(number);
        marks.update(|all| all.push(Mark { number, point: action.point.clone(), rect: action.rect.clone() }));
        after(Duration::from_millis(650), move || marks.update(|all| all.retain(|mark| mark.number != number)));
    });
    col().fill().click_through().each(marks, |mark| mark.number, move |mark| {
        let mark = mark.peek();
        let around = mark.rect.as_ref().map(|rect| {
            let ((x, y), (w, h)) = (at(rect.x, rect.y), at(rect.width, rect.height));
            let box_ = col().w(w).h(h).pin(Some(x), Some(y), None, None).radius(size::RADIUS_XS);
            let seen = Keys::from(Motion::NONE).wait(0.36);
            box_.bg(|| Color::from(tokens().exact.computer_accent.fade(0.10))).border(1.5, || tokens().computer_accent).play(EASE.along(seen, 0.24, Motion::NONE, Motion { opacity: 0.0, ..Motion::NONE }))
        });
        let ripple = mark.point.as_ref().map(|point| {
            let (x, y) = at(point.x, point.y);
            let (small, large) = (Motion { scale: 0.3, ..Motion::NONE }, Motion { scale: 1.6, opacity: 0.0, ..Motion::NONE });
            let ring = col().size(28.0, 28.0).pin(Some(x - 14.0), Some(y - 14.0), None, None).radius(14.0);
            ring.border(2.0, || tokens().computer_accent).play(EASE.along(Keys::from(small), 0.6, small, large))
        });
        col().fill().children(around.into_iter().chain(ripple))
    })
}

/// The agent's own cursor, in the accent.
fn cursor(pointer: Signal<Option<(f64, f64)>>, at: impl Fn(f64, f64) -> (f32, f32) + Copy + 'static) -> El {
    /// Free around it, for its shadow.
    const ROOM: f32 = 4.0;
    let place = move || {
        let (x, y) = pointer.get().unwrap_or_default();
        at(x, y)
    };
    let (x, y) = (eased(move || place().0, FAST, LINEAR), eased(move || place().1, FAST, LINEAR));
    let drawn = move || {
        let Color(ink) = tokens().computer_accent;
        let [red, green, blue, _] = ink.to_le_bytes();
        format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='28' viewBox='-4 -4 24 28'><filter id='s' x='-50%' y='-50%' width='200%' height='200%'>\
             <feDropShadow dx='0' dy='1' stdDeviation='0.75' flood-color='#000' flood-opacity='0.45'/></filter>\
             <path filter='url(#s)' fill='#{red:02x}{green:02x}{blue:02x}' stroke='#fff' stroke-width='1.2' stroke-linejoin='round' d='M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z'/></svg>"
        )
    };
    let arrow = image(move || ImageSource::from(drawn())).placeholder(Color::CLEAR).size(24.0, 28.0).semantics(|s| s.hidden = true);
    effect(move || _ = arrow.pin(Some(x.get() - ROOM), Some(y.get() - ROOM), None, None));
    arrow.click_through()
}

// ---- taking over ----

/// What the user does on the desktop, on its way there.
#[derive(Clone)]
struct Seat {
    app: App,
    chat: Rc<str>,
    /// A move that waits for the next frame: the last one wins.
    next: Rc<Cell<Option<(f64, f64)>>>,
    timer: Rc<Cell<Option<Timer>>>,
    /// Buttons held on the desktop.
    held: Rc<RefCell<Vec<Button>>>,
}

impl Seat {
    fn send(&self, input: &ComputerInput) {
        self.app.computer_input(&self.chat, input);
    }
    fn queue(&self, to: (f64, f64)) {
        self.next.set(Some(to));
        if let Some(timer) = self.timer.take() {
            return self.timer.set(Some(timer));
        }
        let own = self.clone();
        self.timer.set(Some(after(Duration::from_millis(16), move || own.flush())));
    }
    fn flush(&self) {
        if let Some(timer) = self.timer.take() {
            timer.stop();
        }
        if let Some((x, y)) = self.next.take() {
            self.send(&ComputerInput::Move(ComputerInputMove { x, y }));
        }
    }
    fn button(&self, button: Button, down: bool) {
        let kind = if down { ComputerInputDownOrUpType::Down } else { ComputerInputDownOrUpType::Up };
        self.send(&ComputerInput::DownOrUp(ComputerInputDownOrUp { r#type: kind, button }));
    }
    /// No release comes for these any more.
    fn let_go(&self) {
        for button in self.held.take() {
            self.button(button, false);
        }
    }
}

fn button(of: PointerButton) -> Option<Button> {
    Some(match of {
        PointerButton::Left => Button::Left,
        PointerButton::Middle => Button::Middle,
        PointerButton::Right => Button::Right,
        PointerButton::Back => Button::Back,
        PointerButton::Forward => Button::Forward,
        _ => return None,
    })
}

fn pad(way: &Way, size: Signal<Option<(f64, f64)>>, focused: Signal<bool>, hand_back: Signal<Option<El>>) -> El {
    let app = way.now.app;
    let seat = Seat { app, chat: way.chat.clone(), next: Rc::default(), timer: Rc::default(), held: Rc::default() };
    let pad = col().grow().cursor(Cursor::Arrow).focusable().focus_ring(false).role(Role::Group);
    pad.label("Agent desktop. Press Control Alt Escape to focus Klein controls.");
    let room = pad.measured();
    let to = move |x: f32, y: f32| {
        let ((w, h), (wide, high)) = (size.peek()?, room.peek());
        let on = |at: f32, long: f32, all: f64| (f64::from(at / long.max(1.0)) * all).round().clamp(0.0, all - 1.0);
        Some((on(x, wide, w), on(y, high, h)))
    };
    let (own, last, carry) = (seat.clone(), Rc::new(Cell::new((0.0, 0.0))), Cell::new(0.0_f32));
    let seen = last.clone();
    pad.on_event(move |event| match event {
        Event::Move(at) => {
            seen.set((at.x, at.y));
            if let Some(to) = to(at.x, at.y) {
                own.queue(to);
            }
            !own.held.borrow().is_empty()
        }
        Event::Down(at) => {
            seen.set((at.x, at.y));
            pad.focus();
            if let Some(to) = to(at.x, at.y) {
                own.next.set(Some(to));
                own.flush();
            }
            if let Some(button) = button(at.button) {
                own.held.borrow_mut().push(button.clone());
                own.button(button, true);
            }
            true
        }
        Event::Up(at) => {
            own.flush();
            if let Some(button) = button(at.button) {
                own.held.borrow_mut().retain(|held| *held != button);
                own.button(button, false);
            }
            true
        }
        Event::Cancel => {
            own.let_go();
            true
        }
        _ => false,
    });
    let own = seat.clone();
    let turned = move |_: f32, dy: f32| {
        // Trackpads add up to steps.
        let steps = (carry.get() + dy / 50.0).trunc();
        carry.set(carry.get() + dy / 50.0 - steps);
        if steps != 0.0 {
            let (x, y) = last.get();
            if let Some(to) = to(x, y) {
                own.next.set(Some(to));
                own.flush();
            }
            own.send(&ComputerInput::Scroll(ComputerInputScroll { dx: 0.0, dy: f64::from(steps.clamp(-10.0, 10.0)) }));
        }
        true
    };
    pad.on_scroll(turned);
    let own = seat.clone();
    pad.on_key(move |key| {
        // Tab and Escape stay usable inside the desktop. One way back to Klein is kept.
        if !key.down {
            return true;
        }
        if key.key == Key::Escape && key.mods.ctrl && key.mods.alt {
            if let Some(button) = hand_back.peek() {
                button.focus();
            }
            return true;
        }
        if let Some((name, code)) = klein_web::key_code(key) {
            let mods = key.mods;
            let key = DomKey { key: name, code: Some(code), ctrl: Some(mods.ctrl), alt: Some(mods.alt), shift: Some(mods.shift), meta: Some(mods.meta), ..DomKey::default() };
            own.send(&ComputerInput::Key(ComputerInputKey { key }));
        }
        true
    });
    let (on, front) = (pad.focused(), app.focused);
    effect(move || focused.set(on.get() && front.get()));
    // While it has the keys, Klein's own shortcuts let them through too.
    let captured = Rc::new(Cell::new(false));
    let was = captured.clone();
    effect(move || {
        let now = focused.get();
        if was.replace(now) != now {
            app.capture_computer_keys(now);
        }
    });
    on_cleanup(move || {
        if let Some(timer) = seat.timer.take() {
            timer.stop();
        }
        if captured.get() {
            app.capture_computer_keys(false);
        }
        focused.set(false);
    });
    // Taking over gives it the keys at once.
    post(move || _ = pad.focus());
    pad
}
