//! What every row of one chat's transcript shares: the chat, what is folded open, and what is true of all of it.

use hayai::*;
use klein_app::{App, TabSignals};
use klein_look::motion::{BASE, EASE};
use klein_panes::Annotator;
use klein_model::{items::TimelineItem, reveal::RevealRequest, timeline::Timeline, workgroups::*};
use klein_wire::{DirTarget, TabStatus};
use std::{cell::RefCell, collections::{HashMap, HashSet}, ops::Deref, rc::Rc, sync::Arc};

use crate::{Quote, scroll::Scroll};

/// Signals by name that outlive the rows they belong to: a row out of reach is taken down, and is to come back as it was.
pub(crate) struct Kept<T: 'static>(RefCell<HashMap<String, (Signal<T>, Scope)>>);
impl<T: Clone + 'static> Kept<T> {
    fn new() -> Self {
        Self(RefCell::default())
    }
    pub fn get(&self, id: &str, first: T) -> Signal<T> {
        let mut all = self.0.borrow_mut();
        if let Some((kept, _)) = all.get(id) {
            return *kept;
        }
        let (kept, scope) = untrack(|| scope(|| signal(first)));
        all.insert(id.to_owned(), (kept, scope));
        kept
    }
}

/// What is true of the whole chat, and only changes now and then.
#[derive(Clone, PartialEq, Default)]
pub(crate) struct Facts {
    pub running: bool,
    /// Connected, so that a message can go out.
    pub live: bool,
    pub local: bool,
    pub restoring: Option<String>,
    pub chat_id: Option<String>,
    pub project_id: String,
    pub latest_changes: Option<String>,
    /// The group at the end of a working turn, in motion between its steps too.
    pub sticky_group: Option<String>,
    pub retry_reply: Option<String>,
    pub retryable: Option<String>,
    /// The card that the approve chords answer.
    pub chorded: Option<String>,
    pub desktop: bool,
    /// Approvals can be remembered for the project.
    pub project_scope: bool,
    /// The key of the last turn with a message of the user's own.
    pub last_user_turn: Option<String>,
    /// The turns from there on.
    pub since_last_user: Vec<String>,
}
impl Facts {
    /// Where a tool's pictures are read from.
    pub fn images_from(&self) -> Option<DirTarget> {
        if !self.local && self.chat_id.is_none() {
            return None;
        }
        Some(DirTarget { project_id: self.project_id.clone(), chat_id: self.chat_id.clone() })
    }
}

pub(crate) struct Inner {
    pub app: App,
    pub id: Rc<str>,
    pub tab: TabSignals,
    pub base: Signal<PathBase>,
    pub facts: Signal<Facts>,
    pub turns: Signal<Vec<Turn>>,
    /// Folds by reveal id. A work line and a group start as their situation has it, until somebody chose.
    pub open: Kept<bool>,
    pub chosen: Kept<Option<bool>>,
    pub texts: Kept<String>,
    /// The choices and the page of a question that waits.
    pub picks: Kept<Vec<String>>,
    pub pages: Kept<usize>,
    pub scroll: Rc<Scroll>,
    /// The row lit for a moment after the reader was brought to it.
    pub flash: Signal<Option<String>>,
    seen: RefCell<HashSet<String>>,
    marks: RefCell<HashMap<String, El>>,
    /// Puts something in the chat's message, while there is a composer.
    pub quote: Signal<Option<Quote>>,
    /// Comments on passages of the replies.
    pub notes: Annotator,
    /// How tall the long texts are that fold to their first lines, by the id of their row.
    folds: RefCell<HashMap<String, f32>>,
}

#[derive(Clone)]
pub(crate) struct Cx(Rc<Inner>);
impl Deref for Cx {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl Cx {
    pub fn new(app: App, id: &str, tab: TabSignals, active: Signal<bool>, quote: Signal<Option<Quote>>) -> Cx {
        let base = memo(move || {
            let tab = tab.head.get();
            app.projects.get();
            let home = Some(app.home_dir.get()).filter(|home| !home.is_empty());
            PathBase { cwd: app.folder_of(&tab), home }
        });
        let derived: Rc<RefCell<Option<DerivedTurns>>> = Rc::default();
        // Kept from one state to the next, so that what didn't change is the same turn as before.
        let now = signal(Derived(None));
        effect(move || {
            let (items, running) = (tab.items.get(), tab.head.with(|tab| tab.running));
            let next = derive_turns(derived.borrow().as_ref(), &items, running);
            *derived.borrow_mut() = Some(next.clone());
            now.set(Derived(Some(Rc::new(next))));
        });
        let turns = memo(move || now.with(|now: &Derived| now.0.iter().flat_map(|now| now.turns.iter().cloned().map(Turn)).collect::<Vec<_>>()));
        let facts = memo(move || tab.head.with(|head| now.with(|now| facts_of(app, head, &tab.items, now.0.as_deref()))));
        Cx(Rc::new(Inner {
            app, id: id.into(), tab, base, facts, turns, open: Kept::new(), chosen: Kept::new(), texts: Kept::new(), picks: Kept::new(), pages: Kept::new(), scroll: Rc::new(Scroll::new()), flash: signal(None), quote, notes: Annotator::new(active, move |text, note, focus| if let Some(quote) = quote.peek() { quote(text, note, focus) }),
            seen: RefCell::default(), marks: RefCell::default(), folds: RefCell::default(),
        }))
    }

