//! Holds these pages against Electron in states the tour does not come by: `scenes <scenes.json> <ref-dir> [options]`.
//!
//! A scene says what the service answers and what is pressed. The same file drove Electron when its pictures were taken.
//!   --only text       only scenes with this in their name
//!   --theme dark|light|both
//!   --out dir         pictures
//!   --lines n         how many findings to print for each

use hayai::{testing::TestApp, *};
use klein_app::{App, Keep, MobileDialog};
use klein_kit::{Section, WorkspaceDialog};
use klein_look::icons;
use klein_parity::{Args, Reference};
use klein_wire::{FakeBridge, Klein, Payload, WireError};
use serde_json::{Value, json};
use std::{cell::Cell, path::PathBuf, process::Command, rc::Rc, time::Duration};

const PAGES: [(&str, &str, &str, klein_look::icons::Icon); 11] = [
    ("general", "Preferences", "General", icons::SLIDERS_HORIZONTAL), ("appearance", "Preferences", "Appearance", icons::PALETTE), ("chats", "Agents", "Chats", icons::MESSAGE_SQUARE),
    ("archived", "Agents", "Archived chats", icons::ARCHIVE), ("accounts", "Agents", "Accounts", icons::KEY_ROUND), ("models", "Agents", "Models", icons::BOT), ("tools", "Agents", "Tools and MCP", icons::WRENCH),
    ("machines", "Connections", "Machines", icons::NETWORK), ("computer", "Connections", "Computer use", icons::MONITOR_SMARTPHONE), ("usage", "Klein", "Usage", icons::GAUGE), ("help", "Klein", "Help and about", icons::CIRCLE_HELP),
];

fn real(v: &Value, base: f64) -> Value {
    match v {
        Value::Array(a) => a.iter().map(|v| real(v, base)).collect(),
        Value::Object(o) => match (o.get("$ago").and_then(Value::as_f64), o.get("$in").and_then(Value::as_f64)) {
            (Some(ago), _) => json!(base - ago * 60_000.0),
            (_, Some(within)) => json!(base + within * 1000.0),
            _ => Value::Object(o.iter().map(|(k, v)| (k.clone(), real(v, base))).collect()),
        },
        _ => v.clone(),
    }
}

fn answer(service: &FakeBridge, channel: &str, a: &Value, base: f64) {
    if a["never"] == true {
        service.hold(channel);
    } else if let Some(e) = a["error"].as_str() {
        let e = e.to_owned();
        service.answer_with(channel, move |_| Err(WireError::Service(e.clone())));
    } else {
        service.answer(channel, &real(&a["ok"], base));
    }
}

fn world(s: &Value, base: f64) -> FakeBridge {
    let service = FakeBridge::new();
    let mut settings: Value = serde_json::from_str(include_str!("../../model/src/data/default-settings.json")).unwrap();
    settings["onboarded"] = json!(true);
    for (k, v) in s["settings"].as_object().unwrap() {
        settings[k] = v.clone();
    }
    let mut start = json!({
        "homeDir": "/home/you", "platform": "linux", "projects": [], "chats": [], "connections": real(&s["connections"], base), "layout": { "tabs": [] }, "mobile": s["mobile"], "update": null,
        "settings": settings, "computer": { "paused": false, "chats": [] }, "computerPrompts": [], "themes": [], "pets": [], "archiveKeepsWorking": true,
    });
    for (k, v) in s["boot"].as_object().unwrap() {
        start[k] = v.clone();
    }
    service.answer("app:bootstrap", &start).answer("chats:list", &json!([])).answer("providers:detect", &json!([]));
    for quiet in ["window:ready", "layout:save", "app:pending-approvals"] {
        service.answer(quiet, &Value::Null);
    }
    for (channel, a) in s["answers"].as_object().unwrap() {
        answer(&service, channel, a, base);
    }
    let machine = real(&s["machine"], base);
    service.answer_with("machines:call", move |args| {
        let a = &machine[args.values[0].as_str().unwrap_or_default()];
        match a["error"].as_str() {
            Some(e) => Err(WireError::Service(e.to_owned())),
            None => Ok(Payload::of(&a["ok"])),
        }
    });
    let accounts = real(&s["accounts"], base);
    let standing = accounts.clone();
    service.answer_with("accounts:list", move |args| Ok(Payload::of(&accounts[args.values[0]["provider"].as_str().unwrap_or_default()])));
    service.answer_with("accounts:standing", move |args| Ok(Payload::of(&json!({ "accounts": standing[args.values[0]["provider"].as_str().unwrap_or_default()], "switching": "automatic" }))));
    service
}

