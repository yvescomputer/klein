//! Whether the keyboard is somewhere in a part of the page, such as one server of a list. An element only hears about itself.

use crate::common::{Alive, soon};
use hayai::*;
use std::rc::Rc;

#[derive(Clone, Copy)]
pub struct Inside(Signal<Option<El>>);
impl Inside {
    /// `left` is called when it went out of all of them, or out of the window.
    pub fn new(left: impl Fn() + 'static) -> Inside {
        let (at, left) = (signal(None::<El>), Rc::new(left));
        let (was, there) = (signal(false), Alive::new());
        effect(move || {
            if at.get().is_some() {
                was.set(true);
                return;
            }
            if was.peek() {
                // The next one is told after the one before.
                let left = left.clone();
                soon(move || if there.get() && at.peek().is_none() && was.peek() {
                    was.set(false);
                    left();
                });
            }
        });
        Inside(at)
    }
    pub fn part(self, e: El) -> El {
        let (on, at) = (e.focused(), self.0);
        effect(move || {
            let on = on.get();
            untrack(|| if on { at.set(Some(e)) } else if at.peek() == Some(e) { at.set(None) })
        });
        e
    }
}
