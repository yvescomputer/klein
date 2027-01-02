//! What a reader can do with a text, and that what is on the screen stays there while a reply streams. Klein's tests of the
//! same: markdown-inplace-paragraph, markdown-long-blocks and markdown-stream-equals-full.

use crate::{
    ChangedFile, FileRow, FileStatus, file_diff,
    reference::{pieces, show},
    view::{Hooks, Look, markdown},
};
use hayai::{testing::TestApp, *};
use std::{cell::RefCell, rc::Rc};

struct Reply {
    app: TestApp,
    text: Signal<Rc<str>>,
    live: Signal<bool>,
}
impl Reply {
    fn new(text: &str, live: bool, hooks: Hooks) -> Reply {
        let made = Rc::new(std::cell::Cell::new(None));
        let (out, text) = (made.clone(), Rc::<str>::from(text));
        let (mut app, _) = show(736.0, move || {
            let (text, live) = (signal(text), signal(live));
            out.set(Some((text, live)));
            markdown(move || text.get(), move || live.get(), Look::REPLY, hooks)
        });
        app.update();
        let (text, live) = made.get().unwrap();
        Reply { app, text, live }
    }
    fn set(&mut self, text: &str) {
        self.text.set(text.into());
        self.app.update();
    }
    /// Everything on the screen: each piece of text and where it is.
    fn looks(&self) -> Vec<String> {
        let mut all: Vec<String> = pieces(&self.app).iter().map(|piece| format!("{:.1} {:.1} {}", piece.x, piece.y, piece.text)).collect();
        all.sort();
        all
    }
    fn texts(&self) -> Vec<(El, String)> {
        self.app.elements().into_iter().filter_map(|found| Some((found.el, found.text?))).collect()
    }
    fn place(&self, text: &str) -> (f32, f32) {
        let piece = pieces(&self.app).into_iter().find(|piece| piece.text == text).unwrap_or_else(|| panic!("no {text:?}"));
        (piece.x + 3.0, piece.y + 8.0)
    }
}

const CODE: &str = "const a = 1;\nconst b = 2;";

#[test]
fn a_paragraph_grows_in_place() {
    let mut reply = Reply::new("The retry helper waits", true, Hooks::default());
    let first = reply.texts()[0].0;
    for text in ["The retry helper waits and `sleep()`", "The retry helper waits and `sleep()` keeps", "The retry helper waits and `sleep()` keeps **aborts** out of it."] {
        reply.set(text);
        assert_eq!(reply.texts().iter().map(|one| one.0).collect::<Vec<_>>(), [first]);
    }
    reply.live.set(false);
    reply.app.update();
    assert_eq!(reply.texts(), [(first, "The retry helper waits and sleep() keeps aborts out of it.".to_owned())]);
    reply.set("Title");
    assert_eq!(reply.texts(), [(first, "Title".to_owned())]);
    reply.set("Title\n===");
    assert_eq!(reply.texts().len(), 1);
}

#[test]
fn rows_on_the_screen_stay() {
    let bullets: String = (0..20).map(|i| format!("- Item {i} has `code-{i}` and **bold**\n")).collect();
    let table = format!("| A | B |\n|---|:-:|\n{}", (0..20).map(|i| format!("| row {i} | `x{i}()` **y** |\n")).collect::<String>());
    let code = format!("```ts\n{CODE}\n```\n\nIt ");
    for (text, more) in [(bullets, "- One more"), (table, "| one | more |"), (code, "works")] {
        let mut reply = Reply::new(&text, true, Hooks::default());
        let before: Vec<El> = reply.texts().iter().map(|one| one.0).collect();
        reply.set(&format!("{text}{more}"));
        reply.set(&format!("{text}{more}\n\nAnd a paragraph"));
        let after: Vec<El> = reply.texts().iter().map(|one| one.0).collect();
        // The marks of a list and the head of a table are texts, too: what was there is still there.
        assert!(before.iter().all(|el| after.contains(el)), "{more}");
        assert!(after.len() > before.len());
    }
}

/// A repeatable random number below `below`.
fn random(state: &mut u64, below: usize) -> usize {
    *state = (*state * 1_664_525 + 1_013_904_223) % (1 << 32);
    (*state as f64 / 4_294_967_296.0 * below as f64) as usize
}

