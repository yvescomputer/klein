//! What a chat stands on: its folder, branch, changes, files, agents and limits, on a card at the window's right edge. It
//! stays away until the pointer goes to that edge or to its button, unless it is pinned: then it is part of the margin
//! beside the column, and the column makes room for it.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use hayai::*;
use klein_app::{App, PanelPlace};
use klein_kit::{IconButton, Kind, Tip, item_button};
use klein_look::icons::{ActionIcon, Icon, action_icon};
use klein_look::motion::{BASE, EASE, FAST, eased};
use klein_look::surface::{FROST, Surfaces};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::agents::{AgentEntry, list_agents, sort_agents, without_workflow_agents};
use klein_model::chat_files::{ChatFile, chat_files};
use klein_model::composer_extras::{UsageLevel, compact, reset_label, usage_level, usage_rows, window_name};
use klein_model::context_card::{ASIDE_FROM, ContextCard, EDGE, PINNED_KEY};
use klein_model::item_words::{agent_meta, subagent_label};
use klein_model::panel_surfaces::SingletonKind;
use klein_model::shared::checklists::checklist_progress;
use klein_model::state::on_start_page;
use klein_model::time::now;
use klein_model::workgroups::{group_timeline, split_turns};
use klein_panel::{MergeActions, merge_card};
use klein_prose::diff_stat;
use klein_wire::{
    BranchInfo, CommandSummaryStatus, ConnectionInfoKind, FileDiff, FileDiffStatus, GitStatus, MachineJob, MenuCommand, MergePreview, PrCheckState, PrState, RunStatus,
    TimelineItemSubagentAgentKind,
};

use crate::{margin, wall};

/// What the margin has to hold for the pinned card.
const NEED: f32 = 240.0;
/// The latest few files and agents; the rest are a click away.
const LISTED: usize = 4;
/// Until it has faded.
const GONE: Duration = Duration::from_millis(280);
pub(crate) const META: Type = Type::new(size::TEXT_META, 20.0);

/// The card and its button. One for the window.
#[derive(Clone, Copy)]
pub struct Context {
    pub(crate) app: App,
    margins: margin::Margins,
    /// How high the room is that the card lies in.
    pub(crate) high: Signal<f32>,
    card: Signal<ContextCard>,
    pub(crate) docked: Signal<bool>,
    shown: Signal<bool>,
    /// Pinning would put it in the margin.
    can_dock: Signal<bool>,
    at_edge: Signal<bool>,
    near: Signal<bool>,
    over_button: Signal<bool>,
    /// The button, which gets the keyboard back.
    button: Signal<Option<El>>,
    /// What gets the keyboard when the card is opened with it.
    first: Signal<Option<El>>,
}

impl Context {
    pub fn new(app: App) -> Context {
        let card = signal(ContextCard::load(app.keep.get(PINNED_KEY).as_deref()));
        let tab = memo(move || app.active_tab.with(|tab| tab.as_ref().map(|tab| (tab.id.clone(), on_start_page(tab)))));
        let can_dock = memo(move || {
            app.window_width.get() >= ASIDE_FROM && app.panel_place() == PanelPlace::Shut && tab.with(|tab| matches!(tab, Some((_, false))))
        });
        effect(move || {
            let (tab, can_dock) = (tab.get(), can_dock.get());
            untrack(|| card.update(|card| card.place(tab.as_ref().map(|tab| tab.0.as_str()), can_dock)));
        });
        let context = Context {
            app, card, can_dock, margins: signal(HashMap::new()), high: signal(0.0),
            docked: memo(move || card.with(ContextCard::docked)),
            shown: memo(move || card.with(ContextCard::shown)),
            at_edge: signal(false), near: signal(false), over_button: signal(false), button: signal(None), first: signal(None),
        };
        // What the card waits for before it comes or goes.
        effect(move || {
            let Some(due) = card.with(ContextCard::due) else { return };
            let wait = Duration::from_secs_f64((due - now()).max(0.0) / 1000.0);
            let timer = after(wait, move || card.update(|card| card.tick(now().max(due))));
            on_cleanup(move || timer.stop());
        });
        // Docked, it lives in the margin: the column only steps aside where that is too narrow for it.
        effect(move || app.context_docked.set(context.docked.get()));
        effect(move || {
            let panes = app.panes();
            let list = if panes.chats_shown && !panes.chats_over { panes.layout.sidebar.width as f32 + size::LIST_MORE } else { 0.0 };
            let margins = app.window_width.get() as f32 - list - size::COLUMN;
            app.aside_room.set(f64::from(if context.docked.get() { NEED.min(2.0 * NEED - margins).max(0.0) } else { 0.0 }));
        });
        context
    }