struct Stage {
    window: TestApp,
    app: App,
    view: Option<El>,
}
impl Stage {
    fn rest(&mut self, ms: u64) {
        for _ in 0..3 {
            std::thread::sleep(Duration::from_millis(2));
            self.window.advance_ms(ms / 3);
        }
    }
    /// As Electron's walk took them: of the topmost layer first, by name, or by how a summary begins.
    fn find(&self, what: &str, nth: usize, fields: bool) -> Option<El> {
        let all = self.window.elements();
        let is = |r: Role| if fields { matches!(r, Role::TextInput | Role::ComboBox) } else { !matches!(r, Role::TextInput | Role::Dialog | Role::Group | Role::Heading | Role::None | Role::Status | Role::Alert | Role::List | Role::ListItem | Role::Label) };
        let begins = what.strip_prefix('^');
        let fits: Vec<El> = all.iter().filter(|f| is(f.role) && f.bounds.w > 1.0 && match begins {
            Some(b) => f.name.starts_with(b),
            None => f.name == what || f.name.starts_with(&format!("{what}, ")) || self.window.semantics(f.el).label.as_deref() == Some(what) || !fields && f.name.starts_with(&format!("{what} ")) && what.len() > 12,
        }).map(|f| f.el).collect();
        let exact: Vec<El> = all.iter().filter(|f| is(f.role) && f.bounds.w > 1.0 && f.name == what).map(|f| f.el).collect();
        // A menu or a dialog comes after what is under it.
        let fits = if exact.is_empty() { fits } else { exact };
        if nth > 0 { fits.get(nth).copied() } else if all.iter().any(|f| matches!(f.role, Role::Menu) && f.bounds.w > 1.0) { fits.last().copied() } else { fits.first().copied() }
    }
}

