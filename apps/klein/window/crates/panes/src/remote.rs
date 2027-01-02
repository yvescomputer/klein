//! A paired computer's screen (remote-screen.tsx), in Settings → Machines and opened from a card that hands a step over.
//! What is typed goes straight to that computer: nothing here keeps it, and the password field is emptied as it is sent.
//!
//! The video is H.264, which a page of the service decodes and draws, as the browser in it can already.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::{App, SurfaceKind, new_id};
use klein_kit::{Button, IconButton, Select, TextField, Variant, checkbox, fading};
use klein_look::surface::{Frost, Surfaces};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::remote_keys::{Modifiers, RemoteKeyEvent, RemoteKeyOptions, RemoteKeys, avc_codec};
use klein_model::time;
use klein_web::{Page, key_code};
use klein_wire::{
    PromptAnswer, RemoteButton, RemoteClientMessage, RemoteClientMessageAck, RemoteClientMessageButton, RemoteClientMessageDisplay, RemoteClientMessageLock, RemoteClientMessageMove,
    RemoteClientMessagePause, RemoteClientMessagePing, RemoteClientMessageRefresh, RemoteClientMessageRelease, RemoteClientMessageResume, RemoteClientMessageScroll, RemoteClientMessageText,
    RemoteClientMessageUnlock, RemoteClientMessageView, RemoteClientMessageWake, RemoteEndReason, RemoteEvent, RemoteFrame, RemoteHostMessage, RemoteHostMessageCursorImage,
    RemoteHostMessageHello, RemoteHostMessageState, RemoteOpenRequest, RemotePlatform,
};
use serde_json::{Value, json};

use crate::moves::Moves;

/// The other computer lets go of what is held after a second without a word.
const HOLD: Duration = Duration::from_millis(250);
const RETRY_MS: [u64; 8] = [500, 1000, 2000, 4000, 8000, 8000, 8000, 8000];
/// A screen that showed a picture for this long worked: trying to get it back starts anew.
const STEADY: Duration = Duration::from_secs(10);
/// Pictures of the pointer are kept, as each comes only once; the oldest go beyond this many characters of them.
const POINTERS: usize = 16 * 1024 * 1024;

fn ended_by(reason: &RemoteEndReason) -> &'static str {
    match reason {
        RemoteEndReason::Stopped => "Someone stopped it at that computer.",
        RemoteEndReason::Replaced => "Another device took over.",
        RemoteEndReason::Off => "Remote control was turned off there.",
        RemoteEndReason::Idle => "Closed after a while without anyone here.",
        RemoteEndReason::HandoffEnded => "That step is finished.",
        _ => "The connection was lost.",
    }
}

#[derive(Clone, PartialEq)]
struct Note {
    text: String,
    error: bool,
}

/// The host's pointer, at the size it has there.
#[derive(Clone, PartialEq)]
struct Arrow {
    picture: Picture,
    size: (f32, f32),
    hot: (f32, f32),
}

struct Screen {
    app: App,
    computer: String,
    label: Signal<String>,
    handoff: Option<(String, String)>,
    expanded: Signal<bool>,

    attempt: Signal<u32>,
    hello: Signal<Option<RemoteHostMessageHello>>,
    /// The size of what is in the picture.
    picture: Signal<Option<(f64, f64)>>,
    state: Signal<RemoteHostMessageState>,
    stalled: Signal<Option<String>>,
    ended: Signal<Option<String>>,
    /// Waiting to open it again, and why if the other computer said.
    retrying: Signal<Option<Option<String>>>,
    password: Signal<bool>,
    /// What is typed of a password.
    text: Signal<String>,
    enter: Signal<bool>,
    swap: Signal<bool>,
    note: Signal<Option<Note>>,
    pointer: Signal<Option<(f64, f64)>>,
    cursor: Signal<Option<Arrow>>,
    /// Something is down there: a key or a button.
    holding: Signal<bool>,
    room: Signal<(f32, f32)>,

    page: Page,
    ready: Cell<bool>,
    /// Frames from before the page was there.
    early: RefCell<VecDeque<Value>>,
    viewer: RefCell<Option<String>>,
    keys: RefCell<RemoteKeys>,
    buttons: RefCell<Vec<RemoteButton>>,
    last: Cell<(f64, f64)>,
    tries: Cell<usize>,
    /// The `typed` or `unlocked` the password field waits for.
    waiting: Cell<Option<u64>>,
    images: RefCell<Vec<RemoteHostMessageCursorImage>>,
    /// The session that was last told the size, and the one that is paused.
    sized: RefCell<Option<String>>,
    paused: RefCell<Option<String>>,
    retry: Cell<Option<Timer>>,
    steady: Cell<Option<Timer>>,
    /// A picture of this session was drawn.
    showing: Cell<bool>,

    catcher: Cell<Option<El>>,
    secret: Cell<Option<El>>,
    way_out: Cell<Option<El>>,
}