    fn go(self, near: bool) {
        self.card.update(|card| card.go(near, now()));
    }
    /// Something in it was used: it goes away, unless it is docked.
    fn done(self) {
        self.card.update(ContextCard::done);
    }
    fn press(self, by_keyboard: bool) {
        let mut take = false;
        self.card.update(|card| take = card.press(by_keyboard));
        self.app.keep.set(PINNED_KEY, self.card.peek().stored());
        if take {
            after(Duration::from_millis(16), move || if let Some(first) = self.first.peek() { _ = first.focus() });
        }
    }

    /// Told of the pointer wherever it goes in the window. `chat`: it is over the chat.
    pub fn pointer(self, at: (f32, f32), chat: bool) {
        let edge = self.app.window_width.peek() - EDGE;
        self.at_edge.set(chat && f64::from(at.0) >= edge && untrack(|| self.app.panel_place() == PanelPlace::Shut));
        if self.app.focused.peek() && (self.at_edge.peek() || self.near.peek()) {
            self.go(true);
        }
    }
    pub fn pointer_left(self) {
        self.at_edge.set(false);
    }

    pub fn button(self) -> El {
        let (docked, shown, can_dock) = (self.docked, self.shown, self.can_dock);
        let name = move || if !can_dock.get() { "Context" } else if docked.get() { "Unpin context" } else { "Pin context" };
        let tip = move || if docked.get() { "Unpin the chat’s context" } else if can_dock.get() { "Keep the chat’s context here" } else { "The chat’s context" };
        let button = IconButton::painted(move || name().to_owned(), move |ink| {
            col().swap(docked, move |docked| icon(if docked { icons::PANEL_CARD_PINNED } else { icons::PANEL_CARD }, 16.0).color(ink))
        });
        let e = button.on(move || if can_dock.get() { docked.get() } else { shown.get() }).tip(move || tip().to_owned()).on_click(move || {
            // A press of a key has no pointer on it.
            self.press(!self.over_button.peek());
        }).el().shrink(0.0);
        e.semantics(|s| s.role = Role::Button);
        effect(move || {
            let (dock, docked, shown) = (can_dock.get(), docked.get(), shown.get());
            e.semantics(|s| (s.checked, s.expanded) = if dock { (Some(docked), None) } else { (None, Some(shown)) });
        });
        self.button.set(Some(e));
        let over = e.hovered();
        effect(move || self.over_button.set(over.get()));
        on_cleanup(move || self.over_button.set(false));
        e
    }

