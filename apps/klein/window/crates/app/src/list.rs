//! The list of chats: what is in it, where each chat stands, and what its rows do. The surface draws `list` and says
//! which rows it shows; the rules are `klein_model`'s.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use klein_model::branch_lookups::BranchWorld;
use klein_model::chat_sort::{Arrangement, Chats, arrange_tabs, hold_groups, listed_order};
use klein_model::chat_visits::VISITS_KEY;
use klein_model::last_result::LastResult;
use klein_model::closed_tabs::take_chat;
use klein_model::inbox::{Sections, hold_sections, inbox_sections, next_up};
use klein_model::project_groups::group_of;
use klein_model::return_line::{WhereItStopped, where_it_stopped, worth_saying};
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::shared::put_away::snooze_choice;
use klein_model::shelves::{Destination, ShelfAct, ShelfWorld};
use klein_model::sidebar_shelves::{SHELF_KEY, save_snoozed};
use klein_model::state::{TabGroup, Tabs, cold_tab, insert_tab, new_tab_id, replaceable_draft};
use klein_model::tab::Tab;
use klein_model::tab_sidebar::{branch_key, branch_targets, running_folders, turned_folders};
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::{ListView, Nudge, UndoNote};

/// Touched within a day, a chat is still the user's work.
const ACTIVE_FOR: f64 = 24.0 * 3_600_000.0;
/// As are the chats opened last, however old.
const AT_HAND: usize = 3;
/// The pointer counts as moving for this long after it did.
const AT_REST_MS: f64 = 1_500.0;
/// A chat in front for this long was opened; one passed through on the way wasn't.
const OPENED_AFTER_MS: f64 = 1_000.0;
/// Agents are looked for again when the window comes back, but not more often than this.
const DETECT_FOCUS_MS: f64 = 30_000.0;

/// The list as it was last drawn, for the rows that keep their places.
pub(crate) struct Drawn {
    filter: ChatFilter,
    scope: Option<String>,
    sections: Sections,
    reading: Option<String>,
}

/// What the rows of the chats are, whether they have a tab or not.
#[derive(Default)]
struct Rows {
    all: Tabs,
    saved: HashMap<String, ChatSummary>,
    open_tabs: Tabs,
    loose: Tabs,
}

fn rows_of(tabs: &[Arc<Tab>], chats: &[ChatSummary], by_id: &Chats, remote: bool) -> Rows {
    let mut out = Rows::default();
    let mut open = HashSet::new();
    for tab in tabs {
        if let Some(chat) = &tab.chat_id {
            if by_id
                .get(chat)
                .is_some_and(|chat| chat.archived == Some(true))
            {
                continue;
            }
            open.insert(chat.as_str());
        }
        // An untouched new-chat page isn't a chat yet: New chat is where it lives.
        if tab.error.is_none() && replaceable_draft(tab) {
            continue;
        }
        if tab.project_id != NO_PROJECT {
            out.open_tabs.push(tab.clone());
        } else if !remote {
            out.loose.push(tab.clone());
        }
    }
    out.all = out.open_tabs.iter().chain(&out.loose).cloned().collect();
    if remote {
        return out;
    }
    for chat in chats
        .iter()
        .filter(|chat| chat.archived != Some(true) && !open.contains(chat.id.as_str()))
    {
        let id = format!("recent-{}", chat.id);
        let row = PersistedTab {
            id: id.clone(),
            project_id: chat.project_id.clone(),
            connection_id: chat.connection_id.clone(),
            ..PersistedTab::default()
        };
        out.saved.insert(id, chat.clone());
        let tab = Arc::new(cold_tab(&row, Some(chat)));
        if chat.project_id == NO_PROJECT {
            out.loose.push(tab.clone());
        }
        out.all.push(tab);
    }
    out
}

struct Folders(App);

impl BranchWorld for Folders {
    fn target(&self, key: &str) -> Option<DirTarget> {
        branch_targets(&self.0.listed_tabs_now()).get(key).cloned()
    }

