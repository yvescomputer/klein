//! Holds what is drawn here against what Electron made of the same texts: where each piece of text is, line by line, and
//! the size of it all. `tools/reference.sh` and `tools/trim.mjs` make the file.

use crate::{ChangedFile, DiffLook, FileRow, FileStatus, diff_view, file_diff, view::{Hooks, Look, markdown}};
use hayai::{testing::TestApp, *};
use serde_json::Value;
use std::{cell::RefCell, rc::Rc};

pub(crate) type Setup = (String, TextStyle, Vec<SpanRun>);
thread_local!(static SHOWN: RefCell<Vec<(El, Rc<dyn Fn() -> Setup>)>> = RefCell::default());

/// Notes a text element with what it shows, for the tests to look at.
pub(crate) fn note(el: El, set: impl Fn() -> Setup + 'static) {
    SHOWN.with_borrow_mut(|all| all.push((el, Rc::new(set))));
}

/// The signs of a formula: each with its place in the element and its size.
type Signs = Rc<dyn Fn() -> Vec<(String, f32, f32, f32)>>;
thread_local!(static FORMULAS: RefCell<Vec<(El, Signs)>> = RefCell::default());
pub(crate) fn note_signs(el: El, signs: impl Fn() -> Vec<(String, f32, f32, f32)> + 'static) {
    FORMULAS.with_borrow_mut(|all| all.push((el, Rc::new(signs))));
}

#[derive(Debug, Clone)]
pub(crate) struct Piece {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
}

const SCALE: f32 = 2.0;

pub(crate) fn jobs() -> serde_json::Map<String, Value> {
    serde_json::from_str(include_str!("../tests/expected/layout.json")).unwrap()
}

pub(crate) fn show(width: f32, build: impl FnOnce() -> El) -> (TestApp, El) {
    SHOWN.take();
    FORMULAS.take();
    klein_look::set_scale(SCALE);
    let made = Rc::new(std::cell::Cell::new(None));
    let out = made.clone();
    let app = TestApp::with(WindowOptions { width: 1000, height: 1400, ..Default::default() }, SCALE, move || {
        klein_look::install();
        klein_look::set_scale(SCALE);
        if std::env::var_os("KLEIN_LIGHT").is_some() {
            klein_look::choose(|choice| *choice = klein_look::Choice::klein(false));
        }
        let inner = build();
        out.set(Some(inner));
        col().fill().bg(move || klein_look::tokens().background).align(Align::Start).children([klein_look::watch_scale(), col().w(width).shrink(0.0).selectable().child(inner)])
    });
    (app, made.get().unwrap())
}

/// Every piece of text on the screen: what lies in one line and has one style.
pub(crate) fn pieces(app: &TestApp) -> Vec<Piece> {
    let mut all = Vec::new();
    for (el, set) in SHOWN.with_borrow(|all| all.clone()) {
        if app.elements().iter().all(|found| found.el != el) {
            continue;
        }
        let (text, base, spans) = set();
        let at = app.on_screen(el);
        let laid = with_text(|system| system.rich_paragraph(&text, &base, &spans, SCALE, at.w * SCALE).in_width(at.w * SCALE));
        for line in 0..laid.line_count() {
            let own = laid.line_range(line);
            for span in &spans {
                let range = span.range.start.max(own.start)..span.range.end.min(own.end);
                if range.is_empty() || span.style.object.is_some() || text[range.clone()].trim().is_empty() {
                    continue;
                }
                let (Some(first), Some(last)) = (laid.selection(range.clone()).first().copied(), laid.selection(range.clone()).last().copied()) else { continue };
                let size = span.style.size.unwrap_or(base.size);
                let above = klein_look::extent(size * SCALE, SCALE).0;
                all.push(Piece {
                    text: text[range].trim().to_owned(), x: at.x + first.x / SCALE, w: (last.x + last.w - first.x) / SCALE,
                    y: at.y + (laid.line_baseline(line) - above) / SCALE - span.style.rise * size,
                });
            }
        }
    }
    all
}

/// What is not where it should be, by more than half a point.
pub(crate) fn compare(name: &str, job: &Value, app: &TestApp, root: El, skip: impl Fn(&str) -> bool) -> Vec<String> {
    let number = |v: &Value| v.as_f64().unwrap() as f32;
    let mut mine = pieces(app);
    let mut wrong = Vec::new();
    let (high, want) = (app.on_screen(root).h, number(&job["height"]));
    if (high - want).abs() > 0.5 {
        wrong.push(format!("{name}: {high} high, not {want}"));
    }
    for line in job["lines"].as_array().unwrap() {
        let (text, x, y, w) = (line[0].as_str().unwrap(), number(&line[1]), number(&line[2]), number(&line[3]));
        if skip(text) {
            continue;
        }
        let near = (0..mine.len()).filter(|at| mine[*at].text == text).min_by(|a, b| {
            let far = |at: &usize| (mine[*at].x - x).abs() + (mine[*at].y - y).abs();
            far(a).total_cmp(&far(b))
        });
        let Some(at) = near else {
            wrong.push(format!("{name}: no {text:?} at {x} {y}"));
            continue;
        };
        let found = mine.swap_remove(at);
        // The space a line ends with counts for one and not for the other. Hayai rounds each run up to whole pixels.
        if (found.x - x).abs() > 0.6 || (found.y - y).abs() > 0.5 || (found.w - w).abs() > 5.5 {
            wrong.push(format!("{name}: {text:?} at {:.2} {:.2} (w {:.2}), not {x} {y} (w {w})", found.x, found.y, found.w));
        }
    }
    wrong.extend(mine.iter().filter(|piece| !skip(&piece.text)).map(|piece| format!("{name}: {:?} at {:.2} {:.2} is too much", piece.text, piece.x, piece.y)));
    wrong
}

