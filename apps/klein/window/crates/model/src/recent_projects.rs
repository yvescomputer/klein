//! `recent-projects.ts`: the projects in the order New chat offers them.

use klein_wire::{ChatSummary, ConnectionInfo, ConnectionStatus, Project};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::project_groups::group_of;
use crate::shared::ipc::NO_PROJECT;
use crate::tab::Tab;

/// When the user last used each project: the last time they stayed on one of its chats. A chat they never opened here
/// counts when something was last said in it, unless an agent started it. `last_opened_at` can't say on its own: it moves
/// whenever a chat's agent starts, also at launch and for another agent. New-chat pages don't count, or stepping through
/// projects would reorder them.
fn last_used<'a>(
    tabs: &'a [Arc<Tab>],
    chats: &'a [ChatSummary],
    active_tab_id: Option<&str>,
) -> HashMap<&'a str, f64> {
    let mut used: HashMap<&str, f64> = HashMap::new();
    let mut note = |project: &'a str, at: f64| {
        let known = used.entry(project).or_insert(f64::NEG_INFINITY);
        *known = known.max(at);
    };
    let mut visited = HashSet::new();
    for tab in tabs {
        let at = if Some(tab.id.as_str()) == active_tab_id {
            Some(f64::INFINITY)
        } else {
            tab.opened_at
        };
        if let (Some(chat), Some(at)) = (&tab.chat_id, at) {
            note(&tab.project_id, at);
            visited.insert(chat);
        }
    }
    for chat in chats {
        if !visited.contains(&chat.id) && chat.started_by.is_none() && chat.spawned_from.is_none() {
            note(&chat.project_id, chat.updated_at);
        }
    }
    used
}

/// Projects by when the user last used them, then, for those without chats, by when the folder was opened.
pub fn recent_projects(
    projects: &[Project],
    tabs: &[Arc<Tab>],
    chats: &[ChatSummary],
    active_tab_id: Option<&str>,
) -> Vec<Project> {
    let used = last_used(tabs, chats, active_tab_id);
    let at = |project: &Project| {
        used.get(project.id.as_str())
            .copied()
            .unwrap_or(project.last_opened_at)
    };
    let mut sorted = projects.to_vec();
    sorted.sort_by(|a, b| at(b).total_cmp(&at(a)));
    sorted
}

/// Where New chat goes, in order: `recent` without projects on servers that were removed or refuse this computer, one
/// folder for each project cloned on several machines, then no project.
pub fn new_chat_order(recent: &[Project], connections: &[ConnectionInfo]) -> Vec<String> {
    let usable = |id: &String| {
        connections.iter().any(|entry| {
            entry.id == *id
                && !matches!(
                    entry.status,
                    ConnectionStatus::Blocked | ConnectionStatus::Closed
                )
        })
    };
    let mut seen = HashSet::new();
    let reachable = recent
        .iter()
        .filter(|project| project.connection_id.as_ref().is_none_or(usable));
    let first = reachable.filter(|project| seen.insert(group_of(&project.id)));
    first
        .map(|project| project.id.clone())
        .chain([NO_PROJECT.to_owned()])
        .collect()
}

/// The one after a project, round to the first again; the first when it isn't in the order.
pub fn next_in_order<'a>(order: &'a [String], project_id: &str) -> Option<&'a String> {
    let group = group_of(project_id);
    let next = order
        .iter()
        .position(|id| group_of(id) == group)
        .map_or(0, |at| at + 1);
    order.get(next).or(order.first())
}
