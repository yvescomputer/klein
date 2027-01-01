//! The line of light behind a new chat, drawn.

use hayai::testing::TestApp;
use hayai::*;
use klein_look::tokens;

/// The brightest row of a column of pixels, and how much brighter than the ground it is.
fn peak(p: &hayai::testing::Picture, x: u32) -> (u32, i32) {
    let light = |y| p.pixel(x, y)[..3].iter().map(|c| i32::from(*c)).sum::<i32>();
    let ground = light(0).min(light(p.h - 1));
    (0..p.h).map(|y| (y, light(y) - ground)).max_by_key(|a| a.1).unwrap()
}

#[test]
fn crosses_the_window_and_stays_behind() {
    let mut app = TestApp::new(1200.0, 800.0, || {
        klein_look::choose(|c| *c = klein_look::Choice::klein(true));
        let on = signal(true);
        ON.set(Some(on));
        col().fill().bg(|| tokens().background).child(klein_composer::start_line(move || on.get()))
    });
    app.advance_ms(6000);
    let p = app.picture();
    if let Ok(to) = std::env::var("KLEIN_PICTURE") {
        p.save(to).unwrap();
    }
    let seen = (0..12).filter(|i| peak(&p, 50 + i * 100).1 > 30).count();
    assert!(seen >= 3, "{seen}");
    // The glow is the accent's blue, not its red and blue exchanged.
    let (x, y) = (500, 450);
    let [r, _, b] = [0, 1, 2].map(|i| p.pixel(x, y)[i]);
    assert!(b > r, "{r} {b}");
    ON.get().unwrap().set(false);
    app.advance_ms(900);
    let p = app.picture();
    assert!((0..12).all(|i| peak(&p, 50 + i * 100).1 == 0));
}

thread_local!(static ON: std::cell::Cell<Option<Signal<bool>>> = const { std::cell::Cell::new(None) });
