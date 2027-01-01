//! Whether the keyboard is somewhere in a pane.

use hayai::*;

/// Watches the parts of a pane that can have the keyboard. Hayai tells it to the element alone, not to what it is in.
#[derive(Clone)]
pub struct Within {
    inside: Signal<Option<El>>,
}

impl Within {
    /// `told` is true while one of the parts has it.
    pub fn new(told: Signal<bool>) -> Within {
        let inside = signal(None::<El>);
        effect(move || {
            let on = inside.get().is_some();
            if told.peek() != on {
                told.set(on);
            }
        });
        on_cleanup(move || told.set(false));
        Within { inside }
    }
    pub fn part(&self, el: El) -> El {
        let inside = self.inside;
        on_cleanup(move || {
            if inside.peek() == Some(el) {
                inside.set(None);
            }
        });
        el.on_focus(move |on| {
            if on {
                inside.set(Some(el));
            } else if inside.peek() == Some(el) {
                inside.set(None);
            }
        })
    }
}
