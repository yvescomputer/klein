//! Walks the window as `test/ui/studio/tour.cjs` does: by accessible names and menu commands, never by how it is built.

use crate::{dom, drawn, reference::{Clock, Reference}, seen::{Shot, apart, key, without_numbers}};
use hayai::{Assist, El, Input, Key, Mods, PointerButton, Role, WindowOptions, assist, testing::{Found, TestApp}};
use serde_json::Value;
use std::{cell::RefCell, rc::Rc, time::Duration};

type OnCommand = Rc<dyn Fn(&str)>;

/// What the window is to show, and how the walk reaches it.
pub struct Stage {
    pub part: String,
    pub dark: bool,
    pub clock: Clock,
    /// What `DEMO_PANEL` was for Electron: surfaces that are open in the side panel from the start, separated by commas.
    pub panels: &'static str,
    commands: RefCell<Vec<OnCommand>>,
}

impl Stage {
    /// The demo workspace with its times as they were in Electron's.
    pub fn demo(&self) -> klein_model::demo::Demo {
        klein_model::demo::load_with(self.clock.loaded, self.workflow())
    }
    /// What `DEMO_WORKFLOW` was for Electron: the run of agents in the first chat.
    pub fn workflow(&self) -> Option<&str> {
        agent_of_run(&self.part).map(|_| self.part.as_str())
    }
    /// Takes the commands of the application menu: "toggle-history", "search", "new-tab" and so on, as the channel
    /// `klein:menu` brings them. Call it while the window is built.
    pub fn on_command(&self, f: impl Fn(&str) + 'static) {
        self.commands.borrow_mut().push(Rc::new(f));
    }
}

/// Where a control is looked for.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Within {
    All,
    Sidebar,
    Workspace,
    Dialog,
    Tabs,
}
use Within::*;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Act {
    OpenSidebar,
    /// The first of these names that is found, as a regular expression would: `^` and `$` stand for the ends, and upper and lower case
    /// count only if the flag says so.
    Press(Within, &'static [&'static str], bool),
    Menu(Within, &'static [&'static str]),
    /// The context menu of the first chat in the sidebar.
    ChatMenu,
    Command(&'static str),
    Key(Key, bool),
    Type(&'static str),
    FocusMessage,
    FocusSearch,
    /// Opens everything that Electron opened.
    Expand(Within),
    Wait(u64),
}
use Act::*;

struct Step {
    name: &'static str,
    acts: Vec<Act>,
    /// How often Escape is pressed after its picture is taken.
    escapes: u8,
}

pub fn parts() -> &'static [&'static str] {
    &["chat", "start", "settings", "dialogs", "panels", "surfaces", "claude", "codex", "antigravity"]
}

/// In the parts that are a run of agents: the agent the tour picks.
fn agent_of_run(part: &str) -> Option<&'static [&'static str]> {
    match part {
        "claude" => Some(&["^Check the offline queue"]),
        "codex" => Some(&["^profile_windows"]),
        "antigravity" => Some(&["^@docs"]),
        _ => None,
    }
}

/// What `reference.sh` makes of a step's name.
fn file(step: &str) -> String {
    let words: Vec<String> = step.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
    words.join("-")
}

/// The states of a part in the order they are reached.
pub fn states(part: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for s in steps(part) {
        let name = file(s.name);
        // Visited twice, only the second picture is kept.
        out.retain(|n| *n != name);
        out.push(name);
    }
    out
}

