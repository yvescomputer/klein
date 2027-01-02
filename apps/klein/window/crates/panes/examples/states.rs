//! Holds the panes against pictures of Electron in states that `klein-parity` doesn't walk to: an open PDF, a terminal with
//! something in it, a desktop at work.
//!
//!     cargo run -p klein-panes --example states -- <ref-dir> <out-dir> [state]
//!
//! `<ref-dir>` has `dark/surfaces` and `light/surfaces`, each with a `<state>.png` and `<state>.json` of test/ui/parity/dump.js, and
//! next to it `paper.json`, the sizes and texts of the PDF that is open in them.

#[path = "../tests/common/mod.rs"]
mod common;

use std::path::{Path, PathBuf};

use common::World;
use hayai::*;
use klein_look::{Type, size, tokens};
use klein_panes::{Annotator, surface};
use klein_parity::{Args, Reference, hold, shot};
use klein_wire::{Bytes, Payload};
use serde_json::{Value, json};

thread_local!(static READY: std::cell::Cell<Option<Signal<bool>>> = const { std::cell::Cell::new(None) });

const WINDOW: (f32, f32) = (1440.0, 900.0);

fn world(key: &str, left: f32, prepare: impl Fn(&mut World)) -> World {
    let key = key.to_owned();
    let mut world = World::at(WINDOW, 2.0, json!({ "connectionId": "local", "items": [] }), move |app| {
        let ready = signal(false);
        READY.set(Some(ready));
        // The glass of the panel over the wallpaper in the pictures.
        let glass = || if klein_look::tokens().dark { Color::CLEAR } else { rgb(0xF5F5F5) };
        col().fill().child(col().bg(glass).pin(Some(left), Some(48.0), Some(0.0), Some(0.0)).child_if(ready, { let key = key.clone(); move || surface(app, &key).grow() }))
    });
    prepare(&mut world);
    READY.get().unwrap().set(true);
    world.go(100);
    world
}

fn document(world: &World, refs: &Path, files: &[&str]) {
    let service = &world.service;
    let pages: Value = serde_json::from_slice(&std::fs::read(refs.join("paper.json")).unwrap()).unwrap();
    service.answer("documents:list", &json!(files));
    let file = klein_wire::Args::new().object(|o| o.put("path", "/home/you/atlas/paper.pdf").put("name", "paper.pdf").put("bytes", Bytes::from(vec![1])).put("modified", 1.0));
    service.answer_with("documents:read", move |_| Ok(Payload { value: file.values[0].clone(), blobs: file.blobs.clone() }));
    let sizes: Vec<Value> = pages.as_array().unwrap().iter().map(|page| json!({ "width": page["width"], "height": page["height"] })).collect();
    service.answer("pdf:open", &json!({ "pages": sizes }));
    service.answer_with("pdf:text", move |args| Ok(Payload::of(&pages[args.values[0]["page"].as_u64().unwrap() as usize - 1]["text"])));
    service.answer_with("pdf:render", |_| {
        let drawn = klein_wire::Args::new().object(|o| o.put("width", 2).put("height", 2).put("pixels", Bytes::from(vec![255; 16])));
        Ok(Payload { value: drawn.values[0].clone(), blobs: drawn.blobs })
    });
}

fn paper(refs: &Path) -> World {
    let refs = refs.to_owned();
    let mut world = world("document", 721.0, |world| document(world, &refs, &[]));
    world.app.open_document("paper.pdf", None, None);
    settle(&mut world);
    world
}

fn settle(world: &mut World) {
    world.go(500);
    world.window.wait_background();
    world.go(600);
}

fn press(world: &mut World, name: &str) {
    let el = world.window.get(name);
    assist(el, Assist::Click);
    settle(world);
}

fn drag(world: &mut World, from: (f32, f32), to: (f32, f32)) {
    let at = |p: (f32, f32)| (721.0 + p.0, 132.0 + p.1);
    world.window.drag(at(from), at(to));
    settle(world);
}

