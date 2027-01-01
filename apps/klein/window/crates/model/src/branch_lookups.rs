//! `branch-lookups.ts`: asks git and GitHub about folders for the sidebar's badges, the ones in sight each minute and
//! any other when something happened in it. Every lookup starts processes, and every publish draws the sidebar, so both
//! are kept to what can make a difference.
//!
//! It asks nothing itself: after every call, `take_asks` has the lookups to start and `take_published` what to draw.

use indexmap::{IndexMap, IndexSet};
use klein_wire::{BranchInfo, DirTarget};
use std::collections::{HashMap, HashSet};

/// A folder on screen is asked about again this long after the last time.
const REFRESH_MS: f64 = 60_000.0;
/// Coming back to the window asks again at once, except about folders asked about this lately.
const RECENT_MS: f64 = 10_000.0;
/// Lookups at a time: each starts git, and most of them gh.
const AT_ONCE: usize = 4;
/// With those where something just happened, which don't wait for slow answers about others.
const AT_MOST: usize = 8;
/// A lookup that takes longer, on a network drive that is gone, say, stops holding up the others.
const STUCK_MS: f64 = 20_000.0;
/// Rows passing by in a quick scroll aren't worth a lookup.
const SETTLE_MS: f64 = 150.0;
/// Answers that arrive this close together are drawn together.
const GATHER_MS: f64 = 500.0;

/// What is known of each folder; `None` for one without a branch.
pub type Branches = HashMap<String, Option<BranchInfo>>;

pub trait BranchWorld {
    /// What to ask to learn about a folder; `None` for one that can't be asked about.
    fn target(&self, key: &str) -> Option<DirTarget>;
    /// The folders whose badge can be seen now.
    fn seen(&self) -> Vec<String>;
}

#[derive(Debug, Clone, Default)]
pub struct BranchLookups {
    known: Branches,
    asked_at: HashMap<String, f64>,
    /// Lookups without an answer, each with when it counts as stuck; `None` once it is.
    running: IndexMap<String, Option<f64>>,
    /// Something happened there. If it is being asked about, that answer may already be old.
    urgent: IndexSet<String>,
    /// Folders asked about before this are due.
    stale_before: f64,
    active: bool,
    changed: bool,
    pump_at: Option<f64>,
    publish_at: Option<f64>,
    asks: Vec<(String, DirTarget)>,
    published: bool,
}

impl BranchLookups {
    /// Ask from now on, starting with whatever is in sight.
    pub fn start(&mut self, world: &dyn BranchWorld, now: f64) {
        if !self.active {
            self.active = true;
            self.refresh(world, now);
        }
    }

    /// Ask nothing until the next start. Answers on their way are still taken.
    pub fn stop(&mut self) {
        self.active = false;
        self.urgent.clear();
        self.pump_at = None;
    }

    /// Things may have changed anywhere: ask about all that is in sight, a few at a time.
    pub fn refresh(&mut self, world: &dyn BranchWorld, now: f64) {
        self.stale_before = now;
        self.pump(world, now);
    }

    /// Something just happened in this folder: ask before the others, in sight or not.
    pub fn ask_now(&mut self, key: &str, world: &dyn BranchWorld, now: f64) {
        if self.active {
            self.urgent.insert(key.to_owned());
            self.pump(world, now);
        }
    }

    /// Other rows may have come into sight.
    pub fn seen_changed(&mut self, now: f64) {
        if self.active {
            self.pump_by(now + SETTLE_MS);
        }
    }

    /// The lookups to start: each folder, and what to ask.
    pub fn take_asks(&mut self) -> Vec<(String, DirTarget)> {
        std::mem::take(&mut self.asks)
    }

    /// Everything known, when something of it changed.
    pub fn take_published(&mut self) -> Option<Branches> {
        std::mem::take(&mut self.published).then(|| self.known.clone())
    }

    /// When to call `tick`.
    pub fn due(&self) -> Option<f64> {
        let stuck = self.running.values().flatten().copied();
        stuck
            .chain(self.pump_at)
            .chain(self.publish_at)
            .reduce(f64::min)
    }

    pub fn tick(&mut self, world: &dyn BranchWorld, now: f64) {
        let mut look = self.pump_at.is_some_and(|at| at <= now);
        for stuck in self.running.values_mut() {
            if stuck.is_some_and(|at| at <= now) {
                *stuck = None;
                look = true;
            }
        }
        if look {
            self.pump(world, now);
        }
        if self.publish_at.is_some_and(|at| at <= now) {
            self.publish();
        }
    }

    /// The answer about a folder; an error when asking failed.
    pub fn answered(
        &mut self,
        key: &str,
        answer: Result<Option<BranchInfo>, ()>,
        world: &dyn BranchWorld,
        now: f64,
    ) {
        if let Ok(info) = answer {
            self.changed |= self.known.get(key).cloned().flatten() != info;
            self.known.insert(key.to_owned(), info);
        }
        self.running.shift_remove(key);
        self.pump(world, now);
        if self.changed {
            // At once when no other answer is on its way, else with those that arrive soon.
            if self.busy() == 0 {
                self.publish();
            } else if self.publish_at.is_none() {
                self.publish_at = Some(now + GATHER_MS);
            }
        }
    }

    fn publish(&mut self) {
        self.publish_at = None;
        self.changed = false;
        self.published = true;
    }

    /// Lookups counted against the limits.
    fn busy(&self) -> usize {
        self.running.values().flatten().count()
    }

    fn due_at(&self, key: &str) -> f64 {
        let Some(&asked) = self.asked_at.get(key) else {
            return 0.0;
        };
        asked
            + if asked < self.stale_before {
                RECENT_MS
            } else {
                REFRESH_MS
            }
    }

    /// Look again then, or sooner if that was planned already.
    fn pump_by(&mut self, at: f64) {
        self.pump_at = Some(self.pump_at.map_or(at, |planned| planned.min(at)));
    }

    fn pump(&mut self, world: &dyn BranchWorld, now: f64) {
        self.pump_at = None;
        if !self.active {
            return;
        }
        for key in self.urgent.clone() {
            if self.busy() < AT_MOST && !self.running.contains_key(&key) {
                self.look(&key, world, now);
            }
        }
        let mut once = HashSet::new();
        let mut queue: Vec<(f64, String)> = world
            .seen()
            .into_iter()
            .filter(|key| {
                once.insert(key.clone())
                    && !self.running.contains_key(key)
                    && world.target(key).is_some()
            })
            .map(|key| (self.due_at(&key), key))
            .collect();
        // The longest waiting first, so slow answers can't keep any folder from its turn.
        queue.sort_by(|(a, _), (b, _)| a.total_cmp(b));
        for (at, key) in queue {
            // The next one to finish comes back here.
            if self.busy() >= AT_ONCE {
                return;
            }
            if at > now {
                return self.pump_by(at);
            }
            self.look(&key, world, now);
        }
        // Should other rows come into sight unnoticed.
        self.pump_by(now + REFRESH_MS);
    }

    fn look(&mut self, key: &str, world: &dyn BranchWorld, now: f64) {
        self.urgent.shift_remove(key);
        let Some(target) = world.target(key) else {
            return;
        };
        self.asked_at.insert(key.to_owned(), now);
        self.running.insert(key.to_owned(), Some(now + STUCK_MS));
        self.asks.push((key.to_owned(), target));
    }
}
