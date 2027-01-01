//! The tool held against itself: what is the same is the same, and what is wrong is found and named.
//! `tests/reference` is the chat list of Electron's window in the demo, with made-up chats; `take` cuts it anew.

#[path = "../examples/sidebar.rs"]
mod sidebar;

use hayai::{Rect, testing::Picture};
use klein_parity::{Args, Kind, Reference, Report, Shot, compare, run_one, states};
use serde_json::{Value, json};
use sidebar::{Slip, sidebar};
use std::path::{Path, PathBuf};

fn here() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/reference")
}
fn want() -> Shot {
    Reference::open(&here(), "dark").unwrap().shot("chat", "navigation").unwrap()
}
const ALL: Rect = Rect { x: 0.0, y: 0.0, w: 280.0, h: 900.0 };

#[test]
fn the_reference_is_like_itself() {
    let (a, b) = (want(), want());
    let (r, _) = compare(&a, &b, ALL, 0.5);
    assert!(r.findings.is_empty(), "{:#?}", r.findings);
    assert!(r.items > 25 && r.good == r.items, "{} of {}", r.good, r.items);
    assert_eq!((r.apart.raw, r.apart.visible), (0.0, 0.0));
}

/// Everything lower by so many pixels of the picture.
fn lower(s: &mut Shot, by: u32) {
    let (w, h) = (s.picture.w, s.picture.h);
    let row = (w * 4) as usize;
    let mut rgba = s.picture.rgba[..row].repeat(by as usize);
    rgba.extend(&s.picture.rgba[..(h - by) as usize * row]);
    s.picture = Picture { w, h, rgba };
    let d = by as f32 / 2.0;
    for i in &mut s.items {
        for r in [&mut i.rect, &mut i.seen, &mut i.ink].into_iter().chain(&mut i.others) {
            r.y += d;
        }
    }
}

#[test]
fn a_shifted_copy_is_found_out() {
    let a = want();
    let mut b = want();
    lower(&mut b, 4);
    let (r, _) = compare(&a, &b, ALL, 0.5);
    let moved = r.findings.iter().find(|f| f.kind == "moved").unwrap();
    assert_eq!(moved.what, "by 0,+2", "{:#?}", r.findings);
    // One line for all of them, and nothing is called missing.
    assert!(moved.count >= 25 && r.count("missing") == 0 && r.count("text") == 0, "{:#?}", r.findings);
    assert!(r.good * 5 < r.items && r.apart.visible > 0.01, "{} of {}, {:?}", r.good, r.items, r.apart);
    // Half a point is a pixel, and allowed.
    let mut c = want();
    lower(&mut c, 1);
    assert_eq!(compare(&a, &c, ALL, 0.5).0.count("moved"), 0);
    assert!(compare(&a, &c, ALL, 0.3).0.count("moved") >= 25);
}

fn held(slip: Slip, region: Option<Rect>) -> Report {
    let mut args = Args::new(here());
    args.region = region;
    let (r, problems) = run_one(&args, "dark", "chat", "navigation", &|_| sidebar(slip)).unwrap();
    assert!(problems.is_empty(), "{problems:?}");
    r
}
fn lines(r: &Report) -> String {
    r.findings.iter().map(|f| format!("{f}\n")).collect()
}

#[test]
fn a_sidebar_made_by_hand_is_almost_right() {
    let r = held(Slip::None, Some(ALL));
    assert!(r.findings.is_empty() && r.good == r.items, "{} of {}\n{}", r.good, r.items, lines(&r));
    assert!(r.apart.visible < 0.001, "{:?}", r.apart);
}