fn hold(s: &Value, name: &str, theme: &str, a: &Args) -> Result<(klein_parity::Report, Vec<String>), String> {
    let reference = Reference::open(&a.dir, theme)?;
    let layout = reference.layout("settings", name)?;
    let (base, now) = (layout["clock"]["base"].as_f64().or(layout["clock"]["loaded"].as_f64()).unwrap(), layout["clock"]["now"].as_f64().unwrap());
    klein_model::time::pin_clock(Some(now));
    klein_look::set_scale(2.0);
    klein_look::choose(|c| *c = klein_look::Choice::klein(theme == "dark"));
    let size = (layout["size"][0].as_f64().unwrap() as f32, layout["size"][1].as_f64().unwrap() as f32);
    let options = WindowOptions { width: size.0 as u32, height: size.1 as u32, background: klein_look::tokens().background, ..Default::default() };
    let service = world(s, base);
    let (out, view) = (Rc::new(Cell::new(None)), Rc::new(Cell::new(None)));
    let page = s["page"].as_str().map(str::to_owned);
    let (o, v, from) = (out.clone(), view.clone(), service.clone());
    let window = TestApp::with(options, 2.0, move || {
        klein_look::install();
        let app = App::new(Klein::new(from), Keep::in_memory());
        o.set(Some(app));
        app.start();
        if let Some(page) = page {
            after(Duration::from_millis(400), move || open_settings(app, &page, v));
        }
        col().fill().child(klein_dialogs::layer_with(app, klein_dialogs::Parts { paired_access: Rc::new(|app| Some(klein_machines::paired_access(app))), changes: Rc::new(klein_panel::link_changes) }))
    });
    let mut w = Stage { window, app: out.get().unwrap(), view: None };
    w.window.set_frame(Duration::from_millis(50));
    w.rest(1500);
    w.view = view.get();
    for e in s["events"].as_array().unwrap() {
        service.emit(e[0].as_str().unwrap(), &real(&e[1], base));
    }
    w.rest(600);
    let mut problems = vec![];
    let mut skip = false;
    for step in s["steps"].as_array().unwrap() {
        if std::mem::take(&mut skip) {
            continue;
        }
        let (kind, what, nth) = (step[0].as_str().unwrap(), step[1].as_str().unwrap_or_default().trim_end_matches('$'), step[2].as_u64().unwrap_or(0) as usize);
        let mut press = |w: &mut Stage, what: &str, nth, fields| match w.find(what, nth, fields) {
            Some(e) => {
                assist(e, Assist::Focus);
                if !fields {
                    assist(e, Assist::Click);
                }
                w.window.update();
            }
            None => problems.push(format!("no {what}")),
        };
        match kind {
            "press" => press(&mut w, what, nth, false),
            // With the keyboard, as a click that no pointer made counts for one in Chromium.
            "pressre" => match w.find(what, nth, false) {
                Some(e) => {
                    // As the keyboard gets there, or the first row of a menu isn't lit.
                    for _ in 0..40 {
                        w.window.key(Key::Tab);
                        if w.window.focused() == Some(e) {
                            break;
                        }
                    }
                    w.window.key(Key::Enter);
                }
                None => problems.push(format!("no {what}")),
            },
            "focus" => press(&mut w, what, nth, true),
            "choose" => {
                match w.find(what, 0, true).or_else(|| w.find(what, 0, false)) {
                    Some(e) => _ = assist(e, Assist::Click),
                    None => problems.push(format!("no {what}")),
                }
                w.rest(300);
                let option = step[2].as_str().unwrap();
                match w.window.elements().iter().rfind(|f| f.role == Role::ListItem && f.name == option).map(|f| f.el) {
                    Some(e) => _ = assist(e, Assist::Click),
                    None => problems.push(format!("no option {option}")),
                }
            }
            "type" => w.window.type_text(what),
            "key" => w.window.key(if what == "Tab" { Key::Tab } else { Key::Enter }),
            "wait" => w.rest(step[1].as_u64().unwrap()),
            "job" => w.app.remote_job.set(Some(what.to_owned())),
            "command" => {
                w.app.mobile_open.set(Some(MobileDialog::Revoke));
                skip = true;
            }
            "scroll-dialog" => {
                w.window.move_to(size.0 / 2.0, size.1 / 2.0);
                w.window.wheel(0.0, 5000.0);
                w.window.input(Input::Pointer(None));
            }
            _ => {}
        }
        w.rest(300);
    }
    w.rest(800);
    if let Some(v) = w.view {
        v.scroll_to(None, Some(layout["at"].as_f64().unwrap_or(0.0) as f32), false);
    }
    w.rest(2400);
    let mut args = a.clone();
    args.region = args.region.or(Some(if s["page"].is_string() { page_box(&layout["tree"]) } else { over(&layout["tree"]) }));
    let report = klein_parity::run_ready(&args, theme, "settings", name, &mut w.window)?;
    w.app.close();
    Ok((report, problems))
}
/// The page of Settings, without its frame.
fn page_box(n: &Value) -> Rect {
    fn find(n: &Value) -> Option<Rect> {
        if n["class"].as_str().is_some_and(|c| c.contains("workspace-main")) || n["cls"].as_str().is_some_and(|c| c.contains("workspace-main")) {
            let b = |i: usize| n["box"][i].as_f64().unwrap_or(0.0) as f32;
            return Some(Rect { x: b(0), y: b(1) + 1.0, w: b(2) - 1.0, h: b(3) - 2.0 });
        }
        n["kids"].as_array().into_iter().flatten().find_map(find)
    }
    find(n).unwrap_or(Rect { x: 458.0, y: 97.0, w: 731.0, h: 706.0 })
}
/// The box of the dialog or menu.
fn over(n: &Value) -> Rect {
    fn find(n: &Value) -> Option<Rect> {
        if matches!(n["role"].as_str(), Some("dialog" | "alertdialog" | "menu")) {
            let b = |i: usize| n["box"][i].as_f64().unwrap_or(0.0) as f32;
            return Some(Rect { x: b(0), y: b(1), w: b(2), h: b(3) });
        }
        n["kids"].as_array().into_iter().flatten().filter_map(find).last()
    }
    find(n).unwrap_or(Rect { x: 0.0, y: 0.0, w: 1440.0, h: 900.0 })
}