impl Screen {
    fn send(&self, message: impl Into<RemoteClientMessage>) {
        if let Some(viewer) = self.viewer.borrow().as_ref() {
            self.app.remote_send(viewer, &message.into());
        }
    }
    /// Does something with the keys and sends what comes of it.
    fn with_keys<R>(&self, work: impl FnOnce(&mut RemoteKeys) -> R) -> R {
        let (done, messages) = {
            let mut keys = self.keys.borrow_mut();
            (work(&mut keys), keys.take_messages())
        };
        messages.into_iter().for_each(|message| self.send(message));
        self.tell_holding();
        done
    }
    fn tell_holding(&self) {
        self.holding.set(self.keys.borrow().holding() || !self.buttons.borrow().is_empty());
    }
    /// Nothing stays down there once this window isn't the one typing.
    fn let_go(&self) {
        if self.keys.borrow().holding() || !self.buttons.borrow().is_empty() {
            self.send(RemoteClientMessage::Release(RemoteClientMessageRelease {}));
        }
        self.keys.borrow_mut().release();
        self.buttons.borrow_mut().clear();
        self.tell_holding();
    }
    fn live(&self) -> bool {
        self.hello.with(Option::is_some) && self.retrying.with(Option::is_none) && self.ended.with(Option::is_none)
    }
    fn focus(&self) {
        if let Some(catcher) = self.catcher.get() {
            catcher.focus();
        }
    }

    fn finish(self: &Rc<Self>, text: String, again: bool, why: Option<String>) {
        if self.viewer.take().is_none() {
            return;
        }
        self.showing.set(false);
        if let Some(timer) = self.steady.take() {
            timer.stop();
        }
        self.keys.borrow_mut().release();
        self.buttons.borrow_mut().clear();
        self.tell_holding();
        let tries = self.tries.get();
        let Some(wait) = RETRY_MS.get(tries).filter(|_| again) else {
            self.retrying.set(None);
            self.expanded.set(false);
            return self.ended.set(Some(text));
        };
        self.tries.set(tries + 1);
        self.retrying.set(Some(why));
        let attempt = self.attempt;
        self.retry.set(Some(after(Duration::from_millis(*wait), move || attempt.update(|attempt| *attempt += 1))));
    }

    fn heard(self: &Rc<Self>, message: RemoteHostMessage) {
        match message {
            RemoteHostMessage::Hello(hello) => {
                self.state.set(RemoteHostMessageState { locked: hello.locked, ..RemoteHostMessageState::default() });
                self.hello.set(Some(hello));
                self.retrying.set(None);
                self.stalled.set(None);
            }
            RemoteHostMessage::Displays(now) => self.hello.update(|hello| {
                if let Some(hello) = hello {
                    (hello.displays, hello.display) = (now.displays, now.display);
                }
            }),
            RemoteHostMessage::State(state) => self.state.set(state),
            RemoteHostMessage::CursorImage(image) => {
                let mut images = self.images.borrow_mut();
                images.retain(|known| known.id != image.id);
                images.push(image);
                while images.len() > 1 && images.iter().map(|image| image.png.len()).sum::<usize>() > POINTERS {
                    images.remove(0);
                }
            }
            RemoteHostMessage::Cursor(at) => {
                self.pointer.set(at.visible.then_some((at.x, at.y)));
                if let Some(id) = at.image {
                    let images = self.images.borrow();
                    let arrow = images.iter().find(|image| image.id == id).and_then(|image| {
                        let bytes = klein_prose::base64(&image.png)?;
                        let (size, hot) = ((image.width as f32, image.height as f32), (image.hot_x as f32, image.hot_y as f32));
                        Some(Arrow { picture: picture(bytes), size, hot })
                    });
                    self.cursor.set(arrow);
                }
            }
            RemoteHostMessage::Stalled(stalled) => self.stalled.set(stalled.message),
            RemoteHostMessage::Typed(typed) => self.took(typed.id, typed.ok, typed.message, "Typed.", "That couldn\u{2019}t be typed there."),
            RemoteHostMessage::Unlocked(done) => self.took(done.id, done.ok, done.message, "Unlocked.", "That didn\u{2019}t unlock it. Try again."),
            RemoteHostMessage::End(end) => {
                let again = matches!(end.reason, RemoteEndReason::Failed | RemoteEndReason::Closed);
                self.finish(end.message.clone().unwrap_or_else(|| ended_by(&end.reason).to_owned()), again, end.message);
            }
            _ => {}
        }
    }
    /// What became of a password.
    fn took(&self, id: f64, ok: bool, message: Option<String>, done: &str, failed: &str) {
        if self.waiting.get().is_none_or(|waiting| waiting as f64 != id) {
            return;
        }
        self.waiting.set(None);
        if ok {
            self.password.set(false);
            self.note.set(Some(Note { text: done.to_owned(), error: false }));
            self.focus();
        } else {
            self.note.set(Some(Note { text: message.unwrap_or_else(|| failed.to_owned()), error: true }));
            if let Some(secret) = self.secret.get() {
                secret.focus();
            }
        }
    }

    // ---- the picture ----