    /// The same chat for steps that are drawn somewhere else a second time, over the composer or in a side chat. What is folded
    /// there is their own affair, and the way to a step still leads into the thread.
    pub fn elsewhere(&self) -> Cx {
        let me = &self.0;
        Cx(Rc::new(Inner {
            app: me.app, id: me.id.clone(), tab: me.tab, base: me.base, facts: me.facts, turns: me.turns, open: Kept::new(), chosen: Kept::new(), texts: Kept::new(), picks: Kept::new(), pages: Kept::new(),
            scroll: me.scroll.clone(), flash: signal(None), quote: me.quote, notes: me.notes.clone(), seen: RefCell::default(), marks: RefCell::default(), folds: RefCell::default(),
        }))
    }

    /// For what an agent did, drawn beside the chat and apart from it: paths are whole there, and nothing of the chat's
    /// folder opens or shows.
    pub fn beside(app: App) -> Cx {
        let tab = app.no_tab();
        Cx(Rc::new(Inner {
            app, id: "".into(), tab, base: signal(PathBase::default()), facts: signal(Facts::default()), turns: signal(vec![]), open: Kept::new(), chosen: Kept::new(), texts: Kept::new(), picks: Kept::new(), pages: Kept::new(),
            scroll: Rc::new(Scroll::new()), flash: signal(None), quote: signal(None), notes: Annotator::new(signal(false), |_, _, _| {}), seen: RefCell::default(), marks: RefCell::default(), folds: RefCell::default(),
        }))
    }

    pub fn is(&self, what: impl Fn(&Facts) -> bool) -> bool {
        self.facts.with(what)
    }

    /// How a row comes in the first time it is drawn. Scrolled back to, it is simply there.
    pub fn arrive(&self, id: &str, el: El) -> El {
        if self.seen.borrow_mut().insert(id.to_owned()) && !reduced_motion() {
            el.play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE));
        }
        el
    }

    /// The element something in the thread is found at again, while it is drawn.
    pub fn mark(&self, id: &str, el: El) -> El {
        self.marks.borrow_mut().insert(id.to_owned(), el);
        let (me, id) = (Rc::downgrade(&self.0), id.to_owned());
        on_cleanup(move || {
            if let Some(me) = me.upgrade() {
                let mut marks = me.marks.borrow_mut();
                if marks.get(&id) == Some(&el) {
                    marks.remove(&id);
                }
            }
        });
        el
    }
    pub fn marked(&self, id: &str) -> Option<El> {
        self.marks.borrow().get(id).copied()
    }

    pub fn folds_at(&self, id: &str, tall: Option<f32>) {
        let mut folds = self.folds.borrow_mut();
        match tall {
            Some(tall) => folds.insert(id.to_owned(), tall),
            None => folds.remove(id),
        };
    }
    /// How much of a text that is too long is drawn.
    pub fn folded_at(&self, id: &str) -> Option<f32> {
        self.folds.borrow().get(id).copied()
    }

    /// Opens what something sits behind. Only a fold that is asked for is touched, drawn or not.
    pub fn unfold(&self, chain: &[String]) {
        for id in chain {
            if id.starts_with("turn:") || id.starts_with("group:") {
                self.chosen.get(id, None).set(Some(true));
            } else {
                // A request has its title and its command in one fold.
                let id = id.strip_suffix(":title").map_or_else(|| id.clone(), |id| format!("{id}:command"));
                self.open.get(&id, false).set(true);
            }
        }
    }

    /// Goes to an agent, and lights it for a moment.
    pub fn show_entry(&self, entry: &klein_model::agents::AgentEntry) {
        self.show(&RevealRequest { chain: entry.chain.clone(), segment: entry.row().id().to_owned(), start: 0, length: 0 }, true);
    }

    /// Brings a row into view near the top and holds it there while the folds around it ease open.
    pub fn show(&self, request: &RevealRequest, flash: bool) {
        self.scroll.let_go();
        self.unfold(&request.chain);
        let (turn, find) = self.way_to(request);
        self.scroll.bring(turn, find);
        if flash {
            let (flash, id) = (self.flash, request.segment.split(':').next().unwrap_or_default().to_owned());
            flash.set(Some(id.clone()));
            after(std::time::Duration::from_millis(1200), move || if flash.peek().as_ref() == Some(&id) { flash.set(None) });
        }
    }
    /// The same in the middle, and folds stay as they are.
    pub fn show_middle(&self, request: &RevealRequest) {
        self.scroll.let_go();
        let (turn, find) = self.way_to(request);
        self.scroll.center(turn, find);
    }
    /// The turn something is in, by its place in the list, and how it is found once it is drawn.
    pub fn way_to(&self, request: &RevealRequest) -> (Option<usize>, impl Fn() -> Option<El> + 'static) {
        let base = request.segment.split(':').next().unwrap_or_default().to_owned();
        let turn = self.turns.with_untracked(|turns| {
            turns.iter().position(|turn| {
                klein_model::item_words::turn_contains_id(turn, &base) || turn.user.as_ref().is_some_and(|user| request.chain.contains(&klein_model::reveal::turn(user.id())))
            })
        });
        let (me, id) = (self.clone(), request.segment.clone());
        // The room under the bar is the first row.
        (turn.map(|turn| turn + 1), move || me.marked(&id).or_else(|| me.marked(&base)))
    }
}

