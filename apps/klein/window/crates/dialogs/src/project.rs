//! A project's settings: its name, colour, icon, folders and pet, how its new worktrees are set up, and what they left behind.
//!
//! The setup comes from Klein, or from `.klein/worktree.json` in the repository. Nothing is kept before Save.

use crate::{common::*, folders::{folders, server_name}, project_icon::{SYMBOLS, project_icon, symbol_icon}, worktrees::worktrees};
use hayai::*;
use klein_app::App;
use klein_kit::{Button, ConfirmDialog, Dialog, Feel, IconButton, Segment, Select, Size, TextField, Tip, Variant, dialog_error, dialog_head, fading, radio_keys, ring, segmented, toggle};
use klein_look::{Type, Typed, icons, size, tokens, words};
use klein_model::{shared::worktree_setup::{WORKTREE_SETUP_FILE, quoted}, state::shorten_path};
use klein_wire::*;
use std::{cell::Cell, rc::Rc};

const COLORS: [ProjectColor; 7] = [ProjectColor::Blue, ProjectColor::Violet, ProjectColor::Teal, ProjectColor::Green, ProjectColor::Amber, ProjectColor::Rose, ProjectColor::Slate];

pub fn watch(app: App) {
    follow(app, move || app.project_settings.get(), move || app.close_project_settings(), move |id, done| {
        let project = app.projects.with(|p| p.iter().find(|p| p.id == id).cloned());
        settings(app, project.unwrap_or_default(), move || done())
    });
}

