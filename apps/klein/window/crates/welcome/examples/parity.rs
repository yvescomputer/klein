//! The welcome beside Electron's: `cargo run -p klein-welcome --example parity -- <references> [<state>…] --out <dir>`.
//! The references are `<references>/{dark,light}/welcome/<state>.{png,json}`.

#[path = "../tests/common/mod.rs"]
mod common;

use klein_parity::{Args, Reference, run_ready};
use std::{path::PathBuf, process::Command};

const STATES: [&str; 18] = [
    "opening", "welcome", "welcome-short", "accounts", "install", "sign-in", "waiting", "ready", "second-signing-in", "second-label",
    "second-account", "manual-switching", "narrow", "short", "extras", "extras-project", "extras-narrow", "welcome-ready",
];

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let out = args.iter().position(|a| a == "--out").map(|i| PathBuf::from(args.drain(i..i + 2).nth(1).unwrap()));
    let dir = PathBuf::from(args.remove(0));
    // Each state has a process of its own: the look of a window belongs to the whole process.
    if args.first().is_some_and(|a| a == "--one") {
        return one(dir, &args[1], &args[2], out);
    }
    let states: Vec<&str> = if args.is_empty() { STATES.to_vec() } else { args.iter().map(String::as_str).collect() };
    let me = std::env::current_exe().unwrap();
    let all: Vec<_> = ["dark", "light"].iter().flat_map(|theme| states.iter().map(move |state| (*theme, *state))).collect();
    for some in all.chunks(6) {
        let running: Vec<_> = some.iter().map(|(theme, state)| {
            let mut run = Command::new(&me);
            run.arg(&dir).args(["--one", theme, state]);
            if let Some(out) = &out {
                run.arg("--out").arg(out);
            }
            run.stdout(std::process::Stdio::piped()).spawn().unwrap()
        }).collect();
        for run in running {
            print!("{}", String::from_utf8_lossy(&run.wait_with_output().unwrap().stdout));
        }
    }
}

fn one(dir: PathBuf, theme: &str, state: &str, out: Option<PathBuf>) {
    let reference = Reference::in_theme(&dir, theme).unwrap();
    let layout = reference.layout("welcome", state).unwrap();
    let side = |i: usize| layout["size"][i].as_f64().unwrap() as f32;
    let scale = reference.shot_scale("welcome", state, side(0)).unwrap();
    let later = ["narrow", "short", "extras-narrow"].contains(&state);
    let (w, h) = if later { (1080.0, 850.0) } else { (side(0), side(1)) };
    let mut window = common::Welcome::new(theme == "dark", w, h, scale);
    window.reach(match state {
        "narrow" | "short" => "manual-switching",
        _ => state,
    });
    window.window.resize(side(0), side(1), scale);
    window.go(1500);
    let mut args = Args::new(dir);
    args.out = out;
    match run_ready(&args, theme, "welcome", state, &mut window.window) {
        Err(e) => println!("== {theme} {state}: {e}"),
        Ok(report) => {
            println!("== {theme} {state}: {} of {} are right, {} findings, raw {:?}, visible {:?}", report.good, report.items, report.findings.len(), report.apart.raw, report.apart.visible);
            for f in report.findings.iter().take(14) {
                println!("   {f}");
            }
        }
    }
}