fn steps(part: &str) -> Vec<Step> {
    let s = |name, acts: &[Act], escapes| Step { name, acts: acts.to_vec(), escapes };
    let back = Act::Key(Key::Backspace, false);
    if let Some(agent) = agent_of_run(part) {
        return vec![
            s("run", &[], 0),
            s("run launcher", &[Press(All, &["^Show side panel"], true)], 0),
            s("run panel", &[Press(Workspace, &["^Open in the side panel"], true)], 0),
            s("run agent", &[Press(All, agent, true)], 0),
            s("run opened", &[Expand(All)], 0),
        ];
    }
    match part {
        "chat" => {
            let mut all = vec![
                s("window", &[], 0),
                s("navigation", &[OpenSidebar], 0),
                s("chat menu", &[OpenSidebar, ChatMenu], 1),
                s("project menu", &[OpenSidebar], 1),
                s("sort and filter", &[OpenSidebar, Press(Sidebar, &["sort", "filter", "view"], false)], 1),
                s("transcript", &[Expand(Workspace)], 0),
                s("context", &[Press(All, &["^Pin context$", "^Context$"], true)], 1),
                s("permission", &[Press(All, &["^Permission"], true)], 1),
                s("model", &[Press(Workspace, &["model", "^Claude Code", "Opus"], false)], 1),
                s("commands", &[FocusMessage, Type("/"), Wait(300)], 1),
                s("clear", &[back], 0),
                s("mentions", &[Type("@"), Wait(400)], 1),
                s("clear", &[back], 0),
                s("typed", &[Type("Check this")], 0),
                s("search", &[back, back, back, back, back, back, back, back, back, back, Command("search")], 1),
                s("find", &[Command("find")], 1),
            ];
            for name in ["chat 2", "chat 3", "chat 4"] {
                all.push(s(name, &[Act::Key(Key::PageDown, true), Wait(500), Expand(Workspace)], 0));
            }
            all.push(s("rename", &[OpenSidebar, ChatMenu, Press(All, &["^Rename"], true)], 1));
            all
        }
        "start" => vec![
            s("new chat", &[Command("new-tab")], 0),
            s("folder picker", &[Press(Workspace, &["project", "folder", "klein-kit", "notebook"], false)], 1),
            s("computer picker", &[Press(Workspace, &["computer", "studio", "where"], false)], 1),
            s("agent picker", &[Press(Workspace, &["model", "agent", "Claude", "Codex"], false)], 1),
            s("drafting", &[FocusMessage, Type("Hello")], 0),
        ],
        "settings" => {
            let page = |step, name: &'static [&'static str]| s(step, &[Press(Dialog, name, true), Wait(350), Expand(Dialog)], 0);
            vec![
                // Opening the settings belongs to the first page: only steps have pictures.
                s("settings: General", &[Command("settings"), Wait(300), Press(Dialog, &["^General"], true), Wait(350), Expand(Dialog)], 0),
                page("settings: Appearance", &["^Appearance"]),
                page("settings: Chats", &["^Chats"]),
                page("settings: Archived chats", &["^Archived chats"]),
                page("settings: Models", &["^Models"]),
                page("settings: Tools and MCP", &["^Tools and MCP"]),
                page("settings: Machines", &["^Machines"]),
                s("machines: Connections", &[Press(Dialog, &["^Connections"], true)], 0),
                s("machines: Terminal", &[Press(Dialog, &["^Terminal"], true)], 0),
                s("machines: Files", &[Press(Dialog, &["^Files"], true)], 0),
                page("settings: Computer use", &["^Computer use"]),
                page("settings: Usage", &["^Usage"]),
                page("settings: Help and about", &["^Help and about"]),
                s("settings search", &[FocusSearch, Type("theme")], 0),
            ]
        }
        "dialogs" => [("command: Import chats", "Import chats"), ("command: background", "background"), ("command: Clean up worktrees", "Clean up worktrees"), ("command: Connect a phone", "Connect a phone"), ("command: Project settings", "Project settings"), ("command: Keyboard shortcuts", "Keyboard shortcuts")]
            .map(|(name, row)| s(name, &[Command("search"), Wait(500), Type(row), Wait(520), Act::Key(Key::Enter, false), Wait(620)], 2)).into(),
        "surfaces" => vec![
            s("surface: Files", &[Wait(900), Press(Tabs, &["^Files"], true)], 0),
            s("surface: Document", &[Press(Tabs, &["^Document"], true)], 0),
            s("surface: Computer", &[Press(Tabs, &["^Computer"], true)], 0),
            s("surface: Checklist", &[Press(Tabs, &["^Checklist"], true)], 0),
            s("surface: Changes", &[Press(Tabs, &["^Changes"], true)], 0),
            s("surface: Run", &[Press(Tabs, &["^Run"], true)], 0),
            s("surface menu", &[Act::Menu(Tabs, &["^Files"])], 1),
        ],
        "panels" => vec![
            s("launcher", &[Press(All, &["^Show side panel"], true)], 0),
            s("review", &[Command("review")], 0),
            s("run", &[Command("run")], 0),
            s("checklist", &[Command("checklist")], 0),
            s("tab menu", &[Act::Menu(Tabs, &["Files", "Changes", "Run"])], 1),
            s("maximize", &[Press(All, &["maximise", "maximize", "fill", "expand"], false)], 0),
        ],
        _ => vec![],
    }
}

fn says(name: &str, any: &[&str], case: bool) -> bool {
    let fold = |s: &str| if case { s.to_string() } else { s.to_lowercase() };
    let name = fold(name.trim());
    any.iter().any(|p| {
        let p = fold(p);
        match (p.strip_prefix('^'), p.strip_suffix('$')) {
            (Some(p), Some(_)) => name == p[..p.len() - 1],
            (Some(p), None) => name.starts_with(p),
            (None, Some(p)) => name.ends_with(p),
            _ => name.contains(&p),
        }
    })
}

