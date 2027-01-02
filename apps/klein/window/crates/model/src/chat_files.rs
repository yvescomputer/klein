//! `chat-files.ts`: the files a chat's turns changed.

use indexmap::IndexMap;
use klein_wire::FileDiffStatus;
use serde::Serialize;

use crate::items::{Item, TimelineItem};

/// One file a chat's turns changed, summed over every turn that touched it.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatFile {
    pub path: String,
    /// `Added` when the chat created it, whatever later turns did to it.
    pub status: FileDiffStatus,
    pub additions: f64,
    pub deletions: f64,
}

/// Every file the chat's changes cards list, newest touch first. A file the chat created stays `Added` through later
/// edits, and one it created and then deleted drops out. Reverted turns count for nothing.
pub fn chat_files(items: &[Item]) -> Vec<ChatFile> {
    let mut files: IndexMap<&str, ChatFile> = IndexMap::new();
    for item in items {
        let TimelineItem::Changes(changes) = &**item else {
            continue;
        };
        if changes.reverted == Some(true) {
            continue;
        }
        for file in &changes.files {
            let before = files.shift_remove(file.path.as_str());
            let created = before
                .as_ref()
                .is_some_and(|before| before.status == FileDiffStatus::Added);
            if created && file.status == FileDiffStatus::Deleted {
                continue;
            }
            let (additions, deletions) =
                before.map_or((0.0, 0.0), |before| (before.additions, before.deletions));
            files.insert(
                &file.path,
                ChatFile {
                    path: file.path.clone(),
                    status: if created {
                        FileDiffStatus::Added
                    } else {
                        file.status.clone()
                    },
                    additions: additions + file.additions,
                    deletions: deletions + file.deletions,
                },
            );
        }
    }
    files.into_values().rev().collect()
}
