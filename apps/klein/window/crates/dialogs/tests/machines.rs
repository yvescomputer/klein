//! Moving a chat, and a command on another computer.
mod common;
use common::*;
use hayai::*;
use klein_dialogs::Parts;
use klein_wire::{Payload, WireError};
use serde_json::{Value, json};
use std::rc::Rc;

fn snapshot(more: Value) -> Value {
    let mut s = json!({
        "machines": [{ "connection": machine("local", "studio", "connected") }, { "connection": machine("m1", "tower", "connected") }, { "connection": machine("m2", "attic", "disconnected") }],
        "settings": { "hostCompute": false, "secrets": {} }, "jobs": [], "workspaces": [], "pending": [],
    });
    for (k, v) in more.as_object().unwrap() {
        s[k] = v.clone();
    }
    s
}
fn link(id: &str) -> Value {
    json!({ "id": id, "connectionId": "m1", "projectId": "p1", "origin": "local", "originCwd": "/home/you/atlas", "bytes": 1, "omitted": 0, "label": "fix",
        "workspace": { "id": id, "cwd": "/srv/w", "branch": "klein/fix", "base": "main", "tree": "" } })
}
/// Answers what the machines are asked by what it is.
fn answers(w: &World, of: impl Fn(&str, &Value) -> Result<Value, String> + Send + Sync + 'static) {
    w.service.answer_with("machines:call", move |a| of(a.values[0].as_str().unwrap(), a.values.get(1).unwrap_or(&Value::Null)).map(|v| Payload::of(&v)).map_err(WireError::Service));
}
fn previews(ask: &str) -> Result<Value, String> {
    match ask {
        "preview" => Ok(json!([{ "id": "m1" }, { "id": "m2", "blocked": "Connect to it first" }])),
        _ => Ok(Value::Null),
    }
}
fn asked(w: &World, what: &str) -> Vec<Value> {
    w.service.heard_on("machines:call").into_iter().filter(|a| a[0] == what).map(|a| a[1].clone()).collect()
}

#[test]
fn it_moves_or_is_copied() {
    let mut w = World::new();
    answers(&w, |ask, _| match ask {
        "move" => Err("No room there".into()),
        _ => previews(ask),
    });
    w.app.move_chat.set(Some("c1".into()));
    w.go(100);
    assert!(w.sees("Loading\u{2026}"));
    w.emit("klein:machines", &snapshot(json!({})));
    w.go(600);
    w.check("move-choose");
    assert!(w.sees("Move \u{201c}Retry the fetch\u{201d}") && w.sees("Connect to it first"), "{}", w.window.tree());
    w.click("Copy to attic");
    assert!(asked(&w, "move").is_empty(), "it is not connected");
    w.click("Ask the agent to go on working right away");
    w.click("Move to tower");
    w.check("move-failed");
    assert!(w.sees("No room there"));
    assert_eq!(asked(&w, "move")[0], json!({ "chatId": "c1", "connectionId": "m1", "action": "after", "resume": true }));
    answers(&w, |ask, _| match ask {
        "move" => Ok(json!({ "chatId": "c9", "result": started(&json!({ "chatId": "c9", "connectionId": "m1", "projectId": "p1", "provider": "claude" })) })),
        _ => previews(ask),
    });
    w.click("Copy to tower");
    w.go(700);
    assert_eq!(w.dialogs(), 0);
    assert_eq!(asked(&w, "move")[1]["action"], "fork");
}

#[test]
fn it_waits_for_its_turn() {
    let mut w = World::new();
    answers(&w, |ask, _| previews(ask));
    w.app.move_chat.set(Some("c1".into()));
    w.emit("klein:machines", &snapshot(json!({ "pending": [{ "chatId": "c1", "connectionId": "m1" }] })));
    w.go(600);
    w.check("move-pending");
    assert!(w.sees("Moves to tower when this turn and its subthreads are done. Keep Klein open until then."));
    w.click("Cancel move");
    assert_eq!(asked(&w, "move")[0]["action"], "cancel");
    w.emit("klein:machines", &snapshot(json!({})));
    assert!(w.sees("Move to tower"), "what is possible now shows in its place");
}

#[test]
fn its_computer_is_gone() {
    let mut all = workspace();
    all["chats"][0]["connectionId"] = json!("m2");
    all["chats"][0]["execution"] = json!({ "id": "w1", "connectionId": "m2", "cwd": "/srv/w" });
    let mut w = World::of(&all);
    answers(&w, |ask, _| previews(ask));
    w.app.move_chat.set(Some("c1".into()));
    w.emit("klein:machines", &snapshot(json!({})));
    w.go(600);
    assert!(!w.sees("Continue in a copy here"));
    w.emit("klein:machines", &snapshot(json!({ "workspaces": [link("w1")] })));
    w.go(40);
    w.check("move-offline");
    assert!(w.sees("Or go on here with a copy of the chat, using the files as they were when it began."), "{}", w.window.tree());
    w.click("Continue in a copy here");
    assert_eq!(asked(&w, "move")[0], json!({ "chatId": "c1", "connectionId": "local", "action": "recover", "resume": false }));
}

fn job(more: Value) -> Value {
    let mut j = json!({ "id": "j1", "connectionId": "m1", "projectId": "p1", "startedAt": 1_699_999_000_000.0_f64,
        "summary": { "id": "j1", "cwd": "/srv/w", "executable": "cargo", "status": "running", "startedAt": 1_699_999_000_000.0_f64, "artifacts": [] } });
    for (k, v) in more.as_object().unwrap() {
        j[k] = v.clone();
    }
    j
}
fn result(status: &str, output: &str) -> Value {
    json!({ "id": "j1", "cwd": "/srv/w", "executable": "cargo", "status": status, "startedAt": 1, "output": output, "truncated": false, "artifacts": [] })
}