#[test]
fn what_is_wrong_in_it_is_named() {
    let found = |slip, kind: &str, says: &str| {
        let r = held(slip, None);
        let f = r.findings.iter().find(|f| f.kind == kind && f.to_string().contains(says));
        assert!(f.is_some(), "{slip:?}: no {kind} \"{says}\" in\n{}", lines(&r));
        // Short: one thing that is wrong does not fill a page.
        assert!(r.findings.len() <= 5, "{slip:?}:\n{}", lines(&r));
        f.unwrap().clone()
    };
    // Three chats with their titles, the list they are in and the head of the group.
    assert_eq!(found(Slip::Lower(3.0), "moved", "by 0,+3").count, 8);
    found(Slip::Lower(1.0), "moved", "by 0,+1");
    found(Slip::NoDone, "missing", "Composer morph timing");
    assert_eq!(found(Slip::Bold, "text", "bolder").count, 3);
    // Two are amber; the red one has a line of its own.
    assert_eq!(found(Slip::Grey, "color", "Approval").count, 2);
    found(Slip::Grey, "color", "Failed");
    found(Slip::Name, "name", "button \"Search chats\" at 8,78 264x30 is called \"Search\"");
    found(Slip::Narrow(6.0), "size", "-6 wide, 0 high");
    found(Slip::Narrow(6.0), "edge", "right edge moved by -6");
    found(Slip::Icon, "icon", "icon list-filter");
}

/// The demo runs on Electron's clock: its page showed "56s" for the command that began 48 s before it loaded, and the greeting of its day.
#[test]
fn the_demo_has_the_time_of_the_reference() {
    let clock = Reference::open(&here(), "dark").unwrap().clock("chat", "navigation").unwrap();
    assert!(clock.now > clock.loaded && clock.now - clock.loaded < 120_000.0, "{clock:?}");
    let (loaded, now) = (clock.loaded, clock.now);
    run_one(&Args::new(here()), "dark", "chat", "navigation", &|stage| {
        assert_eq!(stage.clock, clock);
        assert_eq!(klein_model::time::now(), now);
        let demo = stage.demo();
        // The oldest chat of the demo is days old and the newest minutes, whenever this runs.
        let ages: Vec<f64> = demo.chats.iter().map(|c| loaded - c.updated_at).collect();
        assert!(ages.iter().all(|a| (0.0..30.0 * klein_model::time::DAY).contains(a)), "{ages:?}");
        assert_eq!(((now - (loaded - 48_000.0)) / 1000.0).floor(), 56.0);
        let noon = klein_model::time::zoned(now, &klein_model::time::zone());
        assert_eq!(klein_model::greeting::greeting(&noon), "Happy New Year. What's first?");
        sidebar(Slip::None)
    }).unwrap();
}

#[test]
fn only_the_region_counts() {
    let top = Rect { h: 300.0, ..ALL };
    let r = held(Slip::Lower(3.0), Some(top));
    assert!(r.findings.is_empty(), "{}", lines(&r));
}

/// `cargo test -p klein-parity --test sidebar take -- --ignored`, with the references in `~/.cache/klein-hayai/ref`.
#[test]
#[ignore = "cuts the reference anew"]
fn take() {
    let all = PathBuf::from(std::env::var("HOME").unwrap()).join(".cache/klein-hayai").join(std::env::var("REF").unwrap_or("ref".into()));
    let reference = Reference::open(&all, "dark").unwrap();
    assert!(states("chat").contains(&"navigation".to_string()));
    let (mut layout, shot) = (reference.layout("chat", "navigation").unwrap(), reference.shot("chat", "navigation").unwrap());
    fn keep(n: &mut Value) -> bool {
        if n["id"] == "chats-sidebar" || n["class"].as_str().is_some_and(|c| c.contains("sidebar-toggle")) {
            return true;
        }
        let Some(kids) = n["kids"].as_array_mut() else { return false };
        kids.retain_mut(keep);
        !kids.is_empty()
    }
    keep(&mut layout["tree"]);
    layout["size"] = json!([ALL.w, ALL.h]);
    layout["vars"] = json!({});
    let to = here().join("dark/chat");
    shot.picture.crop(0, 0, ALL.w as u32 * 2, ALL.h as u32 * 2).save(to.join("navigation.png")).unwrap();
    std::fs::write(to.join("navigation.json"), format!("{layout}\n")).unwrap();
    assert!(shot.items.iter().any(|i| i.kind == Kind::Control));
}
