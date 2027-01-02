//! The command: one process for each state, all at once, and a list at the end.

use crate::{compare::{self, Report}, drawn, pixels, reference::Reference, seen::{Shot, cut, grown}, tour::{self, Stage}};
use hayai::{El, Rect, testing::TestApp};
use serde_json::{Value, json};
use std::{io::Read, panic::{AssertUnwindSafe, catch_unwind}, path::{Path, PathBuf}, process::{Child, Command, ExitCode, Stdio}, time::{Duration, Instant}};

const USAGE: &str = "klein-parity <ref-dir> [options]
  --theme dark|light|both   dark
  --part chat               only this part: chat, start, settings, dialogs, panels, surfaces, or claude, codex or antigravity for a run of agents
  --state navigation        only this state, by the name of its file
  --region x,y,w,h          only what is in there, in logical pixels
  --out dir                 pictures (Electron, Hayai, differences) and summary.json
  --against dir             compare with another reference instead of drawing anything
  --near 0.5                how far something may be off, in logical pixels
  --lines 14                how many findings to print for each state, 0 for all
  --jobs 16                 how many states at once
  --json                    print the summary as JSON instead of text
Exit code: 0 all alike, 1 something differs, 2 something did not run.";

/// What to compare and how.
#[derive(Clone, Debug)]
pub struct Args {
    pub dir: PathBuf,
    pub themes: Vec<String>,
    pub part: Option<String>,
    pub state: Option<String>,
    pub region: Option<Rect>,
    pub out: Option<PathBuf>,
    /// Another reference to take the place of Hayai.
    pub against: Option<PathBuf>,
    /// How far something may be off, in logical pixels.
    pub near: f32,
    pub lines: usize,
    pub jobs: usize,
    pub json: bool,
    /// This is a process for just one state.
    one: bool,
}

impl Args {
    /// Everything in a folder of references, in the dark theme.
    pub fn new(dir: impl Into<PathBuf>) -> Args {
        Args {
            dir: dir.into(), themes: vec!["dark".into()], part: None, state: None, region: None, out: None, against: None, near: 0.5, lines: 14,
            jobs: std::thread::available_parallelism().map_or(4, |n| n.get()), json: false, one: false,
        }
    }

    fn read(mut words: impl Iterator<Item = String>) -> Result<Args, String> {
        let mut a = Args::new("");
        while let Some(w) = words.next() {
            let mut value = || words.next().ok_or_else(|| format!("{w} wants a value"));
            let number = |s: String| s.parse::<f32>().map_err(|_| format!("{s} is not a number"));
            match w.as_str() {
                "--theme" => a.themes = match value()?.as_str() {
                    "both" => vec!["dark".into(), "light".into()],
                    t @ ("dark" | "light") => vec![t.into()],
                    t => return Err(format!("there is no theme {t}")),
                },
                "--part" => {
                    let p = value()?;
                    if !tour::parts().contains(&p.as_str()) {
                        return Err(format!("there is no part {p}; there are {}", tour::parts().join(", ")));
                    }
                    a.part = Some(p);
                }
                "--state" => a.state = Some(value()?),
                "--region" => {
                    let v = value()?;
                    let n: Vec<f32> = v.split(',').filter_map(|n| n.trim().parse().ok()).collect();
                    let [x, y, w, h] = n[..] else { return Err(format!("{v} is not x,y,w,h")) };
                    a.region = Some(Rect { x, y, w, h });
                }
                "--out" => a.out = Some(value()?.into()),
                "--against" => a.against = Some(value()?.into()),
                "--near" => a.near = number(value()?)?,
                "--lines" => a.lines = number(value()?)? as usize,
                "--jobs" => a.jobs = (number(value()?)? as usize).max(1),
                "--json" => a.json = true,
                "--one" => a.one = true,
                "-h" | "--help" => return Err(String::new()),
                o if o.starts_with("--") => return Err(format!("there is no option {o}")),
                dir if a.dir.as_os_str().is_empty() => a.dir = dir.into(),
                more => return Err(format!("what is {more}?")),
            }
        }
        if a.dir.as_os_str().is_empty() { Err("which folder has the references?".into()) } else { Ok(a) }
    }