    fn frame(&self, frame: &RemoteFrame) {
        if self.viewer.borrow().as_ref() != Some(&frame.viewer) {
            return;
        }
        let mut message = json!({ "type": "frame", "session": frame.viewer, "seq": frame.seq, "keyframe": frame.keyframe, "data": encode(&frame.data) });
        if frame.keyframe {
            message["codec"] = avc_codec(&frame.data).into();
        }
        if self.ready.get() { self.page.message(message) } else { self.early.borrow_mut().push_back(message) }
    }
    fn drawn(self: &Rc<Self>, said: &Value) {
        if said["type"] == "ready" {
            if self.ready.replace(true) {
                // The page was made again, and has nothing to go by.
                return self.send(RemoteClientMessage::Refresh(RemoteClientMessageRefresh {}));
            }
            return self.early.take().into_iter().for_each(|message| self.page.message(message));
        }
        let session = said["session"].as_str();
        if session.is_none() || self.viewer.borrow().as_deref() != session {
            return;
        }
        match said["type"].as_str() {
            Some("drawn") => {
                if let Some(seq) = said["seq"].as_f64() {
                    self.send(RemoteClientMessage::Ack(RemoteClientMessageAck { seq }));
                }
                if !self.showing.replace(true) {
                    let screen = Rc::downgrade(self);
                    self.steady.set(Some(after(STEADY, move || if let Some(screen) = screen.upgrade() { screen.tries.set(0) })));
                }
            }
            Some("lost") => self.send(RemoteClientMessage::Refresh(RemoteClientMessageRefresh {})),
            Some("size") => {
                if let (Some(width), Some(height)) = (said["width"].as_f64(), said["height"].as_f64()) {
                    self.picture.set(Some((width, height)).filter(|size| size.0 > 0.0 && size.1 > 0.0));
                }
            }
            _ => {}
        }
    }
}

fn encode(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for part in bytes.chunks(3) {
        let all = part.iter().fold(0_u32, |all, byte| all << 8 | u32::from(*byte)) << (8 * (3 - part.len()));
        for at in 0..4 {
            out.push(if at > part.len() { '=' } else { char::from(LETTERS[(all >> (18 - 6 * at) & 63) as usize]) });
        }
    }
    out
}

/// The screen of a computer, in the place of the list on the Machines page. It closes when the page is left.
/// `handoff` is the step an agent handed over here: its id and why. `expanded` is for the page, which makes room for it.
pub fn remote_screen(app: App, computer: &str, label: Signal<String>, handoff: Option<(String, String)>, expanded: Signal<bool>, close: impl Fn() + 'static) -> El {
    let mac = untrack(|| app.platform.with(|platform| platform == "darwin"));
    let screen = Rc::new(Screen {
        app,
        computer: computer.to_owned(),
        label,
        handoff,
        expanded,
        attempt: signal(0),
        hello: signal(None),
        picture: signal(None),
        state: signal(RemoteHostMessageState::default()),
        stalled: signal(None),
        ended: signal(None),
        retrying: signal(None),
        password: signal(false),
        text: signal(String::new()),
        enter: signal(true),
        swap: signal(true),
        note: signal(None),
        pointer: signal(None),
        cursor: signal(None),
        holding: signal(false),
        room: signal((0.0, 0.0)),
        page: Page::new(app, format!("screen:{}", new_id()), SurfaceKind::Screen),
        ready: Cell::new(false),
        early: RefCell::default(),
        viewer: RefCell::default(),
        keys: RefCell::new(RemoteKeys::new(RemoteKeyOptions { mac, swap: false })),
        buttons: RefCell::default(),
        last: Cell::new((0.5, 0.5)),
        tries: Cell::new(0),
        waiting: Cell::new(None),
        images: RefCell::default(),
        sized: RefCell::default(),
        paused: RefCell::default(),
        retry: Cell::new(None),
        steady: Cell::new(None),
        showing: Cell::new(false),
        catcher: Cell::new(None),
        secret: Cell::new(None),
        way_out: Cell::new(None),
    });
    follow(&screen);
    let differs = {
        let own = screen.clone();
        memo(move || own.hello.with(|hello| hello.as_ref().is_some_and(|hello| (hello.platform == RemotePlatform::Macos) != mac)))
    };
    let live = {
        let own = screen.clone();
        memo(move || own.live())
    };
    let interactive = {
        let own = screen.clone();
        memo(move || live.get() && own.hello.with(|hello| hello.as_ref().is_some_and(|hello| !hello.view_only)))
    };
    let own = screen.clone();
    effect(move || {
        let swap = own.swap.get() && differs.get();
        untrack(|| own.let_go());
        own.keys.borrow_mut().options.swap = swap;
    });
    let over = memo({ let own = screen.clone(); move || own.ended.with(Option::is_some) });
    let close: Rc<dyn Fn()> = Rc::new(close);
    let window = window_size(this_window());
    let low = memo(move || window.get().1 <= 420.0);
    let all = col().fill().min_w(0.0);
    if let Some((id, reason)) = screen.handoff.clone() {
        let answer = |answer: PromptAnswer| {
            let (id, close) = (id.clone(), close.clone());
            move || {
                app.answer_computer(&id, &answer).then(|_| ());
                close();
            }
        };
        all.child(row().wrap().align(Align::Center).gap(10.0).shrink(0.0).children([
            words(format!("Your turn: {reason}"), Type::UI).color(|| tokens().foreground).grow().min_w(0.0),
            Button::new("I can\u{2019}t").variant(Variant::Ghost).on_click(answer(PromptAnswer::Deny)).el(),
            Button::new("Done").variant(Variant::Primary).on_click(answer(PromptAnswer::Done)).el(),
        ]));
    }
    all.child(toolbar(&screen, live, interactive, over, close.clone()));
    let asks = memo({ let own = screen.clone(); move || interactive.get() && (own.state.with(|state| state.locked) || own.password.get()) });
    let own = screen.clone();
    all.child_if(asks, move || password_row(&own));
    let own = screen.clone();
    all.child_if(move || !over.get(), move || stage(&own, live, interactive));
    let own = screen.clone();
    all.child(col().shrink(0.0).swap(over, move |over| if over { closed(&own, close.clone()) } else { hint(&own, live, interactive, differs, mac, low) }));
    effect(move || _ = all.gap(if low.get() { 8.0 } else { 12.0 }));
    all
}

