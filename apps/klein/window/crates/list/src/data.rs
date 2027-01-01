//! What the list says of each chat and project, worked out from the app. A row is drawn again only when what it says is
//! another thing.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use klein_app::pets::{PetState, list_pet_state};
use klein_app::{App, ListView};
use klein_model::attention::{Attention, attention_line, attention_of, attention_queue, last_turn_end};
use klein_model::last_result::{last_result, result_fact};
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT, provider_label};
use klein_model::shelves::Destination;
use klein_model::sidebar_navigation::tab_stop_id;
use klein_model::sidebar_shelves::{Shelf, wake_label};
use klein_model::state::{
    SubthreadRow, TabGroup, family_cut, format_age, subthread_groups, subthread_rows,
    visible_group_tabs,
};
use klein_model::tab::Tab;
use klein_model::tab_sidebar::{branch_key, describe_branch, group_title, shows_branch};
use klein_model::turn_result::result_label;
use klein_model::project_groups::group_of;
use klein_model::timeline::TurnEnd;
use klein_wire::*;

/// Chats a project lists before "more", and how many each press adds.
pub const PREVIEW: usize = 5;
pub const PAGE: usize = 5;

/// Where a row stands: that decides what it says on the right.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Place {
    Open,
    Away,
    Project,
}

/// Everything a row shows, but for where the user is.
#[derive(Clone, PartialEq)]
pub struct Said {
    pub chat_id: Option<String>,
    pub title: String,
    pub draft: bool,
    pub failed: bool,
    pub agent: Option<String>,
    pub running: bool,
    pub computer: bool,
    /// Where it runs, when that isn't where its project's folder is.
    pub machine: Option<String>,
    pub remote: bool,
    pub pinned: bool,
    pub attention: Option<Attention>,
    /// A finished subthread says how it ended, though the user need not look.
    pub ended: Option<Attention>,
    pub pet: Option<(PetInfo, PetState)>,
    pub time: String,
    /// What its last turn left behind, and the one of those facts the row shows.
    pub result: Option<String>,
    pub fact: Option<String>,
    pub fact_bad: bool,
    /// What it asks or why it failed, under the title.
    pub line: Option<String>,
    pub project: Option<String>,
    pub branch: Option<PrState>,
    pub branch_label: String,
    pub checks: Vec<PrCheck>,
    pub nested: bool,
    pub threads: usize,
    pub threads_folded: bool,
    pub threads_active: bool,
    pub threads_running: usize,
    pub threads_attention: Option<Attention>,
    /// A subthread that needs the user, opened from its parent's place: its title, what it wants and why.
    pub jump: Option<(String, String, Attention)>,
    pub saved: bool,
    pub can_snooze: bool,
    pub can_archive: bool,
    pub can_wake: bool,
    pub can_mark: bool,
}

#[derive(Clone, PartialEq)]
pub struct RowData {
    pub id: String,
    pub said: Said,
    pub active: bool,
    /// Tab gets into its list here.
    pub stop: bool,
}

/// What every row is told from, read once for all of them.
pub struct World {
    app: App,
    list: ListView,
    active: Option<String>,
    open_threads: Arc<HashSet<String>>,
    chats: HashMap<String, ChatSummary>,
    projects: Arc<Vec<Project>>,
    branches: Arc<klein_model::branch_lookups::Branches>,
    computer: HashSet<String>,
    settings: Arc<Settings>,
    now: f64,
}

impl World {
    pub fn read(app: App) -> Self {
        Self {
            app,
            list: app.list.get(),
            active: app.active_tab_id.get(),
            open_threads: app.open_threads.get(),
            chats: app.scoped_chats().iter().map(|chat| (chat.id.clone(), chat.clone())).collect(),
            projects: app.scoped_projects(),
            branches: app.branches.get(),
            computer: app.computer_chats(),
            settings: app.settings.get(),
            now: app.now.get(),
        }
    }

