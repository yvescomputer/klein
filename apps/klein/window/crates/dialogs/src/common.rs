//! What several of the dialogs need.

use hayai::*;
use std::{cell::Cell, rc::Rc};

/// Whether what is built now is still there. An answer may come when the dialog that asked is long gone, with its signals.
pub fn here() -> impl Fn() -> bool + Clone + 'static {
    let there = Rc::new(Cell::new(true));
    let gone = there.clone();
    on_cleanup(move || gone.set(false));
    move || there.get()
}
