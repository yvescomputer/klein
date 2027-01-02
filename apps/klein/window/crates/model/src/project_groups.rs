//! `project-groups.ts`: one folder cloned on this computer and on a server is one group of tabs. The sidebar, collapsing
//! and pinning all go by the family's head (`shared/project_families.rs`), while each tab keeps its own project, the
//! folder on the machine it runs on. The app hands over its projects as they change; everything that groups tabs asks
//! `group_of`.

use klein_wire::Project;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, PoisonError, RwLock};

use crate::shared::project_families::project_families;

static HEADS: LazyLock<RwLock<Arc<HashMap<String, String>>>> = LazyLock::new(RwLock::default);

/// The window's projects, as they are now.
pub fn set_grouped_projects(projects: &[Project]) {
    *HEADS.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(project_families(projects));
}

/// The families in effect, member to head.
pub fn project_groups() -> Arc<HashMap<String, String>> {
    Arc::clone(&HEADS.read().unwrap_or_else(PoisonError::into_inner))
}

/// The project whose group a project's chats are listed in: itself, unless it is one of a family.
pub fn group_of(project_id: &str) -> String {
    project_groups()
        .get(project_id)
        .map_or(project_id, |head| head)
        .to_owned()
}