    fn seen(&self) -> Vec<String> {
        let app = self.0;
        let tabs = app.listed_tabs_now();
        let active = app.active_id();
        let mut keys: Vec<String> = Vec::new();
        keys.extend(
            tabs.iter()
                .find(|tab| Some(&tab.id) == active.as_ref())
                .map(|tab| branch_key(tab)),
        );
        for id in app.rows_seen.borrow().iter() {
            let row = app
                .list
                .with(|list| list.all.iter().find(|tab| tab.id == *id).cloned());
            if let Some(key) = row.filter(|tab| tab.local).map(|tab| branch_key(&tab))
                && !keys.contains(&key)
            {
                keys.push(key);
            }
        }
        keys
    }
}

impl App {
    /// The tabs of the computer on screen.
    fn listed_tabs_now(self) -> Arc<Tabs> {
        match self.remote_view.peek() {
            Some(view) => view.sidebar_tabs.clone(),
            None => self.sidebar_tabs.peek(),
        }
    }

    pub(crate) fn list_followed(self) {
        self.sidebar_tabs.with(|_| ());
        self.chats.with(|_| ());
        self.remote_view.with(|_| ());
        self.active_tab_id.with(|_| ());
        self.open_threads.with(|_| ());
        self.chat_filter.with(|_| ());
        self.list_scope.with(|_| ());
        self.list_held.get();
        self.list_moving.get();
        self.list_dragging.get();
        self.list_numbered.get();
        self.walking.get();
        self.now.get();
        self.settings.with(|settings| settings.snooze_for.clone());
        self.booted.get();
    }

    fn list_holds(self) -> bool {
        self.list_held.peek()
            || self.walking.peek()
            || self.list_numbered.peek()
            || self.list_dragging.peek()
    }

    /// Hands the shelves what they are made of.
    fn with_shelves<R>(
        self,
        rows: &Rows,
        chats: &Chats,
        act: impl FnOnce(&mut klein_model::shelves::Shelves, &ShelfWorld) -> R,
    ) -> R {
        let (scope, active) = (self.list_scope.peek(), self.active_id());
        let (open, filter) = (self.open_threads.peek(), self.chat_filter.peek());
        let snooze = self.settings.peek().snooze_for.clone();
        let world = ShelfWorld {
            tabs: &rows.all,
            saved: &rows.saved,
            chats,
            scope: scope.as_deref(),
            active_tab_id: active.as_deref(),
            open_threads: &open,
            filter: &filter,
            hold: self.list_holds(),
            archive_stops: !self.archive_keeps_working.get(),
            snooze_ms: snooze_choice(snooze.as_str()).map_or(0.0, |choice| choice.ms),
            now: now(),
        };
        act(&mut self.shelves.borrow_mut(), &world)
    }

    fn rows_now(self) -> (Rows, Chats) {
        let view = self.remote_view.peek();
        let chats = view
            .as_ref()
            .map_or_else(|| self.chats.peek(), |view| view.chats.clone());
        let by_id: Chats = chats
            .iter()
            .map(|chat| (chat.id.clone(), chat.clone()))
            .collect();
        (
            rows_of(&self.listed_tabs_now(), &chats, &by_id, view.is_some()),
            by_id,
        )
    }