/// The state of the walk: the app, and what it came across that was not there.
struct Walk<'a> {
    app: TestApp,
    stage: Rc<Stage>,
    reference: &'a Reference,
    /// Layout of the state before this step and of the one it leads to.
    before: Option<Value>,
    after: Value,
    problems: Vec<String>,
}

/// Draws one state and everything on the way there. Also says what could not be done on the way.
pub fn walk(reference: &Reference, part: &str, state: &str, dark: bool, build: &dyn Fn(&Stage) -> El) -> Result<(Shot, Vec<String>), String> {
    let end = states(part).iter().position(|s| s == state).ok_or_else(|| format!("{part} has no state {state}"))?;
    let all = steps(part);
    let last = (0..all.len()).rev().find(|i| file(all[*i].name) == states(part)[end]).unwrap();
    let layout = reference.layout(part, state)?;
    let size = &layout["size"];
    let size = (size[0].as_f64().unwrap_or(1440.0) as f32, size[1].as_f64().unwrap_or(900.0) as f32);
    let clock = reference.clock(part, state)?;
    klein_model::time::pin_clock(Some(clock.now));
    let skipped = reference.skipped(part);

    let stage = Rc::new(Stage { part: part.into(), dark, clock, panels: if part == "surfaces" { "files,document,computer,checklist,review,run" } else { "" }, commands: RefCell::default() });
    let scale = reference.shot_scale(part, state, size.0)?;
    klein_look::set_scale(scale);
    klein_look::choose(|c| *c = klein_look::Choice::klein(dark));
    let options = WindowOptions { width: size.0 as u32, height: size.1 as u32, background: klein_look::tokens().background, ..Default::default() };
    let app = TestApp::with(options, scale, || build(&stage));
    let mut w = Walk { app, stage, reference, before: None, after: layout, problems: vec![] };
    w.app.set_frame(Duration::from_millis(50));
    // On Electron's screen the pointer never left the middle, and lit what it was on.
    w.middle();
    w.rest(1500);

    for (i, step) in all.iter().enumerate().take(last + 1) {
        if i != last && let Ok(layout) = w.reference.layout(part, &file(step.name)) {
            w.after = layout;
        } else if i == last {
            w.after = w.reference.layout(part, state)?;
        }
        if let Ok(c) = w.reference.clock(part, &file(step.name)) {
            klein_model::time::pin_clock(Some(c.now));
        }
        if !skipped.iter().any(|s| s == step.name) {
            step.acts.iter().for_each(|a| w.act(step.name, *a));
        }
        w.rest(if i == last { 2500 } else { 700 });
        if i == last {
            break;
        }
        for _ in 0..step.escapes {
            w.app.key(Key::Escape);
            w.rest(120);
        }
        w.before = Some(std::mem::take(&mut w.after));
    }
    let shot = drawn::shot(&mut w.app, size);
    Ok((shot, w.problems))
}

