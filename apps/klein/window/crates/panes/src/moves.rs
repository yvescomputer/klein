//! The pointer over somebody else's desktop: its moves go out at most once a frame, the last one winning.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;

type At = (f64, f64);

#[derive(Clone)]
pub struct Moves(Rc<Inner>);

struct Inner {
    next: Cell<Option<At>>,
    timer: Cell<Option<Timer>>,
    send: Box<dyn Fn(At)>,
}

impl Moves {
    /// Belongs to the scope it is made in.
    pub fn new(send: impl Fn(At) + 'static) -> Moves {
        let moves = Moves(Rc::new(Inner { next: Cell::default(), timer: Cell::default(), send: Box::new(send) }));
        let own = moves.clone();
        on_cleanup(move || own.halt());
        moves
    }
    fn halt(&self) {
        if let Some(timer) = self.0.timer.take() {
            timer.stop();
        }
    }
    pub fn queue(&self, to: At) {
        self.0.next.set(Some(to));
        if let Some(timer) = self.0.timer.take() {
            return self.0.timer.set(Some(timer));
        }
        let own = self.clone();
        self.0.timer.set(Some(after(Duration::from_millis(16), move || own.flush())));
    }
    /// What waits goes at once: before a press, or a turn of the wheel.
    pub fn flush(&self) {
        self.halt();
        if let Some(to) = self.0.next.take() {
            (self.0.send)(to);
        }
    }
    pub fn now(&self, to: At) {
        self.0.next.set(Some(to));
        self.flush();
    }
}