#[test]
fn a_command_runs_and_is_stopped() {
    let mut w = World::new();
    answers(&w, |ask, p| match (ask, &p["cancel"]) {
        ("job", Value::Bool(true)) => {
            let mut r = result("canceled", "building\n");
            r["artifacts"] = json!(["app.tar"]);
            Ok(r)
        }
        ("job", _) => Ok(result("running", "")),
        ("artifact", _) => Ok(json!("/home/you/app.tar")),
        _ => Ok(Value::Null),
    });
    w.app.remote_job.set(Some("j1".into()));
    w.go(40);
    assert!(w.sees("Loading\u{2026}"));
    w.emit("klein:machines", &snapshot(json!({ "jobs": [job(json!({}))] })));
    w.go(600);
    w.check("job-running");
    assert!(w.sees("cargo on tower") && w.sees("No output yet") && w.sees("/srv/w"), "{}", w.window.tree());
    assert!(asked(&w, "job").len() > 1, "it is read again");
    assert_eq!(asked(&w, "job")[1]["waitMs"], json!(1200));
    w.click("Stop command");
    w.check("job-stopped");
    assert!(w.sees("canceled") && w.sees("building"), "{}", w.window.tree());
    w.click("app.tar");
    assert!(w.sees("Saved /home/you/app.tar"));
}

#[test]
fn a_command_that_cannot_be_read_is_tried_again() {
    let mut w = World::new();
    answers(&w, |_, _| Err("It does not answer".into()));
    w.emit("klein:machines", &snapshot(json!({ "jobs": [job(json!({}))] })));
    w.app.remote_job.set(Some("j1".into()));
    w.go(600);
    assert!(w.sees("It does not answer") && !w.sees("Stop command"));
    answers(&w, |_, _| {
        let mut r = result("completed", "done");
        (r["exitCode"], r["truncated"]) = (json!(0), json!(true));
        Ok(r)
    });
    w.go(4000);
    w.check("job-ended");
    assert!(w.sees("Exit 0") && w.sees("\u{2026} earlier output omitted\ndone") && !w.sees("It does not answer"), "{}", w.window.tree());
    let n = asked(&w, "job").len();
    w.go(5000);
    assert_eq!(asked(&w, "job").len(), n, "it is over");
}

#[test]
fn a_command_that_is_gone_or_never_ran() {
    let mut w = World::new();
    answers(&w, |_, _| Ok(Value::Null));
    w.emit("klein:machines", &snapshot(json!({})));
    w.app.remote_job.set(Some("j1".into()));
    w.go(600);
    w.check("job-gone");
    assert!(w.sees("Klein no longer has this command."));
    let mut lost = job(json!({ "error": "The computer was off" }));
    lost.as_object_mut().unwrap().remove("summary");
    w.emit("klein:machines", &snapshot(json!({ "jobs": [lost] })));
    w.go(100);
    assert!(w.sees("The computer was off") && w.sees("Command on tower"));
    assert!(asked(&w, "job").is_empty());
}

#[test]
fn it_asks_for_secrets_and_shows_its_changes() {
    let mut w = World::new();
    answers(&w, |ask, _| if ask == "job" { Ok(result("completed", "ok")) } else { Ok(json!({ "files": [] })) });
    let mut l = link("w1");
    l["withheld"] = json!({ "files": [".env"] });
    w.emit("klein:machines", &snapshot(json!({ "jobs": [job(json!({ "workspaceId": "w1" }))], "workspaces": [l] })));
    w.app.remote_job.set(Some("j1".into()));
    w.go(600);
    w.check("job-secrets");
    assert!(w.sees("Send") && w.sees("Review its changes"));
    w.click("Don\u{2019}t send");
    assert_eq!(asked(&w, "secrets")[0], json!({ "id": "w1", "send": false }));
    w.emit("klein:machines", &snapshot(json!({ "jobs": [job(json!({ "workspaceId": "w1" }))], "workspaces": [link("w1")] })));
    assert!(!w.sees("Send"));
    w.click("Review its changes");
    assert!(!w.sees("Review its changes"));
}

#[test]
fn the_changes_of_another_crate_show() {
    let gone: Rc<std::cell::RefCell<Option<Rc<dyn Fn()>>>> = Rc::default();
    let kept = gone.clone();
    let parts = Parts { changes: Rc::new(move |_, link, computer, done| {
        *kept.borrow_mut() = done;
        text(move || format!("{} on {}", link.get().label, computer.get()))
    }), ..Parts::default() };
    let mut w = World::with_parts(service(&workspace()), klein_app::Keep::in_memory(), parts);
    answers(&w, |_, _| Ok(result("completed", "ok")));
    w.emit("klein:machines", &snapshot(json!({ "jobs": [job(json!({ "workspaceId": "w1" }))], "workspaces": [link("w1")] })));
    w.app.remote_job.set(Some("j1".into()));
    w.go(600);
    w.click("Review its changes");
    assert!(w.sees("fix on tower"), "{}", w.window.tree());
    let thrown_away = gone.borrow_mut().take().unwrap();
    thrown_away();
    w.go(40);
    assert!(w.sees("Review its changes"));
}