impl Walk<'_> {
    /// Lets time pass, and work on other threads report back.
    fn rest(&mut self, ms: u64) {
        for _ in 0..3 {
            std::thread::sleep(Duration::from_millis(2));
            // A picture behind the window takes longer to be drawn.
            self.app.wait_background();
            self.app.advance_ms(ms / 3);
        }
    }

    fn act(&mut self, step: &str, a: Act) {
        let missing = match a {
            OpenSidebar => {
                if self.sidebar(&self.app.elements()).is_none() {
                    self.act(step, Command("toggle-history"));
                }
                None
            }
            Press(within, names, case) => self.find(within, names, case).map_or(Some(names.join(" or ")), |f| {
                self.press(&f);
                None
            }),
            Act::Menu(within, names) => self.find(within, names, true).map_or(Some(names.join(" or ")), |f| {
                self.context(f.el);
                None
            }),
            ChatMenu => {
                let all = self.app.elements();
                let first = self.sidebar(&all).and_then(|s| drawn::inside(&all, s).iter().find(|f| f.role == Role::Tab).cloned());
                first.map_or(Some("the first chat in the sidebar".into()), |f| {
                    self.context(f.el);
                    None
                })
            }
            Command(name) => {
                let all = self.stage.commands.borrow().clone();
                all.iter().for_each(|f| f(name));
                self.app.update();
                self.rest(300);
                all.is_empty().then(|| format!("anything that takes the command {name} (Stage::on_command)"))
            }
            Act::Key(key, ctrl) => {
                self.app.key_with(key, Mods { ctrl, ..Mods::default() });
                self.rest(120);
                None
            }
            Type(s) => {
                self.app.type_text(s);
                self.rest(120);
                None
            }
            FocusMessage => self.focus(All, Some("Message")),
            FocusSearch => self.focus(Dialog, None),
            Expand(within) => {
                self.expand(step, within);
                None
            }
            Wait(ms) => {
                self.rest(ms);
                None
            }
        };
        if let Some(m) = missing {
            self.problems.push(format!("{step}: found no {}", m.replace(['^', '$'], "")));
        }
    }

    fn sidebar<'f>(&self, all: &'f [Found]) -> Option<&'f Found> {
        all.iter().find(|f| f.name == "Chats" && f.text.is_none() && f.bounds.h > 200.0)
    }

    fn within(&self, all: &[Found], within: Within) -> Vec<Found> {
        let of = |role: Role| -> Vec<Found> { all.iter().filter(|f| f.role == role).flat_map(|f| drawn::inside(all, f)).cloned().collect() };
        let without = |role: Role| -> Vec<Found> {
            let (side, out) = (self.sidebar(all).map(|s| drawn::inside(all, s)).unwrap_or_default(), of(role));
            all.iter().filter(|f| !side.iter().chain(&out).any(|s| s.el == f.el)).cloned().collect()
        };
        match within {
            All => all.to_vec(),
            Sidebar => self.sidebar(all).map(|s| drawn::inside(all, s).to_vec()).unwrap_or_default(),
            Workspace => without(Role::Dialog),
            Dialog => of(Role::Dialog),
            Tabs => of(Role::TabList),
        }
    }

    /// The control Electron's walk took: the first one with such a name. Where several have one, the order here may be another, so it is
    /// the one closest to where that was.
    fn find(&self, within: Within, names: &[&str], case: bool) -> Option<Found> {
        let all = self.within(&self.app.elements(), within);
        let fits: Vec<Found> = all.into_iter().filter(|f| dom::is_control(drawn::role(f.role)) && f.bounds.w > 1.0 && says(&f.name, names, case)).collect();
        let there = self.before.as_ref().and_then(|l| target(l, within, names, case));
        match there {
            Some(t) => fits.into_iter().min_by(|a, b| apart(a.bounds, t).total_cmp(&apart(b.bounds, t))),
            None => fits.into_iter().next(),
        }
    }

    /// As `focus()` and `click()` in the page: without the pointer, which would leave something looking hovered.
    fn press(&mut self, f: &Found) {
        assist(f.el, Assist::Focus);
        if !assist(f.el, Assist::Click) && !self.app.semantics(f.el).disabled {
            self.problems.push(format!("\"{}\" does nothing when it is pressed", f.name));
        }
        self.app.update();
    }

    fn context(&mut self, el: El) {
        let b = self.app.on_screen(el);
        // Electron's menu was asked of the element itself, wherever it was. Here the pointer has to hit it, and only the end of a
        // tab may stick out of the strip.
        let over = el.hovered();
        let x = [b.x + 20.0, b.x + b.w / 2.0, b.x + b.w - 8.0].into_iter().find(|x| {
            self.app.move_to(*x, b.y + 8.0);
            self.app.update();
            over.peek()
        });
        self.app.move_to(x.unwrap_or(b.x + 20.0), b.y + 8.0);
        for down in [true, false] {
            self.app.input(Input::Button { button: PointerButton::Right, down });
        }
        self.middle();
        self.rest(250);
    }

    fn middle(&mut self) {
        let size = &self.after["size"];
        self.app.move_to(size[0].as_f64().unwrap_or(1440.0) as f32 / 2.0, size[1].as_f64().unwrap_or(900.0) as f32 / 2.0);
    }

    fn focus(&mut self, within: Within, name: Option<&str>) -> Option<String> {
        let all = self.within(&self.app.elements(), within);
        let field = all.iter().find(|f| matches!(f.role, Role::TextInput | Role::ComboBox) && name.is_none_or(|n| f.name == n || self.app.semantics(f.el).label.as_deref() == Some(n)));
        let Some(f) = field else { return Some(format!("text field{}", name.map(|n| format!(" \"{n}\"")).unwrap_or_default())) };
        assist(f.el, Assist::Focus);
        self.app.update();
        None
    }

    /// Opens what is closed here and was open in Electron after this step. Menus were not, so they stay closed here too.
    fn expand(&mut self, step: &str, within: Within) {
        let (mut open, mut shut) = (vec![], vec![]);
        // In the settings only the explanations are opened, in the chat everything that is not a menu.
        dom::each(&self.after["tree"], &mut |n| {
            if within == Dialog && n["role"] == "dialog" || within != Dialog && n["id"] == "workspace" {
                dom::each(n, &mut |n| {
                    if if within == Dialog { n["tag"] == "summary" } else { n["aria-expanded"] == "true" } {
                        let name = without_numbers(&key(&dom::spoken(n)));
                        // What these are called while they are shut.
                        for (now, before) in [("Showless", "Showmore"), ("Hidedetails", "Showdetails")] {
                            if name == now {
                                shut.push(before.to_owned());
                            }
                        }
                        open.push(name);
                    }
                });
            }
        });
        // Something may say another thing while it is shut, as the work of a turn does: what was shut in its place before this step.
        if let Some(before) = &self.before {
            let mut places = vec![];
            dom::each(&self.after["tree"], &mut |n| if n["aria-expanded"] == "true" { places.push((n["class"].clone(), n["box"].clone())) });
            dom::each(&before["tree"], &mut |n| if n["aria-expanded"] == "false" && places.iter().any(|(class, at)| *class == n["class"] && *at == n["box"]) {
                shut.push(without_numbers(&key(&dom::spoken(n))));
            });
        }
        let mut pressed: Vec<El> = vec![];
        for _ in 0..4 {
            let closed: Vec<Found> = self.within(&self.app.elements(), within).into_iter().filter(|f| {
                !pressed.contains(&f.el) && f.role != Role::ComboBox && self.app.semantics(f.el).expanded == Some(false) && {
                    let name = without_numbers(&key(&f.name));
                    // A request says what it would run only while it is shut.
                    open.contains(&name) || shut.contains(&name) || open.iter().any(|open| open.len() > 8 && name.starts_with(open.as_str()))
                }
            }).collect();
            if closed.is_empty() {
                break;
            }
            for f in closed {
                // Electron's were opened without being focused, which would also bring them into view.
                assist(f.el, Assist::Click);
                self.app.update();
                pressed.push(f.el);
            }
            self.rest(250);
        }
        let all: Vec<String> = self.app.elements().iter().map(|f| without_numbers(&key(&f.name))).collect();
        let lost: Vec<&String> = open.iter().filter(|o| !o.is_empty() && !all.contains(o)).collect();
        if let Some(first) = lost.first() {
            self.problems.push(format!("{step}: {} of {} things that were opened are not here, such as \"{}\"", lost.len(), open.len(), first.chars().take(60).collect::<String>()));
        }
    }
}