/// What the shell in the picture printed.
fn printed() -> String {
    let prompt = "\x1b[32myou@studio\x1b[0m:\x1b[34m~/atlas\x1b[0m$ ";
    let row = |codes: std::ops::Range<u32>, text: &str| codes.map(|code| format!("\x1b[{code}m{text}\x1b[0m")).collect::<Vec<_>>().join(" ");
    [
        format!("{prompt}ls"),
        "\x1b[1;34msrc\x1b[0m  \x1b[1;34mtest\x1b[0m  package.json  \x1b[1;32mrun.sh\x1b[0m".to_owned(),
        format!("{prompt}pnpm test"),
        "\x1b[1mbold\x1b[0m \x1b[3mitalic\x1b[0m \x1b[4munderlined\x1b[0m \x1b[7minverse\x1b[0m \x1b[2mdim\x1b[0m \x1b[9mstruck\x1b[0m".to_owned(),
        row(30..38, "###"),
        row(90..98, "###"),
        row(40..48, "   "),
        "\x1b[38;2;255;128;0mtrue colour\x1b[0m \x1b[38;5;99mindexed\x1b[0m \x1b[48;5;24m on blue \x1b[0m".to_owned(),
        "\u{4f60}\u{597d} wide \u{2502}\u{2500}\u{250c}\u{2510}\u{2514}\u{2518}\u{2588}\u{2591} https://example.com/docs".to_owned(),
        prompt.to_owned(),
    ]
    .join("\r\n")
}

