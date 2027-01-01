//! `last-result.ts`: the two facts the chat list and the return summary tell about a chat's last turn.

use crate::timeline::Timeline;
use crate::turn_result::{Tests, file_count, items_result, last_turn};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastResult {
    pub files: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<Tests>,
}

/// What the last turn left behind, read once per state: the sidebar asks for it on every frame.
pub fn last_result(items: &Timeline) -> LastResult {
    *items.inner().last_result.get_or_init(|| {
        let result = items_result(last_turn(items));
        LastResult {
            files: result.files,
            tests: result.tests,
        }
    })
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultFact {
    pub text: String,
    pub bad: bool,
}

/// The one fact a chat's row has room for: a failed test run before the number of files.
pub fn result_fact(result: &LastResult) -> Option<ResultFact> {
    if result.tests == Some(Tests::Failed) {
        return Some(ResultFact {
            text: "Tests failed".to_owned(),
            bad: true,
        });
    }
    (result.files > 0).then(|| ResultFact {
        text: file_count(result.files),
        bad: false,
    })
}
