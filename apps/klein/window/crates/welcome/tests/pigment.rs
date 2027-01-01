//! The pigment: what happens in the opening and when, its sound, and that a window shows it where a card can draw it.

mod common;

use common::Welcome;
use hayai::{testing::Picture, *};
use klein_welcome::{let_pigment_live, living::*};
use std::{cell::RefCell, rc::Rc, sync::atomic::Ordering, time::Duration};

const SIZE: (f64, f64) = (960.0, 640.0);

struct Run {
    scene: Scene,
    cues: Rc<RefCell<Vec<Cue>>>,
    now: f64,
    moving: bool,
}
impl Run {
    fn new(calm: bool) -> Run {
        let cues = Rc::new(RefCell::new(vec![]));
        let to = cues.clone();
        let scene = Scene::new(calm, Chance(3), move |cue| to.borrow_mut().push(cue));
        Run { scene, cues, now: 0.0, moving: true }
    }
    /// So many seconds, and the last picture of them.
    fn go(&mut self, seconds: f64) -> f64 {
        let mut stands = 0.0;
        for _ in 0..(seconds * 60.0).round() as u32 {
            self.now += 1.0 / 60.0;
            (_, self.moving) = self.scene.draw(1.0 / 60.0, self.now * 1000.0, SIZE);
            stands = self.scene.standing();
        }
        stands
    }
    fn heard(&self, which: fn(&Cue) -> bool) -> usize {
        self.cues.borrow().iter().filter(|cue| which(cue)).count()
    }
}

#[test]
fn the_opening_plays_each_part_once_and_then_rests() {
    let mut run = Run::new(false);
    run.go(5.0);
    assert_eq!((run.heard(|c| matches!(c, Cue::Rise(until) if (6.3..6.4).contains(until))), run.heard(|c| *c == Cue::Reveal)), (1, 0));
    run.go(15.0);
    for part in [(|c| *c == Cue::Reveal) as fn(&Cue) -> bool, |c| *c == Cue::Land, |c| *c == Cue::Settle, |c| matches!(c, Cue::Rise(_))] {
        assert_eq!(run.heard(part), 1);
    }
    // It ploughs while it writes, from the left to the right.
    let sides: Vec<f64> = run.cues.borrow().iter().filter_map(|c| if let Cue::Plough(speed, side) = c { (*speed > 0.0).then_some(*side) } else { None }).collect();
    assert!(sides.len() > 100 && sides[0] < -0.5 && sides.iter().any(|side| *side > 0.5));
    assert!(run.moving);
    // Left open, it comes to rest but for Klein's eyes.
    run.go(70.0);
    let still = (0..600).filter(|_| { run.go(1.0 / 60.0); !run.moving }).count();
    assert!(still > 400, "{still}");
}

#[test]
fn whoever_goes_on_hears_nothing_of_what_was_skipped() {
    let mut run = Run::new(false);
    run.go(1.0);
    run.scene.go(Step::Welcome);
    run.go(6.0);
    assert_eq!(run.heard(|c| matches!(c, Cue::Reveal | Cue::Land | Cue::Settle)), 0);
    assert_eq!(run.heard(|c| matches!(c, Cue::Plough(speed, _) if *speed > 0.0)), 0);
}

#[test]
fn agents_stand_up_where_they_are_looked_at() {
    let mut run = Run::new(false);
    run.scene.agents([true, false, false, false, false, false]);
    assert!(run.go(16.0) < 0.31);
    run.scene.go(Step::Account);
    assert!(run.go(5.0) > 0.95);
}

#[test]
fn less_motion_is_the_end_of_it_at_once() {
    let mut run = Run::new(true);
    run.go(0.05);
    assert!(!run.moving);
    assert_eq!(run.heard(|c| !matches!(c, Cue::Plough(speed, _) if *speed == 0.0)), 0);
}

#[test]
fn the_score_swells_bursts_and_dies_away() {
    let rate = 48000.0;
    let mut score = Score::new(rate, false, Chance(5));
    let loud = |score: &mut Score, seconds: f64| {
        let mut to = vec![0f32; (seconds * rate) as usize * 2];
        score.play(&mut to);
        assert!(to.iter().all(|v| v.is_finite() && v.abs() < 1.0));
        (to.iter().map(|v| f64::from(v * v)).sum::<f64>() / to.len() as f64).sqrt()
    };
    assert_eq!(loud(&mut score, 0.1), 0.0);
    score.cue(Cue::Rise(2.0));
    let (quiet, louder) = (loud(&mut score, 0.3), loud(&mut score, 1.7));
    score.cue(Cue::Reveal);
    let chord = loud(&mut score, 0.5);
    assert!(quiet < louder && louder < chord, "{quiet} {louder} {chord}");
    score.cue(Cue::Mute(true));
    loud(&mut score, 1.0);
    assert!(loud(&mut score, 0.1) < 1e-4);
    score.cue(Cue::Mute(false));
    loud(&mut score, 0.5);
    assert!(loud(&mut score, 0.1) > 0.01);
    score.cue(Cue::Stop);
    loud(&mut score, 2.2);
    assert!(loud(&mut score, 0.1) < 1e-3);
}

/// In real time, until it is so.
fn until(w: &mut Welcome, is: impl Fn(&mut Welcome) -> bool) {
    for _ in 0..600 {
        if is(w) {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
        w.go(20);
    }
    panic!("it never came");
}

#[test]
fn a_window_shows_it_where_something_can_draw_it() {
    ANY_CARD.store(true, Ordering::Relaxed);
    let can = Bed::new(&Tape::klein().segments, (16, 16), true).is_some();
    let_pigment_live();
    let mut w = Welcome::new(true, 1000.0, 700.0, 1.0);
    let blue = |p: &Picture, x: u32, y: u32| {
        let [r, _, b, _] = p.pixel(x, y);
        b > 60 && b > r + 40
    };
    if !can {
        // The same blue, with Klein's mark on it, and no sound to turn off.
        until(&mut w, |w| blue(&w.window.picture(), 300, 200));
        assert!(!w.has("Sound on"));
        return;
    }
    until(&mut w, |w| w.has("Sound on"));
    until(&mut w, |w| {
        let p = w.window.picture();
        blue(&p, 500, 350)
    });
    w.window.assert_accessible();
    w.key(Key::Enter);
    w.go(1500);
    assert!(!w.has("Sound on") && w.has("Get started"));
    let beside = w.window.picture();
    assert!(!blue(&beside, 700, 350));
    until(&mut w, |w| blue(&w.window.picture(), 180, 500));
}