#[test]
fn every_step_looks_as_if_it_was_drawn_at_once() {
    const PIECES: [&str; 31] = [
        "word ", "and ", "a < b ", "x > y ", "Q&A ", "&amp; ", "`code` ", "`a<b>` ", "**bold** ", "*em* ", "~~gone~~ ", "[link](https://example.com/a?b=1&c=2) ",
        "![pic](https://example.com/p.png) ", "https://example.com/x ", "src/app.tsx:12 ", "<b>raw</b> ", "<b>open ", "</b> ", "<br> ", "<!-- a > b --> ",
        "<script>x</script> ", "$x^2$ ", "\\* ", "  \n", "\n", "\n\n", "\n\n- item ", "\n\n# Head\n\n", "\n\n> quote ", "\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n", "\n\n```ts\nconst a = 1;\n```\n\n",
    ];
    let mut texts: Vec<String> = (1..=10).map(|seed| {
        let mut state = seed;
        (0..14).map(|_| PIECES[random(&mut state, PIECES.len())]).collect()
    }).collect();
    texts.push((0..12).map(|i| format!("- One {i}\n  - Under *it* {i}\n    1. Deeper {i}\n")).collect());
    texts.push((0..6).map(|i| format!("- One {i}\n\n  More on {i}.\n\n")).collect::<String>() + "- [x] done\n- [ ] not\n");
    let mut state = 7919;
    for text in texts {
        let mut reply = Reply::new("", true, Hooks::default());
        let (mut steps, mut at) = (Vec::new(), 0);
        while at < text.len() {
            at = text.ceil_char_boundary(text.len().min(at + 1 + random(&mut state, 40)));
            reply.set(&text[..at]);
            steps.push((at, reply.looks()));
        }
        for (at, looks) in steps {
            assert_eq!(looks, Reply::new(&text[..at], true, Hooks::default()).looks(), "{:?}", &text[..at]);
        }
    }
}

#[test]
fn what_is_selected_over_blocks_is_copied() {
    let text = format!("First *one* with $x^2$.\n\n- A point\n- Another\n\n```ts\n{CODE}\n```\n\n$$\\frac{{a}}{{b}}$$\n\nLast one.");
    let mut reply = Reply::new(&text, false, Hooks::default());
    let (from, to) = (reply.place("First"), reply.place("Last one."));
    reply.app.drag((from.0 - 3.0, from.1), (to.0 + 300.0, to.1));
    reply.app.key_with(Key::Char('c'), Mods { ctrl: true, ..Mods::default() });
    assert_eq!(reply.app.clipboard, format!("First one with $x^2$.\nA point\nAnother\n{CODE}\n$$\\frac{{a}}{{b}}$$\nLast one."));
}

#[test]
fn a_selection_stays_while_the_reply_goes_on() {
    let mut reply = Reply::new("A settled paragraph.\n\nMore", true, Hooks::default());
    let (x, y) = reply.place("A settled paragraph.");
    reply.app.drag((x - 3.0, y), (x + 400.0, y));
    reply.set("A settled paragraph.\n\nMore and more\n\n- of it");
    reply.app.key_with(Key::Char('c'), Mods { ctrl: true, ..Mods::default() });
    assert_eq!(reply.app.clipboard, "A settled paragraph.");
}

#[test]
fn links_go_where_they_say() {
    let told: Rc<RefCell<Vec<String>>> = Rc::default();
    let note = |what: &'static str| {
        let told = told.clone();
        move |to: &str| told.borrow_mut().push(format!("{what} {to}"))
    };
    let menu = told.clone();
    let hooks = Hooks {
        open_file: Some(Rc::new(note("file"))), open_web: Rc::new(note("web")), file_menu: Some(Rc::new(move |file, _| menu.borrow_mut().push(format!("menu {file}")))), ..Hooks::default()
    };
    let mut reply = Reply::new("See [docs](https://example.com/a) or [spawn.ts](/repo/src/spawn.ts#L14) and words", false, hooks);
    for name in ["docs", "spawn.ts", "and words"] {
        let (x, y) = reply.place(name);
        reply.app.click_at(x, y);
    }
    let (x, y) = reply.place("spawn.ts");
    reply.app.move_to(x, y);
    reply.app.input(Input::Button { button: PointerButton::Right, down: true });
    reply.app.input(Input::Button { button: PointerButton::Right, down: false });
    assert_eq!(*told.borrow(), ["web https://example.com/a", "file /repo/src/spawn.ts:14", "menu /repo/src/spawn.ts:14"]);
}

