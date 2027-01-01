//! Terminals, with a shell that is made up.

mod common;

use std::cell::Cell;
use std::rc::Rc;

use common::World;
use hayai::*;
use klein_model::panel_surfaces::SingletonKind;
use klein_panes::{machine_terminal, surface};
use serde_json::json;

const PANE: (f32, f32) = (459.0, 852.0);

/// The terminal of the side panel, with a shell that says what it is given.
fn terminal(size: (f32, f32)) -> World {
    thread_local!(static READY: Cell<Option<Signal<bool>>> = const { Cell::new(None) });
    let mut world = World::new(size, json!({ "connectionId": "local", "items": [] }), |app| {
        let ready = signal(false);
        READY.set(Some(ready));
        col().fill().child_if(ready, move || surface(app, "run").grow())
    });
    world.hold_shells();
    // A shell ends when its tab isn't in the panel.
    world.app.show_panel(SingletonKind::Run);
    READY.get().unwrap().set(true);
    world.go(100);
    world
}

fn running(size: (f32, f32)) -> World {
    let mut world = terminal(size);
    world.open_shell();
    world.print("$ ");
    world
}

fn text(world: &World) -> String {
    let cells = world.window.find_role(Role::TextInput, "Terminal").expect("a terminal");
    world.window.semantics(cells).text.unwrap().text
}
/// The middle of a cell.
fn cell(world: &World, col: usize, row: usize) -> (f32, f32) {
    let at = world.window.get_role(Role::TextInput, "Terminal").bounds();
    (at.x + (col as f32 + 0.5) * 7.8, at.y + (row as f32 + 0.5) * 21.0)
}

#[test]
fn a_shell_opens_at_the_size_there_is_and_takes_keys() {
    let mut world = terminal(PANE);
    assert!(world.window.find("Connecting\u{2026}").is_some());
    let asked = world.asked("terminal.open").remove(0);
    assert_eq!((asked["cols"].as_u64(), asked["rows"].as_u64()), (Some(54), Some(38)));
    world.open_shell();
    assert!(world.window.find("zsh").is_some());
    world.print("$ ");
    world.window.assert_accessible();
    // Opened on purpose, it has the keyboard, and the keys for computers are let through to it.
assert_eq!(world.service.heard_on("computer:capture-keys").last().unwrap()[0]["capture"], true);
    world.window.type_text("ls");
    world.window.key(Key::Enter);
    world.window.keys("ctrl+c");
    world.window.key(Key::Tab);
    assert_eq!(world.typed(), "l", "the rest waits until that is taken");
    world.print("ls\r\na.txt\r\n$ ");
    assert_eq!(world.typed(), "s\r\x03\t");
    assert_eq!(text(&world), "$ ls\na.txt\n$ ");
}

#[test]
fn programs_are_answered_and_change_the_keys() {
    let mut world = running(PANE);
    // Where is the cursor; cursor keys of applications.
    world.print("\x1b[6n\x1b[?1h");
    assert_eq!(world.typed(), "\x1b[1;3R");
    world.print("");
    world.window.key(Key::Up);
    assert_eq!(world.typed(), "\x1bOA");
    // Another screen, and back.
    world.print("\x1b[?1049h\x1b[Hfull");
    assert_eq!(text(&world), "full");
    world.window.move_to(200.0, 300.0);
    world.window.wheel(0.0, 42.0);
    assert_eq!(world.typed(), "\x1bOB\x1bOB", "the wheel moves the cursor there");
    world.print("\x1b[?1049l");
    assert_eq!(text(&world), "$ ");
    // What a program asks of the clipboard goes nowhere.
    world.window.clipboard = "mine".to_owned();
    world.print("\x1b]52;c;c3RvbGVu\x07\x1b]52;c;?\x07");
    assert_eq!(world.typed(), "");
    assert_eq!(world.window.clipboard, "mine");
}

