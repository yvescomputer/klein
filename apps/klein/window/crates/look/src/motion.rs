//! Times and curves of the stylesheet, and how things come into view: into focus, rather than sliding in.

use hayai::*;
use std::{cell::{Cell, RefCell}, rc::Rc};

/// `--dur-fast`, in seconds: hover and press.
pub const FAST: f32 = 0.120;
/// `--dur-base`: what opens and closes.
pub const BASE: f32 = 0.170;
/// `--dur-slow`: what crosses the window.
pub const SLOW: f32 = 0.220;
/// `--dur-drawer`: a list opening at the foot of the sidebar.
pub const DRAWER: f32 = 0.280;

/// A `cubic-bezier()`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Curve(pub f32, pub f32, pub f32, pub f32);

/// `--ease`, Klein's one curve.
pub const EASE: Curve = Curve(0.25, 0.8, 0.3, 1.0);
/// What CSS calls `ease`, and uses where nothing is said.
pub const EASE_CSS: Curve = Curve(0.25, 0.1, 0.25, 1.0);
/// `ease-in-out`.
pub const EASE_IN_OUT: Curve = Curve(0.42, 0.0, 0.58, 1.0);
pub const LINEAR: Curve = Curve(0.0, 0.0, 1.0, 1.0);

impl Curve {
    /// How far along things are after this part of the time.
    pub fn at(self, t: f32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        if t == 0.0 || t == 1.0 {
            return t;
        }
        let axis = |a: f32, b: f32, u: f32| ((1.0 - 3.0 * b + 3.0 * a) * u + (3.0 * b - 6.0 * a)) * u * u + 3.0 * a * u;
        // Time only ever grows along the curve, so halving finds the place.
        let (mut from, mut to) = (0.0f32, 1.0f32);
        for _ in 0..24 {
            let u = (from + to) / 2.0;
            if axis(self.0, self.2, u) < t { from = u } else { to = u }
        }
        axis(self.1, self.3, (from + to) / 2.0)
    }

    /// Adds the way from one look to another to `keys`, in straight pieces too short to see.
    pub fn along(self, mut keys: Keys, seconds: f32, from: Motion, to: Motion) -> Keys {
        const PIECES: u32 = 16;
        for i in 1..=PIECES {
            let k = self.at(i as f32 / PIECES as f32);
            let m = |a: f32, b: f32| a + (b - a) * k;
            let look = Motion {
                x: m(from.x, to.x), y: m(from.y, to.y), scale: m(from.scale, to.scale), rotate: m(from.rotate, to.rotate), opacity: m(from.opacity, to.opacity), ..to
            };
            keys = keys.ease(seconds / PIECES as f32, Ease::Linear, look);
        }
        keys
    }
    /// From `look` to normal.
    pub fn from(self, look: Motion, seconds: f32) -> Keys {
        self.along(Keys::from(look), seconds, look, Motion::NONE)
    }
}

/// A spring that is about as quick as Klein's curve over this many seconds, for what only springs can move: `enter`, `exit`,
/// `glide`.
pub const fn spring(seconds: f32) -> Spring {
    // Without bouncing it has gone 99 % of its way after this long, as the curve has at four fifths of its time.
    Spring { response: seconds * 0.76, damping: 1.0 }
}
/// For `exit`, which has to be a `Motion`: how things that came with `ui-in` go.
pub const GONE: Motion = Motion { opacity: 0.0, spring: spring(FAST), ..Motion::NONE };

/// How something comes into view.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Appear {
    /// `ui-in`: out of a blur of 8 px.
    In,
    /// `ui-pop`: out of a blur of 6 px, and a little smaller. For menus.
    Pop,
}

pub trait Moves {
    /// Plays as the element is made: `ui-in` or `ui-pop` over so many seconds.
    fn appear(self, how: Appear, seconds: f32) -> Self;
    /// The same without the blur. What has glass in it needs this: while it is blurred itself, glass does not see what is
    /// behind it. Give the blur to what is on the glass, with `come_into_focus`.
    fn appear_sharp(self, how: Appear, seconds: f32) -> Self;
    /// Only the blur of it.
    fn come_into_focus(self, how: Appear, seconds: f32) -> Self;
    /// `ui-breathe`: fades to 45 % and back, all the time.
    fn breathe(self, period: f32) -> Self;
}

