//! `chat-sort.ts`: which chats the sidebar lists, and in what order.

use klein_wire::{ChatFilter, ChatSummary, Project, ProviderId};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::project_groups::group_of;
use crate::shared::ipc::{NO_PROJECT, default_chat_filter, is_known_provider};
use crate::state::{TabGroup, Tabs, with_subthreads};
use crate::tab::Tab;

/// Every stored chat by its id.
pub type Chats = HashMap<String, ChatSummary>;

/// Whether the filter hides anything, for the note under an empty list.
pub fn filtering(filter: &ChatFilter) -> bool {
    filter.provider.is_some() || !filter.idle_projects
}

/// The filter a saved layout asked for, with anything unknown (an older or newer build's) dropped.
pub fn restored_filter(saved: Option<&ChatFilter>) -> ChatFilter {
    let Some(saved) = saved else {
        return default_chat_filter();
    };
    ChatFilter {
        provider: saved.provider.clone().filter(is_known_provider),
        idle_projects: saved.idle_projects,
    }
}

/// Whether the filter lists a chat. The one on screen always is, so the list never loses where the user is.
pub fn shown_tab(tab: &Tab, filter: &ChatFilter, active_tab_id: Option<&str>) -> bool {
    Some(tab.id.as_str()) == active_tab_id
        || filter.provider.is_none()
        || tab.provider == filter.provider
}

/// Newer first; a tab with no time yet is a chat just made, so it leads.
fn time_of(tab: &Tab, chats: &Chats) -> f64 {
    let chat = tab.chat_id.as_ref().and_then(|id| chats.get(id));
    chat.map(|chat| chat.updated_at)
        .or(tab.opened_at)
        .unwrap_or(9_007_199_254_740_991.0)
}

/// Pinned chats first, then the latest activity, keeping a family together by its newest member.
pub fn sort_sidebar_tabs(tabs: &[Arc<Tab>], chats: &Chats) -> Tabs {
    let mut time: HashMap<&str, f64> = tabs
        .iter()
        .map(|tab| (tab.id.as_str(), time_of(tab, chats)))
        .collect();
    let by_chat: HashMap<&str, &str> = tabs
        .iter()
        .filter_map(|tab| Some((tab.chat_id.as_deref()?, tab.id.as_str())))
        .collect();
    for tab in tabs {
        if let Some(starter) = tab.started_by.as_deref().and_then(|by| by_chat.get(by)) {
            let own = time.get(tab.id.as_str()).copied().unwrap_or_default();
            time.entry(starter).and_modify(|at| *at = at.max(own));
        }
    }
    let at = |tab: &Tab| time.get(tab.id.as_str()).copied().unwrap_or_default();
    let mut sorted = tabs.to_vec();
    sorted.sort_by(|a, b| {
        b.is_pinned()
            .cmp(&a.is_pinned())
            .then(at(b).partial_cmp(&at(a)).unwrap_or(Ordering::Equal))
    });
    with_subthreads(&sorted)
}

/// Every project in the user's order. Projects are only ever moved by hand: the saved order comes first, then any it
/// doesn't name yet, those with chats open as their tabs lie, then the rest as the service lists them. A folder cloned on
/// several machines is listed once, under its family's head.
pub fn project_order(saved: &[String], projects: &[Project], tabs: &[Arc<Tab>]) -> Vec<String> {
    let known: HashSet<String> = projects
        .iter()
        .map(|project| group_of(&project.id))
        .collect();
    let mut placed = HashSet::new();
    let named = saved
        .iter()
        .chain(tabs.iter().map(|tab| &tab.project_id))
        .chain(projects.iter().map(|project| &project.id));
    named
        .map(|id| group_of(id))
        .filter(|head| known.contains(head) && placed.insert(head.clone()))
        .collect()
}

/// The order with a project moved to just before (or after) another.
pub fn move_project(order: &[String], project_id: &str, target: &str, after: bool) -> Vec<String> {
    let mut rest: Vec<String> = order
        .iter()
        .filter(|id| *id != project_id)
        .cloned()
        .collect();
    match rest.iter().position(|id| id == target) {
        Some(at) if rest.len() < order.len() => {
            rest.insert(at + usize::from(after), project_id.to_owned());
            rest
        }
        _ => order.to_vec(),
    }
}