/// What goes on without a look of its own: the session, its size, and what is held.
fn follow(screen: &Rc<Screen>) {
    let app = screen.app;
    let own = Rc::downgrade(screen);
    screen.page.on_message(move |said| if let Some(own) = own.upgrade() { own.drawn(said) });
    let own = screen.clone();
    app.remote_on_frame(move |frame| own.frame(&frame));
    let own = screen.clone();
    app.remote_on_event(move |event| {
        if let RemoteEvent::Message(event) = event {
            if own.viewer.borrow().as_ref() == Some(&event.viewer) {
                own.heard(event.message);
            }
        }
    });

    // One session per attempt, opened again by itself when the network drops it.
    let own = screen.clone();
    effect(move || {
        own.attempt.get();
        untrack(|| {
            let id = new_id();
            *own.viewer.borrow_mut() = Some(id.clone());
            own.early.borrow_mut().clear();
            own.images.borrow_mut().clear();
            own.ended.set(None);
            let request = RemoteOpenRequest { viewer: id.clone(), computer: own.computer.clone(), handoff: own.handoff.as_ref().map(|handoff| handoff.0.clone()), ..RemoteOpenRequest::default() };
            let asking = own.clone();
            app.remote_open(&request).then(move |answer| {
                if let Err(why) = answer && asking.viewer.borrow().as_ref() == Some(&id) {
                    // A first try that fails says why. One after a drop waits for the network.
                    asking.finish(why, asking.tries.get() > 0, None);
                }
            });
        });
    });
    let own = screen.clone();
    on_cleanup(move || {
        for timer in [own.retry.take(), own.steady.take()].into_iter().flatten() {
            timer.stop();
        }
        if let Some(viewer) = own.viewer.take() {
            app.remote_close(&viewer);
        }
        own.page.close();
        own.expanded.set(false);
    });

    let session = memo({ let own = screen.clone(); move || if own.live() { own.hello.with(|hello| hello.as_ref().map(|hello| hello.session.clone())) } else { None } });
    // Asks for no more than fits in the room there is.
    let (own, later) = (screen.clone(), Rc::new(Cell::new(None::<Timer>)));
    let pending = later.clone();
    effect(move || {
        let ((width, height), scale, session) = (own.room.get(), klein_look::scale().get(), session.get());
        if let Some(timer) = later.take() {
            timer.stop();
        }
        let (width, height) = ((width * scale).round(), (height * scale).round());
        let Some(session) = session.filter(|_| width >= 16.0 && height >= 16.0) else { return };
        let screen = own.clone();
        let tell = move || screen.send(RemoteClientMessage::View(RemoteClientMessageView { width: width.into(), height: height.into(), fps: None }));
        // At once for a new session; while the window is being dragged, when it settles.
        if own.sized.borrow().as_ref() != Some(&session) {
            *own.sized.borrow_mut() = Some(session);
            return untrack(tell);
        }
        later.set(Some(after(Duration::from_millis(120), tell)));
    });
    on_cleanup(move || if let Some(timer) = pending.take() { timer.stop() });
    // No video for a view nobody sees.
    let own = screen.clone();
    effect(move || {
        let (Some(session), hide) = (session.get(), !app.visible.get()) else { return };
        if hide == (own.paused.borrow().as_ref() == Some(&session)) {
            return;
        }
        *own.paused.borrow_mut() = hide.then_some(session);
        untrack(|| {
            if hide {
                own.let_go();
                own.send(RemoteClientMessage::Pause(RemoteClientMessagePause {}));
            } else {
                own.send(RemoteClientMessage::Resume(RemoteClientMessageResume {}));
            }
        });
    });
    let own = screen.clone();
    effect(move || {
        if own.holding.get() {
            let own = own.clone();
            let ping = every(HOLD, move || own.send(RemoteClientMessage::Ping(RemoteClientMessagePing { at: time::now().round() })));
            on_cleanup(move || ping.stop());
        }
    });
    let own = screen.clone();
    effect(move || if !app.focused.get() { untrack(|| own.let_go()) });
    let note = screen.note;
    effect(move || {
        if note.with(|note| note.as_ref().is_some_and(|note| !note.error)) {
            let gone = after(Duration::from_secs(3), move || note.set(None));
            on_cleanup(move || gone.stop());
        }
    });
}

fn strong() -> Type {
    Type::new(size::TEXT_TITLE, 20.0).body().weight(size::MEDIUM)
}