    pub(crate) fn refresh_list(self) {
        if !self.booted.peek() {
            return;
        }
        self.leave_scope();
        let (rows, chats) = self.rows_now();
        let (acts, view) = self.with_shelves(&rows, &chats, |shelves, world| {
            let acts = shelves.update(world);
            (acts, shelves.view().clone())
        });
        self.shelves_changed();

        let (filter, scope) = (self.chat_filter.peek(), self.list_scope.peek());
        let active = self.active_id();
        let is_active = |tab: &Arc<Tab>| Some(&tab.id) == active.as_ref();
        let at = now();
        let family = |tab: &Arc<Tab>| view.family(tab);
        let of_family = |tab: &Arc<Tab>, each: &dyn Fn(&Arc<Tab>) -> f64| {
            family(tab)
                .iter()
                .map(each)
                .fold(f64::NEG_INFINITY, f64::max)
        };
        let updated = |tab: &Arc<Tab>| {
            tab.chat_id
                .as_ref()
                .and_then(|id| chats.get(id))
                .map_or(at, |chat| chat.updated_at)
        };
        let touched: HashMap<&str, f64> = rows
            .all
            .iter()
            .map(|tab| (tab.id.as_str(), of_family(tab, &updated)))
            .collect();
        let before = self.drawn.borrow_mut().take();
        // A reply that was opened stays where it is until another chat is.
        let reading = before.as_ref().and_then(|before| {
            let mut replies = before.sections.needs.iter().chain(&before.sections.done);
            let own = |tab: &&Arc<Tab>| {
                is_active(tab) && (tab.unread || Some(&tab.id) == before.reading.as_ref())
            };
            replies.find(own).map(|tab| tab.id.clone())
        });
        let top = inbox_sections(
            |shelf| view.on(shelf).to_vec(),
            |tab| touched.get(tab.id.as_str()).copied().unwrap_or(at),
            family,
            reading.as_deref(),
        );
        // Reading a reply doesn't end the work: what was busy or opened lately stays, however many that are.
        let opened = |tab: &Arc<Tab>| tab.opened_at.unwrap_or(0.0);
        let recent = |tab: &Arc<Tab>| {
            let touched = touched.get(tab.id.as_str()).copied().unwrap_or(at);
            at - touched.max(of_family(tab, &opened)) < ACTIVE_FOR
        };
        let mut by_opened = top.read.clone();
        by_opened.sort_by(|a, b| opened(b).total_cmp(&opened(a)));
        let visited: HashSet<String> = by_opened
            .iter()
            .take(AT_HAND)
            .map(|tab| tab.id.clone())
            .collect();
        let visiting = view.visiting.clone();
        let at_hand = |tab: &Arc<Tab>| {
            recent(tab)
                || visited.contains(&tab.id)
                || visiting
                    .as_ref()
                    .is_some_and(|visiting| visiting.id == tab.id)
                || family(tab).iter().any(is_active)
        };
        let own = visiting.iter().chain(&top.read).cloned();
        let (listed, earlier): (Tabs, Tabs) = own.partition(at_hand);
        let fresh = Sections {
            needs: top.needs,
            done: top.done,
            chats: top.pinned.into_iter().chain(listed).collect(),
            earlier,
            working: top.working,
        };
        let sections = match &before {
            Some(before)
                if self.list_holds() && before.filter == filter && before.scope == scope =>
            {
                hold_sections(
                    &fresh,
                    &before.sections,
                    self.list_moving.peek() || self.list_dragging.peek(),
                )
            }
            _ => fresh,
        };
        *self.drawn.borrow_mut() = Some(Drawn {
            filter,
            scope,
            sections: sections.clone(),
            reading: reading.clone(),
        });
        let next = ListView {
            all: Arc::new(rows.all),
            saved: Arc::new(rows.saved),
            open_tabs: Arc::new(rows.open_tabs),
            loose: Arc::new(rows.loose),
            shelves: view,
            sections,
            reading,
        };
        self.list.update(|list| *list = next);
        let asked = {
            let mut lookups = self.lookups.borrow_mut();
            lookups.seen_changed(now());
            lookups.due()
        };
        self.branches_due(asked);
        self.do_acts(acts);
    }

    /// Opened from Search or a notification, a chat may be outside the project listed.
    fn leave_scope(self) {
        let active = self.active_id();
        let Some(scope) = self.list_scope.peek() else {
            return;
        };
        if *self.scope_for.borrow() == active {
            return;
        }
        let front = self.active_now().map(|tab| group_of(&tab.project_id));
        *self.scope_for.borrow_mut() = active;
        if front.is_some_and(|front| front != scope) {
            self.list_scope.set(None);
        }
    }

    /// Lists only one project's chats, or every chat.
    pub fn scope_list(self, project_id: Option<&str>) {
        *self.scope_for.borrow_mut() = self.active_id();
        self.list_scope.set(project_id.map(group_of));
    }

    pub fn filter_list(self, filter: ChatFilter) {
        self.chat_filter.set(filter);
    }

    /// The pointer moved over the list: nothing slips from under it until it rests.
    pub fn list_moved(self) {
        self.list_moving.set(true);
        self.later("list at rest", AT_REST_MS, |app| app.list_moving.set(false));
    }

    /// The rows drawn, top to bottom, without those in something folded.
    pub fn set_rows(self, rows: Vec<String>) {
        *self.rows.borrow_mut() = rows;
    }

