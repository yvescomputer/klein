//! `ui/list/use-shelves.ts`: where each chat belongs (needs you, pinned, working, the rest, snoozed) and every way to
//! move it.
//!
//! `update` is the hook's render with what it did afterwards: call it when the tabs, chats or filter changed, and when a
//! snooze may be over. What the app has to do comes back as `ShelfAct`s.

use indexmap::IndexMap;
use klein_wire::{ChatFilter, ChatSummary, TabStatus};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::attention::{
    Attention, attention_of, attention_queue, awaiting_approval, last_turn_end,
};
use crate::chat_sort::{Chats, hold_order, shown_tab, sort_sidebar_tabs};
use crate::project_groups::group_of;
use crate::shared::ipc::NO_PROJECT;
use crate::sidebar_shelves::{
    Shelf, Snoozed, SnoozedChat, family_shelf, shelf_of, snooze_chat, wake_note,
};
use crate::state::{Tabs, is_cold, subthread_groups, with_subthreads};
use crate::tab::Tab;
use crate::timeline::TurnEnd;

/// The ids of rows for chats on another computer that were never opened here start with this.
pub const REMOTE_TAB_PREFIX: &str = "remote-tab:";
/// How long a note with its Undo stays.
pub const UNDO_MS: f64 = 6_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Destination {
    Pinned,
    Active,
    Snoozed,
    Archived,
}

/// Something for the app to do after a move.
#[derive(Debug, Clone, PartialEq)]
pub enum ShelfAct {
    Activate {
        tab_id: String,
    },
    /// Open a saved chat, which has no tab yet.
    Resume {
        chat_id: String,
    },
    /// Archive a chat with its subthreads, or bring them back.
    Archive {
        chat_id: String,
        archived: bool,
    },
    MarkUnread {
        tab_id: String,
        saved_chat_id: Option<String>,
    },
    New {
        project_id: Option<String>,
    },
    Pin {
        tab_id: String,
        saved_chat_id: Option<String>,
        pinned: bool,
    },
    ToggleSubthreads {
        chat_id: String,
    },
    /// A menu from the keyboard gave focus back to this row, which goes: pick the row to focus next.
    KeepFocus {
        tab_id: String,
    },
}

type SnoozesBefore = Vec<(String, Option<SnoozedChat>)>;

/// A note about the last move, and the way back.
#[derive(Debug, Clone, PartialEq)]
pub struct ShelfUndo {
    pub label: String,
    /// It goes by itself then.
    pub until: f64,
    /// `None` for a note that only says something.
    run: Option<(Vec<ShelfAct>, SnoozesBefore)>,
}

impl ShelfUndo {
    pub fn can_undo(&self) -> bool {
        self.run.is_some()
    }
}

/// What the shelves are made of.
#[derive(Clone, Copy)]
pub struct ShelfWorld<'a> {
    pub tabs: &'a [Arc<Tab>],
    /// Chats without a tab, by the id of the row that stands for them.
    pub saved: &'a HashMap<String, ChatSummary>,
    pub chats: &'a Chats,
    /// Only this project's.
    pub scope: Option<&'a str>,
    pub active_tab_id: Option<&'a str>,
    /// The parent chats whose subthreads are shown.
    pub open_threads: &'a HashSet<String>,
    pub filter: &'a ChatFilter,
    /// Keep the order as drawn.
    pub hold: bool,
    /// The background service is from before an update: it ends the agent of a chat it archives.
    pub archive_stops: bool,
    /// How long a snooze lasts, in milliseconds.
    pub snooze_ms: f64,
    pub now: f64,
}

/// Where everything is now.
#[derive(Debug, Clone, Default)]
pub struct ShelfView {
    pub shelf_by_id: HashMap<String, Shelf>,
    /// Each parent chat's subthreads, by its chat id.
    pub children: HashMap<String, Tabs>,
    /// The snoozed chat on screen: it keeps a row in the open list while it is there.
    pub visiting: Option<Arc<Tab>>,
    shelves: HashMap<Shelf, Tabs>,
    everything: Tabs,
}