/// The signs of all formulas that are not where KaTeX puts them.
fn compare_signs(name: &str, job: &Value, app: &TestApp) -> Vec<String> {
    let all = app.elements();
    let mut mine: Vec<_> = FORMULAS.with_borrow(|formulas| formulas.clone()).into_iter().filter(|(el, _)| all.iter().any(|found| found.el == *el)).flat_map(|(el, signs)| {
        let at = app.on_screen(el);
        signs().into_iter().map(move |(text, x, y, size)| (text, at.x + x, at.y + y, size))
    }).collect();
    let mut wrong = Vec::new();
    for sign in job["math"].as_array().into_iter().flatten().flat_map(|formula| formula["glyphs"].as_array().unwrap()) {
        let number = |at: usize| sign[at].as_f64().unwrap() as f32;
        let (x, y, size) = (number(1), number(2), number(5));
        // Signs in one text: where it begins is enough, and that the others are there.
        for (nth, one) in sign[0].as_str().unwrap().chars().enumerate() {
            let far = |at: &usize| (mine[*at].1 - x - nth as f32 * 0.01).abs() + (mine[*at].2 - y).abs();
            let Some(at) = (0..mine.len()).filter(|at| mine[*at].0 == one.encode_utf8(&mut [0; 4]) as &str).min_by(|a, b| far(a).total_cmp(&far(b))) else {
                wrong.push(format!("{name}: no {one:?} at {x} {y}"));
                continue;
            };
            let found = mine.remove(at);
            if nth == 0 && ((found.1 - x).abs() > 0.5 || (found.2 - y).abs() > 0.75 || (found.3 - size).abs() > 0.05) {
                wrong.push(format!("{name}: {one:?} at {:.2} {:.2} ({:.2}), not {x} {y} ({size})", found.1, found.2, found.3));
            }
        }
    }
    wrong.extend(mine.iter().filter(|sign| !sign.0.trim().is_empty()).map(|sign| format!("{name}: {:?} at {:.2} {:.2} is too much", sign.0, sign.1, sign.2)));
    wrong
}

pub(crate) fn shown_markdown(job: &Value) -> (TestApp, El) {
    let (text, width) = (Rc::<str>::from(job["args"][0].as_str().unwrap()), job["args"][1].as_f64().unwrap() as f32);
    let live = job["args"][3].as_bool().unwrap_or(false);
    let hooks = Hooks { open_file: Some(Rc::new(|_| ())), ..Hooks::default() };
    let (mut app, root) = show(width, move || markdown(move || text.clone(), move || live, Look::REPLY, hooks));
    app.update();
    (app, root)
}

#[test]
fn text_is_where_electron_has_it() {
    let only = std::env::var("KLEIN_ONLY").ok();
    let mut wrong = Vec::new();
    for (name, job) in &jobs() {
        if job["call"] != "showMarkdown" || only.as_ref().is_some_and(|only| !name.starts_with(only.as_str())) {
            continue;
        }
        let (mut app, root) = shown_markdown(job);
        // Arrows, ticks and emoji come from whatever font the system has, and are as wide as that.
        let skip = |text: &str| name.starts_with("html") && matches!(text, "body" | "x" | "a" | "b") || text.contains(['→', '✓', '🎉']);
        wrong.extend(compare(name, job, &app, root, skip));
        wrong.extend(compare_signs(name, job, &app));
        if let Ok(folder) = std::env::var("KLEIN_SHOTS") {
            std::fs::write(format!("{folder}/{name}.png"), app.picture().png()).unwrap();
        }
    }
    assert!(wrong.is_empty(), "{} places:\n{}", wrong.len(), wrong.join("\n"));
}