#[test]
fn text_is_selected_copied_and_pasted() {
    let mut world = running(PANE);
    world.print("echo one two\r\nthree\r\n");
    world.window.drag({ let (x, y) = cell(&world, 7, 0); (x - 3.0, y) }, { let (x, y) = cell(&world, 9, 0); (x + 3.0, y) });
    world.window.keys("ctrl+shift+c");
    assert_eq!(world.window.clipboard, "one");
    // A word, a line, and across lines.
    let (x, y) = cell(&world, 12, 0);
    world.window.click_at(x, y);
    world.window.click_at(x, y);
    world.window.keys("ctrl+shift+c");
    assert_eq!(world.window.clipboard, "two");
    world.window.click_at(x, y);
    world.window.keys("ctrl+shift+c");
    assert_eq!(world.window.clipboard.trim_end(), "$ echo one two");
    world.go(600);
    world.window.drag({ let (x, y) = cell(&world, 11, 0); (x - 3.0, y) }, { let (x, y) = cell(&world, 1, 1); (x + 3.0, y) });
    world.window.keys("ctrl+shift+c");
    assert_eq!(world.window.clipboard, "two\nth");

    world.window.clipboard = "a\nb".to_owned();
    world.window.keys("ctrl+shift+v");
    assert_eq!(world.typed(), "a\rb");
    world.print("\x1b[?2004h");
    world.window.keys("ctrl+shift+v");
    assert_eq!(world.typed(), "\x1b[200~a\rb\x1b[201~");

    // The menu of the other button.
    let cells = world.window.get_role(Role::TextInput, "Terminal");
    world.window.right_click(cells);
    world.go(200);
    world.print("");
    let paste = world.window.get("Paste");
    world.window.click(paste);
    world.go(200);
    assert_eq!(world.typed(), "\x1b[200~a\rb\x1b[201~");
}

#[test]
fn the_mouse_goes_to_a_program_that_asks_for_it() {
    let mut world = running(PANE);
    world.print("\x1b[?1002h\x1b[?1006h");
    world.window.drag(cell(&world, 2, 1), cell(&world, 4, 1));
    let told = world.typed();
    assert!(told.starts_with("\x1b[<0;3;2M"), "{told:?}");
    world.print("");
    let rest = world.typed();
    assert!(rest.contains("\x1b[<32;5;2M") && rest.ends_with("\x1b[<0;5;2m"), "{rest:?}");
    world.print("");
    world.window.wheel(0.0, -21.0);
    assert_eq!(world.typed(), "\x1b[<64;5;2M");
}

#[test]
fn lines_go_up_and_come_back() {
    let mut world = running(PANE);
    let many: String = (1..=100).map(|n| format!("line {n}\r\n")).collect();
    world.print(&many);
    assert!(text(&world).contains("line 100") && !text(&world).contains("line 60\n"));
    let (x, y) = cell(&world, 1, 1);
    world.window.move_to(x, y);
    world.window.wheel(0.0, -2000.0);
    world.go(200);
    assert!(text(&world).starts_with("$ line 1\n"));
    // What is printed meanwhile doesn't move it; a key does.
    world.print("more\r\n");
    assert!(text(&world).starts_with("$ line 1\n"));
    world.window.type_text("x");
    world.go(40);
    assert!(text(&world).contains("more"));
    world.window.key_with(Key::PageUp, Mods { shift: true, ..Mods::default() });
    assert!(!text(&world).contains("more"));
    // Clearing leaves the line with the cursor.
    world.print("\r\nprompt> ");
    let clear = world.window.get("Clear terminal");
    world.window.click(clear);
    world.go(100);
    assert_eq!(text(&world), "prompt> ");
    assert_eq!(world.window.focused(), Some(world.window.get_role(Role::TextInput, "Terminal")));
}

#[test]
fn escape_with_shift_leaves_it() {
    let mut world = running(PANE);
    world.window.key(Key::Escape);
    assert_eq!(world.typed(), "\x1b");
    world.window.key_with(Key::Escape, Mods { shift: true, ..Mods::default() });
    assert_eq!(world.window.focused(), Some(world.window.get("Clear terminal")));
    assert_eq!(world.typed(), "");
}

