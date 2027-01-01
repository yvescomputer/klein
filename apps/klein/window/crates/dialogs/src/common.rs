//! What several of the dialogs need.

use hayai::*;
use klein_app::App;
use klein_look::{Type, tokens, words};
use std::{cell::Cell, rc::Rc};

/// Takes what a dialog was opened for away again, unless it has been opened for something else since.
pub type Done = Rc<dyn Fn()>;

/// Shows a dialog while `wanted` has something, and another one when it has something else.
pub fn follow<T: 'static>(wanted: impl Fn() -> Option<T> + 'static, clear: impl Fn() + 'static, open: impl Fn(T, Done) -> Overlay + 'static) {
    let (turn, shown, clear) = (Rc::new(Cell::new(0u32)), Cell::new(None::<Overlay>), Rc::new(clear));
    effect(move || {
        let want = wanted();
        let mine = turn.get() + 1;
        turn.set(mine);
        if let Some(o) = shown.take() {
            untrack(|| o.close());
        }
        if let Some(want) = want {
            let (turn, clear) = (turn.clone(), clear.clone());
            let done: Done = Rc::new(move || if turn.get() == mine { clear() });
            shown.set(Some(untrack(|| open(want, done))));
        }
    });
}

/// Whether what is built now is still there. An answer may come when the dialog that asked is long gone, with its signals.
pub fn here() -> impl Fn() -> bool + Clone + 'static {
    let there = Rc::new(Cell::new(true));
    let gone = there.clone();
    on_cleanup(move || gone.set(false));
    move || there.get()
}

/// Counts a dialog the app itself does not know of among those that are open, until what comes back is called.
pub fn counted(app: App) -> impl Fn() + 'static {
    app.modals.update(|n| *n += 1);
    let there = Cell::new(true);
    move || if there.replace(false) { app.modals.update(|n| *n -= 1) }
}

/// What a dialog is about, under its title.
pub fn note<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::UI).color(|| tokens().secondary).shrink(0.0)
}