    /// The rows in sight: their folders' branches are looked up.
    pub fn set_rows_in_sight(self, rows: Vec<String>) {
        if *self.rows_seen.borrow() == rows {
            return;
        }
        *self.rows_seen.borrow_mut() = rows;
        self.lookups.borrow_mut().seen_changed(now());
        self.branches_moved();
    }

    // ---- what a row does ----

    fn shelves_changed(self) {
        let stored = self.keep.get(SHELF_KEY);
        let (saved, note, due) = {
            let shelves = self.shelves.borrow();
            let note = shelves.undo().map(|undo| UndoNote {
                label: undo.label.clone(),
                can_undo: undo.can_undo(),
            });
            (
                save_snoozed(shelves.snoozed(), stored.as_deref()),
                note,
                shelves.due(),
            )
        };
        if let Some(saved) = saved.filter(|_| !self.fixture.get()) {
            self.keep.set(SHELF_KEY, &saved);
        }
        if note.is_none() {
            self.undoing.borrow_mut().take();
        }
        self.undo.set(note);
        self.at("shelves", due, App::refresh_list);
    }

    fn do_acts(self, acts: Vec<ShelfAct>) {
        for act in acts {
            match act {
                ShelfAct::Activate { tab_id } => self.scoped_activate(&tab_id),
                ShelfAct::Resume { chat_id } => {
                    let chat = self
                        .scoped_chats()
                        .iter()
                        .find(|chat| chat.id == chat_id)
                        .cloned();
                    if let Some(chat) = chat {
                        self.scoped_resume(&chat);
                    }
                }
                ShelfAct::Archive { chat_id, archived } => self.archive_chat(&chat_id, archived),
                ShelfAct::MarkUnread {
                    tab_id,
                    saved_chat_id,
                } => {
                    self.mark_chat_unread(&tab_id, saved_chat_id.as_deref());
                }
                ShelfAct::New { project_id } => self.scoped_new_tab(project_id.as_deref()),
                ShelfAct::Pin {
                    tab_id,
                    saved_chat_id,
                    pinned,
                } => match saved_chat_id {
                    Some(chat) => self.pin_chat(&chat, pinned),
                    None => self.toggle_pin_tab(&tab_id),
                },
                ShelfAct::ToggleSubthreads { chat_id } => self.toggle_subthreads(&chat_id),
                ShelfAct::KeepFocus { tab_id } => self.keep_focus.set(Some(Nudge {
                    tab_id,
                    text: String::new(),
                    nonce: self.next_nonce(),
                })),
            }
        }
    }

    /// Changes the shelves as they are now and does what follows.
    fn change_shelves<R>(
        self,
        act: impl FnOnce(
            &mut klein_model::shelves::Shelves,
            &[String],
            &ShelfWorld,
        ) -> (R, Vec<ShelfAct>),
    ) -> R {
        let (rows, chats) = self.rows_now();
        let order = self.rows.borrow().clone();
        self.undoing.borrow_mut().take();
        let (result, acts) =
            self.with_shelves(&rows, &chats, |shelves, world| act(shelves, &order, world));
        self.shelves_changed();
        self.do_acts(acts);
        self.refresh_list();
        result
    }

    /// Opens a row's chat.
    pub fn open_row(self, row_id: &str) {
        match self.list.peek().saved.get(row_id).cloned() {
            Some(chat) => self.scoped_resume(&chat),
            None => self.scoped_activate(row_id),
        }
    }

    pub fn can_move_row(self, row_id: &str, target: Destination) -> bool {
        let (rows, chats) = self.rows_now();
        let Some(tab) = rows.all.iter().find(|tab| tab.id == row_id) else {
            return false;
        };
        self.with_shelves(&rows, &chats, |shelves, world| {
            shelves.view().can_go(tab, target, world)
        })
    }

    /// Puts a chat on another shelf: pinned, snoozed, back to the chats, or archived.
    pub fn move_row(self, row_id: &str, target: Destination) {
        if target == Destination::Archived {
            self.archive_row(row_id);
            return;
        }
        self.change_shelves(|shelves, rows, world| {
            ((), shelves.move_to(row_id, target, rows, world))
        });
    }

    /// False for a page that isn't a chat yet.
    pub fn archive_row(self, row_id: &str) -> bool {
        self.change_shelves(|shelves, rows, world| {
            let acts = shelves.archive(row_id, rows, world);
            (acts.is_some(), acts.unwrap_or_default())
        })
    }