/// What the sidebar's list goes by, besides its tabs and filter.
#[derive(Debug, Clone, Copy)]
pub struct Arrangement<'a> {
    pub active_tab_id: Option<&'a str>,
    pub chats: &'a Chats,
    pub order: &'a [String],
    pub pinned_projects: &'a HashSet<String>,
}

/// The sidebar's list: each project in the user's order (pinned projects ahead of unpinned ones) with the chats it lists,
/// filtered, the latest activity first. A project with none listed shows only when the filter keeps projects without
/// chats; its group is empty.
pub fn arrange_tabs(tabs: &[Arc<Tab>], filter: &ChatFilter, context: Arrangement) -> Vec<TabGroup> {
    let mut by_project: HashMap<String, Tabs> = HashMap::new();
    for tab in tabs
        .iter()
        .filter(|tab| shown_tab(tab, filter, context.active_tab_id))
    {
        by_project
            .entry(tab.group())
            .or_default()
            .push(Arc::clone(tab));
    }
    // Narrowed to some chats, an empty project is noise.
    let busy: HashSet<String> = tabs.iter().map(|tab| tab.group()).collect();
    let idle_shown = filter.idle_projects && filter.provider.is_none();
    let (pinned, rest): (Vec<&String>, Vec<&String>) = context
        .order
        .iter()
        .partition(|id| context.pinned_projects.contains(*id));
    // The folderless group follows the projects and never enters their saved drag order.
    let folderless = by_project.contains_key(NO_PROJECT).then_some(NO_PROJECT);
    let order = pinned
        .into_iter()
        .chain(rest)
        .map(String::as_str)
        .chain(folderless);
    let group = |(offset, id): (usize, &str)| {
        let listed = by_project
            .get(id)
            .map(|listed| sort_sidebar_tabs(listed, context.chats));
        let tabs = listed.or_else(|| (idle_shown && !busy.contains(id)).then(Vec::new))?;
        Some(TabGroup {
            project_id: id.to_owned(),
            key: id.to_owned(),
            tabs,
            offset,
        })
    };
    order.enumerate().filter_map(group).collect()
}

/// Agents with a chat open, for the filter's choices.
pub fn open_providers(tabs: &[Arc<Tab>]) -> Vec<ProviderId> {
    let mut providers = Vec::new();
    for provider in tabs.iter().filter_map(|tab| tab.provider.as_ref()) {
        if !providers.contains(provider) {
            providers.push(provider.clone());
        }
    }
    providers
}

/// Keeps rows where they were while the user is pointing into the list: the ids in `previous` take back their old order
/// in the slots they hold in `fresh`, and ids new since then keep the slots `fresh` gave them.
pub fn hold_order(fresh: &[String], previous: &[String]) -> Vec<String> {
    let now: HashSet<&String> = fresh.iter().collect();
    let before: HashSet<&String> = previous.iter().collect();
    let mut kept = previous.iter().filter(|id| now.contains(id));
    fresh
        .iter()
        .map(|id| {
            if before.contains(id) {
                kept.next().unwrap_or(id)
            } else {
                id
            }
            .clone()
        })
        .collect()
}

/// Each project's chats in the order they were drawn.
pub type ListedOrder = HashMap<String, Vec<String>>;

pub fn listed_order(groups: &[TabGroup]) -> ListedOrder {
    groups
        .iter()
        .map(|group| {
            (
                group.key.clone(),
                group.tabs.iter().map(|tab| tab.id.clone()).collect(),
            )
        })
        .collect()
}

/// The groups with their chats put back in the order they were drawn in (see `hold_order`). Projects aren't held: they
/// only move when the user moves them.
pub fn hold_groups(groups: &[TabGroup], previous: &ListedOrder) -> Vec<TabGroup> {
    let hold = |group: &TabGroup| {
        let Some(before) = previous.get(&group.key) else {
            return group.clone();
        };
        let ids: Vec<String> = group.tabs.iter().map(|tab| tab.id.clone()).collect();
        let by_id: HashMap<&str, &Arc<Tab>> = group
            .tabs
            .iter()
            .map(|tab| (tab.id.as_str(), tab))
            .collect();
        let held = hold_order(&ids, before);
        let tabs = held
            .iter()
            .filter_map(|id| by_id.get(id.as_str()))
            .map(|tab| Arc::clone(tab))
            .collect();
        TabGroup {
            tabs,
            ..group.clone()
        }
    };
    groups.iter().map(hold).collect()
}
