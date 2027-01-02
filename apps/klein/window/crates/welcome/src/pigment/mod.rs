//! `pigment.tsx`: the pigment behind the first run. The whole window in the opening, a panel beside the steps after it.
//! Without a graphics card it is the same blue with Klein's mark on it, so nothing here may be needed to get through
//! setup.

pub mod bed;
mod press;
pub mod scene;
pub mod sound;
mod speaker;
pub mod tape;

use hayai::*;
use klein_look::motion::{Curve, eased};
use klein_look::{marks, size};
use klein_wire::ProviderId;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::{Arc, atomic::{AtomicBool, Ordering}, mpsc};
use std::time::{Duration, Instant};

use crate::onboarding::panel;
use crate::parts::hidden;

/// How much of it there is to see.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Scene {
    Loading,
    Alive,
    /// Nothing here can draw it.
    Still,
}

pub(crate) struct Pigment {
    pub el: El,
    pub state: Signal<Scene>,
}

/// `--onb-gap`
const GAP: f32 = 10.0;
/// `--onb-shrink`
const SHRINK: f32 = 0.85;
const INTO_PLACE: Curve = Curve(0.65, 0.0, 0.2, 1.0);

thread_local!(static ALIVE: Cell<bool> = const { Cell::new(false) });

/// The pigment of the welcome moves and sounds from now on, where there is a graphics card for it. Until this is called it
/// holds still, which is what a window that is only tested or photographed wants.
pub fn let_pigment_live() {
    ALIVE.set(true);
}
/// Also takes a graphics card that is made up by the processor: far too slow to look at, but right.
#[doc(hidden)]
pub static ANY_CARD: AtomicBool = AtomicBool::new(false);

/// `pointer` is where the pointer is in the window, and `taken` whether it is on something in front of the opening.
pub(crate) fn pigment(
    step: Signal<&'static str>,
    ready: impl Fn() -> Vec<ProviderId> + 'static,
    muted: Signal<bool>,
    pointer: Signal<Option<(f32, f32)>>,
    taken: Signal<bool>,
) -> Pigment {
    let state = signal(if ALIVE.get() { Scene::Loading } else { Scene::Still });
    let full = memo(move || step.get() == "Opening");
    let window = window_size(this_window());
    let gone = memo(move || !full.get() && window.get().0 < 900.0);
    // 0 in the whole window, 1 beside the steps.
    let aside = eased(
        move || if full.get() { 0.0 } else { 1.0 },
        SHRINK,
        INTO_PLACE,
    );
    let away = eased(
        move || if gone.get() { 1.0 } else { 0.0 },
        SHRINK,
        INTO_PLACE,
    );
    let el = col().clip();
    effect(move || {
        let ((wide, high), k) = (window.get(), aside.get());
        let to = match panel(wide) {
            0.0 => wide - 2.0 * GAP,
            panel => panel - GAP,
        };
        let edge = GAP * k;
        el.pin(Some(edge), Some(edge), None, None)
            .size(
                (wide + (to - wide) * k).max(0.0),
                (high - 2.0 * edge).max(0.0),
            )
            .radius(size::RADIUS_XL * k);
    });
    el.opacity(move || 1.0 - away.get())
        .visible(memo(move || away.get() < 1.0));
    el.bg(move || {
        if state.get() == Scene::Still {
            still_blue()
        } else {
            Fill::from(rgb(0))
        }
    });
    let mark = memo(move || state.get() == Scene::Still);
    let moves = memo(move || state.get() != Scene::Still);
    if moves.peek() {
        let shown = living(el, state, step, memo(ready), muted, pointer, taken);
        el.child_if(moves, shown);
    }
    el.child(
        col()
            .center()
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .child_if(mark, || marks::klein_mark(96.0)),
    );
    Pigment {
        el: hidden(el),
        state,
    }
}

// ---- Alive ----

/// What the one who draws is told. Once nobody can tell it anything any more, it ends.
enum Say {
    Go(scene::Step),
    Agents([bool; press::MARKS]),
    Point(Option<(f64, f64)>, bool),
    /// Logical pixels, and how many physical ones each of them has.
    Size(f32, f32, f32),
    /// Whether it can be seen at all.
    Seen(bool),
    Mute(bool),
    /// The last picture is on the screen.
    Shown,
    Stop,
}
enum Painted {
    /// There is a card for it.
    Alive,
    /// There is none, or not any longer.
    Nothing,
    Frame(Frame),
}
/// A picture in strips: Hayai prepares pictures of up to a megabyte right away, and larger ones some frames later.
struct Frame {
    wide: u32,
    high: u32,
    strips: Vec<(u32, Arc<[u8]>)>,
}
const STRIP: usize = 1 << 20;

/// Most pixels a picture has.
const MOST: f64 = 4.2e6;
/// Shares of them, for a computer that can't keep up.
const DETAIL: [f64; 4] = [1.0, 0.8, 0.64, 0.5];