    /// The card. `place` is the chat's room, which it is pinned in.
    pub fn card(self, place: El) -> El {
        let app = self.app;
        let (docked, shown) = (self.docked, self.shown);
        let room = signal(0.0_f32);
        let e = col().scroll().scrollbars(Bars::Never).radius(size::RADIUS_LG).role(Role::Group).label("Chat context").pin(None, Some(8.0), Some(10.0), None);
        let (over, keyed) = (e.hovered(), e.focused_by_key());
        let near = memo(move || over.get() || keyed.get() || self.at_edge.get() || self.over_button.get());
        // It comes only to a pointer that moves, not when it happens to open up under one.
        effect(move || if !near.get() || !app.focused.get() { self.go(false) });
        effect(move || if keyed.get() { self.go(true) });
        effect(move || self.near.set(near.get()));
        effect(move || {
            let panes = app.panes();
            let list = if panes.chats_shown && !panes.chats_over { panes.layout.sidebar.width as f32 + size::LIST_MORE } else { 0.0 };
            let window = app.window_width.get() as f32;
            let margin = ((window - list - size::COLUMN) / 2.0 - 32.0).clamp(216.0, 272.0);
            if docked.get() { e.w(margin).pad(4.0, 6.0) } else { e.w(272.0_f32.min((room.get() - 20.0).max(0.0))).pad(6.0, 8.0) };
        });
        // Over the thread it is a card; in the margin it is words on the ground until somebody is at it.
        let lit = memo(move || !docked.get() || over.get() || keyed.get());
        let seen = eased(move || if lit.get() { 1.0_f32 } else { 0.0 }, FAST, EASE);
        let ground = col().fill().radius(size::RADIUS_LG).bg(|| tokens().card).opacity(seen);
        ground.shadows(move || {
            let t = tokens();
            if docked.get() {
                return vec![Shadow { color: t.hairline, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }];
            }
            klein_look::surface::stack(&t.popover_shadow)
        });
        e.child_if(memo(move || docked.get() && wall::has_wall(app)), || col().fill().frosted(FROST, size::RADIUS_LG, |_| wall::glass()));
        e.child(ground);
        // Reading a chat's files and agents takes time in a long one: only while it can be seen, and until it has faded.
        let drawn = signal(shown.peek());
        effect(move || {
            if shown.get() {
                return drawn.set(true);
            }
            let timer = after(GONE, move || drawn.set(false));
            on_cleanup(move || timer.stop());
        });
        let key = memo(move || app.active_tab.with(|tab| tab.as_ref().filter(|_| drawn.get()).map(|tab| (tab.id.clone(), on_start_page(tab)))));
        let parts = col().gap(6.0);
        parts.each(move || key.get().into_iter().collect::<Vec<_>>(), |key| key.clone(), move |key| {
            self.first.set(None);
            let (id, draft) = key.peek();
            if draft { actions(self) } else { facts(self, &id) }
        });
        e.child(parts);
        // Away, it is a little to the right, where the pointer goes to fetch it.
        let away = eased(move || if shown.get() { 0.0_f32 } else { 1.0 }, BASE, EASE);
        let has = parts.measured();
        let empty = memo(move || has.get().1 <= 0.0);
        e.opacity(move || if empty.get() { 0.0 } else { 1.0 - away.get() }).offset(move || (10.0 * away.get(), 0.0)).visible(drawn);
        // Held open, it goes as a menu does.
        e.on_key(move |key| {
            if !key.down || key.key != Key::Escape {
                return false;
            }
            let mut goes = false;
            self.card.update(|card| goes = card.escape(true));
            if goes && let Some(button) = self.button.peek() {
                button.focus();
            }
            goes
        });
        let measured = place.measured();
        effect(move || {
            let (w, h) = measured.get();
            room.set(w);
            self.high.set(h + size::BAR);
            e.max_h((h - 24.0).max(0.0));
        });
        e
    }

    /// Escape, or a press of the pointer, anywhere else in the window.
    pub fn escape(self) -> bool {
        let mut goes = false;
        if self.card.with(ContextCard::shown) {
            self.card.update(|card| goes = card.escape(false));
        }
        goes
    }
    pub fn pressed_elsewhere(self) {
        self.card.update(ContextCard::pressed_elsewhere);
    }
}

// ---- rows ----

#[derive(Clone, Copy, PartialEq, Default)]
pub(crate) enum Tone {
    #[default]
    Quiet,
    Plain,
    Warning,
    Error,
    Good,
}
impl Tone {
    fn ink(self, app: App) -> Color {
        match self {
            Tone::Quiet => wall::muted(app),
            Tone::Plain => tokens().foreground,
            Tone::Warning => tokens().amber,
            Tone::Error => tokens().rose,
            Tone::Good => tokens().green,
        }
    }
}
fn level(part: f64) -> Tone {
    match usage_level(part) {
        UsageLevel::Low => Tone::Quiet,
        UsageLevel::Mid => Tone::Warning,
        UsageLevel::High => Tone::Error,
    }
}

/// One line: a picture, what it is, and a fact about it at the end.
#[derive(Default)]
pub(crate) struct Line {
    pub picture: Option<ActionIcon>,
    pub name: String,
    /// Quieter, after the name.
    pub aside: String,
    pub value: String,
    pub tone: Tone,
    pub stat: Option<(f64, f64)>,
    pub tip: String,
    pub says: Option<String>,
    /// A little stronger than the rest.
    pub strong: bool,
    pub off: bool,
    pub expanded: Option<bool>,
    /// While this is on, its value makes room for what lies over it.
    pub gone: Option<Signal<bool>>,
}
impl Line {
    pub fn new(what: Icon, name: impl Into<String>) -> Line {
        Line { picture: Some(ActionIcon::Icon(what)), name: name.into(), ..Line::default() }
    }
    pub fn bare(name: impl Into<String>) -> Line {
        Line { name: name.into(), ..Line::default() }
    }