/// One pattern a line, without the empty ones. The service checks them again.
fn patterns(s: &str) -> Vec<String> {
    s.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum From_ {
    Repo,
    Custom,
}

/// What is typed and chosen, beside what there was.
#[derive(Clone)]
struct Draft {
    app: App,
    project: Rc<Project>,
    name: Signal<String>,
    color: Signal<ProjectColor>,
    icon: Signal<Option<ProjectChangesIcon>>,
    folders: Signal<Vec<String>>,
    commands: Signal<Vec<String>>,
    pet: Signal<Option<String>>,
    info: Signal<Option<ProjectSetupInfo>>,
    source: Signal<From_>,
    patterns: Signal<String>,
    command: Signal<String>,
    /// The command of the repository may run here.
    allow: Signal<bool>,
    /// Ask again about files that look like secrets.
    asking: Signal<bool>,
    error: Signal<Option<String>>,
    saving: Signal<bool>,
    there: Rc<dyn Fn() -> bool>,
}

fn kept_icon(i: &ProjectIcon) -> Option<ProjectChangesIcon> {
    match i {
        ProjectIcon::Symbol(s) => Some(ProjectChangesIcon::Symbol(ProjectChangesIconSymbol { name: s.name.clone() })),
        ProjectIcon::Image(i) => Some(ProjectChangesIcon::Image(ProjectChangesIconImage { file: i.file.clone() })),
        // From a service newer than this window.
        ProjectIcon::Unknown(_) => None,
    }
}

impl Draft {
    fn changes(&self) -> ProjectChanges {
        let p = &self.project;
        let name = self.name.with(|n| n.trim().to_string());
        let (color, icon, folders, commands, pet) = (self.color.get(), self.icon.get(), self.folders.get(), self.commands.get(), self.pet.get());
        ProjectChanges {
            name: (name != p.name).then_some(name),
            color: (color != p.color).then_some(color),
            icon: (icon != p.icon.as_ref().and_then(kept_icon)).then_some(icon),
            additional_folders: (folders != p.additional_folders.clone().unwrap_or_default()).then_some(folders),
            allowed_commands: (commands != p.allowed_commands.clone().unwrap_or_default()).then_some(commands),
            pet: (pet != p.pet).then_some(pet),
        }
    }
    fn with_info<R>(&self, f: impl FnOnce(&ProjectSetupInfo) -> R) -> Option<R> {
        self.info.with(|i| i.as_ref().map(f))
    }
    fn repo_command(&self) -> String {
        self.with_info(|i| i.repo.as_ref().map(|r| r.command.clone())).flatten().unwrap_or_default()
    }
    fn following(&self) -> bool {
        self.source.get() == From_::Repo && self.with_info(|i| i.repo.is_some()) == Some(true)
    }
    /// What Save stores: a setup of this computer's own, or none, which is the file of the repository or the default.
    fn wanted(&self) -> Option<WorktreeSetup> {
        (!self.following()).then(|| WorktreeSetup { copy: self.patterns.with(|p| patterns(p)), command: self.command.with(|c| c.trim().to_string()) })
    }
    fn asks_to_run(&self) -> bool {
        self.following() && !self.repo_command().is_empty()
    }
    fn allow_changed(&self) -> bool {
        self.asks_to_run() && Some(self.allow.get()) != self.with_info(|i| i.repo_allowed == Some(true))
    }
    /// Another source is a change of its own, even while both say the same.
    fn setup_edited(&self) -> bool {
        let (following, wanted) = (self.following(), self.wanted());
        self.with_info(|i| following != (i.custom.is_none() && i.repo.is_some()) || wanted.is_some_and(|w| w != *i.custom.as_ref().unwrap_or(&i.effective))).unwrap_or_default() || self.allow_changed()
    }
    fn edited(&self) -> bool {
        self.setup_edited() || self.asking.get() || self.changes() != ProjectChanges::default()
    }
    /// Following the file shows it. Taking it over starts from what it says.
    fn switch(&self, to: From_) {
        self.source.set(to);
        let base = self.with_info(|i| if to == From_::Repo { i.repo.clone() } else { i.custom.clone().or(i.repo.clone()).or(Some(i.effective.clone())) }).flatten();
        if let Some(b) = base {
            self.patterns.set(b.copy.join("\n"));
            self.command.set(b.command);
        }
    }
    fn add(&self, path: String) {
        if path == self.project.path {
            return self.error.set(Some(format!("{} is this project's main folder already.", leaf(&path))));
        }
        self.folders.update(|f| if !f.contains(&path) { f.push(path) });
    }
    fn save(&self, close: impl Fn() + 'static) {
        if !untrack(|| self.edited()) {
            return close();
        }
        self.saving.set(true);
        self.error.set(None);
        let me = self.clone();
        let changes = untrack(|| self.changes());
        // One after the other. What failed is said, and what comes after it is not done.
        let setup = {
            let me = self.clone();
            move || {
                if !untrack(|| me.setup_edited()) {
                    return close();
                }
                let (wanted, command) = untrack(|| (me.wanted(), me.repo_command()));
                let allowed = untrack(|| me.allow_changed()).then(|| me.allow.peek().then_some(command.as_str()));
                let m = me.clone();
                me.app.save_project_setup(&me.project.id, wanted.as_ref(), allowed).then(move |r| m.or_say(r.map(drop), || {
                    m.app.project_settings_saved();
                    close();
                }));
            }
        };
        let secrets = {
            let me = self.clone();
            move || {
                if !me.asking.peek() {
                    return setup();
                }
                let m = me.clone();
                me.app.machines_forget_secrets(&MachineForgetSecretsParams { project_id: me.project.id.clone() }).then(move |r| m.or_say(r.map(drop), setup));
            }
        };
        if changes == ProjectChanges::default() {
            return secrets();
        }
        self.app.update_project(&self.project.id, &changes).then(move |r| me.or_say(r.map(drop), secrets));
    }
    fn or_say(&self, r: Result<(), String>, then: impl FnOnce()) {
        if !(self.there)() {
            return;
        }
        match r {
            Ok(()) => then(),
            Err(e) => {
                self.error.set(Some(e));
                self.saving.set(false);
            }
        }
    }
}

fn settings(app: App, project: Project, done: impl Fn() + 'static) -> Overlay {
    let ask = Rc::new(Cell::new(None::<Rc<dyn Fn() -> bool>>));
    let asked = ask.clone();
    Dialog::new(project.name.clone()).width(560.0).bare().on_dismiss(move || {
        let f = asked.take();
        asked.set(f.clone());
        f.is_some_and(|f| f())
    }).on_close(done).open(move |close| {
        let d = Draft {
            app, name: signal(project.name.clone()), color: signal(project.color.clone()), icon: signal(project.icon.as_ref().and_then(kept_icon)), folders: signal(project.additional_folders.clone().unwrap_or_default()),
            commands: signal(project.allowed_commands.clone().unwrap_or_default()), pet: signal(project.pet.clone()), info: signal(None), source: signal(From_::Custom), patterns: signal(String::new()),
            command: signal(String::new()), allow: signal(false), asking: signal(false), error: signal(None), saving: signal(false), there: Rc::new(here()), project: Rc::new(project),
        };
        // Changes are not lost by a slip.
        let (me, shut) = (d.clone(), close.act());
        let dismiss: Rc<dyn Fn() -> bool> = Rc::new(move || {
            if !untrack(|| me.edited()) {
                return false;
            }
            let (closed, shut) = (app.counted(), shut.clone());
            ConfirmDialog::new("Discard changes?", format!("Your changes to {}'s settings haven't been saved.", me.project.name), "Discard", shut).danger().on_close(closed).open();
            true
        });
        ask.set(Some(dismiss.clone()));
        let shut = close.act();
        let cross = move || if !dismiss() { shut() };

        let me = d.clone();
        app.project_setup(&d.project.id).then(move |r| {
            if !(me.there)() {
                return;
            }
            match r {
                Ok(i) => {
                    me.source.set(if i.custom.is_none() && i.repo.is_some() { From_::Repo } else { From_::Custom });
                    me.patterns.set(i.effective.copy.join("\n"));
                    me.command.set(i.effective.command.clone());
                    me.allow.set(i.repo_allowed == Some(true));
                    me.info.set(Some(i));
                }
                Err(e) => me.error.set(Some(e)),
            }
        });
        let remote = d.project.connection_id.is_some();
        if !remote {
            app.load_machines();
        }

        let pets = app.pets.with(|p| !p.is_empty());
        let body = col().gap(24.0).children([identity(&d), places(&d)]);
        if d.project.allowed_commands.as_ref().is_some_and(|c| !c.is_empty()) {
            body.child(allowed(&d));
        }
        if pets {
            body.child(section([pet(&d)]));
        }
        body.child(setup(&d));
        if !remote {
            body.child(section([unused(&d)]));
        }
        let (error, saving, info) = (d.error, d.saving, d.info);
        let (me, shut) = (d.clone(), close.act());
        let (whole, view) = scrolling(body, 12.0, 4.0, 12.0);
        view.label("Project settings");
        col().shrink(1.0).min_h(0.0).pad_each(0.0, 20.0, 0.0, 0.0).children([
            inset(dialog_head(d.project.name.clone(), Some(icons::FOLDER_COG), [], signal(true), cross)),
            col().shrink(1.0).min_h(0.0).pad_each(0.0, 12.0, 0.0, 12.0).child(whole),
            col().shrink(0.0).child_if(memo(move || error.with(Option::is_some)), move || inset(dialog_error(move || error.get().unwrap_or_default())).pad_each(20.0, 0.0, 20.0, 12.0)),
            col().h(1.0).shrink(0.0).bg(|| tokens().hairline),
            row().justify(Justify::End).gap(8.0).pad(20.0, 12.0).shrink(0.0).children([
                Button::new("Cancel").on_click(close.act()).el(),
                Button::new("Save").variant(Variant::Primary).disabled(move || saving.get() || info.with(Option::is_none) && error.with(Option::is_none)).on_click(move || me.save(shut.clone())).el(),
            ]),
        ])
    })
}

// ---- Parts ----

/// What is not a list stands 8 further in, as a list reaches 8 further than the words above it.
fn within(e: El) -> El {
    col().shrink(0.0).pad(8.0, 0.0).child(e)
}
fn heading(s: &str) -> El {
    within(words(s.to_string(), Type::new(size::TEXT_UI, 20.0).weight(size::MEDIUM)).color(|| tokens().foreground).role(Role::Heading))
}
fn about(s: &str) -> El {
    col().shrink(0.0).pad_each(8.0, 0.0, 8.0, 4.0).child(words(s.to_string(), Type::UI).color(|| tokens().muted))
}
fn section(children: impl IntoIterator<Item = El>) -> El {
    col().gap(4.0).shrink(0.0).children(children)
}

fn identity(d: &Draft) -> El {
    let picking = signal(false);
    let (app, icon, color) = (d.app, d.icon, d.color);
    let button = row().center().size(32.0, 32.0).radius(size::RADIUS_MD).shrink(0.0);
    let feel = Feel::of(button, signal(false));
    let lit = move || feel.hover() || picking.get();
    button.bg(fading(move || if lit() { tokens().hover } else { Color::CLEAR })).border(1.0, fading(move || {
        let t = tokens();
        if lit() { t.exact.foreground.mix(0.20, t.exact.shade).into() } else { t.border }
    }));
    button.child(project_icon(app, &d.project.id, move || color.get(), move || shown(icon), move || preview(icon), 16.0));
    ring(button.role(Role::Button).label("Change icon").title("Change icon").expanded(picking).on_click(move || picking.update(|p| *p = !*p)), size::RADIUS_MD, 1.0, move || feel.key());
    let name = TextField::new(d.name).label("Project name").hint(leaf(&d.project.path).to_string()).el().grow().min_w(0.0);
    let me = d.clone();
    col().shrink(0.0).pad(8.0, 0.0).children([
        row().align(Align::Center).gap(10.0).children([button, name]),
        col().child_if(picking, move || picker(&me).pad_each(0.0, 18.0, 0.0, 0.0)),
    ])
}

/// A picture that is not saved yet comes with the draft, and everything else by what the project has.
fn preview(i: Signal<Option<ProjectChangesIcon>>) -> Option<String> {
    i.with(|i| if let Some(ProjectChangesIcon::ImageData(d)) = i { Some(d.data.clone()) } else { None })
}
fn shown(i: Signal<Option<ProjectChangesIcon>>) -> Option<ProjectIcon> {
    i.with(|i| match i {
        Some(ProjectChangesIcon::Symbol(s)) => Some(ProjectIcon::Symbol(ProjectIconSymbol { name: s.name.clone() })),
        Some(ProjectChangesIcon::Image(i)) => Some(ProjectIcon::Image(ProjectIconImage { file: i.file.clone() })),
        _ => None,
    })
}

/// The colour, then the icon: the one that goes by the repository, the symbols, and a picture from disk.
fn picker(d: &Draft) -> El {
    let (app, icon, color) = (d.app, d.icon, d.color);
    let colors = COLORS.map(|c| {
        let (mine, own) = (c.clone(), c.clone());
        let on = move || color.with(|x| *x == mine);
        let e = col().size(15.0, 15.0).radius(7.5).shrink(0.0);
        let feel = Feel::of(e, signal(false));
        let ground = move || project_color(&own);
        let lit = memo(on);
        e.bg(ground).shadows(move || if lit.get() { vec![Shadow { color: tokens().popover, x: 0.0, y: 0.0, blur: 0.0, spread: 2.0 }, Shadow { color: tokens().foreground, x: 0.0, y: 0.0, blur: 0.0, spread: 3.5 }] } else { vec![] });
        ring(e.role(Role::Radio).label(c.as_str().to_string()).checked(lit).on_click(move || color.set(c.clone())), 7.5, 1.0, move || feel.key())
    });
    let cell = |name: String, on: Signal<bool>, radio: bool, act: Box<dyn Fn()>, draw: &dyn Fn(Signal<Color>) -> El| {
        let e = row().center().aspect(1.0).radius(size::RADIUS_SM).min_w(0.0);
        let feel = Feel::of(e, signal(false));
        e.bg(move || if on.get() { tokens().selected } else if feel.hover() { tokens().hover } else { Color::CLEAR });
        let ink = memo(move || if on.get() || feel.hover() { tokens().foreground } else { tokens().muted });
        e.child(draw(ink)).label(name).role(if radio { Role::Radio } else { Role::Button });
        if radio {
            e.checked(on);
        }
        ring(e.on_click(act), size::RADIUS_SM, 1.0, move || feel.key())
    };
    let id = d.project.id.clone();
    let grid = grid(Columns::Fill(30.0)).gap(2.0);
    grid.child(cell("Automatic".into(), memo(move || icon.with(Option::is_none)), true, Box::new(move || icon.set(None)), &|_| project_icon(app, &id, move || color.get(), || None, || None, 16.0))
        .title("Automatic: the repository owner's GitHub avatar, or a folder"));
    for s in SYMBOLS {
        let name = s.as_str().trim_end_matches(|c: char| c.is_ascii_digit()).trim_end_matches('-').replace('-', " ");
        let (mine, glyph) = (s.clone(), symbol_icon(&s));
        let on = memo(move || icon.with(|i| matches!(i, Some(ProjectChangesIcon::Symbol(x)) if x.name == mine)));
        grid.child(cell(name, on, true, Box::new(move || icon.set(Some(ProjectChangesIcon::Symbol(ProjectChangesIconSymbol { name: s.clone() })))), &|ink| klein_look::icon(glyph, 16.0).color(ink)));
    }
    let image = memo(move || icon.with(|i| matches!(i, Some(ProjectChangesIcon::Image(_) | ProjectChangesIcon::ImageData(_)))));
    let id = d.project.id.clone();
    grid.child(cell("Image".into(), image, true, Box::new(|| ()), &|_| project_icon(app, &id, move || color.get(), move || shown(icon), move || preview(icon), 16.0)).title("This image").visible(image));
    let me = d.clone();
    grid.child(cell("Choose an image\u{2026}".into(), signal(false), false, Box::new(move || {
        me.error.set(None);
        let m = me.clone();
        me.app.pick_project_image().then(move |r| {
            if !(m.there)() {
                return;
            }
            match r {
                Ok(Some(data)) => m.icon.set(Some(ProjectChangesIcon::ImageData(ProjectChangesIconImageData { data }))),
                Ok(None) => {}
                Err(e) => m.error.set(Some(e)),
            }
        });
    }), &|ink| klein_look::icon(icons::IMAGE_PLUS, 16.0).color(ink)).title("Choose an image\u{2026}"));
    col().gap(12.0).children([radio_keys(row().gap(8.0).pad(4.0, 2.0).children(colors)).label("Color"), radio_keys(grid).label("Icon")])
}

/// Its cross shows while the pointer is on the row, or the keyboard on the cross.
fn with_cross(row: El, name: String, tip: &str, act: impl Fn() + 'static) -> El {
    let over = row.hovered();
    let b = IconButton::painted(name, |ink| klein_look::icon(icons::X, 14.0).color(ink)).size(Size::Sm).tip(tip.to_string()).on_click(act).el();
    let key = b.focused_by_key();
    row.child(b.opacity(move || if over.get() || key.get() { 1.0 } else { 0.0 }))
}

fn places(d: &Draft) -> El {
    let (app, folders, remote) = (d.app, d.folders, d.project.connection_id.is_some());
    let main = d.project.path.clone();
    let short = move |p: &str| app.home_dir.with(|h| shorten_path(p, h));
    let first = list_row([row_icon(icons::FOLDER, 14.0), row_text(row_label(leaf(&main)).one_line(), Some(row_facts(vec![("Main folder".into(), false), (short(&main), false)], 8.0).title(main.clone())))]);
    let all = col().role(Role::List).child(first).each(folders, |f| f.clone(), move |f| {
        let f = f.peek();
        let path = if remote { f.clone() } else { short(&f) };
        let (name, gone) = (format!("Remove {}", leaf(&f)), f.clone());
        let row = list_row([row_icon(icons::FOLDER, 14.0), row_text(row_label(leaf(&f)).one_line(), Some(row_meta(path).title(f.clone())))]);
        with_cross(row, name, "Remove from the project (the folder stays on disk)", move || folders.update(|all| all.retain(|x| *x != gone)))
    });
    let me = d.clone();
    let add = Button::new("Add folder\u{2026}").icon(icons::FOLDER_PLUS, 14.0).on_click(move || {
        me.error.set(None);
        let m = me.clone();
        if let Some(c) = me.project.connection_id.clone() {
            let (closed, open) = (app.counted(), Rc::new(Cell::new(None::<Overlay>)));
            let o = open.clone();
            open.set(Some(folders_of(app, c, move |path| {
                m.add(path);
                if let Some(o) = o.take() {
                    o.close();
                }
            }, closed)));
            return;
        }
        app.pick_folder().then(move |r| {
            if !(m.there)() {
                return;
            }
            match r {
                Ok(Some(p)) => m.add(p),
                Ok(None) => {}
                Err(e) => m.error.set(Some(e)),
            }
        });
    }).el();
    section([heading("Folders"), about("Agents can read and edit all listed folders. Worktrees isolate only the main folder."), all, row().pad_each(8.0, 4.0, 8.0, 0.0).child(add)])
}
fn folders_of(app: App, connection: String, took: impl Fn(String) + 'static, done: impl Fn() + 'static) -> Overlay {
    let name = server_name(app, &connection);
    folders(app, connection, name, move |path, _| took(path), done)
}

fn allowed(d: &Draft) -> El {
    let commands = d.commands;
    let all = col().role(Role::List).each(commands, |c| c.clone(), move |c| {
        let c = c.peek();
        let gone = c.clone();
        let text = words(c.clone(), Type::new(size::TEXT_META, 20.0).mono()).color(|| tokens().foreground).one_line().grow().min_w(0.0).title(c.clone());
        with_cross(list_row([text]), format!("Ask again before {c}"), "Ask again before running this", move || commands.update(|all| all.retain(|x| *x != gone)))
    }).child_if(memo(move || commands.with(Vec::is_empty)), || about("Chats will ask again once you save."));
    section([heading("Runs without asking"), about("These checks run the project\u{2019}s scripts."), all])
}

fn pet(d: &Draft) -> El {
    const INHERIT: &str = "inherit";
    let (app, pet) = (d.app, d.pet);
    let options = move || {
        let mut all = vec![(INHERIT.to_string(), "Same as Settings".to_string()), (String::new(), "No pet".into())];
        app.pets.with(|p| all.extend(p.iter().filter(|p| p.error.is_none()).map(|p| (p.id.clone(), p.name.clone()))));
        all
    };
    within(setting("Pet", "Overrides global and agent preferences.", Select::new(options, move || pet.get().unwrap_or_else(|| INHERIT.into()), move |id: String| pet.set((id != INHERIT).then_some(id))).el()))
}

fn setup(d: &Draft) -> El {
    let (info, error) = (d.info, d.error);
    let waiting = memo(move || info.with(Option::is_none) && error.with(Option::is_none));
    let (me, me2, app) = (d.clone(), d.clone(), d.app);
    let id = d.project.id.clone();
    let remote = d.project.connection_id.is_some();
    // Where files that look like secrets may go, as the user answered in a chat. None: not asked yet.
    let answers = memo(move || if remote { None } else { app.machines.with(|m| m.settings.secrets.get(&id).filter(|a| !a.is_empty()).map(|a| a.values().any(|v| *v))) });
    col().shrink(0.0).children([
        heading("New worktrees"),
        col().pad_each(0.0, 4.0, 0.0, 0.0).child(about("The same on every computer. Klein copies ignored files before setup. Chats continue if setup fails.")),
        col().child_if(waiting, || col().pad_each(8.0, 4.0, 8.0, 0.0).child(loading())),
        col().child_if(memo(move || info.with(Option::is_some)), move || setup_rows(&me).pad_each(8.0, 4.0, 8.0, 0.0)),
        col().swap(answers, move |sent: Option<bool>| {
            let Some(sent) = sent else { return nothing() };
            let asking = me2.asking;
            let hint = move || if asking.get() { "Asks again at the next worktree there." } else if sent { "Klein sends them where you allowed it." } else { "They stay on this computer." }.to_string();
            setting("Files that look like secrets", hint, Button::new("Ask again").disabled(asking).on_click(move || asking.set(true)).el()).pad_each(8.0, 9.0, 8.0, 5.0)
        }),
    ])
}

fn setup_rows(d: &Draft) -> El {
    let i = d.info.peek().unwrap_or_default();
    let all = col().gap(4.0);
    if i.repo.is_some() {
        let (source, me) = (d.source, d.clone());
        let choice = segmented([Segment::new(From_::Repo, "Repository"), Segment::new(From_::Custom, "This computer")], move || source.get(), false, move |v| me.switch(v));
        all.child(setting("Settings from", format!("{WORKTREE_SETUP_FILE} is committed to the repository."), choice));
    }
    if let Some(e) = &i.repo_error {
        all.child(col().pad(0.0, 4.0).child(col().pad_each(0.0, 0.0, 0.0, 4.0).child(words(format!("{WORKTREE_SETUP_FILE} {e}, so it's ignored."), Type::META.line(18.0)).color(|| tokens().amber))));
    }
    let me = d.clone();
    let fixed = memo(move || me.following());
    let of = |e: El| e.read_only(fixed).opacity(move || if fixed.get() { 0.6 } else { 1.0 });
    all.child(stacked("Copy ignored files", "One .gitignore pattern per line. Wildcards match files. Name a folder to copy it whole.", of(TextField::area(d.patterns, 3).mono().hint("Nothing is copied").el().min_h(74.0))));
    all.child(stacked("Setup command", "Runs in your login shell.", of(TextField::new(d.command).mono().hint("Nothing runs, e.g. pnpm install").el())));
    let (me, me2, allow) = (d.clone(), d.clone(), d.allow);
    let before = i.repo_allowed_before.clone();
    let asks = memo(move || me2.asks_to_run());
    all.child(col().visible(asks).child_if(asks, move || {
        let (before, app) = (before.clone(), me.app);
        let hint = move || {
            let first = match &before {
                Some(b) if !allow.get() => format!("The command changed. You approved {}.", quoted(b)),
                _ => "Requires approval here and after each change.".to_string(),
            };
            if allow.get() && app.settings_notice.with(Option::is_some) { format!("{first} Saving also runs it in this chat's worktree.") } else { first }
        };
        setting("Run the repository's command", hint, toggle(allow, false, move |on| allow.set(on)))
    }));
    if i.repo.is_none() && i.repo_error.is_none() {
        let share = rich(move || Rich::new().text("Share by committing ").with(SpanStyle { color: Some(tokens().foreground), size: Some(size::TEXT_CODE), font: Some(Type::CODE.style(Color::CLEAR).font), ..SpanStyle::default() }, |r| r.text(WORKTREE_SETUP_FILE)).text("."));
        all.child(col().pad_each(0.0, 0.0, 0.0, 4.0).child(share.typed(Type::UI).color(|| tokens().muted)));
    }
    all
}

fn unused(d: &Draft) -> El {
    let (app, id, there) = (d.app, d.project.id.clone(), d.there.clone());
    let count = signal(None::<usize>);
    let load: Rc<dyn Fn()> = Rc::new(move || {
        let (id, there) = (id.clone(), there.clone());
        app.list_orphan_worktrees().then(move |all| if there() {
            count.set(Some(all.unwrap_or_default().iter().filter(|o| o.project_id.as_ref() == Some(&id)).count()));
        });
    });
    load();
    let hint = move || match count.get() {
        None => "Checking\u{2026}".to_string(),
        Some(0) => "None".into(),
        Some(n) => format!("{n} found"),
    };
    let id = d.project.id.clone();
    within(setting("Unused worktrees", hint, Button::new("Clean up\u{2026}").icon(icons::TRASH2, 14.0).on_click(move || {
        let (closed, load) = (app.counted(), load.clone());
        worktrees(app, Some(id.clone()), move || {
            closed();
            load();
        });
    }).el()))
}