    fn is_active(&self, tab: &Tab) -> bool {
        self.active.as_deref() == Some(tab.id.as_str())
    }

    fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|project| project.id == id)
    }

    /// The chat in front is this one, or one it started.
    pub fn has_active(&self, tab: &Arc<Tab>) -> bool {
        self.list.shelves.family(tab).iter().any(|tab| self.is_active(tab))
    }

    /// Conversations with the chats they started, as one keyboard list.
    pub fn rows(&self, parents: &[Arc<Tab>], place: Place, asks: bool) -> Vec<RowData> {
        let opens = |tab: &Tab| tab.chat_id.as_ref().is_some_and(|chat| self.open_threads.contains(chat));
        let shown: Vec<Arc<Tab>> = parents
            .iter()
            .flat_map(|tab| if opens(tab) { self.list.shelves.family(tab) } else { vec![tab.clone()] })
            .collect();
        let nested = subthread_rows(&shown);
        let none: &[Arc<Tab>] = &[];
        self.list_of(&shown, &nested, |tab| if nested.contains_key(&tab.id) { none } else { self.list.shelves.agents(tab) }, place, asks)
    }

    fn list_of<'a>(
        &'a self,
        shown: &[Arc<Tab>],
        nested: &HashMap<String, SubthreadRow>,
        agents: impl Fn(&Tab) -> &'a [Arc<Tab>],
        place: Place,
        asks: bool,
    ) -> Vec<RowData> {
        let ids: Vec<String> = shown.iter().map(|tab| tab.id.clone()).collect();
        let stop = tab_stop_id(&ids, self.active.as_deref());
        shown
            .iter()
            .map(|tab| RowData {
                id: tab.id.clone(),
                said: self.say(tab, place, nested.contains_key(&tab.id), agents(tab), asks),
                active: self.is_active(tab),
                stop: stop == Some(tab.id.as_str()),
            })
            .collect()
    }

    fn server(&self, connection: Option<&str>) -> Option<String> {
        connection.map(|id| if id == LOCAL_CONNECTION_ID { self.app.connection_label(id).unwrap_or_else(|| "a server".into()) } else { self.app.machine_label(id) })
    }

    fn say(&self, tab: &Arc<Tab>, place: Place, nested: bool, agents: &[Arc<Tab>], asks: bool) -> Said {
        let shelves = &self.list.shelves;
        let chat = tab.chat_id.as_ref().and_then(|id| self.chats.get(id));
        let away = shelves.shelf_by_id.get(&tab.id) == Some(&Shelf::Snoozed);
        let until = tab.chat_id.as_ref().filter(|_| away).and_then(|chat| self.app.snoozed_until(chat));
        let head = Some(group_of(&tab.project_id)).filter(|head| *head != tab.project_id || self.grouped(&tab.project_id));
        let head = head.and_then(|head| self.project(&head));
        let elsewhere = tab.execution.is_some()
            || head.is_some_and(|head| tab.connection_id != head.connection_id.as_deref().unwrap_or(LOCAL_CONNECTION_ID));
        let branch = tab.local.then(|| self.branches.get(&branch_key(tab))?.as_ref()).flatten();
        let badged = branch.filter(|branch| shows_branch(tab, chat, branch));
        let attention = attention_of(tab);
        let waits = |kind: Option<Attention>| kind.is_some_and(Attention::is_waiting);
        let jump = (!agents.is_empty())
            .then(|| shelves.jump(tab, &self.open_threads))
            .flatten()
            .filter(|jump| attention.is_none() || jump.kind.is_waiting() && !waits(attention));
        let ended = (nested && attention.is_none() && !tab.running)
            .then(|| if tab.status == TabStatus::Error || tab.lost.is_some() { TurnEnd::Failed } else { last_turn_end(tab) })
            .map(Attention::from);
        let folded = !agents.is_empty() && tab.chat_id.as_ref().is_some_and(|chat| !self.open_threads.contains(chat));
        // A failure that was just opened keeps its line, or the rows under it would move up under the pointer.
        let line = asks
            .then(|| {
                let reading = self.list.reading.as_ref() == Some(&tab.id) && !tab.running && last_turn_end(tab) == TurnEnd::Failed;
                attention_line(tab, attention.or(reading.then_some(Attention::Failed)))
                    .or_else(|| jump.as_ref().filter(|_| folded).and_then(|jump| attention_line(&jump.tab, attention_of(&jump.tab))))
            })
            .flatten();
        // An unloaded chat is told from its last visit. One on a server may have gone on since.
        let result = (attention == Some(Attention::Done))
            .then(|| {
                if !tab.items.is_empty() {
                    Some(last_result(&tab.items))
                } else {
                    tab.chat_id.as_ref().filter(|_| tab.local).and_then(|chat| self.app.visit_result(chat))
                }
            })
            .flatten();
        let fact = result.as_ref().and_then(result_fact);
        let can = |to| !nested && !away && place == Place::Open && self.app.can_move_row(&tab.id, to);
        let chats_pet = self.settings.pet.chat_list;
        Said {
            chat_id: tab.chat_id.clone(),
            title: if tab.status == TabStatus::Draft { "New chat".into() } else { tab.title.clone() },
            draft: tab.status == TabStatus::Draft,
            failed: tab.status == TabStatus::Error,
            agent: tab.provider.as_ref().map(|agent| provider_label(agent).to_owned()),
            running: tab.running,
            computer: tab.chat_id.as_ref().is_some_and(|chat| self.computer.contains(chat)),
            machine: elsewhere.then(|| {
                if tab.connection_id == LOCAL_CONNECTION_ID { "This computer".into() } else { self.app.machine_label(&tab.connection_id) }
            }),
            remote: tab.connection_id != LOCAL_CONNECTION_ID,
            pinned: tab.is_pinned(),
            attention,
            ended,
            pet: list_pet_state(tab.running, attention).filter(|_| chats_pet).and_then(|state| Some((self.app.pet_for(tab)?, state))),
            time: match (place, until, chat) {
                (Place::Open, ..) => String::new(),
                (_, Some(until), _) => wake_label(until, self.now),
                (_, _, Some(chat)) => format_age(self.now - chat.updated_at),
                _ => String::new(),
            },
            result: result.as_ref().and_then(|result| result_label(result.files, result.tests)).map(|label| label.replace(" · ", ", ")),
            fact_bad: fact.as_ref().is_some_and(|fact| fact.bad),
            fact: fact.filter(|_| place == Place::Open).map(|fact| fact.text),
            line,
            project: (place != Place::Project).then(|| self.project(&tab.project_id).map_or_else(|| "No project".into(), |project| project.name.clone())),
            branch: badged.map(|branch| branch.pr.clone()).filter(|pr| *pr != PrState::None),
            branch_label: badged.map(describe_branch).unwrap_or_default(),
            checks: badged
                .filter(|branch| matches!(branch.pr, PrState::Pending | PrState::Failing))
                .and_then(|branch| branch.checks.clone())
                .unwrap_or_default(),
            nested,
            threads: if tab.chat_id.is_some() { agents.len() } else { 0 },
            threads_folded: folded,
            threads_active: agents.iter().any(|tab| self.is_active(tab)),
            threads_running: agents.iter().filter(|tab| tab.running).count(),
            threads_attention: folded.then(|| attention_queue(agents).first().map(|entry| entry.kind)).flatten(),
            jump: jump.map(|jump| (jump.tab.title.clone(), jump.label.clone(), jump.kind)),
            saved: self.list.saved.contains_key(&tab.id),
            can_snooze: can(Destination::Snoozed),
            can_archive: can(Destination::Archived),
            can_wake: away,
            can_mark: !tab.unread && !tab.running && tab.chat_id.is_some(),
        }
    }

    /// The project shares its group with another: a clone of it somewhere else.
    fn grouped(&self, id: &str) -> bool {
        klein_model::project_groups::project_groups().contains_key(id)
    }

    /// A project with its chats, as the drawer lists it.
    pub fn group(&self, group: &TabGroup, above: Option<&TabGroup>, more: usize, collapsed: &HashSet<String>) -> Option<GroupData> {
        let project = self.project(&group.project_id);
        if project.is_none() && group.project_id != NO_PROJECT {
            return None;
        }
        let folded = collapsed.contains(&group.project_id);
        let agents = subthread_groups(&group.tabs);
        let shown = visible_group_tabs(&group.tabs, &self.open_threads);
        let nested = subthread_rows(&shown);
        let wanted = (PREVIEW + more).max(shown.iter().filter(|tab| tab.is_pinned()).count());
        let mut limit = family_cut(&shown, wanted, &nested);
        // The chat on screen is always listed, its own family with it.
        if let Some(at) = shown.iter().position(|tab| self.is_active(tab)).filter(|at| *at >= limit) {
            limit = family_cut(&shown, at + 1, &nested);
        }
        let limit = limit.min(shown.len());
        let none: &[Arc<Tab>] = &[];
        let rows = if folded {
            vec![]
        } else {
            let of = |tab: &Tab| tab.chat_id.as_ref().and_then(|chat| agents.get(chat)).map_or(none, |tabs| tabs.as_slice());
            // Written out, as the groups live only as long as this.
            let ids: Vec<String> = shown[..limit].iter().map(|tab| tab.id.clone()).collect();
            let stop = tab_stop_id(&ids, self.active.as_deref());
            shown[..limit]
                .iter()
                .map(|tab| RowData {
                    id: tab.id.clone(),
                    said: self.say(tab, Place::Project, nested.contains_key(&tab.id), of(tab), false),
                    active: self.is_active(tab),
                    stop: stop == Some(tab.id.as_str()),
                })
                .collect()
        };
        let listed = |group: &TabGroup| !group.tabs.is_empty() && !collapsed.contains(&group.project_id);
        let running = group.tabs.iter().filter(|tab| tab.running).count();
        let remote = self.app.remote_view.with(Option::is_some);
        Some(GroupData {
            key: group.key.clone(),
            project_id: group.project_id.clone(),
            name: project.map_or_else(|| "No project".into(), |project| project.name.clone()),
            path: project.map(|project| project.path.clone()),
            title: group_title(project, &self.projects, |id| self.server(id)),
            look: project.map(|project| (project.color.clone(), project.icon.clone())),
            server: project.and_then(|project| project.connection_id.as_deref()).filter(|_| !remote).map(|id| self.app.machine_label(id)),
            pinned: project.is_some_and(|project| project.pinned == Some(true)),
            command: self.app.running_projects.with(|running| running.iter().any(|id| group_of(id) == group.key)),
            count: group.tabs.len(),
            folded,
            running,
            attention: folded.then(|| attention_queue(&group.tabs).first().map(|entry| entry.kind)).flatten(),
            rows,
            hidden: if folded { 0 } else { shown.len() - limit },
            room: match above {
                None => 0.0,
                Some(above) if listed(above) => 8.0,
                Some(_) => 2.0,
            },
            fewer: !folded && more > 0 && shown.len() <= limit,
        })
    }
}

#[derive(Clone, PartialEq)]
pub struct GroupData {
    pub key: String,
    pub project_id: String,
    pub name: String,
    /// `None` for the chats without a project.
    pub path: Option<String>,
    pub title: String,
    pub look: Option<(ProjectColor, Option<ProjectIcon>)>,
    pub server: Option<String>,
    pub pinned: bool,
    /// A command from its Run panel is running.
    pub command: bool,
    pub count: usize,
    pub folded: bool,
    pub running: usize,
    pub attention: Option<Attention>,
    pub rows: Vec<RowData>,
    /// Chats behind "more".
    pub hidden: usize,
    pub fewer: bool,
    /// To the group above it.
    pub room: f32,
}