/// The prose of the chat Klein shows without accounts, against `chat/transcript` of the whole window: the room each text
/// takes, and where what stands out in it is.
#[test]
fn the_demo_chat_is_as_in_the_window() {
    const REPLY: &str = "Retries are in. The helper now backs off exponentially with jitter:\n\n```ts\nfor (let attempt = 0; attempt <= retries; attempt++) {\n  try {\n    return await fetchJson(url, init);\n  } catch (error) {\n    if (attempt === retries) throw error;\n    await sleep(2 ** attempt * 250 + Math.random() * 100);\n  }\n}\n```\n\nKey changes:\n\n- `retries` defaults to **3**, configurable per call\n- Aborts are *never* retried\n- All 8 tests pass";
    type Case = (&'static str, &'static str, bool, Look, f32, f32, &'static [(&'static str, f32, f32)]);
    let cases: [Case; 4] = [
        ("added", "Added `backoff()` in `src/lib/backoff.ts` and used it from the fetch helper.", false, Look::REPLY, 736.0, 23.5, &[("Added", 0.0, 3.0), ("backoff()", 50.03, 4.0), ("src/lib/backoff.ts", 142.54, 4.0)]),
        ("thinking", "The helper lives in src/lib/fetch.ts. I should wrap the request in an exponential backoff loop and make the retry count configurable.", false, Look::THINKING, 712.0, 42.0, &[]),
        ("narration", "Found **7 call sites** across 3 files: `src/lib/fetch.ts` (the definition), `src/api/users.ts` (4 calls), and `src/api/posts.ts` (2 calls). All of them pass through the shared helper, so the retry change covers every request.", false, Look::NARRATION, 736.0, 43.0,
            &[("7 call sites", 42.05, 1.5), ("src/lib/fetch.ts", 203.88, 3.0), ("src/api/users.ts", 422.93, 3.0), ("src/api/posts.ts", 3.8, 24.5)]),
        ("reply", REPLY, true, Look::REPLY, 736.0, 379.5, &[("ts", 16.0, 48.5), ("Key changes:", 0.0, 269.5), ("retries", 24.93, 306.0), ("3", 155.05, 304.5), ("never", 89.91, 332.0)]),
    ];
    let mut wrong = Vec::new();
    for (name, text, live, look, width, high, places) in cases {
        let (mut app, root) = show(width, move || markdown(move || text.into(), move || live, look, Hooks::default()));
        app.update();
        if (app.on_screen(root).h - high).abs() > 0.5 {
            wrong.push(format!("{name}: {} high, not {high}", app.on_screen(root).h));
        }
        let mine = pieces(&app);
        for (text, x, y) in places {
            match mine.iter().find(|piece| piece.text == *text) {
                Some(piece) if (piece.x - x).abs() <= 0.5 && (piece.y - y).abs() <= 0.5 => {}
                piece => wrong.push(format!("{name}: {text:?} at {piece:?}, not {x} {y}")),
            }
        }
        if let Ok(folder) = std::env::var("KLEIN_SHOTS") {
            // There, the pointer is on the code.
            app.move_to(300.0, 150.0);
            app.settle();
            std::fs::write(format!("{folder}/demo-{name}.png"), app.picture().png()).unwrap();
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn diffs_are_as_electron_draws_them() {
    let mut wrong = Vec::new();
    for (name, job) in &jobs() {
        let args = &job["args"];
        let file = job["call"] == "showFile";
        if job["call"] != "showDiff" && !file {
            continue;
        }
        let patch = Rc::<str>::from(if file { &args[0]["patch"] } else { &args[0] }.as_str().unwrap());
        let (wide, numbered) = (args[1].as_f64().unwrap() as f32, args[2].as_bool().unwrap_or(true));
        let (mut app, _) = show(wide, move || {
            if !file {
                return diff_view(move || patch.clone(), DiffLook { numbered, ..DiffLook::default() });
            }
            let changed = ChangedFile { path: "src/lib/backoff.ts".into(), status: FileStatus::Added, additions: 3, deletions: 1, patch, ..ChangedFile::default() };
            let row = FileRow { numbered: true, open: signal(true), inline: true, open_file: Some(Rc::new(|_| ())), actions: None };
            col().w(736.0).pin(Some(-8.0), Some(0.0), None, None).child(file_diff(signal(changed), row))
        });
        app.update();
        let all = app.elements();
        for line in job["lines"].as_array().unwrap() {
            let (text, x, y) = (line[0].as_str().unwrap(), line[1].as_f64().unwrap() as f32, line[2].as_f64().unwrap() as f32);
            // Rows are set many at once, so only the place of the whole is known.
            let place = all.iter().filter_map(|found| {
                let at = found.text.as_ref()?.split('\n').enumerate().filter(|(_, own)| own.trim() == text || own.contains(text)).map(|(at, _)| found.bounds.y + at as f32 * 20.0);
                at.min_by(|a, b| (a - y).abs().total_cmp(&(b - y).abs())).map(|top| (found.bounds, top))
            }).min_by(|a, b| (a.1 - y).abs().total_cmp(&(b.1 - y).abs()));
            match place {
                Some((bounds, top)) if (-1.0..=10.0).contains(&(y - top)) && x >= bounds.x - 0.5 => {}
                Some((bounds, top)) => wrong.push(format!("{name}: {text:?} in {bounds:?} at {top}, not {x} {y}")),
                None => wrong.push(format!("{name}: no {text:?}")),
            }
        }
        if let Ok(folder) = std::env::var("KLEIN_SHOTS") {
            std::fs::write(format!("{folder}/{name}.png"), app.picture().png()).unwrap();
        }
    }
    assert!(wrong.is_empty(), "{} places:\n{}", wrong.len(), wrong.join("\n"));
}