fn toolbar(screen: &Rc<Screen>, live: Signal<bool>, interactive: Signal<bool>, over: Signal<bool>, close: Rc<dyn Fn()>) -> El {
    let (label, hello, note) = (screen.label, screen.hello, screen.note);
    let window = window_size(this_window());
    let (small, roomy) = (memo(move || window.get().0 <= 620.0), memo(move || window.get().0 > 365.0));
    let several = memo(move || live.get() && hello.with(|hello| hello.as_ref().is_some_and(|hello| hello.displays.len() > 1)));
    let own = screen.clone();
    let display = move || {
        let own = own.clone();
        let options = move || hello.with(|hello| hello.iter().flat_map(|hello| &hello.displays).map(|display| (display.id.clone(), display.name.clone())).collect::<Vec<_>>());
        let value = move || hello.with(|hello| hello.as_ref().map(|hello| hello.display.clone())).unwrap_or_default();
        Select::new(options, value, move |id| own.send(RemoteClientMessage::Display(RemoteClientMessageDisplay { id }))).label("Display").el().w(180.0).shrink(1.0).min_w(0.0)
    };
    let says = move || {
        if live.get() && hello.with(|hello| hello.as_ref().is_some_and(|hello| hello.view_only)) {
            return "View only".to_owned();
        }
        note.with(|note| note.as_ref().filter(|note| !note.error).map(|note| note.text.clone())).unwrap_or_default()
    };
    let shell = move || {
        let line = words(says, Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted).one_line().ellipsis(Ellipsis::End).shrink(1.0).min_w(0.0);
        effect(move || _ = line.max_w(if small.get() { 64.0 } else { f32::INFINITY }));
        line.pad_each(2.0, 0.0, 0.0, 0.0).role(Role::Status).live(Say::Polite)
    };
    let usable = memo({ let state = screen.state; move || interactive.get() && !state.with(|state| state.locked) });
    let own = screen.clone();
    let typing = move || {
        let (password, state, toggling, locking) = (own.password, own.state, own.clone(), own.clone());
        let secure = memo(move || state.with(|state| state.secure == Some(true)));
        let button = row().swap(secure, move |secure| {
            let own = toggling.clone();
            Button::new("Password").variant(if secure { Variant::Primary } else { Variant::Secondary }).expanded(password).on_click(move || {
                password.update(|on| *on = !*on);
                own.note.set(None);
            }).el()
        });
        let lock = IconButton::painted(move || format!("Lock {}", label.get()), |ink| icon(icons::LOCK, 16.0).color(ink)).tip("Lock it").on_click(move || {
            locking.send(RemoteClientMessage::Lock(RemoteClientMessageLock {}));
            locking.focus();
        });
        vec![button, lock.el()]
    };
    let own = screen.clone();
    let expanded = screen.expanded;
    let controls = move || {
        let (own, close, typing) = (own.clone(), close.clone(), typing.clone());
        let name = move || if expanded.get() { "Restore screen size".to_owned() } else { "Expand screen".to_owned() };
        let glyph = move |ink: klein_kit::Ink| row().swap(expanded, move |on| icon(if on { icons::MINIMIZE2 } else { icons::MAXIMIZE2 }, 16.0).color(ink));
        let after = own.clone();
        let grow = IconButton::painted(name, glyph).on_click(move || {
            expanded.update(|on| *on = !*on);
            after.focus();
        }).el();
        own.way_out.set(Some(grow));
        let shut = IconButton::painted("Close screen", |ink| icon(icons::SQUARE, 14.0).color(ink)).on_click(move || close()).el();
        row().gap(6.0).align(Align::Center).children([
            row().gap(6.0).align(Align::Center).dynamic(move || if usable.get() { untrack(&typing) } else { Vec::new() }),
            grow,
            shut,
        ])
    };
    let title = words(label, strong()).color(|| tokens().foreground).pad_each(0.0, 0.0, 8.0, 0.0);
    let bar = row().wrap().align(Align::Center).shrink(0.0).child(title).child_if(several, display).child_if(roomy, shell);
    bar.child(col().grow()).child_if(move || !over.get(), controls);
    effect(move || _ = bar.gap(if small.get() { 4.0 } else { 6.0 }));
    bar
}