#[test]
fn a_wide_code_block_has_a_draggable_scrollbar() {
    let line = format!("const cities = [{}];", "'London', 'Paris', 'Berlin', 'Rome', 'Prague', ".repeat(5));
    let mut reply = Reply::new(&format!("```ts\n{line}\n{CODE}\n```"), false, Hooks::default());
    let app = &mut reply.app;
    let code = app.elements().into_iter().find(|f| f.text.as_ref().is_some_and(|s| s.starts_with("const cities"))).unwrap().el;
    let before = app.on_screen(code);
    // The track is just below the code's bottom padding.
    let y = before.y + before.h + 14.0 + 5.0;
    app.move_to(80.0, y);
    app.press();
    app.move_to(230.0, y);
    app.release();
    app.settle();
    assert!(app.on_screen(code).x < before.x - 150.0);
}

#[test]
fn code_has_its_buttons() {
    let long = format!("const text = \"{}\";", "word ".repeat(60).trim_end());
    let mut reply = Reply::new(&format!("```ts\n{long}\n{CODE}\n```"), false, Hooks::default());
    let app = &mut reply.app;
    // Let the hover start its animation. The scrollbar no longer schedules a frame of its own.
    app.move_to(200.0, 60.0);
    app.advance_ms(16);
    app.settle();
    app.click(app.get_role(Role::Button, "Copy code"));
    assert_eq!(app.clipboard, format!("{long}\n{CODE}"));
    let high = |app: &TestApp| app.elements().iter().filter(|found| found.text.is_some()).map(|found| found.bounds.h).fold(0.0, f32::max);
    let before = high(app);
    app.click(app.get_role(Role::Button, "Wrap lines"));
    app.settle();
    assert!(high(app) > before + 20.0);
    app.click(app.get_role(Role::Button, "Wrap lines"));
    app.settle();
    assert_eq!(high(app), before);
}

#[test]
fn details_open_and_close() {
    let mut reply = Reply::new("<details>\n<summary>Log</summary>\n\nbody **x**\n\n</details>", false, Hooks::default());
    let shown = |reply: &Reply| reply.texts().iter().any(|one| one.1 == "body x");
    assert!(!shown(&reply));
    for open in [true, false] {
        let head = reply.app.get_role(Role::Button, "Log");
        reply.app.click(head);
        reply.app.settle();
        assert_eq!(shown(&reply), open);
    }
}

#[test]
fn a_long_diff_shows_more_when_asked() {
    let rows = 1230;
    let patch: String = std::iter::once(format!("@@ -0,0 +1,{rows} @@\n")).chain((0..rows).map(|i| format!("+line {i}\n"))).collect();
    let (mut app, _) = show(736.0, move || {
        let file = ChangedFile { path: "a.txt".into(), status: FileStatus::Added, additions: rows as u32, patch: patch.into(), ..ChangedFile::default() };
        col().h(600.0).scroll().child(file_diff(signal(file), FileRow { numbered: true, open: signal(false), inline: false, open_file: None, actions: None }).shrink(0.0))
    });
    app.update();
    let has = |app: &TestApp, line: usize| app.elements().iter().any(|found| found.text.as_ref().is_some_and(|text| text.lines().any(|own| own.ends_with(&format!("line {line}")))));
    assert!(!has(&app, 0));
    let head = app.elements().into_iter().find(|found| found.role == Role::Button && found.name.contains("a.txt")).unwrap().el;
    app.click(head);
    app.settle();
    assert!(has(&app, 0) && !has(&app, rows - 1));
    app.move_to(300.0, 300.0);
    app.wheel(0.0, 30_000.0);
    app.settle();
    let more = app.elements().into_iter().find(|found| found.role == Role::Button && found.name.starts_with("Show ")).unwrap().el;
    app.click(more);
    app.settle();
    assert!(has(&app, rows - 1));
}