fn open_settings(app: App, page: &str, view: Rc<Cell<Option<El>>>) {
    let sections: Vec<Section> = PAGES.iter().map(|(id, group, label, icon)| Section { id: id.to_string(), label: label.to_string(), group: Some(group.to_string()), icon: *icon }).collect();
    let current = signal(PAGES.iter().find(|p| p.2 == page).unwrap().0.to_owned());
    _ = WorkspaceDialog::new("Settings", move || sections.clone(), current, move |id| current.set(id)).close_label("Close settings").open(move |id, page| {
        view.set(Some(page.view));
        // The room Settings has around its pages.
        let (all, e) = (window_size(this_window()), col());
        effect(move || {
            let inset = if all.get().0 <= 850.0 { 22.0 } else { 32.0 };
            e.pad_each(inset, 8.0, inset - 6.0, inset);
        });
        e.child(klein_machines::page(app, &id))
    });
}

fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let option = |name: &str| words.iter().position(|w| w == name).and_then(|i| words.get(i + 1)).cloned();
    let scenes: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&words[0]).unwrap()).unwrap();
    let mut a = Args::new(&words[1]);
    a.out = option("--out").map(PathBuf::from);
    if let Some(r) = option("--region") {
        let n: Vec<f32> = r.split(',').map(|n| n.parse().unwrap()).collect();
        a.region = Some(Rect { x: n[0], y: n[1], w: n[2], h: n[3] });
    }
    let lines = option("--lines").map_or(8, |n| n.parse().unwrap());
    if let Some(one) = option("--one") {
        let theme = option("--theme").unwrap();
        match hold(scenes.iter().find(|s| s["name"] == *one).unwrap(), &one, &theme, &a) {
            Ok((r, problems)) => {
                println!("{one} {theme}: {} of {} as they should be, {} findings, {:.2}% visible", r.good, r.items, r.findings.len(), r.apart.visible * 100.0);
                problems.iter().for_each(|p| println!("    ! {p}"));
                r.findings.iter().take(lines).for_each(|f| println!("    {f}"));
            }
            Err(e) => println!("{one} {theme}: {e}"),
        }
        return;
    }
    let themes = match option("--theme").as_deref() {
        Some("both") => vec!["dark", "light"],
        Some("light") => vec!["light"],
        _ => vec!["dark"],
    };
    let only = option("--only").unwrap_or_default();
    let me = std::env::current_exe().unwrap();
    let jobs: Vec<(String, &str)> = scenes.iter().map(|s| s["name"].as_str().unwrap().to_owned()).filter(|n| only.split(',').any(|o| n.contains(o))).flat_map(|n| themes.iter().map(move |t| (n.clone(), *t))).collect();
    for some in jobs.chunks(8) {
        let running: Vec<_> = some.iter().map(|(name, theme)| {
            let layout = Reference::open(&a.dir, theme).and_then(|r| r.layout("settings", name)).unwrap();
            Command::new(&me).args(&words).args(["--one", name]).args(["--theme", theme]).env("TZ", layout["clock"]["zone"].as_str().unwrap_or("UTC")).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap()
        }).collect();
        for (p, (name, _)) in running.into_iter().zip(some) {
            let out = p.wait_with_output().unwrap();
            print!("{}", String::from_utf8_lossy(&out.stdout));
            if !out.status.success() {
                println!("{name} broke: {}", String::from_utf8_lossy(&out.stderr));
            }
        }
    }
}