    pub fn draw(self, context: Context, act: Option<Box<dyn Fn()>>) -> El {
        let app = context.app;
        let Line { picture, name, aside, value, tone, stat, tip, says, strong, off, expanded, gone } = self;
        // Under a row with a picture, in line with its words.
        let left = if picture.is_some() { 6.0 } else { 30.0 };
        // A button does not inherit the letter spacing.
        let of = if act.is_some() { META } else { META.body() };
        let build = move |hover: Box<dyn Fn() -> bool>| {
            let hover = memo(hover);
            let ink = move || if hover.get() { tokens().foreground } else if strong { tokens().secondary } else { wall::muted(app) };
            let mut parts = vec![];
            if let Some(picture) = picture {
                parts.push(match picture {
                    ActionIcon::Icon(_) => picture.el(14.0).color(move || wall::muted(app)).shrink(0.0),
                    _ => picture.el(14.0).shrink(0.0),
                });
            }
            let what = row().grow().min_w(0.0).shrink(1.0).gap(8.0).align(Align::Baseline).clip().child(words(name, of).color(ink).one_line().min_w(0.0).shrink(1.0));
            what.children((!aside.is_empty()).then(|| words(aside, of).color(move || wall::muted(app)).one_line().min_w(0.0).shrink(1.0)));
            parts.push(what);
            if let Some((more, less)) = stat {
                parts.push(diff_stat(move || more as u32, move || less as u32));
            } else if !value.is_empty() {
                parts.push(words(value, of.tabular()).color(move || tone.ink(app)).one_line().shrink(0.0).max_w(Len::Part(0.6))
                    .opacity(move || if gone.is_some_and(Signal::get) { 0.0 } else { 1.0 }));
            }
            parts
        };
        let e = match act {
            Some(act) => {
                let e = item_button(Kind::Row, off, act, move |feel| build(Box::new(move || feel.hover())));
                if context.first.peek().is_none() && !off {
                    context.first.set(Some(e));
                }
                e
            }
            None => row().children(build(Box::new(|| false))),
        };
        if let Some(on) = expanded {
            e.expanded(on);
        }
        if let Some(says) = says {
            e.describe(says);
        }
        if !tip.is_empty() {
            e.title(tip);
        }
        e.min_h(24.0).pad_each(left, 2.0, 6.0, 2.0).gap(10.0).align(Align::Center).radius(size::RADIUS_MD)
    }
}

fn head(app: App, name: &'static str) -> El {
    words(name, META.body()).color(move || wall::muted(app)).pad(6.0, 2.0)
}

/// The first few of a list, and a row that opens the rest.
fn few(context: Context, count: usize, open: Signal<bool>) -> Option<El> {
    (count > LISTED).then(|| {
        let name = if open.peek() { "Show fewer".to_owned() } else { format!("{} more", count - LISTED) };
        Line { expanded: Some(open.peek()), ..Line::bare(name) }.draw(context, Some(Box::new(move || open.update(|open| *open = !*open))))
    })
}

// ---- what it says ----

fn home(path: &str) -> String {
    for root in ["/home/", "/Users/"] {
        if let Some(rest) = path.strip_prefix(root).filter(|rest| !rest.is_empty() && !rest.starts_with('/')) {
            return format!("~{}", rest.find('/').map_or("", |at| &rest[at..]));
        }
    }
    path.to_owned()
}
/// A folder by its end, which is the part that tells it from others.
fn short_folder(path: &str) -> String {
    if path.encode_utf16().count() <= 30 {
        return path.to_owned();
    }
    let parts: Vec<&str> = path.split(['/', '\\']).collect();
    format!("…/{}", parts[parts.len().saturating_sub(2)..].join("/"))
}
fn count(n: f64, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1.0 { "" } else { "s" })
}

/// Where the branch stands, in a word or two, and in a sentence.
fn standing(git: &GitStatus) -> (String, String) {
    if git.upstream_gone == Some(true) {
        return ("Upstream gone".into(), "Upstream branch deleted".into());
    }
    let Some(upstream) = &git.upstream else {
        return if git.has_remote == Some(true) { ("Not pushed".into(), "Not pushed yet".into()) } else { (String::new(), "No remote".into()) };
    };
    let (ahead, behind) = (git.ahead.filter(|n| *n > 0.0), git.behind.filter(|n| *n > 0.0));
    let join = |parts: [Option<String>; 2], with: &str| parts.into_iter().flatten().collect::<Vec<_>>().join(with);
    let short = join([ahead.map(|n| format!("↑{n}")), behind.map(|n| format!("↓{n}"))], " ");
    let long = join([ahead.map(|n| format!("{} to push", count(n, "commit"))), behind.map(|n| format!("{n} to pull"))], ", ");
    if short.is_empty() { ("Up to date".into(), format!("Up to date with {upstream}")) } else { (short, long) }
}

