//! Commands agents ran on other computers: what they print, and what they changed there.

mod common;
use common::*;
use hayai::*;
use klein_wire::{FakeBridge, Payload, WireError};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

const PATCH: &str = "@@ -1,3 +1,4 @@\n import { a } from \"./a\";\n-const wait = 10;\n+const wait = 20;\n+const tries = 3;\n export { a };\n";

fn summary(status: &str, more: Value) -> Value {
    with(json!({ "id": "j1", "cwd": "/srv/atlas-1", "executable": "cargo", "status": status, "startedAt": ago(3.0), "artifacts": [] }), more)
}
fn result(status: &str, output: &str, more: Value) -> Value {
    with(summary(status, more), json!({ "output": output, "truncated": false }))
}
fn done() -> Value {
    summary("completed", json!({ "endedAt": ago(1.5), "exitCode": 0, "artifacts": ["report.html"] }))
}
fn job(more: Value) -> Value {
    with(json!({ "id": "j1", "connectionId": "s1", "projectId": "p1", "chatId": "c1", "startedAt": ago(3.0) }), more)
}
fn link(more: Value) -> Value {
    with(json!({
        "id": "w1", "connectionId": "s1", "projectId": "p1", "origin": "local", "originCwd": "/home/you/atlas", "bytes": 1, "omitted": 0, "label": "atlas",
        "workspace": { "id": "w1", "cwd": "/srv/atlas-1", "branch": "klein/atlas-1", "base": "b", "tree": "t", "createdAt": ago(4.0) },
    }), more)
}
fn review(more: Value) -> Value {
    with(json!({
        "from": "f", "to": "t", "files": ["src/retry.ts", "src/new.ts"], "conflicts": [], "patch": PATCH, "truncated": false,
        "rows": [
            { "path": "src/retry.ts", "status": "modified", "additions": 2, "deletions": 1, "patch": PATCH }, { "path": "src/new.ts", "status": "added", "additions": 4, "deletions": 0, "patch": "", "binary": true },
            { "path": "gone.ts", "status": "deleted", "additions": 0, "deletions": 9, "patch": "" },
        ],
    }), more)
}

type Answers = Arc<Mutex<std::collections::HashMap<String, Result<Value, String>>>>;
/// The answers of `machines:call`, which a test may change on the way.
fn host(jobs: &[Value], links: &[Value]) -> (FakeBridge, Answers) {
    let all = [local(), server("s1", "workshop", "connected")];
    let snapshot = with(machines(&all), json!({ "jobs": jobs, "workspaces": links }));
    let answers: Answers = Arc::default();
    {
        let mut a = answers.lock().unwrap();
        a.insert("snapshot".into(), Ok(snapshot.clone()));
        a.insert("refresh".into(), Ok(snapshot));
    }
    let (s, from) = (service(&all, json!({})), answers.clone());
    s.answer_with("machines:call", move |args| {
        let of = args.values[0].as_str().unwrap();
        match from.lock().unwrap().get(of) {
            Some(Ok(v)) => Ok(Payload::of(v)),
            Some(Err(e)) => Err(WireError::Service(e.clone())),
            None => Err(WireError::Service(format!("no answer for {of}"))),
        }
    });
    (s, answers)
}
fn says(a: &Answers, of: &str, v: Result<Value, &str>) {
    a.lock().unwrap().insert(of.into(), v.map_err(str::to_owned));
}
fn open(s: FakeBridge) -> World {
    let mut w = World::new(s, (900.0, 900.0), |_| col());
    w.app.remote_job.set(Some("j1".into()));
    w.go(500);
    w
}
fn asked(w: &World, what: &str) -> Vec<Value> {
    w.service.heard_on("machines:call").into_iter().filter(|a| a[0] == what).map(|a| a[1].clone()).collect()
}