    /// For a process of its own.
    fn words(&self, theme: &str, part: &str, state: &str) -> Vec<String> {
        let mut w = vec![self.dir.display().to_string(), "--one".into(), "--theme".into(), theme.into(), "--part".into(), part.into(), "--state".into(), state.into(), "--near".into(), self.near.to_string()];
        if let Some(r) = self.region {
            w.extend(["--region".into(), format!("{},{},{},{}", r.x, r.y, r.w, r.h)]);
        }
        for (k, v) in [("--out", &self.out), ("--against", &self.against)] {
            if let Some(v) = v {
                w.extend([k.into(), v.display().to_string()]);
            }
        }
        w
    }
}

/// The whole command. `build` makes the window: it is called first thing inside it, after the theme, scale and clock are set.
pub fn main(build: impl Fn(&Stage) -> El) -> ExitCode {
    run(Some(&build))
}

/// The command as long as there is no window: it can still compare two references.
pub fn without_a_window() -> ExitCode {
    run(None)
}

type Build<'a> = Option<&'a dyn Fn(&Stage) -> El>;

fn run(build: Build) -> ExitCode {
    let args = match Args::read(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(why) => {
            eprintln!("{why}{}{USAGE}", if why.is_empty() { "" } else { "\n\n" });
            return ExitCode::from(2);
        }
    };
    if build.is_none() && args.against.is_none() {
        eprintln!("klein-window does not export its root yet, so there is nothing to draw. Use --against, or an example that calls klein_parity::main.");
        return ExitCode::from(2);
    }
    if args.one {
        let (theme, part, state) = (&args.themes[0], args.part.clone().unwrap_or_default(), args.state.clone().unwrap_or_default());
        let line = match one(&args, theme, &part, &state, build) {
            Ok(v) => v,
            Err(e) => json!({"error": e}),
        };
        println!("{line}");
        return ExitCode::SUCCESS;
    }
    match all(&args) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::from(2)
        }
    }
}

// ---- One state ----

/// Draws one state and compares it. Also gives what could not be done on the way there, and writes pictures if `out` is set.
pub fn run_one(args: &Args, theme: &str, part: &str, state: &str, build: &dyn Fn(&Stage) -> El) -> Result<(Report, Vec<String>), String> {
    look(args, theme, part, state, Some(build))
}

/// The same for a window that got where it should be in its own way, such as to a state the tour does not reach.
pub fn run_ready(args: &Args, theme: &str, part: &str, state: &str, app: &mut TestApp) -> Result<Report, String> {
    let want = Reference::in_theme(&args.dir, theme)?.shot(part, state)?;
    let got = drawn::shot(app, want.size);
    hold(args, theme, part, state, &want, &got)
}

fn look(args: &Args, theme: &str, part: &str, state: &str, build: Build) -> Result<(Report, Vec<String>), String> {
    let reference = Reference::open(&args.dir, theme)?;
    let want = reference.shot(part, state)?;
    let (got, problems) = match (&args.against, build) {
        (Some(dir), _) => (Reference::open(dir, theme)?.shot(part, state)?, vec![]),
        (None, Some(build)) => tour::walk(&reference, part, state, theme == "dark", build)?,
        (None, None) => return Err("there is nothing to draw".into()),
    };
    Ok((hold(args, theme, part, state, &want, &got)?, problems))
}

/// Compares two pictures of a state, such as one of `shot` with one that no walk reaches, and writes pictures if `out` is set.
pub fn hold(args: &Args, theme: &str, part: &str, state: &str, want: &Shot, got: &Shot) -> Result<Report, String> {
    if (want.picture.w, want.picture.h) != (got.picture.w, got.picture.h) {
        return Err(format!("the pictures have different sizes: {:?} and {:?}", want.picture, got.picture));
    }
    let window = Rect { x: 0.0, y: 0.0, w: want.size.0, h: want.size.1 };
    let region = args.region.map_or(window, |r| cut(r, window));
    if region.w < 1.0 || region.h < 1.0 {
        return Err("the region is not in the window".into());
    }
    let (report, map) = compare::compare(want, got, region, args.near);
    if let Some(out) = &args.out {
        pictures(&out.join(theme).join(part), state, want, got, &report, &map, window).map_err(|e| format!("{}: {e}", out.display()))?;
    }
    Ok(report)
}

