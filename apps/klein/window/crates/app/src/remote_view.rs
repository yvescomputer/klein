//! `remote-workspace.tsx`: another computer's folders and sessions as projects, chats and tabs, so the list, the start
//! page and the search draw them as they draw this computer's.

use std::collections::HashMap;
use std::sync::Arc;

use klein_model::items::{PermissionItem, Timeline, item};
use klein_model::shared::ipc::provider_label;
use klein_model::shelves::REMOTE_TAB_PREFIX;
use klein_model::state::{Tabs, cold_tab, sort_chats, sort_projects};
use klein_model::tab::Tab;
use klein_wire::{
    ChatSummary, PermissionKind, PermissionRequest, PersistedTab, Project, ProjectColor,
    RemoteSessionSummary, RemoteWorkspaceSnapshot,
};

pub const REMOTE_PROJECT_PREFIX: &str = "remote-proj:";
pub const REMOTE_CHAT_PREFIX: &str = "remote-chat:";

const COLORS: [ProjectColor; 7] = [
    ProjectColor::Blue,
    ProjectColor::Violet,
    ProjectColor::Teal,
    ProjectColor::Green,
    ProjectColor::Amber,
    ProjectColor::Rose,
    ProjectColor::Slate,
];

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RemoteView {
    pub projects: Arc<Vec<Project>>,
    pub chats: Arc<Vec<ChatSummary>>,
    /// The open tabs on this computer, and every other session of it that isn't archived.
    pub sidebar_tabs: Arc<Tabs>,
    /// Projects by their latest activity.
    pub project_order: Vec<String>,
    /// The session a row without a tab stands for.
    pub session_by_tab: HashMap<String, String>,
    /// The session a chat that isn't open stands for.
    pub session_by_chat: HashMap<String, String>,
    pub path_by_project: HashMap<String, String>,
}

fn folder_basename(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rsplit_once('/') {
        Some((_, name)) if !name.is_empty() => name,
        _ => trimmed,
    }
}

/// The same colour for a folder each time.
fn color_for(path: &str) -> ProjectColor {
    let hash = path
        .encode_utf16()
        .fold(2_166_136_261_u32 as i32, |hash, unit| {
            (hash ^ i32::from(unit)).wrapping_mul(16_777_619)
        });
    COLORS[hash.unsigned_abs() as usize % COLORS.len()].clone()
}

/// The projects by path, in the order they came up.
struct Folders<'a> {
    connection: &'a str,
    found: Vec<(String, Project)>,
    paths: HashMap<String, String>,
}

impl Folders<'_> {
    fn ensure(&mut self, path: &str, name: Option<&str>, activity: Option<f64>) -> Project {
        if let Some((_, project)) = self.found.iter_mut().find(|(known, _)| known == path) {
            if let Some(at) = activity.filter(|at| *at > project.last_opened_at) {
                project.last_opened_at = at;
            }
            return project.clone();
        }
        let id = format!("{REMOTE_PROJECT_PREFIX}{}:{path}", self.connection);
        let name = name.map(str::trim).filter(|name| !name.is_empty());
        let project = Project {
            id: id.clone(),
            path: path.to_owned(),
            name: name.unwrap_or_else(|| folder_basename(path)).to_owned(),
            color: color_for(path),
            connection_id: Some(self.connection.to_owned()),
            created_at: activity.unwrap_or(0.0),
            last_opened_at: activity.unwrap_or(0.0),
            ..Project::default()
        };
        self.found.push((path.to_owned(), project.clone()));
        self.paths.insert(id, path.to_owned());
        project
    }
}

const GENERAL: &str = "__general__";

/// A paired computer's live workspace in Klein's own shapes.
pub fn remote_workspace_view(
    connection_id: &str,
    workspace: Option<&RemoteWorkspaceSnapshot>,
    projects: &[Project],
    chats: &[ChatSummary],
    tabs: &[Arc<Tab>],
    chat_map: &HashMap<String, String>,
) -> RemoteView {
    let own_projects: Vec<&Project> = projects
        .iter()
        .filter(|project| project.connection_id.as_deref() == Some(connection_id))
        .collect();
    let own_chats: Vec<&ChatSummary> = chats
        .iter()
        .filter(|chat| chat.connection_id == connection_id)
        .collect();
    let own_tabs: Tabs = tabs
        .iter()
        .filter(|tab| tab.connection_id == connection_id)
        .cloned()
        .collect();
    let mut folders = Folders {
        connection: connection_id,
        found: Vec::new(),
        paths: HashMap::new(),
    };
    for project in &own_projects {
        match folders
            .found
            .iter_mut()
            .find(|(path, _)| *path == project.path)
        {
            Some((_, known)) => *known = (*project).clone(),
            None => folders
                .found
                .push((project.path.clone(), (*project).clone())),
        }
        folders
            .paths
            .insert(project.id.clone(), project.path.clone());
    }
    for folder in workspace.iter().flat_map(|workspace| &workspace.projects) {
        folders.ensure(&folder.path, Some(&folder.name), None);
    }
    let mut listed: Vec<ChatSummary> = own_chats.iter().map(|chat| (*chat).clone()).collect();
    let mut view = RemoteView::default();
    let mut rows: Tabs = own_tabs.clone();
    for session in workspace.iter().flat_map(|workspace| &workspace.sessions) {
        let mapped = own_chats
            .iter()
            .rfind(|chat| chat.hosted_session_id.as_ref() == Some(&session.session_id))
            .map(|chat| &chat.id)
            .or_else(|| chat_map.get(&format!("{connection_id}:{}", session.session_id)));
        let open = own_tabs
            .iter()
            .rfind(|tab| tab.session_id.as_ref() == Some(&session.session_id))
            .or_else(|| {
                let chat = mapped?;
                own_tabs
                    .iter()
                    .rfind(|tab| tab.chat_id.as_ref() == Some(chat))
            });
        let chat = |id: &String| own_chats.iter().find(|chat| chat.id == *id).copied();
        let adopted = mapped
            .and_then(chat)
            .or_else(|| open.and_then(|tab| tab.chat_id.as_ref()).and_then(chat));
        let summary = summary_of(connection_id, session, adopted, &own_projects, &mut folders);
        match listed.iter_mut().find(|chat| chat.id == summary.id) {
            Some(known) => *known = summary.clone(),
            None => listed.push(summary.clone()),
        }
        if open.is_some() {
            continue;
        }
        view.session_by_chat
            .insert(summary.id.clone(), session.session_id.clone());
        if summary.archived == Some(true) {
            continue;
        }
        let row = row_of(connection_id, session, &summary);
        view.session_by_tab
            .insert(row.id.clone(), session.session_id.clone());
        rows.push(Arc::new(row));
    }
    let projects: Vec<Project> = folders
        .found
        .into_iter()
        .map(|(_, project)| project)
        .collect();
    let projects = sort_projects(&projects);
    view.project_order = projects.iter().map(|project| project.id.clone()).collect();
    view.projects = Arc::new(projects);
    view.chats = Arc::new(sort_chats(&listed));
    view.sidebar_tabs = Arc::new(rows);
    view.path_by_project = folders.paths;
    view
}