#[test]
fn output_comes_in_until_it_is_stopped() {
    let (s, a) = host(&[job(json!({ "summary": summary("running", json!({})) }))], &[]);
    says(&a, "job", Ok(result("running", "", json!({}))));
    let mut w = open(s);
    assert_eq!(w.modals(), 1);
    w.must_say("cargo on workshop");
    w.must_say("No output yet");
    says(&a, "job", Ok(result("running", "Compiling atlas\n", json!({}))));
    w.go(400);
    w.must_say("Compiling atlas");
    w.window.assert_accessible();
    says(&a, "job", Ok(result("canceled", "Compiling atlas\n", json!({ "endedAt": ago(0.0) }))));
    w.press("Stop command");
    assert!(asked(&w, "job").iter().any(|p| p["cancel"] == true));
    w.must_say("canceled");
    assert!(!w.has(Role::Button, "Stop command"));
    let heard = asked(&w, "job").len();
    w.go(5000);
    assert_eq!(asked(&w, "job").len(), heard, "it ended, so it is not asked for again");
    w.window.key(Key::Escape);
    w.go(400);
    assert_eq!((w.modals(), w.app.remote_job.peek()), (0, None));
}

#[test]
fn a_computer_that_doesnt_answer_is_asked_again() {
    let (s, a) = host(&[job(json!({ "summary": summary("running", json!({})) }))], &[]);
    says(&a, "job", Err("workshop is offline."));
    let mut w = open(s);
    w.must_say("workshop is offline.");
    says(&a, "job", Ok(result("running", "back", json!({}))));
    w.go(4500);
    w.must_say("back");
    assert!(!w.says("workshop is offline."));
}

#[test]
fn what_it_made_is_saved_here() {
    let (s, a) = host(&[job(json!({ "summary": done() }))], &[]);
    says(&a, "job", Ok(with(done(), json!({ "output": "ok", "truncated": true }))));
    says(&a, "artifact", Ok(json!("/home/you/Downloads/report.html")));
    let mut w = open(s);
    w.must_say("… earlier output omitted");
    w.must_say("Exit 0");
    w.press("report.html");
    w.must_say("Saved /home/you/Downloads/report.html");
    says(&a, "artifact", Err("It is gone there."));
    w.press("report.html");
    assert!(w.has(Role::Alert, "It is gone there."), "{:?}", w.names(Role::Alert));
}

fn changed(more: Value, l: Value) -> (World, Answers) {
    let (s, a) = host(&[job(json!({ "summary": done(), "workspaceId": "w1" }))], &[link(l)]);
    says(&a, "job", Ok(with(done(), json!({ "output": "ok", "truncated": false }))));
    says(&a, "review", Ok(review(more)));
    let mut w = open(s);
    w.press("Review its changes");
    (w, a)
}

#[test]
fn changes_are_looked_at_applied_and_undone() {
    let (mut w, a) = changed(json!({}), json!({ "undo": { "from": "a", "to": "b" } }));
    w.must_say("3 changed files");
    w.must_say("klein/atlas-1");
    w.window.assert_accessible();
    assert!(w.window.semantics(w.el(Role::Button, "gone.ts\u{2212}9")).disabled, "nothing of it to see");
    w.press("src/new.ts new +4");
    w.must_say("Binary file changed.");
    w.press("src/retry.ts+2\u{2212}1");
    w.must_say("const wait = 20;");

    says(&a, "apply", Ok(review(json!({}))));
    w.press("Apply here");
    assert_eq!(asked(&w, "apply")[0], json!({ "id": "w1", "from": "f", "to": "t", "undo": false }));
    w.must_say("Applied to /home/you/atlas.");
    w.press("Undo");
    assert_eq!(asked(&w, "apply")[1], json!({ "id": "w1", "from": "a", "to": "b", "undo": true }));
    w.must_say("Undone.");
    says(&a, "apply", Ok(review(json!({ "conflicts": ["src/retry.ts"] }))));
    w.press("Apply here");
    assert!(w.has(Role::Alert, "Local changes overlap in src/retry.ts"), "{:?}", w.names(Role::Alert));
}