fn pr_line(branch: &BranchInfo) -> Option<Line> {
    let (word, tone) = match &branch.pr {
        PrState::Open => ("open", Tone::Good),
        PrState::Pending => ("checks running", Tone::Warning),
        PrState::Failing => ("checks failing", Tone::Error),
        PrState::Merged => ("merged", Tone::Good),
        PrState::Closed => ("closed", Tone::Quiet),
        _ => return None,
    };
    let number = branch.pr_number.map(|number| format!(" #{number}")).unwrap_or_default();
    Some(Line { value: word.into(), tone, ..Line::new(icons::GIT_PULL_REQUEST, format!("PR{number}")) })
}

/// What was read of the chat's folder, now and whenever git changes under it.
#[derive(Clone, Copy)]
struct Read {
    diff: Signal<Option<Vec<FileDiff>>>,
    branch: Signal<Option<BranchInfo>>,
    /// Only for a chat in a worktree.
    merge: Signal<Option<MergePreview>>,
}
fn read(app: App) -> Read {
    let all = Read { diff: signal(None), branch: signal(None), merge: signal(None) };
    // The demo's folders aren't there.
    let target = memo(move || app.active_target().filter(|_| !app.is_demo()));
    let running = memo(move || app.active_tab.with(|tab| tab.as_ref().is_some_and(|tab| tab.running)));
    let worktree = memo(move || app.active_tab.with(|tab| tab.as_ref().is_some_and(|tab| tab.worktree.is_some())));
    effect(move || {
        target.with(|_| ());
        untrack(|| {
            all.diff.set(None);
            all.branch.set(None);
            all.merge.set(None);
        });
    });
    effect(move || {
        let target = target.get();
        (running.get(), app.side_version(), app.git.with(|_| ()));
        let worktree = worktree.get();
        let Some(target) = target else { return };
        untrack(|| {
            if worktree {
                app.merge_preview(&target).then(move |merge| all.merge.set(merge.ok()));
            }
            app.git_diff(&target).then(move |diff| all.diff.set(diff.ok()));
            app.git_branch(&target).then(move |branch| all.branch.set(branch.ok().flatten()));
        });
    });
    all
}

