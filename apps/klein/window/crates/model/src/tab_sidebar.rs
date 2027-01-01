//! `tab-sidebar.ts`: what the chat list says about a chat's branch, and its filter menu.

use indexmap::IndexMap;
use klein_wire::{
    BranchInfo, ChatFilter, ChatSummary, DirTarget, PrState, Project, ProviderId, TabStatus,
};
use std::collections::HashMap;
use std::sync::Arc;

use crate::js;
use crate::project_groups::group_of;
use crate::shared::ipc::{NO_PROJECT, provider_label};
use crate::tab::Tab;

fn pr_label(state: &PrState) -> &str {
    match state {
        PrState::None => "",
        PrState::Pending => "checks running",
        other => other.as_str(),
    }
}

pub fn describe_branch(info: &BranchInfo) -> String {
    let mut name = info.branch.clone();
    if info.pr != PrState::None {
        let number = info
            .pr_number
            .map_or_else(String::new, |number| format!(" #{}", js::number(number)));
        name = format!("{name} \u{b7} PR{number} {}", pr_label(&info.pr));
    }
    let checks = info
        .checks
        .iter()
        .flatten()
        .filter(|check| check.state.as_str() != "passed");
    let notable: Vec<&str> = checks.map(|check| check.name.as_str()).take(4).collect();
    if notable.is_empty() {
        name
    } else {
        format!("{name} \u{b7} {}", notable.join(", "))
    }
}

/// Whether a chat's row wears its folder's branch badge. A worktree chat has its own branch. Chats in the project folder
/// share one checkout, so its PR is only badged on those whose last turn was on that branch, not on every chat in the
/// project (nor on a draft).
pub fn shows_branch(tab: &Tab, chat: Option<&ChatSummary>, branch: &BranchInfo) -> bool {
    tab.worktree.is_some()
        || (branch.pr != PrState::None
            && chat.and_then(|chat| chat.branch.as_ref()) == Some(&branch.branch))
}

/// Chats in the project folder share its branch; a worktree chat has its own.
pub fn branch_key(tab: &Tab) -> String {
    let own = tab.execution.as_ref().map(|execution| &execution.cwd);
    let own = own.or(tab.worktree.as_ref().map(|worktree| &worktree.path));
    own.cloned()
        .unwrap_or_else(|| format!("project:{}", tab.project_id))
}

/// What to ask to learn about each folder the chats work in, by `branch_key`.
pub fn branch_targets(tabs: &[Arc<Tab>]) -> IndexMap<String, DirTarget> {
    let mut targets = IndexMap::new();
    for tab in tabs
        .iter()
        .filter(|tab| tab.local && tab.project_id != NO_PROJECT && tab.status != TabStatus::Draft)
    {
        let own = tab.execution.is_some() || tab.worktree.is_some();
        targets.entry(branch_key(tab)).or_insert_with(|| DirTarget {
            project_id: tab.project_id.clone(),
            chat_id: tab.chat_id.clone().filter(|chat| own && !chat.is_empty()),
        });
    }
    targets
}

/// The chats with a turn running, each with its folder.
pub type RunningFolders = HashMap<String, String>;

pub fn running_folders(tabs: &[Arc<Tab>]) -> RunningFolders {
    tabs.iter()
        .filter(|tab| tab.running)
        .map(|tab| (tab.id.clone(), branch_key(tab)))
        .collect()
}

/// The folders where a turn started or ended: that's when an agent may have pushed or opened a PR.
pub fn turned_folders(before: &RunningFolders, now: &RunningFolders) -> Vec<String> {
    let started = now.iter().filter(|(id, _)| !before.contains_key(*id));
    let ended = before.iter().filter(|(id, _)| !now.contains_key(*id));
    let mut folders: Vec<String> = started
        .chain(ended)
        .map(|(_, folder)| folder.clone())
        .collect();
    folders.sort();
    folders.dedup();
    folders
}

/// One choice of the Agent part of the filter menu: its label, whether it is on, and the filter it sets.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentChoiceEntry {
    pub label: String,
    pub checked: bool,
    pub filter: ChatFilter,
}

/// Which agent's chats to list. Only worth asking with more than one to choose from (or one chosen before); empty
/// otherwise.
pub fn agent_menu(filter: &ChatFilter, providers: &[ProviderId]) -> Vec<AgentChoiceEntry> {
    if providers.len() < 2 && filter.provider.is_none() {
        return Vec::new();
    }
    let choice = |provider: Option<&ProviderId>| AgentChoiceEntry {
        label: provider
            .map_or("Any agent", |provider| provider_label(provider))
            .to_owned(),
        checked: filter.provider.as_ref() == provider,
        filter: ChatFilter {
            provider: provider.cloned(),
            ..filter.clone()
        },
    };
    let mut agents: Vec<&ProviderId> = Vec::new();
    for provider in providers.iter().chain(&filter.provider) {
        if !agents.contains(&provider) {
            agents.push(provider);
        }
    }
    std::iter::once(None)
        .chain(agents.into_iter().map(Some))
        .map(choice)
        .collect()
}

/// The group's folder, and where else it is cloned. `server` names a connection.
pub fn group_title(
    project: Option<&Project>,
    projects: &[Project],
    server: impl Fn(Option<&str>) -> Option<String>,
) -> String {
    let Some(project) = project else {
        return "Project".to_owned();
    };
    let others: Vec<&Project> = projects
        .iter()
        .filter(|entry| entry.id != project.id && group_of(&entry.id) == project.id)
        .collect();
    if others.is_empty() {
        return project.path.clone();
    }
    let line = |member: &Project| {
        let place =
            server(member.connection_id.as_deref()).unwrap_or_else(|| "this computer".to_owned());
        format!("{} ({place})", member.path)
    };
    std::iter::once(project)
        .chain(others)
        .map(line)
        .collect::<Vec<_>>()
        .join("\n")
}