impl Moves for El {
    fn appear(self, how: Appear, seconds: f32) -> El {
        self.appear_sharp(how, seconds).come_into_focus(how, seconds)
    }
    fn appear_sharp(self, how: Appear, seconds: f32) -> El {
        if reduced_motion() {
            return self;
        }
        self.play(EASE.from(Motion::NONE.opacity(0.0).scale(if how == Appear::Pop { 0.985 } else { 1.0 }), seconds))
    }
    fn come_into_focus(self, how: Appear, seconds: f32) -> El {
        if reduced_motion() {
            return self;
        }
        let far = if how == Appear::Pop { 6.0 } else { 8.0 };
        over(seconds, move |t| _ = self.blur(far * (1.0 - EASE.at(t))));
        self
    }
    fn breathe(self, period: f32) -> El {
        // The cosine it swings in is never more than 1 % from `ease-in-out` both ways.
        self.looping(Loop::Pulse { period, scale: 1.0, opacity: 0.45 })
    }
}

/// Calls `f` with 0 now and up to 1 over so many seconds, once a frame. Ends with the scope it is called in.
pub(crate) fn over(seconds: f32, mut f: impl FnMut(f32) + 'static) {
    f(0.0);
    let (mut at, me) = (0.0, Rc::new(Cell::new(None::<Timer>)));
    let own = me.clone();
    me.set(Some(on_frame(move |dt| {
        at += dt;
        f((at / seconds).min(1.0));
        if at >= seconds && let Some(t) = own.take() {
            t.stop();
        }
    })));
}

// ---- Transitions ----

/// What can be on its way from one value to another.
pub trait Between: Copy + PartialEq + 'static {
    fn between(a: Self, b: Self, k: f32) -> Self;
}
impl Between for f32 {
    fn between(a: f32, b: f32, k: f32) -> f32 {
        a + (b - a) * k
    }
}
impl Between for Color {
    /// As CSS does it: a colour that is not there yet takes its tone from the other one.
    fn between(a: Color, b: Color, k: f32) -> Color {
        let part = |c: Color, shift: u32| ((c.0 >> shift) & 255) as f32 / 255.0;
        let (x, y) = (part(a, 24), part(b, 24));
        let alpha = x + (y - x) * k;
        if alpha <= 0.0 {
            return Color::CLEAR;
        }
        let mixed = [0, 8, 16].map(|s| (part(a, s) * x * (1.0 - k) + part(b, s) * y * k) / alpha);
        let byte = |v: f32, s: u32| ((v.clamp(0.0, 1.0) * 255.0).round() as u32) << s;
        Color(byte(mixed[0], 0) | byte(mixed[1], 8) | byte(mixed[2], 16) | byte(alpha, 24))
    }
}

/// A CSS `transition`: follows `to`, but takes `seconds` along `curve` for each change. The first value is there at once.
///
/// `.bg(eased(move || if over.get() { tokens().hover } else { Color::CLEAR }, motion::FAST, motion::EASE))`
pub fn eased<T: Between>(to: impl Fn() -> T + 'static, seconds: f32, curve: Curve) -> Signal<T> {
    let now = signal(untrack(&to));
    // The one on its way, which ends when the next begins.
    let way: Rc<RefCell<Option<Scope>>> = Rc::default();
    effect(move || {
        let (to, from) = (to(), now.peek());
        *way.borrow_mut() = None;
        if from == to {
            return;
        }
        if reduced_motion() || seconds <= 0.0 {
            return now.set(to);
        }
        let step = move |t: f32| now.set(if t >= 1.0 { to } else { T::between(from, to, curve.at(t)) });
        *way.borrow_mut() = Some(untrack(|| scope(|| over(seconds, step)).1));
    });
    now
}