fn facts(context: Context, id: &str) -> El {
    let app = context.app;
    let Some(own) = app.tab_signals(id) else { return col() };
    let (head_of, items) = (own.head, own.items);
    let read = read(app);
    let (checks_open, files_open, more_files) = (signal(false), signal(true), signal(false));
    let (usage_open, more_agents, more_commands) = (signal(false), signal(false), signal(false));
    let review = move || {
        context.done();
        app.open_review(SingletonKind::Review);
    };

    // ---- the folder ----

    let folder = memo(move || app.active_folder());
    let worktree = memo(move || head_of.with(|tab| tab.worktree.is_some()));
    // The home folder is what a chat without a project has, and the bar says that.
    let place = memo(move || folder.get().filter(|folder| home(folder) != "~"));
    let git = memo(move || app.git_info().filter(|git| git.is_repo));
    let editor = memo(move || app.active_target().is_some().then(|| app.open_in_editor_label()));
    let some_merge = memo(move || read.merge.with(Option::is_some));
    let git_part = col().shrink(0.0).dynamic(move || {
        let (place, git) = (place.get(), git.get());
        let mut rows = vec![];
        if let Some(folder) = &place {
            let value = if worktree.get() { "Worktree".to_owned() } else { String::new() };
            rows.push(Line { tip: folder.clone(), value, ..Line::new(icons::FOLDER, short_folder(&home(folder))) }.draw(context, None));
        }
        if let Some(git) = &git {
            let branch = read.branch.get();
            let name = git.branch.clone().or(branch.as_ref().map(|branch| branch.branch.clone())).unwrap_or_else(|| "Detached HEAD".into());
            let (short, long) = standing(git);
            let line = Line { value: short, tip: format!("{name}\n{long}"), says: Some(format!("Branch, {long}")), strong: true, ..Line::new(icons::GIT_BRANCH, name) };
            rows.push(line.draw(context, Some(Box::new(review))));
            if let Some((branch, line)) = branch.as_ref().and_then(|branch| Some((branch, pr_line(branch)?))) {
                let checks = branch.checks.clone().unwrap_or_default();
                if checks.is_empty() {
                    rows.push(line.draw(context, None));
                } else {
                    let open = checks_open.get();
                    rows.push(Line { expanded: Some(open), ..line }.draw(context, Some(Box::new(move || checks_open.set(!open)))));
                    for check in checks.into_iter().filter(|_| open) {
                        let (value, tone) = match &check.state {
                            PrCheckState::Pending => ("running", Tone::Warning),
                            PrCheckState::Failed => ("failed", Tone::Error),
                            other => (other.as_str(), Tone::Quiet),
                        };
                        rows.push(Line { value: value.to_owned(), tone, ..Line::bare(check.name) }.draw(context, None));
                    }
                }
            }
            if some_merge.get() {
                let preview = memo(move || read.merge.get().unwrap_or_default());
                rows.push(merge_card(app, preview, signal(false), MergeActions { compact: true, ..MergeActions::default() }));
            }
            let changed = git.files.iter().map(|file| &file.path).collect::<HashSet<_>>().len();
            let diff = read.diff.get().filter(|_| changed > 0);
            let stat = diff.map(|diff| diff.iter().fold((0.0, 0.0), |(more, less), file| (more + file.additions, less + file.deletions)));
            let name = if changed == 0 { "No changes".to_owned() } else { format!("{} changed", count(changed as f64, "file")) };
            rows.push(Line { stat, says: Some("Uncommitted changes".into()), ..Line::new(icons::FILE_DIFF, name) }.draw(context, Some(Box::new(review))));
        }
        if let (Some(folder), Some(editor)) = (&place, editor.get()) {
            let picture = action_icon(&editor).unwrap_or(ActionIcon::Icon(icons::CODE_XML));
            let line = Line { picture: Some(picture), tip: format!("{editor}\n{folder}"), strong: true, ..Line::bare(editor) };
            rows.push(line.draw(context, Some(Box::new(move || {
                context.done();
                app.open_active_file(None);
            }))));
        }
        rows
    });

    // ---- files ----

    let files = memo(move || items.with(|items| chat_files(items)));
    let file_rows = move |files: &[ChatFile]| {
        let open = files_open.get();
        let mut rows = vec![];
        rows.push(Line { value: files.len().to_string(), expanded: Some(open), ..Line::new(icons::FILE_TEXT, "Files in this chat") }.draw(context, Some(Box::new(move || files_open.set(!open)))));
        if !open {
            return rows;
        }
        for file in &files[..if more_files.get() { files.len() } else { files.len().min(LISTED) }] {
            let gone = file.status == FileDiffStatus::Deleted;
            let (dir, name) = file.path.rsplit_once('/').unwrap_or(("", &file.path));
            let line = Line {
                aside: dir.to_owned(),
                value: if gone { "Deleted".into() } else { String::new() },
                stat: (!gone).then_some((file.additions, file.deletions)),
                tip: if gone { format!("{} (deleted)", file.path) } else { format!("Open {}", file.path) },
                off: gone,
                ..Line::bare(name)
            };
            let path = file.path.clone();
            rows.push(line.draw(context, Some(Box::new(move || {
                context.done();
                app.open_active_file(Some(&path));
            }))));
        }
        rows.extend(few(context, files.len(), more_files));
        rows
    };

    // ---- what is left to work with ----

    let limits = move || {
        let tab = head_of.get();
        let usage = tab.usage.as_ref().filter(|_| tab.handoff.is_none());
        let used = usage.and_then(|usage| usage.context_used);
        let share = used.zip(usage.and_then(|usage| usage.context_window).filter(|window| *window > 0.0)).map(|(used, window)| (used / window).min(1.0));
        let parts = usage_rows(usage);
        let mut rows = vec![];
        if !parts.is_empty() {
            let open = usage_open.get();
            let all = usage.map_or(0.0, |usage| usage.input_tokens.unwrap_or(0.0) + usage.output_tokens.unwrap_or(0.0));
            let line = Line {
                value: share.map_or_else(|| compact(used.unwrap_or(all)), |share| format!("{}%", (share * 100.0).round())),
                tone: share.map_or(Tone::Quiet, level),
                expanded: Some(open),
                ..Line::new(icons::GAUGE, if used.is_some() { "Context used" } else { "Tokens used" })
            };
            rows.push(line.draw(context, Some(Box::new(move || usage_open.set(!open)))));
            for (label, value) in parts.into_iter().filter(|_| open) {
                rows.push(Line { value, ..Line::bare(if label == "Context" { "Tokens" } else { label }) }.draw(context, None));
            }
        }
        for limit in tab.limits.iter().flatten() {
            let Some(used) = limit.used_percent else { continue };
            let (name, resets) = (window_name(limit), reset_label(limit));
            let left = resets.as_deref().map(|resets| resets.strip_prefix("resets in ").map_or(resets.to_owned(), |rest| format!("{rest} left"))).unwrap_or_default();
            let tip = [Some(name.clone()), resets, Some("All agents’ usage".into())].into_iter().flatten().collect::<Vec<_>>().join("\n");
            let line = Line { aside: left, value: format!("{}%", used.round()), tone: level(used / 100.0), tip, ..Line::new(icons::TIMER, name) };
            rows.push(line.draw(context, Some(Box::new(move || app.open_settings_at(klein_app::SettingsSection::Usage)))));
        }
        rows
    };

    // ---- agents ----

    let agents = memo(move || {
        let running = head_of.with(|tab| tab.running);
        items.with(|items| sort_agents(&without_workflow_agents(list_agents(&split_turns(&group_timeline(items), running)))))
    });
    let at_work = memo(move || agents.with(|all| all.iter().any(|entry| entry.item().status == RunStatus::Running)));
    let tick = signal(now());
    effect(move || {
        if at_work.get() {
            tick.set(now());
            let timer = every(Duration::from_secs(1), move || tick.set(now()));
            on_cleanup(move || timer.stop());
        }
    });
    let agent_rows = move |title: &'static str, shell: bool, more: Signal<bool>| {
        let all: Vec<AgentEntry> = agents.with(|all| all.iter().filter(|entry| (entry.item().agent_kind == Some(TimelineItemSubagentAgentKind::Shell)) == shell).cloned().collect());
        if all.is_empty() {
            return vec![];
        }
        let mut rows = vec![head(app, title)];
        for entry in &all[..if more.get() { all.len() } else { all.len().min(LISTED) }] {
            let item = entry.item();
            let running = item.status == RunStatus::Running;
            let meta = agent_meta(item, if running { tick.get() } else { 0.0 }, None);
            let (value, tone) = match item.status {
                RunStatus::Error => ("Failed".to_owned(), Tone::Error),
                RunStatus::Canceled => ("Stopped".to_owned(), Tone::Quiet),
                _ => (meta.last().cloned().unwrap_or_default(), if running { Tone::Plain } else { Tone::Quiet }),
            };
            let started = entry.parent().map(|parent| format!("Started by {}", subagent_label(parent)));
            let task = item.task.clone().filter(|task| !task.is_empty());
            let line = Line {
                value, tone, strong: running,
                tip: [task.clone(), started, Some(meta.join(", ")).filter(|meta| !meta.is_empty())].into_iter().flatten().collect::<Vec<_>>().join("\n"),
                says: match item.status { RunStatus::Running => Some("Running".into()), RunStatus::Success => Some("Completed".into()), _ => None },
                ..Line::new(if shell { icons::TERMINAL } else { icons::BOT }, task.unwrap_or_else(|| subagent_label(item).to_owned()))
            };
            let id = item.id.clone();
            rows.push(line.draw(context, Some(Box::new(move || {
                context.done();
                app.show_agent(&id);
            }))));
        }
        rows.extend(few(context, all.len(), more));
        rows
    };

    let chat = head_of.peek().chat_id.clone();
    let jobs = memo(move || app.machines.with(|all| all.jobs.iter().filter(|job| chat.is_some() && job.chat_id == chat).take(12).cloned().collect::<Vec<_>>()));
    let section = |on: Signal<bool>, build: Box<dyn Fn() -> Vec<El>>| {
        let build = std::rc::Rc::new(build);
        col().shrink(0.0).child_if(on, move || {
            let build = build.clone();
            col().dynamic(move || build())
        }).visible(on)
    };
    let docked = context.docked;
    let has = |shell: bool| memo(move || !docked.get() && agents.with(|all| all.iter().any(|entry| (entry.item().agent_kind == Some(TimelineItemSubagentAgentKind::Shell)) == shell)));
    let limited = memo(move || head_of.with(|tab| {
        tab.limits.iter().flatten().any(|limit| limit.used_percent.is_some()) || !usage_rows(tab.usage.as_ref().filter(|_| tab.handoff.is_none())).is_empty()
    }));
    col().gap(6.0).children([
        git_part.visible(memo(move || place.with(Option::is_some) || git.with(Option::is_some))),
        margin::checklist(context, &id, context.margins),
        section(has(false), Box::new(move || agent_rows("Agents", false, more_agents))),
        section(has(true), Box::new(move || agent_rows("Commands", true, more_commands))),
        margin::background(context, &id, context.margins),
        section(memo(move || jobs.with(|jobs| !jobs.is_empty())), Box::new(move || job_rows(context, &jobs.get()))).role(Role::Group).label("Commands on other computers"),
        section(memo(move || files.with(|files| !files.is_empty())), Box::new(move || files.with(|files| file_rows(files)))),
        section(limited, Box::new(limits)),
        actions(context),
    ])
}