/// Lets a closure read a signal without following it.
pub(crate) trait Untracked<T> {
    fn with_untracked<R>(&self, f: impl FnOnce(&T) -> R) -> R;
}
impl<T: 'static> Untracked<T> for Signal<T> {
    fn with_untracked<R>(&self, f: impl FnOnce(&T) -> R) -> R {
        untrack(|| self.with(f))
    }
}

#[derive(Clone)]
struct Derived(Option<Rc<DerivedTurns>>);
impl PartialEq for Derived {
    fn eq(&self, _: &Self) -> bool {
        false
    }
}

fn facts_of(app: App, tab: &klein_model::tab::Tab, items: &Signal<Timeline>, now: Option<&DerivedTurns>) -> Facts {
    let live = tab.status == TabStatus::Live && !tab.ended;
    let rows = now.map_or(&[][..], |now| &now.rows);
    let turns = now.map_or(&[][..], |now| &now.turns);
    let (latest_changes, pending) = items.with(|items| {
        let meta = items.meta();
        (meta.latest_changes_id.clone(), meta.pending_permission.clone())
    });
    let idle = !tab.running && live;
    let last = turns.iter().rposition(|turn| turn.user.as_ref().is_some_and(|user| user.user().is_some()));
    let key = |turn: &Arc<TurnBlock>| klein_model::item_words::turn_key(turn).to_owned();
    Facts {
        running: tab.running,
        live,
        local: tab.local,
        restoring: tab.restoring.clone(),
        chat_id: tab.chat_id.clone(),
        project_id: tab.project_id.clone(),
        latest_changes,
        sticky_group: rows.last().filter(|_| tab.running).and_then(TimelineRow::group).map(|group| group.id.clone()),
        retry_reply: rows.iter().rev().find(|row| !trails_reply(row)).filter(|row| idle && row.kind() == "assistant").map(|row| row.id().to_owned()),
        retryable: retryable_notice(rows).filter(|_| idle).map(|row| row.id().to_owned()),
        chorded: pending.as_ref().and_then(|item| item.permission()).filter(|card| tab.running && crate::ask::takes_chord(card)).map(|card| card.id.clone()),
        desktop: app.computer.with(|all| {
            let mine = all.chats.iter().find(|chat| Some(&chat.chat_id) == tab.chat_id.as_ref());
            mine.and_then(|chat| chat.desktop.as_ref()).is_some_and(|desktop| desktop.id != "mac")
        }),
        project_scope: tab.local && tab.project_id != klein_model::shared::ipc::NO_PROJECT && tab.mode != klein_wire::PermissionMode::ReadOnly,
        last_user_turn: last.map(|at| key(&turns[at])),
        since_last_user: turns[last.unwrap_or(0).min(turns.len())..].iter().map(key).collect(),
    }
}

/// Something shared that is the same as another only when it is the very same one.
macro_rules! same {
    ($(#[$doc:meta])* $name:ident, $inner:ty) => {
        $(#[$doc])*
        #[derive(Clone)]
        pub(crate) struct $name(pub Arc<$inner>);
        impl PartialEq for $name {
            fn eq(&self, other: &Self) -> bool {
                Arc::ptr_eq(&self.0, &other.0)
            }
        }
        impl Deref for $name {
            type Target = $inner;
            fn deref(&self) -> &$inner {
                &self.0
            }
        }
    };
}
same!(Turn, TurnBlock);
same!(It, TimelineItem);
same!(Group, WorkGroupRow);

/// A row of a turn.
#[derive(Clone)]
pub(crate) struct Row(pub TimelineRow);
impl PartialEq for Row {
    fn eq(&self, other: &Self) -> bool {
        self.0.same(&other.0)
    }
}