fn password_row(screen: &Rc<Screen>) -> El {
    let (label, state, note, enter) = (screen.label, screen.state, screen.note, screen.enter);
    let locked = memo(move || state.with(|state| state.locked));
    let text = screen.text;
    text.set(String::new());
    let own = screen.clone();
    let submit: Rc<dyn Fn()> = Rc::new(move || {
        let typed = text.peek();
        text.set(String::new());
        if typed.is_empty() {
            return;
        }
        let id = own.with_keys(RemoteKeys::next_id);
        own.waiting.set(Some(id));
        own.note.set(None);
        own.send(if locked.peek() {
            RemoteClientMessage::Unlock(RemoteClientMessageUnlock { id: id as f64, password: typed })
        } else {
            RemoteClientMessage::Text(RemoteClientMessageText { id: id as f64, text: typed, enter: enter.peek().then_some(true), secret: Some(true) })
        });
    });
    let name = move || if locked.get() { format!("Password for {}", label.get()) } else { "Password to type".to_owned() };
    let send = submit.clone();
    let field = TextField::new(text).password().autofocus().label(name).hint("Password").on_submit(move |_| send()).el().w(200.0).shrink(1.0).min_w(0.0);
    screen.secret.set(Some(field));
    let own = screen.clone();
    on_cleanup(move || own.secret.set(None));
    let why = move || if locked.get() { format!("{} is locked.", label.get()) } else { "Typed there, never saved.".to_owned() };
    let wrong = memo(move || note.with(|note| note.as_ref().is_some_and(|note| note.error)));
    row().wrap().align(Align::Center).gap(10.0).shrink(0.0).role(Role::Group).children([
        icon(icons::LOCK, 14.0).color(|| tokens().muted).shrink(0.0),
        words(why, Type::UI).color(|| tokens().muted),
        field,
    ]).child_if(move || !locked.get(), move || check(enter, "Press Return")).child(
        row().swap(locked, move |locked| {
            let submit = submit.clone();
            Button::new(if locked { "Unlock" } else { "Type it" }).variant(Variant::Primary).on_click(move || submit()).el()
        }),
    ).child_if(wrong, move || {
        let text = move || note.with(|note| note.as_ref().map(|note| note.text.clone())).unwrap_or_default();
        words(text, Type::UI).color(|| tokens().danger).role(Role::Alert).live(Say::Now)
    })
}

/// A checkbox with its words, which tick it as well.
fn check(on: Signal<bool>, text: &'static str) -> El {
    let words = words(text, Type::new(size::TEXT_UI, 20.0).body()).color(|| tokens().foreground);
    words.cursor(Cursor::Hand).semantics(|s| s.hidden = true).on_event(move |event| {
        let hit = matches!(event, Event::Down(at) if at.button == PointerButton::Left);
        if hit {
            on.update(|on| *on = !*on);
        }
        hit
    });
    row().align(Align::Center).gap(10.0).children([checkbox(on, false, move |to| on.set(to)).label(text), words])
}

fn stage(screen: &Rc<Screen>, live: Signal<bool>, interactive: Signal<bool>) -> El {
    let window = window_size(this_window());
    let focused = signal(false);
    let edge = fading(move || if focused.get() { tokens().exact.foreground.mix(0.34, tokens().exact.shade).into() } else { tokens().border });
    let stage = col().grow().radius(12.0).clip().bg(rgb(0)).border(1.0, edge);
    effect(move || _ = stage.min_h((window.get().1 * 0.38).clamp(116.0, 244.0)));
    let measured = stage.measured();
    let room = screen.room;
    effect(move || {
        let (width, height) = measured.get();
        room.set(((width - 2.0).max(0.0), (height - 2.0).max(0.0)));
    });

    let (hello, picture) = (screen.hello, screen.picture);
    let size = memo(move || {
        let shown = || hello.with(|hello| hello.as_ref().and_then(|hello| hello.displays.iter().find(|display| display.id == hello.display).map(|display| (display.width, display.height))));
        let (width, height) = picture.get().or_else(shown).filter(|size| size.0 > 0.0 && size.1 > 0.0)?;
        let (wide, high) = room.get();
        let scale = (f64::from(wide) / width).min(f64::from(high) / height);
        Some(((width * scale).floor() as f32, (height * scale).floor() as f32))
    });
    let label = screen.label;
    let canvas = screen.page.picture(true);
    canvas.role(Role::Image).label(move || format!("Screen of {}", label.get()));
    effect(move || {
        // Before there is a size its page has one all the same, so that it is there for the first frame.
        let ((wide, high), (width, height)) = (room.get(), size.get().unwrap_or_else(|| room.peek()));
        canvas.size(width, height).pin(Some(1.0 + ((wide - width) / 2.0).round()), Some(1.0 + ((high - height) / 2.0).round()), None, None);
    });

    // The pointer there: where it is said to be, or under the user's own while that is over the picture.
    let here = signal(None::<(f32, f32)>);
    pointing(screen, canvas, interactive, here);
    let (pointer, arrow) = (screen.pointer, screen.cursor);
    let drawn = memo(move || hello.with(|hello| hello.as_ref().is_some_and(|hello| hello.cursor)));
    effect(move || _ = canvas.cursor(if interactive.get() && (!drawn.get() || arrow.with(Option::is_some)) { Cursor::Hidden } else { Cursor::Arrow }));
    let place = memo(move || {
        let (width, height) = size.get()?;
        let own = here.get().filter(|_| interactive.get() && drawn.get());
        own.or_else(|| pointer.get().map(|(x, y)| (x as f32 * width, y as f32 * height)))
    });
    let shown = memo(move || if place.get().is_some() { arrow.get() } else { None });
    let mark = move || shown.get().into_iter().map(|arrow| {
        let el = image(ImageSource::from(arrow.picture)).fit(Fit::Fill).placeholder(Color::CLEAR).size(arrow.size.0, arrow.size.1).click_through().semantics(|s| s.hidden = true);
        effect(move || {
            let ((x, y), (wide, high), (width, height)) = (place.get().unwrap_or_default(), room.get(), size.get().unwrap_or_default());
            el.pin(Some(1.0 + (wide - width) / 2.0 + x - arrow.hot.0), Some(1.0 + (high - height) / 2.0 + y - arrow.hot.1), None, None);
        });
        el
    }).collect();

    let (retrying, state, stalled) = (screen.retrying, screen.state, screen.stalled);
    let failed = screen.page.error();
    let message = memo(move || {
        if let Some(why) = retrying.get() {
            return Some(format!("Reconnecting\u{2026}{}", why.map(|why| format!(" {why}")).unwrap_or_default()));
        }
        if hello.with(Option::is_none) {
            return Some("Connecting\u{2026}".to_owned());
        }
        if state.with(|state| state.asleep == Some(true)) {
            return Some("The display is off.".to_owned());
        }
        stalled.get().or_else(|| picture.with(Option::is_none).then(|| failed.get().unwrap_or_else(|| "Waiting for the picture\u{2026}".to_owned())))
    });
    let asleep = memo(move || live.get() && state.with(|state| state.asleep == Some(true)) && hello.with(|hello| hello.as_ref().is_some_and(|hello| !hello.view_only)));
    let own = screen.clone();
    let veil = move || {
        let own = own.clone();
        let wake = move || {
            let own = own.clone();
            Button::new("Turn it on").on_click(move || own.send(RemoteClientMessage::Wake(RemoteClientMessageWake {}))).el()
        };
        let line = words(move || message.get().unwrap_or_default(), Type::UI).color(rgb(0xE6E9EF)).text_align(0.5);
        let inside = col().fill().center().gap(12.0).pad(24.0, 24.0).role(Role::Status).live(Say::Polite).child(line).child_if(asleep, wake);
        col().pin(Some(1.0), Some(1.0), Some(1.0), Some(1.0)).frosted(Frost { blur: 10.0, saturation: 1.0 }, 11.0, |_| rgb(0).a(0.55)).child(inside)
    };
    let own = screen.clone();
    stage.child(canvas).child(col().fill().click_through().dynamic(mark))
        .child_if(interactive, move || catcher(&own, focused))
        .child_if(move || message.with(Option::is_some), veil)
}