#[test]
fn an_end_is_said_and_a_new_shell_begins() {
    let mut world = running(PANE);
    world.answer_shell("terminal.read", &json!({ "data": "logout\r\n", "exitCode": 3 }));
    assert!(world.window.find("Shell exited with code 3").is_some());
    assert!(text(&world).contains("logout"));
    world.window.type_text("x");
    assert_eq!(world.typed(), "", "nobody hears it");
    world.window.assert_accessible();
    let again = world.window.get("Restart");
    world.window.click(again);
    world.go(100);
    assert_eq!(world.asked("terminal.open").len(), 2);
    world.open_shell();
    world.print("new$ ");
    assert_eq!(text(&world), "new$ ");
    assert_eq!(world.window.focused(), Some(world.window.get_role(Role::TextInput, "Terminal")));

    world.fail_shell("The connection was lost.");
    assert!(world.window.find("The connection was lost.").is_some() && world.window.find("Retry").is_some());
    world.window.assert_accessible();
}

#[test]
fn it_follows_the_size_and_fits_a_narrow_pane() {
    let mut world = running((300.0, 400.0));
    let asked = world.asked("terminal.open").remove(0);
    assert_eq!(asked["cols"], 33);
    world.window.resize(459.0, 500.0, 1.0);
    world.go(100);
    let told = world.asked("terminal.resize").pop().unwrap();
    assert_eq!((told["cols"].as_u64(), told["rows"].as_u64()), (Some(54), Some(21)));
    world.window.assert_accessible();
}

#[test]
fn links_ask_before_they_open() {
    let mut world = running(PANE);
    world.print("\x1b]8;;https://example.org/a\x1b\\docs\x1b]8;;\x1b\\ \x1b]8;;file:///etc/passwd\x1b\\no\x1b]8;;\x1b\\");
    let (x, y) = cell(&world, 7, 0);
    world.window.click_at(x, y);
    world.go(50);
    assert!(world.app.confirm.peek().is_none(), "only addresses of the web");
    let (x, y) = cell(&world, 3, 0);
    world.window.click_at(x, y);
    world.go(50);
    assert!(world.app.confirm.peek().unwrap().title.contains("https://example.org/a"));
}

#[test]
fn a_computer_has_one_too() {
    let (closed, grown) = (Rc::new(Cell::new(0)), Rc::new(Cell::new(None::<Signal<bool>>)));
    let (own, expanded) = (closed.clone(), grown.clone());
    thread_local!(static READY: Cell<Option<Signal<bool>>> = const { Cell::new(None) });
    let mut world = World::new((720.0, 520.0), json!({ "connectionId": "local", "items": [] }), move |app| {
        let (ready, big) = (signal(false), signal(false));
        READY.set(Some(ready));
        expanded.set(Some(big));
        let own = own.clone();
        let page = move || {
            let own = own.clone();
            machine_terminal(app, "far", "shed", big, move || own.set(own.get() + 1)).grow()
        };
        col().fill().pad(20.0, 20.0).child_if(ready, page)
    });
    world.hold_shells();
    READY.get().unwrap().set(true);
    world.go(100);
    // It fails at first.
    world.fail_shell("No route to it.");
    assert!(world.window.find("Can\u{2019}t open a terminal on shed").is_some() && world.window.find("Terminal on shed").is_none(), "{}", world.window.tree());
    world.window.assert_accessible();
    let retry = world.window.get("Retry");
    world.window.click(retry);
    world.go(100);
    world.open_shell();
    world.print("$ ");
    assert!(world.window.find("zsh").is_some() && world.window.find("Shift Esc to focus controls").is_some(), "{}", world.window.tree());
    assert_eq!(world.window.focused(), world.window.find_role(Role::TextInput, "Terminal on shed"));
    world.window.assert_accessible();
    let grow = world.window.get("Expand terminal");
    world.window.click(grow);
    world.go(50);
    assert!(grown.get().unwrap().peek() && world.window.find("Restore terminal size").is_some());
    let close = world.window.get("Close terminal");
    world.window.click(close);
    assert_eq!(closed.get(), 1);
}
