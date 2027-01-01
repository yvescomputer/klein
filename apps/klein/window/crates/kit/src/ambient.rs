//! One slow clock for all that moves for as long as an agent works: spinners, shimmering labels, pulsing dots and orbs. They
//! all move in the same few frames, and rest while another window has the keyboard.

use hayai::*;
use std::{cell::{Cell, OnceCell, RefCell}, time::Duration};

/// Steps a second.
pub const FPS: u32 = 10;

struct Clock {
    /// Seconds.
    now: Signal<f64>,
    users: Cell<u32>,
    ticking: RefCell<Option<Scope>>,
}
thread_local!(static CLOCK: OnceCell<Clock> = const { OnceCell::new() });

fn with<R>(f: impl FnOnce(&Clock) -> R) -> R {
    CLOCK.with(|c| f(c.get_or_init(|| {
        let (now, keep) = scope(|| signal(0.0));
        // It lives as long as the app, whoever asks for it first.
        std::mem::forget(keep);
        Clock { now, users: Cell::new(0), ticking: RefCell::new(None) }
    })))
}
fn join(by: i32) {
    // What still turns when the thread ends leaves after the clock is gone.
    if CLOCK.try_with(|_| ()).is_err() {
        return;
    }
    with(|c| {
        c.users.set(c.users.get().saturating_add_signed(by));
        let mut ticking = c.ticking.borrow_mut();
        if c.users.get() == 0 {
            *ticking = None;
        } else if ticking.is_none() {
            let (now, mut step) = (c.now, (c.now.peek() * FPS as f64).round() as u64);
            *ticking = Some(untrack(|| scope(|| every(Duration::from_secs(1) / FPS, move || {
                step += 1;
                now.set(step as f64 / FPS as f64);
            })).1));
        }
    });
}

/// Seconds, in steps of a tenth, while `on` and while the window is used. Ends with the scope it is made in.
pub fn clock(on: impl Fn() -> bool + 'static) -> Signal<f64> {
    let (shared, state) = (with(|c| c.now), window_state(this_window()));
    // A window that was never in front, as in a test, has nothing to rest from.
    let used = Cell::new(false);
    let goes = memo(move || {
        let active = state.get().active;
        used.set(used.get() || active);
        on() && (active || !used.get()) && !reduced_motion()
    });
    let here = signal(shared.peek());
    effect(move || if goes.get() {
        join(1);
        on_cleanup(|| join(-1));
    });
    effect(move || if goes.get() { here.set(shared.get()) });
    here
}