/// The agents the bed has a mark for, in the order of `press`.
const LOGOS: [ProviderId; press::MARKS] = [
    ProviderId::Claude,
    ProviderId::Codex,
    ProviderId::Opencode,
    ProviderId::Cursor,
    ProviderId::Pi,
    ProviderId::Antigravity,
];

fn named(step: &str) -> scene::Step {
    match step {
        "Opening" => scene::Step::Opening,
        "Account" => scene::Step::Account,
        "Extras" => scene::Step::Extras,
        _ => scene::Step::Welcome,
    }
}

/// Starts drawing on a thread of its own and keeps it told; what it gives back shows the pictures.
fn living(
    el: El,
    state: Signal<Scene>,
    step: Signal<&'static str>,
    ready: Signal<Vec<ProviderId>>,
    muted: Signal<bool>,
    pointer: Signal<Option<(f32, f32)>>,
    taken: Signal<bool>,
) -> impl Fn() -> El + 'static {
    let (tell, told) = mpsc::channel();
    let pictures = signal(Vec::<(f32, f32, Picture)>::new());
    // Says so with the next frame of the window.
    let next = {
        let (tell, waits) = (tell.clone(), Rc::new(RefCell::new(None::<Timer>)));
        move || {
            let (tell, own) = (tell.clone(), waits.clone());
            let timer = on_frame(move |_| {
                if let Some(timer) = own.take() {
                    timer.stop();
                    _ = tell.send(Say::Shown);
                }
            });
            if let Some(before) = waits.replace(Some(timer)) {
                before.stop();
            }
        }
    };
    let painted = mailbox(move |painted| match painted {
        Painted::Alive => state.set(Scene::Alive),
        Painted::Nothing => state.set(Scene::Still),
        Painted::Frame(frame) => {
            let mut at = 0;
            let high = frame.high as f32;
            let strips = frame.strips.into_iter().map(|(rows, pixels)| {
                let from = at as f32 / high;
                at += rows;
                (from, at as f32 / high, picture(ImageSource::rgba(frame.wide, rows, pixels)))
            });
            pictures.update(|all| *all = strips.collect());
            next();
        }
    });
    let calm = reduced_motion();
    let (opens, quiet) = (named(step.peek()), muted.peek());
    let thread = std::thread::Builder::new().name("pigment".into());
    match thread.spawn(move || draw(told, painted, calm, opens, quiet)) {
        Ok(worker) => {
            // Other senders can still be alive during cleanup. Release the GPU before the driver exits.
            let stop = tell.clone();
            on_cleanup(move || {
                _ = stop.send(Say::Stop);
                _ = worker.join();
            });
        }
        Err(_) => state.set(Scene::Still),
    }

    let say = move |what: Say| _ = tell.send(what);
    let (size, scale) = (el.measured(), klein_look::scale());
    let to = say.clone();
    effect(move || {
        let (w, h) = size.get();
        to(Say::Size(w, h, scale.get()));
    });
    let to = say.clone();
    effect(move || to(Say::Go(named(step.get()))));
    let to = say.clone();
    effect(move || to(Say::Agents(ready.with(|ready| LOGOS.map(|id| ready.contains(&id))))));
    let to = say.clone();
    effect(move || to(Say::Mute(muted.get())));
    let to = say.clone();
    let window = window_size(this_window());
    // A narrow window has no panel to draw once the opening is over.
    effect(move || to(Say::Seen(step.get() == "Opening" || window.get().0 >= 900.0)));
    effect(move || {
        let at = pointer.get();
        let over = if step.get() == "Opening" { !taken.get() } else { el.hovered().get() };
        let place = untrack(|| el.bounds());
        let on = |v: f32, from: f32, long: f32| f64::from((v - from) / long) * 2.0 - 1.0;
        let at = at.filter(|_| place.w > 0.0 && place.h > 0.0).map(|(x, y)| (on(x, place.x, place.w), -on(y, place.y, place.h)));
        say(Say::Point(at, over));
    });

    move || {
        canvas(move |p| {
            let (w, h, scale) = (p.w(), p.h(), scale.get());
            // On whole pixels, or a seam would show.
            let on = |v: f32| (v * h * scale).round() / scale;
            pictures.with(|all| {
                for (from, to, strip) in all {
                    p.picture(strip, 0.0, on(*from), w, on(*to) - on(*from), 0.0);
                }
            });
        })
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
    }
}

