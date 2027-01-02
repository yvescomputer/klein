//! `ui/aside-host.ts`: the chat's context, a card at the window's right edge. It stays away until the pointer goes to
//! that edge or to its button, unless it is pinned: then it is part of the margin beside the column, and the column
//! makes room for it.

/// The margin right of the column only holds the chat's context from this width.
pub const ASIDE_FROM: f64 = 1360.0;
/// Where the pin is stored, as "1" or "0".
pub const PINNED_KEY: &str = "klein:context-pinned";
/// This close to the window's edge, for this long, brings it out.
pub const EDGE: f64 = 12.0;
const DWELL_MS: f64 = 90.0;
/// Time to get from the edge or the button to the card.
const LINGER_MS: f64 = 320.0;

#[derive(Debug, Clone, Default)]
pub struct ContextCard {
    pinned: bool,
    can_dock: bool,
    tab: Option<String>,
    held: bool,
    near: bool,
    want: bool,
    due: Option<f64>,
}

impl ContextCard {
    pub fn load(stored: Option<&str>) -> Self {
        Self {
            pinned: stored == Some("1"),
            ..Self::default()
        }
    }

    pub fn stored(&self) -> &'static str {
        if self.pinned { "1" } else { "0" }
    }

    /// In the margin to stay, rather than over the thread for now.
    pub fn docked(&self) -> bool {
        self.pinned && self.can_dock
    }

    pub fn shown(&self) -> bool {
        self.docked() || self.held || self.near
    }

    /// The chat in front, if any, and whether the window has room for the margin.
    pub fn place(&mut self, tab: Option<&str>, can_dock: bool) {
        let was = self.docked();
        self.can_dock = can_dock;
        if self.tab.as_deref() != tab || was != self.docked() {
            self.held = false;
            self.tab = tab.map(str::to_owned);
        }
        self.settle();
    }

    fn settle(&mut self) {
        if self.docked() || self.tab.is_none() {
            (self.want, self.near, self.due) = (false, false, None);
        }
    }

    /// The pointer or the keyboard is at the edge, on the card or on its button, or went away from all of them.
    pub fn go(&mut self, near: bool, now: f64) {
        if self.docked() || self.tab.is_none() || near == self.want {
            return;
        }
        self.want = near;
        self.due = Some(now + if near { DWELL_MS } else { LINGER_MS });
    }

    /// When to call `tick`.
    pub fn due(&self) -> Option<f64> {
        self.due
    }

    pub fn tick(&mut self, now: f64) {
        if self.due.is_some_and(|due| due <= now) {
            self.due = None;
            self.near = self.want;
        }
    }

    /// Something in it was used: it goes away, unless it is docked.
    pub fn done(&mut self) {
        self.held = false;
        self.near = false;
    }

    /// Escape, with the keyboard inside the card or not: held open, it goes like a menu does. True when it did.
    pub fn escape(&mut self, inside: bool) -> bool {
        let goes = !self.docked() && self.shown() && (self.held || inside);
        if goes {
            self.done();
        }
        goes
    }

    /// A press outside the card and its button.
    pub fn pressed_elsewhere(&mut self) {
        if !self.docked() {
            self.held = false;
        }
    }

    /// The button: pins or unpins it; without room in the margin it only stays until dismissed. True when the first
    /// button in the card should take the keyboard.
    pub fn press(&mut self, by_keyboard: bool) -> bool {
        if !self.can_dock {
            self.held = !self.held;
            if !self.held {
                self.near = false;
            }
            return self.held && by_keyboard;
        }
        self.pinned = !self.pinned;
        self.held = false;
        self.settle();
        // Unpinned under the pointer, it stays until the pointer goes.
        if !self.pinned && !by_keyboard && self.tab.is_some() {
            (self.want, self.near) = (true, true);
        }
        false
    }
}

/// Where a key goes in a row of radio buttons, as the browser's own do: `None` for any other key.
pub fn radio_key(key: &str, index: usize, count: usize) -> Option<usize> {
    Some(match key {
        _ if index >= count => return None,
        "ArrowLeft" | "ArrowUp" => (index + count - 1) % count,
        "ArrowRight" | "ArrowDown" => (index + 1) % count,
        "Home" => 0,
        "End" => count - 1,
        _ => return None,
    })
}