/// The pointer over the picture is the pointer there.
fn pointing(screen: &Rc<Screen>, canvas: El, interactive: Signal<bool>, here: Signal<Option<(f32, f32)>>) {
    let to = {
        let (screen, room) = (screen.clone(), canvas.measured());
        move |x: f32, y: f32| {
            let (wide, high) = room.peek();
            if wide > 0.0 && high > 0.0 {
                screen.last.set((f64::from(x / wide).clamp(0.0, 1.0), f64::from(y / high).clamp(0.0, 1.0)));
            }
            screen.last.get()
        }
    };
    let own = screen.clone();
    let moves = Moves::new(move |(x, y)| own.send(RemoteClientMessage::Move(RemoteClientMessageMove { x, y })));
    let (own, place) = (screen.clone(), moves.clone());
    let named = |button: PointerButton| match button {
        PointerButton::Left => Some(RemoteButton::Left),
        PointerButton::Middle => Some(RemoteButton::Middle),
        PointerButton::Right => Some(RemoteButton::Right),
        _ => None,
    };
    let press = move |at: &PointerEvent, down: bool| {
        let Some(button) = named(at.button) else { return };
        if !down && !own.buttons.borrow().contains(&button) {
            return;
        }
        place.flush();
        if down {
            own.focus();
            own.with_keys(|keys| keys.before_click(held(at.mods)));
            own.buttons.borrow_mut().push(button.clone());
        } else {
            own.buttons.borrow_mut().retain(|held| *held != button);
        }
        let (x, y) = to(at.x, at.y);
        own.send(RemoteClientMessage::Button(RemoteClientMessageButton { button, down, x, y, clicks: f64::from(at.clicks.clamp(1, 3)) }));
        own.tell_holding();
    };
    let own = screen.clone();
    let room = canvas.measured();
    canvas.on_event(move |event| {
        if !interactive.peek() {
            return false;
        }
        match event {
            Event::Move(at) => {
                here.set(Some((at.x, at.y)));
                own.pointer.set(None);
                let (wide, high) = room.peek();
                if wide > 0.0 && high > 0.0 {
                    own.last.set((f64::from(at.x / wide).clamp(0.0, 1.0), f64::from(at.y / high).clamp(0.0, 1.0)));
                    moves.queue(own.last.get());
                }
                !own.buttons.borrow().is_empty()
            }
            Event::Down(at) => {
                press(at, true);
                true
            }
            Event::Up(at) => {
                press(at, false);
                true
            }
            Event::Cancel => {
                if !own.buttons.borrow().is_empty() {
                    own.let_go();
                }
                true
            }
            _ => false,
        }
    });
    canvas.on_hover(move |over| if !over { here.set(None) });
    let own = screen.clone();
    canvas.on_scroll(move |dx, dy| {
        if interactive.peek() {
            own.send(RemoteClientMessage::Scroll(RemoteClientMessageScroll { dx: dx.into(), dy: dy.into(), phase: None }));
        }
        interactive.peek()
    });
}

fn held(mods: Mods) -> Modifiers {
    Modifiers { ctrl: mods.ctrl, alt: mods.alt, shift: mods.shift, meta: mods.meta, alt_graph: false }
}