/// What a parent's slot says for its subthreads, and which one it opens.
#[derive(Debug, Clone, PartialEq)]
pub struct Jump {
    pub tab: Arc<Tab>,
    pub kind: Attention,
    pub label: String,
}

impl ShelfView {
    /// The chats on a shelf, each standing for its family.
    pub fn on(&self, shelf: Shelf) -> &[Arc<Tab>] {
        self.shelves.get(&shelf).map_or(&[], Vec::as_slice)
    }

    /// The subthreads under a chat.
    pub fn agents(&self, tab: &Tab) -> &[Arc<Tab>] {
        tab.chat_id
            .as_ref()
            .and_then(|chat| self.children.get(chat))
            .map_or(&[], Vec::as_slice)
    }

    pub fn family(&self, tab: &Arc<Tab>) -> Tabs {
        std::iter::once(tab)
            .chain(self.agents(tab))
            .cloned()
            .collect()
    }

    pub fn nested(&self, tab: &Tab) -> bool {
        let under = tab.started_by.as_ref().and_then(|by| self.children.get(by));
        under.is_some_and(|under| under.iter().any(|item| item.id == tab.id))
    }

    fn waits(&self, tab: &Arc<Tab>) -> bool {
        self.family(tab).iter().any(|tab| awaiting_approval(tab))
    }

    fn is_kept(&self, tab: &Arc<Tab>, world: &ShelfWorld) -> bool {
        world.archive_stops && self.family(tab).iter().any(|item| item.running)
    }

    pub fn can_go(&self, tab: &Arc<Tab>, target: Destination, world: &ShelfWorld) -> bool {
        let shelf = self.shelf_by_id.get(&tab.id);
        let remote = tab.id.starts_with(REMOTE_TAB_PREFIX);
        // One on another computer that was never opened here is that computer's to archive.
        if target == Destination::Archived {
            return tab.chat_id.is_some()
                && !remote
                && !self.waits(tab)
                && !self.is_kept(tab, world);
        }
        let there = match target {
            Destination::Pinned => Shelf::Pinned,
            Destination::Active => Shelf::Active,
            _ => Shelf::Snoozed,
        };
        // A synthesized remote row has no local tab to pin or unpin yet.
        if shelf == Some(&there) || (remote && (target == Destination::Pinned || tab.is_pinned())) {
            return false;
        }
        let pinned = self.family(tab).iter().any(|item| item.is_pinned());
        match target {
            Destination::Active => pinned || shelf == Some(&Shelf::Snoozed),
            Destination::Pinned => !pinned,
            _ => tab.chat_id.is_some() && !self.waits(tab),
        }
    }

