//! Runs of many agents: the demo's three, and what is shown of one. What `test/workflows.test.tsx` asks is in
//! `tests/recorded.rs`, and runs made up at random are in `tests/timeline_cases.rs`.

use klein_model::demo;
use klein_model::items::{Item, SubagentItem, Timeline, TimelineItem};
use klein_model::timeline::apply_event;
use klein_model::workflows::*;
use klein_wire::{AgentEvent, ProviderId};
use serde_json::{Value, json};
use std::sync::Arc;

const NOW: f64 = 1_772_000_000_000.0;

fn demo_run(name: &str) -> (demo::Demo, Item) {
    let demo = demo::load_with(NOW, Some(name));
    let run = list_workflows(&demo.tabs[0].items)
        .pop()
        .expect("the demo has a run");
    (demo, run)
}

fn told(items: &Timeline, event: Value) -> Timeline {
    let mut whole = json!({ "provider": "claude", "sessionId": "s", "timestamp": 0 });
    let fields = event.as_object().unwrap().clone();
    whole.as_object_mut().unwrap().extend(fields);
    let event: AgentEvent = serde_json::from_value(whole).unwrap();
    apply_event(items, &event)
}

#[test]
fn the_demo_has_a_run_of_each_kind() {
    for (name, provider, word, title) in [
        (
            "claude",
            ProviderId::Claude,
            "Workflow",
            "Review the sync engine",
        ),
        ("codex", ProviderId::Codex, "Ultra", "Ultra"),
        (
            "antigravity",
            ProviderId::Antigravity,
            "Swarm",
            "Port the notebook exporter",
        ),
    ] {
        let (demo, item) = demo_run(name);
        let run = item.subagent().unwrap();
        let info = workflow_of(&item).unwrap();
        assert_eq!(demo.tabs[0].provider.as_ref(), Some(&provider));
        assert_eq!(workflow_provider(info), provider);
        assert_eq!(
            (workflow_word(info), run_title(run, info).as_str()),
            (word, title)
        );
    }
    // Any other name, or none, is the demo without one.
    let plain = demo::load_with(NOW, Some("pi"));
    assert!(list_workflows(&plain.tabs[0].items).is_empty());
    assert_eq!(plain.tabs, demo::load(NOW).tabs);
}

#[test]
fn says_how_it_stands_with_each() {
    let (_, item) = demo_run("antigravity");
    let run = item.subagent().unwrap();
    assert_eq!(workflow_summary(run), "1 done, 3 running, 1 waiting");
    assert_eq!(workflow_progress(run), "1 of 5 finished");
    let failed = demo_run("codex").1;
    assert_eq!(
        workflow_summary(failed.subagent().unwrap()),
        "2 done, 1 failed, 2 running"
    );
    let shown = |picked| shown_agent(run, picked).map(|agent| agent.sub_id.as_str());
    assert_eq!(shown(None), Some("fixture-run:1"));
    assert_eq!(shown(Some("fixture-run:0")), Some("fixture-run:0"));
    // An agent that is gone is no reason to show nothing.
    assert_eq!(shown(Some("gone")), Some("fixture-run:1"));
}

#[test]
fn shows_the_latest_run_until_another_is_picked() {
    let first = demo_run("claude").1;
    let second = SubagentItem {
        sub_id: "second".to_owned(),
        ..demo_run("codex").1.subagent().unwrap().clone()
    };
    let runs = [first, Arc::new(TimelineItem::from(second))];
    let shown = |run: Option<&str>| {
        let pick = run.map(|run| WorkflowPick {
            run: run.to_owned(),
            agent: None,
        });
        let run = shown_run(&runs, pick.as_ref()).unwrap();
        run.subagent().unwrap().sub_id.clone()
    };
    assert_eq!(shown(None), "second");
    assert_eq!(shown(Some("fixture-run")), "fixture-run");
    assert_eq!(shown(Some("another chat's")), "second");
    assert!(shown_run(&[], None).is_none());
}

#[test]
fn a_board_keeps_its_last_posts() {
    let run = json!({ "id": "run", "native": true, "workflow": { "type": "swarm" } });
    let mut items = told(
        &Timeline::default(),
        json!({ "type": "subagent.started", "subagent": run }),
    );
    for at in 0..510 {
        items = told(
            &items,
            json!({ "type": "workflow.message", "subagentId": "run", "author": "@a", "text": format!("{at}"), "at": at }),
        );
    }
    let posts = items[0].subagent().unwrap().posts.as_ref().unwrap();
    assert_eq!(
        (
            posts.len(),
            posts[0].text.as_str(),
            posts[499].text.as_str()
        ),
        (500, "10", "509")
    );
}