fn job_status(job: &MachineJob) -> String {
    let Some(summary) = &job.summary else { return if job.error.is_some() { "Failed" } else { "Running" }.into() };
    match &summary.status {
        CommandSummaryStatus::Running => "Running",
        CommandSummaryStatus::Completed => "Done",
        CommandSummaryStatus::Failed => "Failed",
        CommandSummaryStatus::Canceled => "Stopped",
        other => other.as_str(),
    }.into()
}
fn machine_name(app: App, id: &str) -> String {
    let found = app.machines.with(|all| all.machines.iter().find(|machine| machine.connection.id == id).map(|machine| machine.connection.clone()));
    match found {
        Some(at) if at.kind == ConnectionInfoKind::Local => "this computer".into(),
        Some(at) => at.label,
        None => "a removed computer".into(),
    }
}
fn job_rows(context: Context, jobs: &[MachineJob]) -> Vec<El> {
    let app = context.app;
    let mut rows = vec![head(app, "On other computers")];
    for job in jobs {
        let status = job_status(job);
        let (id, at) = (job.id.clone(), klein_model::time::local(job.started_at));
        let line = Line {
            aside: machine_name(app, &job.connection_id),
            tone: if status == "Failed" { Tone::Error } else { Tone::Quiet },
            value: status,
            tip: klein_model::time::date_and_clock(&at),
            ..Line::new(icons::TERMINAL, job.summary.as_ref().map_or("Command".to_owned(), |summary| summary.executable.clone()))
        };
        rows.push(line.draw(context, Some(Box::new(move || {
            context.done();
            app.remote_job.set(Some(id.clone()));
        }))));
    }
    rows
}