    pub(crate) fn archive_active_chat(self) -> bool {
        self.active_id().is_some_and(|id| self.archive_row(&id))
    }

    /// A middle click, or Delete: archives a chat, and closes a page that isn't one yet.
    pub fn close_row(self, row_id: &str) {
        if !self.archive_row(row_id) {
            self.scoped_close(row_id);
        }
    }

    /// Goes to the subthread a chat's row speaks for.
    pub fn jump_from(self, row_id: &str) {
        let (jump, chat) = {
            let list = self.list.peek();
            let Some(tab) = list.all.iter().find(|tab| tab.id == row_id) else {
                return;
            };
            (
                list.shelves.jump(tab, &self.open_threads.peek()),
                tab.chat_id.clone(),
            )
        };
        let Some(jump) = jump else { return };
        if let Some(chat) = chat.filter(|chat| !self.open_threads.peek().contains(chat)) {
            self.toggle_subthreads(&chat);
        }
        self.scoped_activate(&jump.tab.id);
    }

    /// Archives every chat of a project, from its menu.
    pub fn archive_project_chats(self, project_id: &str) {
        self.change_shelves(|shelves, rows, world| {
            ((), shelves.archive_project(project_id, rows, world))
        });
    }

    /// When a snoozed chat comes back.
    pub fn snoozed_until(self, chat_id: &str) -> Option<f64> {
        self.list.with(|_| ());
        self.shelves
            .borrow()
            .snoozed()
            .get(chat_id)
            .map(|entry| entry.until)
    }

    /// Says what was done to these chats, with a way back.
    pub(crate) fn offer_undo(self, label: &str, chats: &[String], run: impl Fn(App) + 'static) {
        self.shelves
            .borrow_mut()
            .offer_undo(label, chats, Some(Vec::new()), now());
        *self.undoing.borrow_mut() = Some(Rc::new(run));
        self.shelves_changed();
    }

    /// The note's Undo.
    pub fn take_undo(self) {
        let run = self.undoing.borrow_mut().take();
        let acts = self.shelves.borrow_mut().take_back();
        self.shelves_changed();
        self.do_acts(acts);
        if let Some(run) = run {
            run(self);
        }
        self.refresh_list();
    }

    pub fn dismiss_undo(self) {
        self.shelves.borrow_mut().dismiss_undo();
        self.shelves_changed();
    }

    /// On to the next chat that waits, in the list as it is drawn, also while it is hidden.
    pub fn go_to_next_chat(self) {
        let active = self.active_id();
        let next = {
            let list = self.list.peek();
            next_up(
                &list.sections,
                |tab| list.shelves.family(tab),
                active.as_deref(),
            )
        };
        if let Some(next) = next {
            self.scoped_activate(&next.id);
        }
    }

    pub fn mark_chat_unread(self, tab_id: &str, saved_chat_id: Option<&str>) {
        let mut tab = match saved_chat_id {
            Some(chat) => self.tab_of_chat(chat),
            None => self.tab_now(tab_id),
        };
        if let Some(chat_id) = saved_chat_id.filter(|_| tab.is_none()) {
            let Some(chat) = self
                .chat_now(chat_id)
                .filter(|chat| chat.archived != Some(true))
            else {
                return;
            };
            let mut view = None;
            self.commit_closed(|stack| {
                view = take_chat(stack, chat_id).and_then(|(entry, _)| entry.view)
            });
            let mut cold = cold_tab(
                &PersistedTab {
                    id: new_tab_id(),
                    project_id: chat.project_id.clone(),
                    connection_id: chat.connection_id.clone(),
                    ..PersistedTab::default()
                },
                Some(&chat),
            );
            if view.is_some() {
                cold.reopened = view;
            }
            let cold = Arc::new(cold);
            self.commit_tabs(insert_tab(
                &self.tabs_now(),
                cold.clone(),
                None,
                &self.pinned_projects(),
            ));
            tab = Some(cold);
        }
        let Some(tab) = tab.filter(|tab| !tab.running && !tab.unread) else {
            return;
        };
        let marked = self.visits.borrow().mark_unread(&tab);
        if let Some(marked) = marked {
            self.amend_tab(&tab.id, |_| marked);
        }
    }