/// Draws one picture after the other for as long as something moves, each when the last one is on the screen.
fn draw(told: mpsc::Receiver<Say>, to: Mailbox<Painted>, calm: bool, opens: scene::Step, muted: bool) {
    let tape = tape::Tape::klein();
    let Some(mut bed) = bed::Bed::new(&tape.segments, (2, 2), ANY_CARD.load(Ordering::Relaxed)) else {
        return to.send(Painted::Nothing);
    };
    // The sound belongs to the movement: without one there is no other.
    let mut sound = (!calm && opens == scene::Step::Opening).then(|| sound::Sound::new(muted)).flatten();
    let cues = sound.as_ref().map(sound::Sound::cues);
    let mut world = scene::Scene::new(calm, scene::Chance(sound::rand()), move |cue| {
        if let Some(cues) = &cues {
            _ = cues.send(cue);
        }
    });
    to.send(Painted::Alive);

    let begun = Instant::now();
    // What the window's size comes to in pixels, and the picture's.
    let (mut logical, mut scale, mut level) = ((0.0f64, 0.0f64), 1.0, 0);
    let (mut seen, mut free, mut awake) = (true, true, true);
    let mut last = None::<Instant>;
    let mut nap = Duration::MAX;
    let (mut frames, mut spent) = (0, 0.0);
    loop {
        let ready = free && seen && logical.0 > 0.0;
        let wait = if ready && awake { Duration::ZERO } else if ready { nap.saturating_sub(last.map_or(Duration::ZERO, |last| last.elapsed())) } else { Duration::MAX };
        let mut news = match wait {
            Duration::MAX => told.recv().map(Some).map_err(|_| ()),
            wait => match told.recv_timeout(wait) {
                Ok(say) => Ok(Some(say)),
                Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
                Err(mpsc::RecvTimeoutError::Disconnected) => Err(()),
            },
        };
        let mut heard = false;
        loop {
            let say = match news {
                Err(()) => return,
                Ok(None) => break,
                Ok(Some(say)) => say,
            };
            heard |= !matches!(say, Say::Shown | Say::Mute(_));
            match say {
                Say::Go(step) => {
                    world.go(step);
                    if step != scene::Step::Opening {
                        sound = None;
                    }
                }
                Say::Agents(ready) => world.agents(ready),
                Say::Point(hand, over) => world.point(hand, over, (f64::from(bed.size().0), f64::from(bed.size().1))),
                Say::Size(w, h, by) => (logical, scale) = ((f64::from(w), f64::from(h)), f64::from(by)),
                Say::Seen(now) => seen = now,
                Say::Mute(quiet) => {
                    if let Some(sound) = &sound {
                        _ = sound.cues().send(sound::Cue::Mute(quiet));
                    }
                }
                Say::Shown => free = true,
                Say::Stop => return,
            }
            news = match told.try_recv() {
                Ok(say) => Ok(Some(say)),
                Err(mpsc::TryRecvError::Empty) => Ok(None),
                Err(mpsc::TryRecvError::Disconnected) => Err(()),
            };
        }
        if heard && !awake {
            (awake, last) = (true, None);
        }
        let now = Instant::now();
        let rested = last.is_some_and(|last| now - last >= nap);
        if !free || !seen || logical.0 <= 0.0 || !(awake || rested) {
            continue;
        }
        // After a rest the next picture is one frame later, not a rest later.
        let gap = match last {
            Some(last) if awake => (now - last).as_secs_f64(),
            _ => 1.0 / 60.0,
        };
        last = Some(now);
        // The detail goes down a step on a machine that can't keep up.
        if gap <= 0.25 {
            (frames, spent) = (frames + 1, spent + gap);
            if frames >= 45 {
                if spent / f64::from(frames) > 0.023 && level + 1 < DETAIL.len() {
                    level += 1;
                    bed.detail(DETAIL[level]);
                }
                (frames, spent) = (0, 0.0);
            }
        }
        let by = scale.min(2.0).min((MOST / (logical.0 * logical.1)).sqrt()) * DETAIL[level];
        let size = [logical.0, logical.1].map(|v| (v * by).round().max(2.0));
        bed.resize((size[0] as u32, size[1] as u32));
        let clock = 1000.0 + begun.elapsed().as_secs_f64() * 1000.0;
        let (shot, moves) = world.draw(gap.clamp(0.001, 0.08), clock, (size[0], size[1]));
        let Some(pixels) = bed.draw(&shot) else {
            return to.send(Painted::Nothing);
        };
        let (wide, high) = bed.size();
        let row = wide as usize * 4;
        let strips = pixels.chunks((STRIP / row).max(1) * row).map(|strip| ((strip.len() / row) as u32, strip.into())).collect();
        to.send(Painted::Frame(Frame { wide, high, strips }));
        (free, awake) = (false, moves);
        // Until Klein blinks, if it ever does.
        nap = if calm { Duration::MAX } else { Duration::from_secs_f64((world.blink_at() - clock).max(30.0) / 1000.0) };
    }
}

/// `radial-gradient(120% 90% at 30% 15%, #0a3ad0, #001c78)`. CSS mixes as the colours are written, Hayai as they look: two
/// more colours on the way keep them together.
fn still_blue() -> Fill {
    let at = |k: f32| {
        let part = |from: f32, to: f32| (from + (to - from) * k).round() as u32;
        rgb(part(10.0, 0.0) << 16 | part(58.0, 28.0) << 8 | part(208.0, 120.0))
    };
    let third = 1.0 / 3.0;
    Fill::radial(
        (0.3, 0.15),
        (1.2, 0.9),
        &[
            (0.0, at(0.0)),
            (third, at(third)),
            (2.0 * third, at(2.0 * third)),
            (1.0, at(1.0)),
        ],
    )
}