    pub fn jump(&self, parent: &Tab, open_threads: &HashSet<String>) -> Option<Jump> {
        let queue = attention_queue(self.agents(parent));
        let request = queue.iter().find(|entry| entry.kind.is_waiting());
        let collapsed = parent
            .chat_id
            .as_ref()
            .is_some_and(|chat| !open_threads.contains(chat));
        let failed = || queue.iter().find(|entry| entry.kind == Attention::Failed);
        let target = request
            .or_else(failed)
            .or_else(|| queue.first().filter(|_| collapsed))?;
        let counts = |kind: Attention| {
            if request.is_some() {
                kind.is_waiting()
            } else {
                kind == target.kind
            }
        };
        let count = queue.iter().filter(|entry| counts(entry.kind)).count();
        let other = |kind: Attention| kind.is_waiting() && kind != target.kind;
        let word = target.kind.label();
        let label = if count == 1 {
            word.to_owned()
        } else if request.is_some() && queue.iter().any(|entry| other(entry.kind)) {
            format!("{count} requests")
        } else {
            format!(
                "{count} {}{}",
                word.to_lowercase(),
                if target.kind.is_waiting() { "s" } else { "" }
            )
        };
        Some(Jump {
            tab: Arc::clone(&target.tab),
            kind: target.kind,
            label,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct Shelves {
    snoozed: Snoozed,
    undo: Option<ShelfUndo>,
    view: ShelfView,
    last: HashMap<String, Shelf>,
    /// Opening a chat reads it, which would pull its row out from under the pointer. It keeps its place until another
    /// chat is opened.
    reading: (Option<String>, Option<Shelf>),
    drawn: Option<(ChatFilter, Vec<String>)>,
    /// Families whose last result has been read. `None` before the first update.
    read: Option<HashSet<String>>,
}

/// What one look at the tabs found, besides the view.
#[derive(Default)]
struct Found {
    expired: HashSet<String>,
    waking: HashSet<String>,
    finished: Tabs,
    read: HashSet<String>,
}

impl Shelves {
    pub fn new(snoozed: Snoozed) -> Self {
        Self {
            snoozed,
            ..Self::default()
        }
    }

    /// To be stored whenever it changed.
    pub fn snoozed(&self) -> &Snoozed {
        &self.snoozed
    }

    pub fn view(&self) -> &ShelfView {
        &self.view
    }

    pub fn undo(&self) -> Option<&ShelfUndo> {
        self.undo.as_ref()
    }

    pub fn dismiss_undo(&mut self) {
        self.undo = None;
    }

    /// When to call `update` again though nothing else changed: a snooze or the note is over.
    pub fn due(&self) -> Option<f64> {
        let snoozes = self.snoozed.values().map(|entry| entry.until);
        snoozes
            .chain(self.undo.as_ref().map(|undo| undo.until))
            .reduce(f64::min)
    }

    pub fn update(&mut self, world: &ShelfWorld) -> Vec<ShelfAct> {
        if self
            .undo
            .as_ref()
            .is_some_and(|undo| undo.until <= world.now)
        {
            self.undo = None;
        }
        let mut acts = Vec::new();
        let mut read = HashSet::new();
        // Taking an entry out can move its chat, but each round takes at least one.
        for _ in 0..=self.snoozed.len() {
            let found = self.look(world);
            let changed = self.settle(world, &found, &mut acts);
            read = found.read;
            if !changed {
                break;
            }
        }
        // Fold a family once its last result has been read; opening it again by hand lasts until another turn finishes.
        if let Some(before) = &self.read {
            let mut folds: Vec<&String> = read
                .iter()
                .filter(|id| !before.contains(*id) && world.open_threads.contains(*id))
                .collect();
            folds.sort();
            acts.extend(folds.into_iter().map(|chat| ShelfAct::ToggleSubthreads {
                chat_id: chat.clone(),
            }));
        }
        self.read = Some(read);
        acts
    }

    fn look(&mut self, world: &ShelfWorld) -> Found {
        let mut found = Found::default();
        if self.reading.0.as_deref() != world.active_tab_id {
            let from = world
                .active_tab_id
                .and_then(|id| self.last.get(id))
                .copied();
            let kept = from.filter(|from| matches!(from, Shelf::ReadyToReview | Shelf::NeedsYou));
            self.reading = (world.active_tab_id.map(str::to_owned), kept);
        }
        let mut shelf_by_id = HashMap::new();
        for tab in world.tabs {
            let chat = tab.chat_id.as_ref().and_then(|id| world.chats.get(id));
            let entry = tab.chat_id.as_ref().and_then(|id| self.snoozed.get(id));
            let current = shelf_of(tab, chat, entry, world.now);
            let mut shelf = current;
            if Some(tab.id.as_str()) == world.active_tab_id {
                if current != Shelf::Active && Some(current) != self.reading.1 {
                    self.reading.1 = None;
                }
                shelf = self.reading.1.unwrap_or(current);
            }
            if let (Some(entry), Some(chat)) = (entry, &tab.chat_id) {
                if shelf != Shelf::Snoozed {
                    found.expired.insert(chat.clone());
                    found
                        .waking
                        .insert(tab.started_by.as_ref().unwrap_or(chat).clone());
                } else if entry.running && !tab.running {
                    found.finished.push(Arc::clone(tab));
                }
            }
            shelf_by_id.insert(tab.id.clone(), shelf);
        }
        self.last = shelf_by_id.clone();

        // Families before shelves, and filters match a whole conversation: a chat that matches always comes with the one
        // that started it.
        let by_id: HashMap<&str, &Arc<Tab>> = world
            .tabs
            .iter()
            .map(|tab| (tab.id.as_str(), tab))
            .collect();
        let sorted = sort_sidebar_tabs(world.tabs, world.chats);
        let mut order: Vec<String> = sorted.iter().map(|tab| tab.id.clone()).collect();
        if let Some((_, before)) = self
            .drawn
            .as_ref()
            .filter(|(filter, _)| world.hold && filter == world.filter)
        {
            order = hold_order(&order, before);
        }
        let drawn: Tabs = order
            .iter()
            .filter_map(|id| by_id.get(id.as_str()))
            .map(|tab| Arc::clone(tab))
            .collect();
        self.drawn = Some((world.filter.clone(), order));
        let everything = with_subthreads(&drawn);
        let children = subthread_groups(&everything);
        let mut view = ShelfView {
            shelf_by_id,
            children,
            everything,
            ..ShelfView::default()
        };
        let in_scope = |tab: &&Arc<Tab>| {
            world
                .scope
                .is_none_or(|scope| group_of(&tab.project_id) == scope)
        };
        let ordered: Tabs = view.everything.iter().filter(in_scope).cloned().collect();
        let is_active = |tab: &Arc<Tab>| Some(tab.id.as_str()) == world.active_tab_id;
        let mut at = 0;
        while let Some(parent) = ordered.get(at) {
            let members = view.family(parent);
            at += members.len();
            if !members
                .iter()
                .any(|tab| shown_tab(tab, world.filter, world.active_tab_id))
            {
                continue;
            }
            let shelf = family_shelf(parent, &members, &view.shelf_by_id);
            if members.len() > 1 {
                view.shelf_by_id
                    .extend(members.iter().map(|tab| (tab.id.clone(), shelf)));
                let has_result = |tab: &Tab| {
                    tab.completed_turn_id
                        .as_ref()
                        .is_some_and(|id| !id.is_empty())
                        || tab.ended
                };
                let is_read = |tab: &Arc<Tab>| {
                    !is_active(tab)
                        && !tab.running
                        && !tab.unread
                        && tab.status != TabStatus::Error
                        && tab.lost.is_none()
                        && (has_result(tab) || is_cold(tab))
                        && last_turn_end(tab) == TurnEnd::Done
                };
                let group = &members[1..];
                if let Some(chat) = &parent.chat_id
                    && group.iter().any(|tab| has_result(tab))
                    && group.iter().all(is_read)
                {
                    found.read.insert(chat.clone());
                }
            }
            if shelf == Shelf::Snoozed && members.iter().any(is_active) {
                view.visiting = Some(Arc::clone(parent));
            }
            view.shelves
                .entry(shelf)
                .or_default()
                .push(Arc::clone(parent));
        }
        self.view = view;
        found
    }

    /// Take out the snoozes that are over; true when any changed.
    fn settle(&mut self, world: &ShelfWorld, found: &Found, acts: &mut Vec<ShelfAct>) -> bool {
        // Archived in any way there is, a chat keeps no time to come back at.
        let is_archived = |id: &&String| {
            world
                .chats
                .get(*id)
                .is_some_and(|chat| chat.archived == Some(true))
        };
        let archived: Vec<String> = self.snoozed.keys().filter(is_archived).cloned().collect();
        if found.expired.is_empty() && found.finished.is_empty() && archived.is_empty() {
            return false;
        }
        let before = self.snoozed.clone();
        let mut expired = found.expired.clone();
        for tab in world.tabs {
            // A request in one member wakes the whole family, so an old reminder can't put the parent back to sleep when
            // that child closes.
            if let Some(chat) = tab
                .chat_id
                .as_ref()
                .filter(|chat| before.contains_key(*chat))
                && found
                    .waking
                    .contains(tab.started_by.as_ref().unwrap_or(chat))
            {
                expired.insert(chat.clone());
            }
        }
        // A snoozed turn may finish quietly, but its next turn must wake the chat.
        for tab in &found.finished {
            if let Some((chat, entry)) = tab
                .chat_id
                .as_ref()
                .and_then(|chat| self.snoozed.get_key_value(chat))
            {
                let (chat, entry) = (
                    chat.clone(),
                    snooze_chat(tab, world.chats.get(chat), entry.until, entry.at),
                );
                self.snoozed.insert(chat, entry);
            }
        }
        self.snoozed
            .retain(|id, _| !expired.contains(id) && !archived.contains(id));
        // One whose time is up is unread again: it comes back where new replies do.
        for tab in world.tabs {
            let Some(chat) = tab.chat_id.as_ref().filter(|chat| expired.contains(*chat)) else {
                continue;
            };
            let over = before
                .get(chat)
                .is_some_and(|entry| entry.until <= world.now);
            if over && Some(tab.id.as_str()) != world.active_tab_id && !self.view.nested(tab) {
                let saved_chat_id = world.saved.contains_key(&tab.id).then(|| chat.clone());
                acts.push(ShelfAct::MarkUnread {
                    tab_id: tab.id.clone(),
                    saved_chat_id,
                });
            }
        }
        true
    }

    /// Open a row's chat, which may have no tab yet.
    fn show(tab: &Tab, world: &ShelfWorld) -> ShelfAct {
        match world.saved.get(&tab.id) {
            Some(chat) => ShelfAct::Resume {
                chat_id: chat.id.clone(),
            },
            None => ShelfAct::Activate {
                tab_id: tab.id.clone(),
            },
        }
    }

    /// From a chat that was put away to the next one worth opening, if there is any. `rows` are the rows on screen, top
    /// to bottom.
    fn go_on(
        &self,
        tab: &Tab,
        archiving: bool,
        gone: &[Arc<Tab>],
        rows: &[String],
        world: &ShelfWorld,
    ) -> Option<ShelfAct> {
        let index = rows.iter().position(|id| *id == tab.id);
        let (before, after) = match index {
            Some(index) => (&rows[..index], &rows[index + 1..]),
            None => (&rows[..0], rows),
        };
        let open = |id: &String| {
            let tab = world.tabs.iter().find(|tab| tab.id == *id)?;
            let gone = gone.iter().any(|item| item.id == *id);
            (!gone && self.view.shelf_by_id.get(id) != Some(&Shelf::Snoozed)).then_some(tab)
        };
        // Only deliberately archiving the open chat reads the next reply. Follow the visible order and wrap, skipping
        // requests and agents' own replies.
        let replied = |tab: &&Arc<Tab>| tab.unread && !tab.running && !self.view.nested(tab);
        let reply = || after.iter().chain(before).filter_map(open).find(replied);
        let quiet = || {
            after
                .iter()
                .chain(before.iter().rev())
                .filter_map(open)
                .find(|tab| attention_of(tab).is_none())
        };
        let other = archiving.then(reply).flatten().or_else(quiet)?;
        Some(Self::show(other, world))
    }

    fn pin(tab: &Tab, pinned: bool, world: &ShelfWorld) -> ShelfAct {
        let saved_chat_id = world.saved.get(&tab.id).map(|chat| chat.id.clone());
        ShelfAct::Pin {
            tab_id: tab.id.clone(),
            saved_chat_id,
            pinned,
        }
    }

    fn note(&mut self, label: String, now: f64, run: Option<(Vec<ShelfAct>, SnoozesBefore)>) {
        self.undo = Some(ShelfUndo {
            label,
            until: now + UNDO_MS,
            run,
        });
    }

    /// Pin, snooze or reopen a chat with its subthreads. `rows` are the rows on screen, top to bottom.
    pub fn move_to(
        &mut self,
        tab_id: &str,
        target: Destination,
        rows: &[String],
        world: &ShelfWorld,
    ) -> Vec<ShelfAct> {
        if target == Destination::Archived {
            return self.archive(tab_id, rows, world).unwrap_or_default();
        }
        let Some(tab) = world.tabs.iter().find(|tab| tab.id == tab_id) else {
            return Vec::new();
        };
        if !self.view.can_go(tab, target, world) {
            return Vec::new();
        }
        let mut acts = Vec::new();
        let snoozing = target == Destination::Snoozed;
        if snoozing {
            acts.push(ShelfAct::KeepFocus {
                tab_id: tab.id.clone(),
            });
        }
        let from = self.view.shelf_by_id.get(&tab.id).copied();
        let members = self.view.family(tab);
        let pins: Tabs = if target == Destination::Pinned {
            vec![Arc::clone(tab)]
        } else {
            members
                .iter()
                .filter(|item| item.is_pinned())
                .cloned()
                .collect()
        };
        let unpinning = target == Destination::Active && !pins.is_empty();
        let until = world.now + world.snooze_ms;
        let mut before = SnoozesBefore::new();
        for member in &members {
            let Some(chat) = &member.chat_id else {
                continue;
            };
            before.push((chat.clone(), self.snoozed.get(chat).cloned()));
            if snoozing {
                self.snoozed.insert(
                    chat.clone(),
                    snooze_chat(member, world.chats.get(chat), until, world.now),
                );
            } else {
                self.snoozed.shift_remove(chat);
            }
        }
        acts.extend(
            pins.iter()
                .map(|item| Self::pin(item, target == Destination::Pinned, world)),
        );
        let selected = members
            .iter()
            .find(|item| Some(item.id.as_str()) == world.active_tab_id);
        if snoozing {
            acts.extend(selected.and_then(|_| self.go_on(tab, false, &members, rows, world)));
        } else if target == Destination::Active && !unpinning {
            acts.push(Self::show(tab, world));
        }
        let label = match target {
            _ if snoozing => wake_note(until, world.now),
            Destination::Pinned => "Chat pinned".to_owned(),
            _ if unpinning => "Unpinned".to_owned(),
            _ if from == Some(Shelf::Snoozed) => "Awake".to_owned(),
            _ => "Reopened".to_owned(),
        };
        let mut back: Vec<ShelfAct> = pins
            .iter()
            .map(|item| Self::pin(item, item.is_pinned(), world))
            .collect();
        back.extend(
            selected
                .filter(|_| snoozing)
                .map(|item| ShelfAct::Activate {
                    tab_id: item.id.clone(),
                }),
        );
        self.note(label, world.now, Some((back, before)));
        acts
    }

    /// Archive whole conversations, or a subthread by itself, with one way back.
    fn archive_all(
        &mut self,
        parents: &[Arc<Tab>],
        label: Option<String>,
        rows: &[String],
        world: &ShelfWorld,
    ) -> Vec<ShelfAct> {
        let members: Tabs = parents
            .iter()
            .flat_map(|tab| self.view.family(tab))
            .collect();
        let mut acts = Vec::new();
        if let [only] = parents {
            acts.push(ShelfAct::KeepFocus {
                tab_id: only.id.clone(),
            });
        }
        let selected = members
            .iter()
            .find(|item| Some(item.id.as_str()) == world.active_tab_id);
        let chats = members.iter().filter_map(|member| member.chat_id.clone());
        let before = chats
            .map(|chat| (chat.clone(), self.snoozed.get(&chat).cloned()))
            .collect();
        if let Some(selected) = selected {
            let holds = |tab: &&Arc<Tab>| {
                self.view
                    .family(tab)
                    .iter()
                    .any(|item| item.id == selected.id)
            };
            let parent = parents.iter().find(holds).unwrap_or(selected);
            let next = self.go_on(parent, true, &members, rows, world);
            let project_id = Some(&selected.project_id)
                .filter(|id| *id != NO_PROJECT)
                .cloned();
            acts.push(next.unwrap_or(ShelfAct::New { project_id }));
        }
        let archive = |archived: bool| {
            let chats = parents.iter().filter_map(|parent| parent.chat_id.clone());
            chats.map(move |chat_id| ShelfAct::Archive { chat_id, archived })
        };
        acts.extend(archive(true));
        let working = members.iter().any(|member| member.running);
        let usual = if working {
            "Archived, still working"
        } else {
            "Chat archived"
        };
        let mut back: Vec<ShelfAct> = archive(false).collect();
        back.extend(selected.map(|item| ShelfAct::Activate {
            tab_id: item.id.clone(),
        }));
        self.note(
            label.unwrap_or_else(|| usual.to_owned()),
            world.now,
            Some((back, before)),
        );
        acts
    }

    /// Archive one chat. `None` for a page that isn't a chat yet; one that can't go says why in the note.
    pub fn archive(
        &mut self,
        tab_id: &str,
        rows: &[String],
        world: &ShelfWorld,
    ) -> Option<Vec<ShelfAct>> {
        let tab = world
            .tabs
            .iter()
            .find(|tab| tab.id == tab_id && tab.chat_id.is_some())?;
        if self.view.can_go(tab, Destination::Archived, world) {
            return Some(self.archive_all(&[Arc::clone(tab)], None, rows, world));
        }
        if self.view.waits(tab) {
            self.note("It waits for your answer first".to_owned(), world.now, None);
        } else if self.view.is_kept(tab, world) {
            self.note(
                "Archive it when its agent is done".to_owned(),
                world.now,
                None,
            );
        }
        Some(Vec::new())
    }

    /// Archive every chat of a project that can go and isn't pinned.
    pub fn archive_project(
        &mut self,
        project: &str,
        rows: &[String],
        world: &ShelfWorld,
    ) -> Vec<ShelfAct> {
        let goes = |tab: &&Arc<Tab>| {
            group_of(&tab.project_id) == project
                && !self.view.nested(tab)
                && !self.view.family(tab).iter().any(|item| item.is_pinned())
                && self.view.can_go(tab, Destination::Archived, world)
        };
        let due: Tabs = self.view.everything.iter().filter(goes).cloned().collect();
        if due.is_empty() {
            return Vec::new();
        }
        let label = format!(
            "Archived {} {}",
            due.len(),
            if due.len() == 1 { "chat" } else { "chats" }
        );
        self.archive_all(&due, Some(label), rows, world)
    }

    /// A note from elsewhere. `chats` went with it: taking it back snoozes the ones that were snoozed again. `back` is
    /// what takes it back.
    pub fn offer_undo(
        &mut self,
        label: &str,
        chats: &[String],
        back: Option<Vec<ShelfAct>>,
        now: f64,
    ) {
        let entry = |id: &String| {
            self.snoozed
                .get(id)
                .map(|entry| (id.clone(), Some(entry.clone())))
        };
        let before = chats.iter().filter_map(entry).collect();
        self.note(label.to_owned(), now, back.map(|back| (back, before)));
    }

    /// Take the last move back.
    pub fn take_back(&mut self) -> Vec<ShelfAct> {
        let Some((acts, before)) = self.undo.take().and_then(|undo| undo.run) else {
            return Vec::new();
        };
        for (id, old) in before {
            match old {
                Some(old) => self.snoozed.insert(id, old),
                None => self.snoozed.shift_remove(&id),
            };
        }
        acts
    }
}

/// Which rows move when the list is drawn in another order, and how: see `SLIDE_MS`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Slide {
    /// It starts this far from its new place.
    From(f64),
    /// It wasn't drawn before.
    FadeIn,
}

/// Rows glide to their new place for this long, along cubic-bezier(0.25, 0.8, 0.3, 1).
pub const SLIDE_MS: f64 = 200.0;
pub const SLIDE_CURVE: [f64; 4] = [0.25, 0.8, 0.3, 1.0];

/// The rows to animate: each row's top before and after, and the height of the view.
pub fn slides(
    before: &IndexMap<String, f64>,
    after: &IndexMap<String, f64>,
    view: f64,
) -> Vec<(String, Slide)> {
    let slide = |(key, top): (&String, &f64)| {
        let from = before.get(key);
        // Off screen at both ends there is nothing to see.
        if *top > view && from.is_none_or(|from| *from > view)
            || from.is_some_and(|from| (from - top).abs() < 1.0)
        {
            return None;
        }
        Some((
            key.clone(),
            from.map_or(Slide::FadeIn, |from| Slide::From(from - top)),
        ))
    };
    after.iter().filter_map(slide).collect()
}