/// `<state>.png` with everything at half the size, and `<state>-1.png` and so on with the worst findings close up.
fn pictures(dir: &Path, state: &str, want: &Shot, got: &Shot, report: &Report, map: &pixels::Map, window: Rect) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    // From an earlier run, which may have found more.
    for n in 1..=CLOSE_UPS {
        _ = std::fs::remove_file(dir.join(format!("{state}-{n}.png")));
    }
    pixels::sheet(&want.picture, &got.picture, map, 0.5).save(dir.join(format!("{state}.png")))?;
    for (i, f) in report.findings.iter().take(CLOSE_UPS).enumerate() {
        let mut r = grown(f.place, 12.0);
        (r.w, r.h) = (r.w.min(480.0), r.h.min(320.0));
        let r = cut(r, window);
        if r.w < 2.0 || r.h < 2.0 {
            continue;
        }
        let part = pixels::map(&want.picture, &got.picture, want.scale(), r, &[]);
        pixels::sheet(&want.picture, &got.picture, &part, if r.w < 200.0 { 2.0 } else { 1.0 }).save(dir.join(format!("{state}-{}.png", i + 1)))?;
    }
    Ok(())
}
const CLOSE_UPS: usize = 8;

fn one(args: &Args, theme: &str, part: &str, state: &str, build: Build) -> Result<Value, String> {
    let (report, problems) = catch_unwind(AssertUnwindSafe(|| look(args, theme, part, state, build))).map_err(|e| {
        let said = e.downcast_ref::<String>().cloned().or(e.downcast_ref::<&str>().map(|s| s.to_string()));
        format!("it panicked: {}", said.unwrap_or_default().lines().next().unwrap_or_default())
    })??;
    let mut v = report.json();
    v["lines"] = report.findings.iter().map(|f| f.to_string()).collect();
    v["problems"] = problems.into();
    Ok(v)
}

// ---- All of them ----

struct Job {
    theme: String,
    part: String,
    state: String,
    child: Option<(Child, std::thread::JoinHandle<String>, Instant)>,
    done: Option<Value>,
}
/// Longer than any state takes, even on a busy computer.
const PATIENCE: Duration = Duration::from_secs(55);