#[cfg(test)]
mod tests {
    use super::*;
    use hayai::testing::TestApp;

    #[test]
    fn curves_are_those_of_css() {
        // Solved by hand from the definition: at u, x = 3u(1-u)²x1 + 3u²(1-u)x2 + u³.
        for (c, u) in [(EASE, 0.3f32), (EASE, 0.7), (EASE_CSS, 0.5), (EASE_IN_OUT, 0.25)] {
            let p = |a: f32, b: f32| 3.0 * u * (1.0 - u).powi(2) * a + 3.0 * u * u * (1.0 - u) * b + u.powi(3);
            assert!((c.at(p(c.0, c.2)) - p(c.1, c.3)).abs() < 1e-3, "{c:?} {u}");
        }
        assert!((EASE_IN_OUT.at(0.5) - 0.5).abs() < 1e-4 && (LINEAR.at(0.3) - 0.3).abs() < 1e-4);
        assert_eq!((EASE.at(0.0), EASE.at(1.0), EASE.at(7.0)), (0.0, 1.0, 1.0));
    }

    #[test]
    fn breathing_is_near_enough_to_ease_in_out() {
        for i in 0..=50 {
            let t = i as f32 / 50.0;
            let cosine = 0.5 - 0.5 * (t * std::f32::consts::PI).cos();
            assert!((cosine - EASE_IN_OUT.at(t)).abs() * 0.55 < 0.012, "{t}");
        }
    }

    #[test]
    fn transitions_take_their_time_and_turn_round_where_they_are() {
        let (on, shown) = (Rc::new(Cell::new(None)), Rc::new(Cell::new(None)));
        let (a, b) = (on.clone(), shown.clone());
        let mut app = TestApp::new(100.0, 100.0, move || {
            let wish = signal(0.0f32);
            a.set(Some(wish));
            b.set(Some(eased(move || wish.get(), BASE, EASE)));
            col()
        });
        let (wish, now) = (on.get().unwrap(), shown.get().unwrap());
        assert_eq!(now.peek(), 0.0);
        wish.set(1.0);
        app.update();
        app.advance_ms(85);
        let half = now.peek();
        assert!((half - EASE.at(0.5)).abs() < 0.06, "{half}");
        wish.set(0.0);
        app.update();
        app.advance_ms(20);
        assert!(now.peek() < half && now.peek() > 0.2, "{}", now.peek());
        app.advance_ms(200);
        assert_eq!(now.peek(), 0.0);
    }

    #[test]
    fn colours_come_out_of_nothing_in_their_own_tone() {
        let c = Color::between(Color::CLEAR, rgb(0xEDEDEE).a(0.1), 0.5);
        assert_eq!(c.0 & 0xFFFFFF, 0xEEEDED);
        assert_eq!(c.0 >> 24, 13);
    }

    #[test]
    fn things_come_into_focus() {
        let mut app = TestApp::new(100.0, 100.0, || {
            col().fill().bg(rgb(0)).child(col().label("menu").size(40.0, 40.0).bg(rgb(0xFFFFFF)).appear(Appear::Pop, BASE))
        });
        let middle = |app: &mut TestApp| app.picture().pixel(20, 20)[0];
        let first = middle(&mut app);
        app.advance_ms(60);
        let later = middle(&mut app);
        app.advance_ms(200);
        let (end, edge) = (middle(&mut app), app.picture().pixel(39, 20)[0]);
        assert!(first < 90 && first < later && later < 255, "{first} {later}");
        assert_eq!((end, edge), (255, 255));
    }

    #[test]
    fn nothing_moves_for_people_who_want_less_of_it() {
        let mut app = TestApp::new(100.0, 100.0, || {
            set_reduced_motion(true);
            col().fill().bg(rgb(0)).child(col().size(40.0, 40.0).bg(rgb(0xFFFFFF)).appear(Appear::In, BASE))
        });
        assert_eq!(app.picture().pixel(20, 20)[0], 255);
    }
}