/// Where the control was that Electron's walk took.
fn target(layout: &Value, within: Within, names: &[&str], case: bool) -> Option<hayai::Rect> {
    fn go(n: &Value, inside: bool, within: Within, fits: &dyn Fn(&Value) -> bool) -> Option<hayai::Rect> {
        let inside = inside || match within {
            All => true,
            Sidebar => n["id"] == "chats-sidebar",
            Workspace => n["id"] == "workspace",
            Dialog => n["role"] == "dialog",
            Tabs => n["role"] == "tablist",
        };
        if inside && fits(n) {
            let b: Vec<f32> = n["box"].as_array()?.iter().filter_map(Value::as_f64).map(|v| v as f32).collect();
            return Some(hayai::Rect { x: *b.first()?, y: *b.get(1)?, w: *b.get(2)?, h: *b.get(3)? });
        }
        dom::kids(n).find_map(|k| go(k, inside, within, fits))
    }
    let pressable = |n: &Value| matches!(n["tag"].as_str(), Some("button" | "a" | "summary")) || matches!(n["role"].as_str(), Some("button" | "tab" | "menuitem" | "menuitemradio" | "combobox" | "row"));
    go(&layout["tree"], false, within, &|n| pressable(n) && says(&dom::spoken(n), names, case))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_have_the_names_of_the_files() {
        assert_eq!(states("chat")[..3], ["window", "navigation", "chat-menu"]);
        // The second "clear" is the one with a picture.
        let chat = states("chat");
        let at = |s: &str| chat.iter().position(|n| n == s).unwrap();
        assert!(at("clear") > at("mentions") && chat.iter().filter(|s| *s == "clear").count() == 1);
        assert_eq!(states("dialogs")[2], "command-clean-up-worktrees");
        assert_eq!(parts().iter().map(|p| states(p).len()).sum::<usize>(), 19 + 5 + 14 + 6 + 7 + 6 + 3 * 5);
    }

    #[test]
    fn names_are_matched_as_by_the_tour() {
        assert!(says("Pin context", &["^Pin context$", "^Context$"], true) && !says("Pin context here", &["^Pin context$"], true));
        assert!(says("Filter chats", &["sort", "filter"], false) && !says("Filter chats", &["^filter"], true));
    }
}