fn all(args: &Args) -> Result<ExitCode, String> {
    let mut jobs = vec![];
    for theme in &args.themes {
        let reference = Reference::open(&args.dir, theme)?;
        for part in tour::parts().iter().filter(|p| args.part.as_deref().is_none_or(|a| a == **p)) {
            for state in tour::states(part).into_iter().filter(|s| args.state.as_ref().is_none_or(|a| a == s) && reference.has(part, s)) {
                jobs.push(Job { theme: theme.clone(), part: part.to_string(), state, child: None, done: None });
            }
        }
    }
    if jobs.is_empty() {
        let known: Vec<String> = tour::parts().iter().filter(|p| args.part.as_deref().is_none_or(|a| a == **p)).flat_map(|p| tour::states(p)).collect();
        return Err(format!("{} has no such state. There can be {}", args.dir.display(), known.join(", ")));
    }
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    while jobs.iter().any(|j| j.done.is_none()) {
        for i in 0..jobs.len() {
            let busy = jobs.iter().filter(|j| j.child.is_some()).count();
            let j = &mut jobs[i];
            if j.done.is_none() && j.child.is_none() && busy < args.jobs {
                match start(&me, args, j) {
                    Ok(c) => j.child = Some(c),
                    Err(e) => j.done = Some(json!({"error": e})),
                }
            }
            let Some((child, _, since)) = &mut j.child else { continue };
            let late = since.elapsed() > PATIENCE;
            if late {
                _ = child.kill();
            }
            if let Ok(Some(status)) = child.try_wait() {
                let (_, said, _) = j.child.take().unwrap();
                let said = said.join().unwrap_or_default();
                let v = said.lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok().filter(Value::is_object));
                j.done = Some(v.unwrap_or_else(|| json!({"error": if late { format!("took longer than {} s", PATIENCE.as_secs()) } else { format!("ended with {status}") }})));
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    let mut states = vec![];
    for j in &jobs {
        let mut v = j.done.clone().unwrap_or_default();
        (v["theme"], v["part"], v["state"]) = (j.theme.clone().into(), j.part.clone().into(), j.state.clone().into());
        states.push(v);
    }
    let sum = |k: &str| states.iter().filter_map(|s| s[k].as_u64()).sum::<u64>();
    let failed = states.iter().filter(|s| s["error"].is_string()).count();
    let ran: Vec<&Value> = states.iter().filter(|s| s["error"].is_null()).collect();
    let mean = |k: &str| ran.iter().filter_map(|s| s[k].as_f64()).sum::<f64>() / ran.len().max(1) as f64;
    let whole = json!({"items": sum("items"), "good": sum("good"), "visible": mean("visible"), "raw": mean("raw"), "failed": failed, "states": states});
    if let Some(out) = &args.out {
        std::fs::create_dir_all(out).and_then(|()| std::fs::write(out.join("summary.json"), format!("{whole:#}\n"))).map_err(|e| format!("{}: {e}", out.display()))?;
    }
    if args.json {
        println!("{whole:#}");
    } else {
        print!("{}", tell(&whole, args));
    }
    let wrong = states.iter().any(|s| s["findings"].as_array().is_some_and(|f| !f.is_empty()) || s["problems"].as_array().is_some_and(|p| !p.is_empty()));
    Ok(ExitCode::from(if failed > 0 { 2 } else { wrong as u8 }))
}

fn start(me: &Path, args: &Args, j: &Job) -> Result<(Child, std::thread::JoinHandle<String>, Instant), String> {
    let mut c = Command::new(me);
    c.args(args.words(&j.theme, &j.part, &j.state)).stdin(Stdio::null()).stdout(Stdio::piped());
    // The demo's "yesterday" and "3:05 PM" are those of the clock Electron had.
    let clock = Reference::open(&args.dir, &j.theme).and_then(|r| r.clock(&j.part, &j.state))?;
    if let Some(zone) = clock.zone {
        c.env("TZ", zone);
    }
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().ok_or("no output")?;
    // Read while it runs: what it says may be longer than the pipe holds.
    let said = std::thread::spawn(move || {
        let mut s = String::new();
        _ = out.read_to_string(&mut s);
        s
    });
    Ok((child, said, Instant::now()))
}

fn tell(whole: &Value, args: &Args) -> String {
    let mut out = String::new();
    let percent = |v: &Value| v.as_f64().unwrap_or(0.0) * 100.0;
    let states = whole["states"].as_array().map(Vec::as_slice).unwrap_or_default();
    for s in states {
        let name = |k: &str| s[k].as_str().unwrap_or_default();
        out += &format!("{}{}/{}", if args.themes.len() > 1 { format!("{}/", name("theme")) } else { String::new() }, name("part"), name("state"));
        if let Some(e) = s["error"].as_str() {
            out += &format!("  did not run: {e}\n");
            continue;
        }
        out += &format!("  {} of {} as they should be, {:.2} % of the pixels visibly differ\n", s["good"], s["items"], percent(&s["visible"]));
        let all = |k: &str| s[k].as_array().into_iter().flatten().filter_map(Value::as_str);
        let lines = if args.lines == 0 { usize::MAX } else { args.lines };
        // The last ones are closest to the state.
        let problems: Vec<&str> = all("problems").collect();
        let left = problems.len().saturating_sub(lines.min(4));
        if left > 0 {
            out += &format!("  step    {left} earlier ones failed (--lines 0)\n");
        }
        problems[left..].iter().for_each(|p| out += &format!("  step    {p}\n"));
        all("lines").take(lines).for_each(|l| out += &format!("  {l}\n"));
        let more = all("lines").count().saturating_sub(lines);
        if more > 0 {
            out += &format!("  and {more} more (--lines 0)\n");
        }
    }
    if states.len() > 1 {
        out += &format!("All {} states: {} of {} as they should be, {:.2} % of the pixels visibly differ, {} did not run\n", states.len(), whole["good"], whole["items"], percent(&whole["visible"]), whole["failed"]);
    }
    if let Some(dir) = &args.out {
        out += &format!("Pictures (Electron, Hayai, differences; numbered as the findings) and summary.json are in {}\n", dir.display());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_go_to_the_process_of_a_state() {
        let read = |s: &str| Args::read(s.split(' ').map(String::from));
        let a = read("ref --theme light --region 0,0,280,900 --out x --near 1").unwrap();
        let b = Args::read(a.words("light", "chat", "navigation").into_iter()).unwrap();
        assert!(b.one && b.region == a.region && b.out == a.out && b.near == 1.0 && b.themes == ["light"] && b.state.as_deref() == Some("navigation"));
        assert!(read("ref --region 1,2").is_err() && read("ref --part hall").is_err() && read("--json").is_err() && read("ref --out").is_err());
    }
}
