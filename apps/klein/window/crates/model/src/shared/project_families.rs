//! `shared/project-families.ts`.

use klein_wire::{Project, RepoIdentity};
use std::collections::HashMap;

/// The folder's own name: the last part of its path, on either kind of machine.
pub fn folder_name(path: &str) -> String {
    path.split(['/', '\\'])
        .rfind(|part| !part.is_empty())
        .unwrap_or(path)
        .to_lowercase()
}

/// Clones of one repository: a remote in common, or the same first commit.
pub fn same_repo(a: &RepoIdentity, b: &RepoIdentity) -> bool {
    a.remotes.iter().any(|remote| b.remotes.contains(remote))
        || a.roots.iter().any(|root| b.roots.contains(root))
}

/// Projects that are one folder on several machines: the same folder name and a clone of the same repository, at most
/// one per machine. Each such member maps to the family's head, the one the sidebar shows: the folder on this computer,
/// else the one opened last. Projects on their own are left out.
pub fn project_families(projects: &[Project]) -> HashMap<String, String> {
    let mut order: Vec<&Project> = projects.iter().collect();
    order.sort_by(|a, b| {
        (a.connection_id.is_some().cmp(&b.connection_id.is_some()))
            .then(b.last_opened_at.total_cmp(&a.last_opened_at))
            .then(a.created_at.total_cmp(&b.created_at))
    });
    let mut families: Vec<Vec<&Project>> = Vec::new();
    for project in order {
        let Some(repo) = &project.repo else { continue };
        let name = folder_name(&project.path);
        let family = families.iter_mut().find(|members| {
            folder_name(&members[0].path) == name
                && !members
                    .iter()
                    .any(|member| member.connection_id == project.connection_id)
                && members.iter().any(|member| {
                    member
                        .repo
                        .as_ref()
                        .is_some_and(|theirs| same_repo(theirs, repo))
                })
        });
        match family {
            Some(family) => family.push(project),
            None => families.push(vec![project]),
        }
    }
    let shared = families.iter().filter(|members| members.len() > 1);
    shared
        .flat_map(|members| {
            members
                .iter()
                .map(|member| (member.id.clone(), members[0].id.clone()))
        })
        .collect()
}

/// The project on `connection_id` (`None`: this computer) in `project_id`'s family.
pub fn family_member_on<'a>(
    projects: &'a [Project],
    families: &HashMap<String, String>,
    project_id: &str,
    connection_id: Option<&str>,
) -> Option<&'a Project> {
    let head = families.get(project_id)?;
    projects.iter().find(|project| {
        families.get(&project.id) == Some(head) && project.connection_id.as_deref() == connection_id
    })
}