/// What has the keyboard while the user types there. Nothing of it is to be seen.
fn catcher(screen: &Rc<Screen>, focused: Signal<bool>) -> El {
    let (app, label) = (screen.app, screen.label);
    let catcher = col().size(1.0, 1.0).pin(Some(1.0), Some(1.0), None, None).click_through().focusable().focus_ring(false).role(Role::TextInput);
    catcher.label(move || format!("Keyboard for {}. Shift Escape leaves it.", label.get()));
    screen.catcher.set(Some(catcher));
    // It has the keys at once, but not in the middle of a password.
    if !screen.secret.get().is_some_and(|field| untrack(|| field.is_focused() && !screen.text.with(String::is_empty))) {
        post(move || _ = catcher.focus());
    }
    let own = screen.clone();
    let composing = Rc::new(Cell::new(false));
    let now = composing.clone();
    catcher.on_event(move |event| match event {
        Event::Ime(Ime::Preedit { text, .. }) => {
            now.set(!text.is_empty());
            true
        }
        Event::Ime(Ime::Commit(text)) | Event::Paste(text) => {
            now.set(false);
            own.with_keys(|keys| keys.text(text));
            true
        }
        _ => false,
    });
    let own = screen.clone();
    catcher.on_key(move |key| {
        if key.down && key.key == Key::Escape && key.mods.shift {
            own.let_go();
            if let Some(button) = own.way_out.get() {
                button.focus();
            }
            return true;
        }
        let Some((name, code)) = key_code(key) else { return false };
        if !key.down {
            own.with_keys(|keys| keys.up(&name, &code));
            return true;
        }
        let event = RemoteKeyEvent { key: name, code, repeat: key.repeat, composing: composing.get(), modifiers: held(key.mods) };
        if !own.with_keys(|keys| keys.down(&event)) {
            // What no key there stands for goes as text.
            if let Some(text) = key.text.as_ref().filter(|text| !text.chars().any(char::is_control)) {
                own.with_keys(|keys| keys.text(text));
            }
        }
        true
    });
    let (on, front) = (catcher.focused(), app.focused);
    let (own, was) = (screen.clone(), Rc::new(Cell::new(false)));
    let typing = was.clone();
    effect(move || {
        let on = on.get() && front.get();
        focused.set(on);
        if was.replace(on) == on {
            return;
        }
        untrack(|| {
            // Klein's own shortcuts go there too.
            app.capture_computer_keys(on);
            if !on {
                own.let_go();
            }
            if let Some(window) = catcher.window() {
                let at = catcher.bounds();
                request(Request::Ime(window, on.then_some([at.x, at.y, 1.0, 20.0])));
            }
        });
    });
    let own = screen.clone();
    on_cleanup(move || {
        own.catcher.set(None);
        focused.set(false);
        if typing.get() {
            app.capture_computer_keys(false);
        }
    });
    catcher
}

fn closed(screen: &Rc<Screen>, close: Rc<dyn Fn()>) -> El {
    let (own, label) = (screen.clone(), screen.label);
    let title = move || if own.hello.with(Option::is_some) { format!("The screen of {} closed", label.get()) } else { format!("Can\u{2019}t open the screen of {}", label.get()) };
    let ended = screen.ended;
    let why = words(move || ended.get().unwrap_or_default(), Type::new(size::TEXT_UI, size::TEXT_UI * 1.55).body()).color(|| tokens().muted).selectable();
    let says = col().gap(4.0).role(Role::Alert).live(Say::Now).min_w(270.0).grow().shrink(1.0).children([words(title, Type::UI.weight(size::MEDIUM)).color(|| tokens().foreground), why]);
    let own = screen.clone();
    let again = move || {
        own.tries.set(0);
        own.hello.set(None);
        own.picture.set(None);
        own.attempt.update(|attempt| *attempt += 1);
    };
    row().wrap().align(Align::Center).gap(10.0).children([
        says,
        Button::new("Close").on_click(move || close()).el(),
        Button::new("Open again").variant(Variant::Primary).icon(icons::ROTATE_CCW, 14.0).on_click(again).el(),
    ])
}

fn hint(screen: &Rc<Screen>, live: Signal<bool>, interactive: Signal<bool>, differs: Signal<bool>, mac: bool, low: Signal<bool>) -> El {
    let (hello, swap) = (screen.hello, screen.swap);
    let swaps = memo(move || interactive.get() && differs.get());
    row().wrap().align(Align::Center).justify(Justify::Between).gap(6.0).dynamic(move || {
        let kind = Type::new(if low.get() { size::TEXT_MICRO } else { size::TEXT_META }, 20.0).body();
        let say = |text: &str| words(text.to_owned(), kind).color(|| tokens().muted).shrink(1.0);
        let first = if swaps.get() {
            check(swap, if mac { "\u{2318} is Ctrl there" } else { "Ctrl is \u{2318} there" })
        } else {
            let watches = live.get() && hello.with(|hello| hello.as_ref().is_some_and(|hello| hello.view_only));
            say(if watches { "You can watch, not type." } else { "Closes when you leave Machines." })
        };
        std::iter::once(first).chain(interactive.get().then(|| say("Shift Esc to leave the keyboard"))).collect()
    })
}
