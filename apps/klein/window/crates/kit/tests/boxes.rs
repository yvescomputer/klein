//! Every box of the menus, dialogs and settings controls is where Electron has it. `boxes.json` is cut from what Chromium
//! laid out, in a window of 1440 by 900 showing made-up chats.

mod scenes;

use hayai::testing::{Found, TestApp};
use serde_json::Value;

/// Rounding to whole pixels happens in different places; half a point is a pixel at 2x.
const NEAR: f32 = 0.55;

fn check(scene: &str) -> Vec<String> {
    let all: Value = serde_json::from_str(include_str!("boxes.json")).unwrap();
    let build = scenes::ALL.iter().find(|s| s.0 == scene).unwrap().1;
    let mut app: TestApp = scenes::window(true, 1440, 900, 2.0, build);
    scenes::unfold(&mut app);
    let here: Vec<Found> = app.elements();
    let mut off = vec![];
    for e in all[scene].as_array().unwrap() {
        let b: Vec<f32> = e["box"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap() as f32).collect();
        let class = e["class"].as_str().unwrap();
        // Nothing is drawn for them: they only hold others.
        if b[2] <= 1.0 || b[3] <= 0.0 || ["menu-item-hint", "section-destination", "workspace-content settings-content", "settings-section"].contains(&class) && e.get("text").is_none() {
            continue;
        }
        let text = e["text"].as_str();
        // Of text, where its lines are matters: a box may go on beyond them.
        let miss = |f: &Found| {
            let d = [f.bounds.x - b[0], f.bounds.y - b[1], f.bounds.w - b[2], f.bounds.h - b[3]];
            let wraps = ["settings-label", "row-more"].contains(&class) || text.is_some() && f.text.is_some();
            if wraps { d[0].abs().max(d[1].abs()).max(d[3].abs()) } else { d.iter().fold(0.0, |a: f32, d| a.max(d.abs())) }
        };
        let fits = |f: &&Found| text.is_none_or(|t| f.text.as_deref() == Some(t) || f.name.contains(t));
        let best = here.iter().filter(fits).map(|f| (miss(f), f)).min_by(|a, b| a.0.total_cmp(&b.0));
        match best {
            Some((m, _)) if m <= NEAR => {}
            Some((_, f)) => off.push(format!("{scene}: {class} {:?} is at {:?}, not {b:?}", text.unwrap_or_default(), [f.bounds.x, f.bounds.y, f.bounds.w, f.bounds.h])),
            None => off.push(format!("{scene}: {class} {:?} is missing", text.unwrap_or_default())),
        }
    }
    if !off.is_empty() && std::env::var_os("TREE").is_some() {
        println!("{}", app.tree());
    }
    off
}
fn fits(scene: &str) {
    let off = check(scene);
    assert!(off.is_empty(), "{}", off.join("\n"));
}

#[test]
fn chat_menu() {
    fits("menu");
}
#[test]
fn menu_of_choices() {
    fits("sort");
}
#[test]
fn dialog_with_a_field() {
    fits("rename");
}
#[test]
fn dialog_with_a_head() {
    fits("worktrees");
}
#[test]
fn choice_menu() {
    fits("permission");
}
#[test]
fn choice_menu_with_search_and_tabs() {
    fits("model");
}
#[test]
fn settings() {
    fits("settings");
}