fn summary_of(
    connection_id: &str,
    session: &RemoteSessionSummary,
    adopted: Option<&ChatSummary>,
    own_projects: &[&Project],
    folders: &mut Folders,
) -> ChatSummary {
    let trimmed = |text: &Option<String>| {
        let text = text.as_deref().map(str::trim);
        text.filter(|text| !text.is_empty()).map(str::to_owned)
    };
    let name = session.project_name.as_deref();
    let known = adopted.and_then(|chat| {
        own_projects
            .iter()
            .find(|entry| entry.id == chat.project_id)
    });
    let project = match known {
        Some(project) => Some(project.id.clone()),
        None => {
            trimmed(&session.cwd).map(|cwd| folders.ensure(&cwd, name, Some(session.updated_at)).id)
        }
    };
    let project_id = project.unwrap_or_else(|| {
        let id = format!("{REMOTE_PROJECT_PREFIX}{connection_id}:{GENERAL}");
        if !folders.found.iter().any(|(path, _)| path == GENERAL) {
            folders.found.push((
                GENERAL.to_owned(),
                Project {
                    id: id.clone(),
                    name: trimmed(&session.project_name).unwrap_or_else(|| "General".to_owned()),
                    color: ProjectColor::Slate,
                    connection_id: Some(connection_id.to_owned()),
                    created_at: session.created_at,
                    last_opened_at: session.updated_at,
                    ..Project::default()
                },
            ));
        }
        id
    });
    ChatSummary {
        id: adopted.map_or_else(
            || format!("{REMOTE_CHAT_PREFIX}{connection_id}:{}", session.session_id),
            |chat| chat.id.clone(),
        ),
        project_id,
        connection_id: connection_id.to_owned(),
        provider: session.provider.clone(),
        title: trimmed(&session.title)
            .or_else(|| adopted.map(|chat| chat.title.clone()))
            .filter(|title| !title.is_empty())
            .unwrap_or_else(|| format!("{} chat", provider_label(&session.provider))),
        model: session
            .model
            .clone()
            .or_else(|| adopted.and_then(|chat| chat.model.clone())),
        created_at: adopted.map_or(session.created_at, |chat| chat.created_at),
        updated_at: adopted
            .map_or(0.0, |chat| chat.updated_at)
            .max(session.updated_at),
        message_count: adopted.map_or(1.0, |chat| chat.message_count),
        pinned: session.pinned.filter(|pinned| *pinned),
        archived: (session.archived == Some(true)
            || adopted.is_some_and(|chat| chat.archived == Some(true)))
        .then_some(true),
        ..ChatSummary::default()
    }
}

fn row_of(connection_id: &str, session: &RemoteSessionSummary, chat: &ChatSummary) -> Tab {
    let id = format!("{REMOTE_TAB_PREFIX}{connection_id}:{}", session.session_id);
    let waiting = session.pending_permissions.unwrap_or(0.0) > 0.0;
    let base = cold_tab(
        &PersistedTab {
            id: id.clone(),
            project_id: chat.project_id.clone(),
            connection_id: connection_id.to_owned(),
            chat_id: Some(chat.id.clone()),
            provider: Some(session.provider.clone()),
            opened_at: Some(session.updated_at),
            pinned: session.pinned.filter(|pinned| *pinned),
            ..PersistedTab::default()
        },
        Some(chat),
    );
    let asks = || {
        let id = format!("{id}:perm");
        Timeline::new(vec![item(PermissionItem {
            id: id.clone(),
            request: PermissionRequest {
                id,
                kind: PermissionKind::Other,
                title: "Waiting for approval".to_owned(),
                ..PermissionRequest::default()
            },
            ..PermissionItem::default()
        })])
    };
    Tab {
        running: session.busy == Some(true) || waiting,
        items: if waiting { asks() } else { base.items.clone() },
        ..base
    }
}