/// What can be done from here, each with its key.
fn actions(context: Context) -> El {
    let app = context.app;
    col().shrink(0.0).dynamic(move || {
        let mut rows = vec![];
        let draft = app.active_tab.with(|tab| tab.as_ref().is_some_and(|tab| on_start_page(tab)));
        let mut add = |picture: ActionIcon, label: String, value: String, act: Box<dyn Fn()>| {
            let line = Line { picture: Some(picture), value, ..Line::bare(label) };
            rows.push(line.draw(context, Some(Box::new(move || {
                context.done();
                act();
            }))));
        };
        if app.active_target().is_some() {
            // In a chat the context has this by its folder.
            if draft {
                let label = app.open_in_editor_label();
                add(action_icon(&label).unwrap_or(ActionIcon::Icon(icons::CODE2)), label, String::new(), Box::new(move || app.open_active_file(None)));
            }
            let hint = if app.run_active.get() { "Running".to_owned() } else { app.keys(&MenuCommand::Run) };
            add(ActionIcon::Icon(icons::SQUARE_TERMINAL), "Terminal".into(), hint, Box::new(move || app.open_review(SingletonKind::Run)));
        }
        if app.checklist_key().is_some() {
            let list = app.active_checklist();
            let progress = checklist_progress(list.as_deref());
            let hint = if progress.total > 0 { format!("{}/{}", progress.done, progress.total) } else { app.keys(&MenuCommand::Checklist) };
            add(ActionIcon::Icon(icons::LIST_CHECKS), "Checklist".into(), hint, Box::new(move || app.open_review(SingletonKind::Checklist)));
        }
        rows
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_where_things_are() {
        assert_eq!(home("/home/you/Dev/klein-kit"), "~/Dev/klein-kit");
        assert_eq!(home("/home/you"), "~");
        assert_eq!(home("/srv/home/you"), "/srv/home/you");
        assert_eq!(short_folder("~/Dev/klein-kit"), "~/Dev/klein-kit");
        assert_eq!(short_folder("~/Dev/a-rather-long-folder-name/klein-kit"), "…/a-rather-long-folder-name/klein-kit");
    }

    #[test]
    fn says_where_the_branch_stands() {
        let git = |ahead: f64, behind: f64| GitStatus { upstream: Some("origin/main".into()), ahead: Some(ahead), behind: Some(behind), ..GitStatus::default() };
        assert_eq!(standing(&git(1.0, 2.0)), ("↑1 ↓2".into(), "1 commit to push, 2 to pull".into()));
        assert_eq!(standing(&git(0.0, 0.0)), ("Up to date".into(), "Up to date with origin/main".into()));
        assert_eq!(standing(&GitStatus { has_remote: Some(true), ..GitStatus::default() }).0, "Not pushed");
        assert_eq!(standing(&GitStatus::default()).1, "No remote");
    }
}
