//! `chat-walk.ts`: going through the open chats from the keyboard: Ctrl+Tab by when each was last on screen,
//! Ctrl+PageDown and PageUp down and up the list.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::sidebar_shelves::Snoozed;
use crate::state::replaceable_draft;
use crate::tab::Tab;

/// The chat in front, then the others by when they were last on screen. One snoozed since then is left out, like an
/// empty new-chat page. `visits` holds when each came on screen while Klein ran; before that the time saved with the tab
/// counts.
pub fn recent_order(
    tabs: &[Arc<Tab>],
    active_id: Option<&str>,
    visits: &HashMap<String, f64>,
    away: &Snoozed,
) -> Vec<String> {
    let active = |tab: &Tab| Some(tab.id.as_str()) == active_id;
    let visit = |tab: &Tab| visits.get(&tab.id).copied();
    let seen = |tab: &Tab| {
        if active(tab) {
            f64::INFINITY
        } else {
            visit(tab).or(tab.opened_at).unwrap_or(0.0)
        }
    };
    let snoozed = |tab: &Tab| {
        away.get(tab.chat_id.as_deref().unwrap_or_default())
            .map_or(-1.0, |entry| entry.at)
    };
    let listed = |tab: &&Arc<Tab>| {
        active(tab) || (!replaceable_draft(tab) && snoozed(tab) < visit(tab).unwrap_or(0.0))
    };
    let mut order: Vec<&Arc<Tab>> = tabs.iter().filter(listed).collect();
    order.sort_by(|a, b| seen(b).total_cmp(&seen(a)));
    order.into_iter().map(|tab| tab.id.clone()).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    Recent,
    List,
}

#[derive(Debug, Clone)]
struct Walk {
    way: Way,
    order: Vec<String>,
    at: String,
}

/// A walk keeps the order it began with, and the sidebar holds still meanwhile: a chat passed on the way would otherwise
/// jump to the top and send the next step back where it came from.
#[derive(Debug, Clone, Default)]
pub struct ChatWalk {
    walk: Option<Walk>,
    visits: HashMap<String, f64>,
    ctrl: bool,
}

/// What a step goes by.
#[derive(Debug, Clone, Copy)]
pub struct WalkWorld<'a> {
    pub active_id: Option<&'a str>,
    /// Every open chat that can be gone to.
    pub open: &'a [Arc<Tab>],
    /// The chats in the order they are shown.
    pub listed: &'a [Arc<Tab>],
    pub away: &'a Snoozed,
}

impl ChatWalk {
    pub fn walking(&self) -> bool {
        self.walk.is_some()
    }

    /// The chat in front changed.
    pub fn activated(&mut self, tab_id: &str, now: f64) {
        if self.walk.as_ref().is_some_and(|walk| walk.at == tab_id) {
            return;
        }
        self.walk = None;
        self.visits.insert(tab_id.to_owned(), now);
    }

    /// Any key or press of the pointer, with whether Ctrl is down then. Letting go of Ctrl is what picks a chat; the
    /// release itself can go to another window.
    pub fn look(&mut self, ctrl: bool, now: f64) {
        if ctrl {
            self.ctrl = true;
        } else {
            self.arrive(now);
        }
    }

    /// Ctrl was let go, or the window lost the focus. The chats passed on the way were not opened.
    pub fn arrive(&mut self, now: f64) {
        self.ctrl = false;
        let Some(walk) = &self.walk else { return };
        self.visits.insert(walk.at.clone(), now);
        if walk.way == Way::Recent {
            self.walk = None;
        }
    }

    /// The chat to go to, one further (1) or back (-1).
    pub fn step(
        &mut self,
        way: Way,
        direction: i32,
        world: &WalkWorld,
        now: f64,
    ) -> Option<String> {
        let order = match self.walk.take().filter(|walk| walk.way == way) {
            Some(mut walk) => {
                let known: HashSet<&str> = world
                    .open
                    .iter()
                    .chain(world.listed)
                    .map(|tab| tab.id.as_str())
                    .collect();
                walk.order.retain(|id| known.contains(id.as_str()));
                walk.order
            }
            None if way == Way::Recent => {
                recent_order(world.open, world.active_id, &self.visits, world.away)
            }
            None => world.listed.iter().map(|tab| tab.id.clone()).collect(),
        };
        let last = order.len().checked_sub(1)?;
        let at = order
            .iter()
            .position(|id| Some(id.as_str()) == world.active_id);
        // A filter or folded project can hide the current chat. Start at the nearest end instead of skipping the last
        // row when going back.
        let next = match (at, direction > 0) {
            (None, true) => 0,
            (None, false) => last,
            (Some(at), true) => (at + 1) % order.len(),
            (Some(at), false) => (at + last) % order.len(),
        };
        let next = order[next].clone();
        self.walk = Some(Walk {
            way,
            order,
            at: next.clone(),
        });
        // Picked from the menu: there is no key to let go of.
        if !self.ctrl {
            self.arrive(now);
        }
        Some(next)
    }
}