fn draw(state: &str, refs: &Path) -> Option<World> {
    Some(match state {
        "document-list" => {
            let refs = refs.to_owned();
            world("document", 721.0, |world| document(world, &refs, &["paper.pdf", "docs/guide.html", "docs/architecture/overview.pdf"]))
        }
        "document-pdf" => paper(refs),
        "document-pages" => {
            let mut world = paper(refs);
            press(&mut world, "Show pages");
            world
        }
        "document-region" => {
            let mut world = paper(refs);
            press(&mut world, "Select a region");
            drag(&mut world, (90.0, 150.0), (400.0, 300.0));
            world
        }
        "document-selected" => {
            let mut world = paper(refs);
            drag(&mut world, (100.0, 180.0), (380.0, 182.0));
            world
        }
        "document-find" => {
            let mut world = paper(refs);
            press(&mut world, "Find in document");
            world.window.type_text("gradient");
            settle(&mut world);
            world
        }
        "document-zoomed" => {
            let mut world = paper(refs);
            // The search before it had scrolled to the very top.
            world.window.move_to(1000.0, 400.0);
            world.window.wheel(0.0, -400.0);
            settle(&mut world);
            for _ in 0..3 {
                press(&mut world, "Zoom in");
            }
            world
        }
        "terminal" => {
            let mut world = world("run", 981.0, World::hold_shells);
            world.app.focused.set(false);
            world.open_shell();
            world.print(&printed());
            world
        }
        _ if state.starts_with("computer-") => {
            let desktop = json!({ "id": "d1", "size": "1280x800", "width": 1280, "height": 800, "windows": [{ "window": "w1", "app": "Chromium", "title": "Atlas" }, { "window": "w2", "app": "Files", "title": "atlas" }] });
            let chat = |more: &Value| {
                let mut chat = json!({ "chatId": "c1", "stopped": false, "paused": false, "control": "agent", "busy": false, "waiting": false });
                more.as_object().unwrap().iter().for_each(|(name, value)| chat[name] = value.clone());
                chat
            };
            let tell = move |world: &mut World, more: &Value, all: &Value| {
                let mut state = json!({ "paused": false, "chats": [chat(more)] });
                all.as_object().unwrap().iter().for_each(|(name, value)| state[name] = value.clone());
                world.emit("klein:computer", &json!({ "type": "state", "state": state }));
            };
            let first = tell.clone();
            let mut world = world("computer", 981.0, move |world| {
                world.service.answer("computer:log", &json!([]));
                first(world, &json!({}), &json!({}));
            });
            if state == "computer-empty" {
                return Some(world);
            }
            tell(&mut world, &json!({ "desktop": desktop, "busy": true }), &json!({}));
            let image = Bytes::from(std::fs::read(refs.join("../frame.jpg")).unwrap());
            let frame = klein_wire::Args::new().object(|o| o.put("chatId", "c1").put("seq", 1).put("image", image).put("width", 1280).put("height", 800).put("pointer", json!({ "x": 400, "y": 300 })));
            world.service.emit_payload("klein:computer-frame", Payload { value: frame.values[0].clone(), blobs: frame.blobs });
            for action in [
                json!({ "chatId": "c1", "at": 1, "tool": "click", "text": "Clicked Reload in Chromium", "ok": true, "ms": 240 }),
                json!({ "chatId": "c1", "at": 2, "tool": "type", "text": "Typed 24 characters into Chromium", "ok": false, "ms": 1830 }),
                json!({ "chatId": "c1", "at": 3, "tool": "open", "text": "Wanted to open Settings", "ok": false, "refused": true, "ms": 12 }),
            ] {
                world.emit("klein:computer", &json!({ "type": "action", "action": action }));
            }
            settle(&mut world);
            let (more, all) = match state {
                "computer-control" => (json!({ "desktop": desktop, "control": "user" }), json!({})),
                "computer-popped" => {
                    let mut out = desktop.clone();
                    out["poppedOut"] = json!(3);
                    (json!({ "desktop": out, "control": "user" }), json!({}))
                }
                "computer-paused" => (json!({ "desktop": desktop, "paused": true }), json!({ "suspended": [{ "pid": 7, "name": "Chromium", "reason": "it took the focus" }] })),
                "computer-paired" => (json!({ "pairedTargets": [{ "id": "r1", "label": "Build desktop", "approved": true, "busy": false, "tool": "window_list", "desktop": true }] }), json!({})),
                _ => return Some(world),
            };
            tell(&mut world, &more, &all);
            settle(&mut world);
            if state == "computer-control" {
                // In the pictures the keyboard was elsewhere.
                world.app.focused.set(false);
            }
            world
        }
        _ if state.starts_with("annotate-") => {
            let mut world = World::at(WINDOW, 2.0, json!({ "connectionId": "local", "items": [] }), |_| {
                let notes = Annotator::new(signal(true), |_, _, _| ());
                let said = "Retries are in. The helper now backs off exponentially with jitter:";
                let line = klein_look::words(said, Type::new(14.0, 23.0)).color(|| tokens().foreground);
                let reply = notes.reply("a", col().w(372.0).child(line), signal(true));
                let thread = col().align(Align::Start).children([col().h(212.0), row().children([col().w(314.0), reply])]);
                col().children([col().h(size::BAR), notes.over(thread).grow()])
            });
            world.window.drag((340.0, 272.875), (458.5, 272.875));
            settle(&mut world);
            if !state.contains("offer") {
                let reply = world.window.get_role(Role::Button, "Reply");
                assist(reply, Assist::Click);
                settle(&mut world);
            }
            if state == "annotate-typed" {
                world.window.type_text("Which test?");
            }
            world
        }
        "browser-blank" => {
            let mut world = world("browser:1", 981.0, |_| ());
            // The press of the pointer that took the picture's states had moved the keyboard on.
            world.window.click_at(1200.0, 600.0);
            world
        }
        _ => return None,
    })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (refs, out) = (PathBuf::from(&args[0]), PathBuf::from(&args[1]));
    let only = args.get(2).cloned().unwrap_or_default();
    for theme in ["dark", "light"] {
        let mut states: Vec<String> = std::fs::read_dir(refs.join(theme).join("surfaces")).unwrap()
            .filter_map(|file| file.ok()?.file_name().to_str()?.strip_suffix(".json").map(str::to_owned)).filter(|name| name.contains(&only)).collect();
        states.sort();
        for state in states {
            let (refs, out, name) = (refs.clone(), out.clone(), state.clone());
            // Hayai keeps what it shows by thread.
            let done = std::thread::spawn(move || {
                klein_look::choose(|choice| *choice = klein_look::Choice::klein(theme == "dark"));
                klein_look::set_scale(2.0);
                let Some(mut world) = draw(&name, &refs) else { return println!("{theme} {name}: not drawn here") };
                world.window.input(Input::Pointer(Some((2.0, 2.0))));
                world.go(300);
                let want = Reference::open(&refs, theme).and_then(|all| all.shot("surfaces", &name)).unwrap();
                let got = shot(&mut world.window, WINDOW);
                let mut args = Args::new(&refs);
                let left = if name.starts_with("document") { 721.0 } else { 981.0 };
                args.region = Some(Rect { x: left, y: 48.0, w: WINDOW.0 - left, h: 852.0 });
                if name.starts_with("annotate") {
                    args.region = Some(Rect { x: 290.0, y: 205.0, w: 420.0, h: 85.0 });
                }
                args.out = Some(out);
                let report = hold(&args, theme, "surfaces", &name, &want, &got).unwrap();
                println!("{theme} {name}: {} of {} as they should be, {:.2} % of the pixels visibly apart", report.good, report.items, report.apart.visible * 100.0);
                report.findings.iter().take(12).for_each(|finding| println!("    {finding}"));
            });
            if done.join().is_err() {
                println!("{theme} {state}: it panicked");
            }
        }
    }
}