    // ---- the projects under the list ----

    /// The projects in the user's order with their chats, then the chats without one.
    pub fn project_groups(self) -> Vec<TabGroup> {
        let (filter, active) = (self.chat_filter.get(), self.active_tab_id.get());
        let order = self.project_order();
        let projects = self.scoped_projects();
        let pinned: HashSet<String> = projects
            .iter()
            .filter(|project| project.pinned == Some(true))
            .map(|project| group_of(&project.id))
            .collect();
        let chats: Chats = self
            .scoped_chats()
            .iter()
            .map(|chat| (chat.id.clone(), chat.clone()))
            .collect();
        let (open, loose) = self
            .list
            .with(|list| (list.open_tabs.clone(), list.loose.clone()));
        let arrange = |tabs: &Tabs, order: &[String], pinned: &HashSet<String>| {
            arrange_tabs(
                tabs,
                &filter,
                Arrangement {
                    active_tab_id: active.as_deref(),
                    chats: &chats,
                    order,
                    pinned_projects: pinned,
                },
            )
        };
        let mut groups = arrange(&open, &order, &pinned);
        groups.extend(arrange(&loose, &[], &HashSet::new()));
        let held = self.list_held.get() || self.walking.get() || self.list_numbered.get();
        let mut drawn = self.drawn_projects.borrow_mut();
        if let Some((_, before)) = drawn
            .as_ref()
            .filter(|(before, _)| held && *before == filter)
        {
            groups = hold_groups(&groups, before);
        }
        *drawn = Some((filter.clone(), listed_order(&groups)));
        groups
    }

    // ---- branches ----

    fn with_lookups(
        self,
        act: impl FnOnce(&mut klein_model::branch_lookups::BranchLookups, &Folders),
    ) {
        act(&mut self.lookups.borrow_mut(), &Folders(self));
        self.branches_moved();
    }

    /// Asks what the lookups want to know, and shows what they learned.
    fn branches_moved(self) {
        let (asks, published, due) = {
            let mut lookups = self.lookups.borrow_mut();
            (lookups.take_asks(), lookups.take_published(), lookups.due())
        };
        if let Some(published) = published {
            self.branches.set(Arc::new(published));
        }
        for (key, target) in asks {
            self.ask(self.klein.git_branch(&target))
                .then(move |answer| {
                    self.with_lookups(|lookups, world| {
                        lookups.answered(&key, answer.map_err(drop), world, now());
                    });
                });
        }
        self.branches_due(due);
    }

    fn branches_due(self, due: Option<f64>) {
        self.at("branches", due, |app| {
            app.with_lookups(|lookups, world| lookups.tick(world, now()));
        });
    }

    pub(crate) fn start_branches(self) {
        self.cancel("branches start");
        if !self.fixture.get() {
            self.with_lookups(|lookups, world| lookups.start(world, now()));
        }
    }

    pub(crate) fn stop_branches(self) {
        self.with_lookups(|lookups, _| lookups.stop());
    }

    pub(crate) fn refresh_branches(self) {
        self.with_lookups(|lookups, world| lookups.refresh(world, now()));
    }

    pub(crate) fn ask_branch(self, key: &str) {
        self.with_lookups(|lookups, world| lookups.ask_now(key, world, now()));
    }

    /// A turn that started or ended may have moved its folder's branch.
    pub(crate) fn branches_turned(self) {
        let now = running_folders(&self.listed_tabs_now());
        let before = self.running_before.borrow_mut().replace(now.clone());
        for key in before
            .map(|before| turned_folders(&before, &now))
            .unwrap_or_default()
        {
            self.ask_branch(&key);
        }
    }

    // ---- visits ----

    /// Another chat is in front. The chat the user stays on is the one opened last, and still is when they leave it.
    pub(crate) fn opened(self, active: Option<&str>) {
        let stayed = self.stayed.borrow_mut().take();
        if let Some(before) = stayed {
            self.stamp_opened(&before);
        }
        match active {
            Some(active) => {
                let id = active.to_owned();
                self.later("opened", OPENED_AFTER_MS, move |app| {
                    *app.stayed.borrow_mut() = Some(id.clone());
                    app.stamp_opened(&id);
                });
                self.walk.borrow_mut().activated(active, now());
                self.publish_walking();
            }
            None => self.cancel("opened"),
        }
        // Going anywhere else some other way forgets where the last jump went.
        let forget = self
            .left
            .borrow()
            .as_ref()
            .is_some_and(|left| Some(left.tab_id.as_str()) != active);
        if forget {
            *self.left.borrow_mut() = None;
        }
    }

