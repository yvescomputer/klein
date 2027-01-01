//! `loadFixture` of `app.tsx` and `fixture.ts`: a deterministic two-project workspace with no backend, for
//! `DEMO_FIXTURE=1`. `tools/generate.mjs` takes it from the TypeScript, so both windows show the same one.

use klein_wire::{ChatSummary, ConnectionInfo, GitStatus, Project, ProviderId};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

use crate::items::Timeline;
use crate::state::Tabs;
use crate::tab::Tab;

#[derive(Debug, Clone, PartialEq)]
pub struct Demo {
    pub home_dir: String,
    pub projects: Vec<Project>,
    pub chats: Vec<ChatSummary>,
    pub connections: Vec<ConnectionInfo>,
    pub tabs: Tabs,
    pub active_tab_id: String,
    pub git_status: GitStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    home_dir: String,
    projects: Vec<Project>,
    chats: Vec<ChatSummary>,
    connections: Vec<ConnectionInfo>,
    tabs: Vec<Tab>,
    active_tab_id: String,
    git_status: GitStatus,
    workflows: HashMap<String, Workflow>,
}

/// `workflowFixture`: what the first chat is instead, with a run of many agents under way.
#[derive(Deserialize)]
struct Workflow {
    provider: ProviderId,
    title: String,
    items: Timeline,
}

/// The demo's oldest chat is four days old; a number this near its base is a time.
const NEAR: f64 = 30.0 * crate::time::DAY;

fn shift(value: &mut Value, base: f64, by: f64) {
    match value {
        Value::Number(number) => {
            if let Some(at) = number.as_f64().filter(|at| (at - base).abs() < NEAR) {
                *value = (at + by).into();
            }
        }
        Value::Array(entries) => entries.iter_mut().for_each(|entry| shift(entry, base, by)),
        Value::Object(entries) => entries
            .values_mut()
            .for_each(|entry| shift(entry, base, by)),
        _ => {}
    }
}

/// The workspace as it is at `now`: its times are relative, so "24m ago" stays true whenever it is run.
pub fn load(now: f64) -> Demo {
    load_with(now, None)
}

/// The same with the run that `DEMO_WORKFLOW` names in its first chat: claude, codex or antigravity.
pub fn load_with(now: f64, workflow: Option<&str>) -> Demo {
    let mut saved: Value =
        serde_json::from_str(include_str!("data/demo.json")).expect("the demo this crate ships");
    let base = saved["base"].as_f64().expect("the demo has a base");
    shift(&mut saved, base, now - base);
    let mut saved: Saved =
        serde_json::from_value(saved).expect("the demo reads as the window's own types");
    if let Some(run) = workflow.and_then(|name| saved.workflows.remove(name)) {
        let first = &mut saved.tabs[0];
        (first.provider, first.title, first.items) = (Some(run.provider), run.title, run.items);
    }
    Demo {
        home_dir: saved.home_dir,
        projects: saved.projects,
        chats: saved.chats,
        connections: saved.connections,
        tabs: saved.tabs.into_iter().map(Arc::new).collect(),
        active_tab_id: saved.active_tab_id,
        git_status: saved.git_status,
    }
}