#[test]
fn what_overlaps_cant_be_applied() {
    let (w, _) = changed(json!({ "conflicts": ["src/retry.ts"], "commits": ["a1b2c3d Retry three times"] }), json!({}));
    assert!(w.window.semantics(w.el(Role::Button, "Apply here")).disabled);
    w.must_say("a1b2c3d Retry three times");
}

#[test]
fn nothing_changed_and_nothing_to_compare() {
    let (mut w, a) = changed(json!({ "files": [], "rows": [], "patch": "" }), json!({}));
    assert!(!w.has(Role::Button, "Apply here"));
    says(&a, "review", Err("The folder is gone there."));
    w.press("Refresh");
    w.must_say("The folder is gone there.");
    w.window.assert_accessible();
}

#[test]
fn a_worktree_is_thrown_away() {
    let (mut w, a) = changed(json!({}), json!({}));
    w.press("Remove worktree…");
    w.must_say("Deletes the files and any changes you didn’t apply in /srv/atlas-1. The original folder is untouched.");
    assert_eq!(w.modals(), 2);
    says(&a, "discard", Ok(json!(null)));
    w.press("Remove");
    assert_eq!(asked(&w, "discard")[0]["id"], "w1");
    assert!(!w.says("3 changed files"));
}

#[test]
fn files_like_secrets_wait_for_an_answer() {
    let (s, a) = host(&[job(json!({ "summary": summary("failed", json!({ "exitCode": 101, "endedAt": ago(1.0) })), "workspaceId": "w1" }))], &[link(json!({ "withheld": { "cwd": "/home/you/atlas", "files": [".env"] } }))]);
    says(&a, "job", Ok(result("failed", "", json!({ "exitCode": 101 }))));
    let w = open(s);
    w.must_say("No output");
    w.must_say(".env");
    assert!(w.has(Role::Button, "Send") && w.has(Role::Button, "Don’t send"), "{:?}", w.names(Role::Button));
}

#[test]
fn a_command_that_never_ran_or_is_forgotten() {
    let (s, _) = host(&[job(json!({ "error": "The computer went offline." }))], &[]);
    let w = open(s);
    assert!(w.has(Role::Alert, "The computer went offline."), "{:?}", w.names(Role::Alert));
    w.must_say("Command on workshop");
    drop(w);
    let w = open(host(&[], &[]).0);
    w.must_say("Klein no longer has this command.");
}

#[test]
fn the_chat_lists_its_own() {
    let jobs = [job(json!({ "summary": done() })), with(job(json!({ "error": "no" })), json!({ "id": "j2" })), with(job(json!({})), json!({ "id": "j3", "chatId": "c2" }))];
    let (s, a) = host(&jobs, &[]);
    says(&a, "job", Ok(with(done(), json!({ "output": "ok", "truncated": false }))));
    let mut w = World::new(s, (900.0, 700.0), |app| klein_machines::remote_jobs(app, Some("c1".to_owned()), || ()));
    w.app.load_machines();
    w.go(100);
    let all = w.names(Role::Button);
    assert_eq!(all.len(), 2, "{all:?}");
    w.press(&all[0]);
    assert_eq!(w.app.remote_job.peek().as_deref(), Some("j1"));
    w.must_say("cargo on workshop");
}

#[test]
fn the_side_panel_has_the_same_changes() {
    let (s, a) = host(&[], &[link(json!({}))]);
    says(&a, "review", Ok(review(json!({}))));
    let mut w = World::new(s, (720.0, 520.0), |app| klein_machines::worktree_changes(app, "w1", 0u32));
    w.go(200);
    w.must_say("3 changed files");
    assert!(!w.has(Role::Button, "Remove worktree…"), "a chat works in it");
    w.window.assert_accessible();
}