    fn stamp_opened(self, tab_id: &str) {
        self.update_tab(tab_id, |tab| tab.opened_at = Some(now()));
    }

    /// What a chat's last turn left behind when it was last seen: for one whose messages aren't loaded.
    pub fn visit_result(self, chat_id: &str) -> Option<LastResult> {
        self.list.with(|_| ());
        self.visits
            .borrow()
            .get(chat_id)
            .and_then(|visit| visit.result.clone())
    }

    fn keep_visits(self, changed: bool) {
        if changed && !self.fixture.get() {
            let text = self.visits.borrow().to_json();
            self.keep.set(VISITS_KEY, &text);
        }
    }

    pub(crate) fn note_visits(self) {
        if self.booted.peek() && !self.fixture.get() {
            let changed = self.visits.borrow_mut().note_tabs(&self.tabs_now(), now());
            self.keep_visits(changed);
        }
    }

    fn show_return(self) {
        let chat = self.active_tab.peek().and_then(|tab| tab.chat_id.clone());
        let back = chat.and_then(|chat| self.returns.borrow().back(&chat).cloned());
        self.returned.set(back);
    }

    pub(crate) fn show_visit(self, chat: Option<&str>) {
        let chat = chat.filter(|_| self.booted.peek());
        let focused = self.focused.peek();
        let changed =
            self.returns
                .borrow_mut()
                .show(chat, focused, &mut self.visits.borrow_mut(), now());
        self.keep_visits(changed);
        self.show_return();
    }

    /// The window got the keyboard, or lost it.
    pub fn window_focus(self, on: bool) {
        self.focused.set(on);
        let changed = {
            let (mut returns, mut visits) = (self.returns.borrow_mut(), self.visits.borrow_mut());
            if on {
                returns.arrive(&mut visits, now())
            } else {
                returns.leave(&mut visits, now())
            }
        };
        self.keep_visits(changed);
        self.show_return();
        if !on {
            self.walk_arrived();
            self.pointer_used();
            return;
        }
        let key = hayai::untrack(|| self.git_key());
        self.read_git(key);
        self.refresh_branches();
        if let Some(tab) = self.active_now() {
            self.recheck_providers(&tab.connection_id, DETECT_FOCUS_MS);
        }
    }

    /// The chat on screen was being read up to here: for a window that may be about to close.
    pub(crate) fn seen_until_now(self) {
        let changed = self
            .returns
            .borrow()
            .seen(&mut self.visits.borrow_mut(), now());
        self.keep_visits(changed);
    }

    /// Some of the window can be seen, or nothing of it.
    pub fn window_visible(self, on: bool) {
        self.visible.set(on);
        if !on {
            self.save_held();
        }
    }

    /// What was asked last in the chat in front, how it ended and what's next, after a while away from it.
    pub fn return_line(self) -> Option<WhereItStopped> {
        let back = self.returned.get()?;
        let id = self
            .active_tab
            .with(|tab| tab.as_ref().map(|tab| tab.id.clone()))?;
        let tab = self.tab_signals(&id)?.tab.get();
        if self.dismissed_return.get() == Some(back.since) || !worth_saying(&tab, &back) {
            return None;
        }
        let list = self.active_checklist();
        where_it_stopped(&tab, list.as_deref())
    }

    pub fn dismiss_return(self) {
        self.dismissed_return
            .set(self.returned.peek().map(|back| back.since));
    }

    /// The name the list gives a connection, where chats say which computer they are on.
    pub fn machine_label(self, connection: &str) -> String {
        if connection == LOCAL_CONNECTION_ID {
            return "This computer".to_owned();
        }
        let label = self.connections.with(|all| {
            all.iter()
                .find(|entry| entry.id == connection)
                .map(|entry| entry.label.clone())
        });
        label.unwrap_or_else(|| "a server".to_owned())
    }
}
