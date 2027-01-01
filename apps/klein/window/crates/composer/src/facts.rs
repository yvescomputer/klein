//! What a chat stands on, for the card at the window's right edge: its folder, branch and changes, its files, agents and
//! limits. The shell makes the card, its button and when it shows; this is what is in it.

use hayai::*;
use klein_app::{App, Ask, SettingsSection};
use klein_kit::*;
use klein_look::icons::{self, Icon};
use klein_look::marks::editor_icon;
use klein_look::{icon, *};
use klein_model::agents::*;
use klein_model::chat_files::{ChatFile, chat_files};
use klein_model::composer_extras::*;
use klein_model::item_words::{agent_meta, subagent_label};
use klein_model::items::Item;
use klein_model::state::on_start_page;
use klein_model::time::now;
use klein_wire::*;
use std::cell::Cell;
use std::rc::Rc;

use crate::around::Around;
use crate::dock::{Tasks, margin, turns_of};
use crate::state::Quiet;

/// The text ends where the window's own icons do.
const EDGE: f32 = 6.0;
const META: Type = Type::new(size::TEXT_META, 20.0);
/// The latest few files and agents; the rest are a click away.
const LISTED: usize = 4;

/// Something that can be done with the chat, as the card lists it last.
#[derive(Clone)]
pub struct ContextAction {
    pub label: String,
    pub icon: Icon,
    pub hint: Option<String>,
    /// Docked, the card lists this itself.
    pub shown_docked: bool,
    pub run: Rc<dyn Fn()>,
}

/// What the card needs from who shows it.
#[derive(Clone)]
pub struct ContextCard {
    /// Part of the margin beside the column rather than over the thread for now.
    pub docked: Signal<bool>,
    /// Something in it was used: it goes away, unless it is docked.
    pub done: Rc<dyn Fn()>,
    pub actions: Rc<dyn Fn() -> Vec<ContextAction>>,
    pub around: Around,
    /// How the branch merges, drawn small: the side panel's card.
    pub merge: Option<Rc<dyn Fn(Signal<MergePreview>) -> El>>,
    /// Work on other computers for this chat. Given `done`.
    pub jobs: Option<Rc<dyn Fn(&str, Rc<dyn Fn()>) -> El>>,
}
impl Default for ContextCard {
    fn default() -> ContextCard {
        ContextCard { docked: signal(false), done: Rc::new(|| ()), actions: Rc::new(Vec::new), around: Around::default(), merge: None, jobs: None }
    }
}

pub(crate) fn head(title: &'static str) -> El {
    words(title, META).color(|| tokens().muted).pad(EDGE, 2.0)
}
/// A line of it: what it is, a word beside that, and its value at the right.
pub(crate) fn fact(i: Icon, name: impl Into<String>, aside: Option<String>, value: impl Fn() -> String + 'static, ink: impl Fn() -> Color + 'static, near: Signal<bool>, act: impl Fn() + 'static) -> El {
    line(Some(icon(i, 14.0)), name.into(), aside, Some(words(value, META.tabular()).color(ink)), near, act)
}
fn inside(mark: Option<El>, name: impl Prop1, aside: Option<String>, value: Option<El>, ink: impl Fn() -> Color + 'static, near: Signal<bool>) -> Vec<El> {
    let mut all: Vec<El> = mark.into_iter().map(|m| col().shrink(0.0).child(m.color(|| tokens().muted))).collect();
    all.push(row().align(Align::Center).gap(8.0).grow().min_w(0.0)
        .child(name.word().color(ink).one_line().ellipsis(Ellipsis::End).min_w(0.0))
        .children(aside.map(|a| words(a, META).color(|| tokens().muted).one_line().ellipsis(Ellipsis::End).min_w(0.0))));
    all.extend(value.map(|v| row().shrink(0.0).max_w(Len::Part(0.6)).opacity(move || if near.get() { 0.0 } else { 1.0 }).child(v)));
    all
}
/// A name that stays, or one that follows something.
trait Prop1 {
    fn word(self) -> El;
}
impl Prop1 for String {
    fn word(self) -> El {
        words(self, META)
    }
}
impl Prop1 for Signal<String> {
    fn word(self) -> El {
        words(self, META)
    }
}
fn shaped(e: El) -> El {
    e.gap(10.0).min_h(24.0).pad(EDGE, 2.0).radius(size::RADIUS_MD)
}
fn line(mark: Option<El>, name: impl Prop1, aside: Option<String>, value: Option<El>, near: Signal<bool>, act: impl Fn() + 'static) -> El {
    shaped(item_button(Kind::Row, false, act, |feel| {
        inside(mark, name, aside, value, move || if feel.hover() { tokens().foreground } else { tokens().muted }, near)
    }))
}
/// The same when there is nothing to press.
fn still(mark: Option<El>, name: impl Prop1, value: Option<El>, strong: bool) -> El {
    shaped(row().align(Align::Center).children(inside(mark, name, None, value, move || if strong { tokens().secondary } else { tokens().muted }, signal(false))))
}
/// Under a line with an icon, in line with its words.
fn under(e: El) -> El {
    e.pad_each(EDGE + 24.0, 2.0, EDGE, 2.0)
}
/// A line whose own buttons take the place of its value under the pointer.
pub(crate) fn act_line(grows: bool, build: impl FnOnce(Signal<bool>) -> El, some: impl Fn() -> bool + 'static, acts: impl Fn() -> Vec<El> + 'static) -> El {
    let e = row().align(Align::Center);
    let (over, key) = (e.hovered(), e.focused_by_key());
    let some = memo(some);
    let near = memo(move || some.get() && (over.get() || key.get()));
    let main = build(near);
    e.child(if grows { main.grow().min_w(0.0) } else { main }).child(row().align(Align::Center).gap(2.0).pin(None, Some(0.0), Some(4.0), Some(0.0))
        .opacity(move || if near.get() { 1.0 } else { 0.0 }).child_if(some, move || row().gap(2.0).children(acts())))
}
fn group(inside: impl IntoIterator<Item = El>) -> El {
    col().children(inside)
}
/// A row that opens what is left of a list.
fn more(open: Signal<bool>, left: impl Fn() -> usize + 'static) -> El {
    under(shaped(item_button(Kind::Row, false, move || open.update(|o| *o = !*o), |feel| {
        vec![words(move || if open.get() { "Show fewer".into() } else { format!("{} more", left()) }, META).color(move || if feel.hover() { tokens().foreground } else { tokens().muted })]
    }))).expanded(open)
}

fn home(path: &str) -> String {
    for base in ["/home/", "/Users/"] {
        if let Some(rest) = path.strip_prefix(base) && !rest.is_empty() && !rest.starts_with('/') {
            return format!("~{}", rest.find('/').map_or("", |at| &rest[at..]));
        }
    }
    path.to_owned()
}
/// A folder by its end, which is the part that tells it from others.
fn short_folder(path: &str) -> String {
    if path.chars().count() <= 30 {
        return path.to_owned();
    }
    let parts: Vec<&str> = path.split(['/', '\\']).collect();
    format!("\u{2026}/{}", parts[parts.len().saturating_sub(2)..].join("/"))
}
fn pr_word(pr: &PrState) -> (&'static str, Color) {
    let t = tokens();
    match pr.as_str() {
        "open" => ("open", t.green),
        "pending" => ("checks running", t.amber),
        "failing" => ("checks failing", t.rose),
        "merged" => ("merged", t.green),
        "closed" => ("closed", t.muted),
        _ => ("", t.muted),
    }
}
fn count(n: f64, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1.0 { "" } else { "s" })
}
/// Where the branch stands, in a word or two.
fn short_standing(git: &GitStatus) -> String {
    if git.upstream_gone == Some(true) {
        return "Upstream gone".into();
    }
    if git.upstream.is_none() {
        return if git.has_remote == Some(true) { "Not pushed" } else { "" }.into();
    }
    let parts: Vec<String> = [(git.ahead, '\u{2191}'), (git.behind, '\u{2193}')].into_iter().filter_map(|(n, arrow)| n.filter(|n| *n > 0.0).map(|n| format!("{arrow}{n}"))).collect();
    if parts.is_empty() { "Up to date".into() } else { parts.join(" ") }
}
/// The same in a sentence.
fn standing(git: &GitStatus) -> String {
    if git.upstream_gone == Some(true) {
        return "Upstream branch deleted".into();
    }
    let Some(upstream) = &git.upstream else { return if git.has_remote == Some(true) { "Not pushed yet" } else { "No remote" }.into() };
    let some = |n: Option<f64>| n.filter(|n| *n > 0.0);
    let parts: Vec<String> = [some(git.ahead).map(|n| format!("{} to push", count(n, "commit"))), some(git.behind).map(|n| format!("{n} to pull"))].into_iter().flatten().collect();
    if parts.is_empty() { format!("Up to date with {upstream}") } else { parts.join(", ") }
}

/// Reads something about a folder now, and again whenever what is in it may have changed.
fn git_read<T: Clone + PartialEq + 'static>(target: Signal<Option<DirTarget>>, again: impl Fn() + 'static, ask: impl Fn(&DirTarget) -> Ask<T> + 'static) -> Signal<Option<T>> {
    let value = signal(None);
    let alive = Rc::new(Cell::new(0u32));
    let gone = alive.clone();
    on_cleanup(move || gone.set(u32::MAX));
    effect(move || {
        target.get();
        value.set(None);
    });
    effect(move || {
        again();
        let Some(at) = target.get() else { return };
        let turn = alive.get().wrapping_add(1);
        alive.set(turn);
        let alive = alive.clone();
        untrack(|| ask(&at)).then(move |answer| if alive.get() == turn { value.set(answer.ok()) });
    });
    value
}

fn place(app: App, tab: klein_app::TabSignals, card: &ContextCard) -> El {
    let folder = memo(move || app.active_folder());
    let shown = memo(move || folder.get().map(|f| home(&f)).filter(|f| f != "~"));
    let git = memo(move || app.git_info());
    let is_repo = memo(move || git.with(|g| g.as_ref().is_some_and(|g| g.is_repo)));
    let worktree = memo(move || tab.head.with(|t| t.worktree.is_some()));
    let target = memo(move || app.active_target());
    let again = move || {
        app.side_version();
        tab.head.with(|t| t.running);
        git.with(|_| ());
    };
    let diff = git_read(target, again, move |t| app.git_diff(t));
    let branch = git_read(target, again, move |t| app.git_branch(t));
    let merges = memo(move || target.get().filter(|_| worktree.get()));
    let merge = git_read(merges, again, move |t| app.merge_preview(t));
    let name = memo(move || git.with(|g| g.as_ref().and_then(|g| g.branch.clone())).or_else(|| branch.with(|b| b.as_ref().and_then(|b| b.as_ref()).map(|b| b.branch.clone()))).unwrap_or_else(|| "Detached HEAD".into()));
    let pr = memo(move || branch.get().flatten().filter(|b| b.pr.as_str() != "none"));
    let checks_open = signal(false);
    let review = {
        let done = card.done.clone();
        Rc::new(move || {
            done();
            app.open_review(klein_model::panel_surfaces::SingletonKind::Review);
        })
    };
    let (drawn, edited) = (card.merge.clone(), card.done.clone());
    let any = memo(move || shown.with(Option::is_some) || is_repo.get());
    col().child_if(any, move || {
        let (review, other, drawn, edited) = (review.clone(), review.clone(), drawn.clone(), edited.clone());
        group([
            col().swap(shown, move |place: Option<String>| match place {
                Some(place) => still(Some(icon(icons::FOLDER, 14.0)), short_folder(&place), worktree.get().then(|| words("Worktree", META).color(|| tokens().muted)), false).title(folder.peek().unwrap_or_default()),
                None => col(),
            }),
            col().child_if(is_repo, move || {
                let (review, other, drawn) = (review.clone(), other.clone(), drawn.clone());
                let says = move || git.with(|g| g.as_ref().map(standing)).unwrap_or_default();
                let at = signal(false);
                col().child(shaped(item_button(Kind::Row, false, move || review(), |feel| {
                    inside(Some(icon(icons::GIT_BRANCH, 14.0)), name, None, Some(words(move || git.with(|g| g.as_ref().map(short_standing)).unwrap_or_default(), META.tabular()).color(|| tokens().muted)), move || if feel.hover() { tokens().foreground } else { tokens().secondary }, at)
                })).title(move || format!("{}\n{}", name.get(), says())).describe(move || format!("Branch, {}", says())))
                    .child(col().swap(move || pr.get().map(|p| (p.pr_number.map(|n| n as u64), p.pr.as_str().to_owned(), p.checks.as_ref().is_some_and(|c| !c.is_empty()))), move |p| {
                        let Some((number, _, some)) = p else { return col() };
                        let word = words(move || pr.with(|p| p.as_ref().map_or_else(String::new, |p| pr_word(&p.pr).0.to_owned())), META).color(move || pr.with(|p| p.as_ref().map_or(tokens().muted, |p| pr_word(&p.pr).1)));
                        let name = number.map_or_else(|| "PR".to_owned(), |n| format!("PR #{n}"));
                        let mark = Some(icon(icons::GIT_PULL_REQUEST, 14.0));
                        if some { line(mark, name, None, Some(word), signal(false), move || checks_open.update(|o| *o = !*o)).expanded(checks_open) } else { still(mark, name, Some(word), false) }
                    }))
                    .child_if(checks_open, move || col().each(memo(move || pr.get().and_then(|p| p.checks).unwrap_or_default()), |c| (c.name.clone(), c.state.as_str().to_owned()), |c| {
                        let c = c.peek();
                        let ink = match c.state { PrCheckState::Failed => |t: Tokens| t.rose, PrCheckState::Pending => |t: Tokens| t.amber, _ => |t: Tokens| t.muted };
                        let word = if c.state == PrCheckState::Pending { "running".to_owned() } else { c.state.as_str().to_owned() };
                        under(still(None, c.name.clone(), Some(words(word, META).color(move || ink(tokens()))), false))
                    }))
                    .children(drawn.map(|draw| col().child_if(move || merge.with(Option::is_some), move || draw(memo(move || merge.get().unwrap_or_default())))))
                    .child({
                        let changed = memo(move || git.with(|g| g.as_ref().map_or(0, |g| g.files.iter().map(|f| &f.path).collect::<std::collections::HashSet<_>>().len())));
                        let sum = move |of: fn(&FileDiff) -> f64| diff.with(|d| d.as_ref().map_or(0.0, |d| d.iter().map(of).sum::<f64>())) as u32;
                        let stat = row().child_if(move || changed.get() > 0 && diff.with(Option::is_some), move || klein_prose::diff_stat(move || sum(|f| f.additions), move || sum(|f| f.deletions)));
                        line(Some(icon(icons::FILE_DIFF, 14.0)), memo(move || if changed.get() == 0 { "No changes".to_owned() } else { format!("{} changed", count(changed.get() as f64, "file")) }), None, Some(stat), signal(false), move || other()).describe("Uncommitted changes")
                    })
            }),
            col().child_if(move || shown.with(Option::is_some) && target.with(Option::is_some), move || {
                let label = app.open_in_editor_label();
                let done = edited.clone();
                let mark = editor_icon(label.trim_start_matches("Open in "), 14.0).unwrap_or_else(|| icon(icons::CODE_XML, 14.0));
                let tip = format!("{label}\n{}", folder.peek().unwrap_or_default());
                shaped(item_button(Kind::Row, false, move || {
                    done();
                    app.open_active_file(None);
                }, |feel| inside(Some(mark), label, None, None, move || if feel.hover() { tokens().foreground } else { tokens().secondary }, signal(false)))).title(tip)
            }),
        ])
    })
}

fn files(app: App, items: Signal<Vec<Item>>, done: Rc<dyn Fn()>) -> El {
    let all = memo(move || items.with(|i| chat_files(i)));
    let (open, every) = (signal(true), signal(false));
    col().child_if(move || all.with(|a| !a.is_empty()), move || {
        let done = done.clone();
        let few = memo(move || all.with(|a| if !open.get() { vec![] } else if every.get() { a.clone() } else { a.iter().take(LISTED).cloned().collect::<Vec<ChatFile>>() }));
        group([
            line(Some(icon(icons::FILE_TEXT, 14.0)), "Files in this chat".to_owned(), None, Some(words(move || all.with(Vec::len).to_string(), META.tabular()).color(|| tokens().muted)), signal(false), move || open.update(|o| *o = !*o)).expanded(open),
            col().each(few, |f| (f.path.clone(), f.status.as_str().to_owned()), move |f| {
                let now = f.peek();
                let gone = now.status == FileDiffStatus::Deleted;
                let (place, name) = now.path.rsplit_once('/').map_or((None, now.path.clone()), |(p, n)| (Some(p.to_owned()), n.to_owned()));
                let value = if gone { words("Deleted", META).color(|| tokens().muted) } else { klein_prose::diff_stat(move || f.with(|f| f.additions as u32), move || f.with(|f| f.deletions as u32)) };
                let (path, done) = (now.path.clone(), done.clone());
                under(shaped(item_button(Kind::Row, gone, move || {
                    done();
                    app.open_active_file(Some(&path));
                }, |feel| inside(None, name, place, Some(value), move || if feel.hover() { tokens().foreground } else { tokens().muted }, signal(false)))))
                    .title(if gone { format!("{} (deleted)", now.path) } else { format!("Open {}", now.path) })
            }),
            col().child_if(move || open.get() && all.with(Vec::len) > LISTED, move || more(every, move || all.with(Vec::len) - LISTED)),
        ])
    })
}

fn level(part: f64) -> Color {
    match usage_level(part) {
        UsageLevel::Low => tokens().muted,
        UsageLevel::Mid => tokens().amber,
        UsageLevel::High => tokens().rose,
    }
}

/// How much is left to work with: the context window, opening into its tokens, then the plan's limits.
fn limits(app: App, tab: klein_app::TabSignals) -> El {
    let usage = memo(move || tab.head.with(|t| if t.handoff.is_some() { None } else { t.usage.clone() }));
    let limits = memo(move || tab.head.with(|t| t.limits.iter().flatten().filter(|l| l.used_percent.is_some()).cloned().collect::<Vec<RateLimit>>()));
    let parts = memo(move || usage.with(|u| usage_rows(u.as_ref())));
    let open = signal(false);
    let share = memo(move || usage.with(|u| u.as_ref().and_then(|u| Some((u.context_used? / u.context_window.filter(|w| *w > 0.0)?).min(1.0)))));
    let some = memo(move || parts.with(|p| !p.is_empty()));
    col().child_if(some, move || {
        let used = move || usage.with(|u| u.as_ref().and_then(|u| u.context_used));
        let value = move || share.get().map_or_else(|| {
            let all = used().unwrap_or_else(|| usage.with(|u| u.as_ref().map_or(0.0, |u| u.input_tokens.unwrap_or(0.0) + u.output_tokens.unwrap_or(0.0))));
            short_count(all)
        }, |s| format!("{}%", (s * 100.0).round()));
        line(Some(icon(icons::GAUGE, 14.0)), memo(move || if used().is_some() { "Context used" } else { "Tokens used" }.to_owned()), None,
            Some(words(value, META.tabular()).color(move || share.get().map_or(tokens().muted, level))), signal(false), move || open.update(|o| *o = !*o)).expanded(open)
    }).child(col().each(memo(move || if open.get() { parts.get() } else { vec![] }), |(label, _)| *label, |p| {
        let (label, _) = p.peek();
        under(still(None, if label == "Context" { "Tokens" } else { label }.to_owned(), Some(words(move || p.get().1, META.tabular()).color(|| tokens().muted)), false))
    })).child(col().each(limits, |l| l.name.clone(), move |l| {
        let name = l.with_peek(window_name);
        let resets = l.with_peek(reset_label);
        let left = resets.as_ref().and_then(|r| r.strip_prefix("resets in ")).map(|r| format!("{r} left"));
        let used = move || l.with(|l| l.used_percent.unwrap_or(0.0));
        line(Some(icon(icons::TIMER, 14.0)), name.clone(), left, Some(words(move || format!("{}%", used().round()), META.tabular()).color(move || level(used() / 100.0))), signal(false), move || app.open_settings_at(SettingsSection::Usage))
            .title([Some(name), resets, Some("All agents\u{2019} usage".into())].into_iter().flatten().collect::<Vec<_>>().join("\n"))
    }))
}

/// As `Intl` writes numbers short in English: 1.2K, 34K, 1.5M.
fn short_count(n: f64) -> String {
    let (part, unit) = if n >= 999_950.0 { (n / 1e6, "M") } else if n >= 1000.0 { (n / 1e3, "K") } else { (n, "") };
    let text = format!("{part:.1}");
    format!("{}{unit}", text.strip_suffix(".0").unwrap_or(&text))
}

fn agents(title: &'static str, shell: bool, all: Signal<Vec<AgentEntry>>, show: Rc<dyn Fn(&AgentEntry)>) -> El {
    let mine = memo(move || all.with(|a| a.iter().filter(|e| (e.item().agent_kind == Some(TimelineItemSubagentAgentKind::Shell)) == shell).cloned().collect::<Vec<_>>()));
    let every_one = signal(false);
    col().child_if(move || mine.with(|m| !m.is_empty()), move || {
        let clock = signal(now());
        let busy = memo(move || mine.with(|m| m.iter().any(|e| e.item().status == RunStatus::Running)));
        effect(move || if busy.get() {
            clock.set(now());
            _ = every(std::time::Duration::from_secs(1), move || clock.set(now()));
        });
        let few = memo(move || mine.with(|m| if every_one.get() { m.clone() } else { m.iter().take(LISTED).cloned().collect() }));
        let show = show.clone();
        group([
            head(title),
            col().each(few, |e| e.item().id.clone(), move |entry| {
                let parts = memo(move || entry.with(|e| agent_meta(e.item(), if e.item().status == RunStatus::Running { clock.get() } else { 0.0 }, None)));
                let status = memo(move || entry.with(|e| e.item().status.clone()));
                let (name, task, by) = entry.with_peek(|e| (e.item().task.clone().filter(|t| !t.is_empty()).unwrap_or_else(|| subagent_label(e.item()).to_owned()), e.item().task.clone(), e.parent().map(|p| format!("Started by {}", subagent_label(p)))));
                let show = show.clone();
                let value = move || match status.get() { RunStatus::Error => "Failed".into(), RunStatus::Canceled => "Stopped".into(), _ => parts.with(|p| p.last().cloned()).unwrap_or_default() };
                fact(if shell { icons::TERMINAL } else { icons::BOT }, name, None, value, move || match status.get() { RunStatus::Error => tokens().rose, RunStatus::Running => tokens().foreground, _ => tokens().muted }, signal(false), move || entry.with_peek(|e| show(e)))
                    .describe(move || match status.get() { RunStatus::Running => "Running", RunStatus::Success => "Completed", _ => "" }.to_owned())
                    .title(move || [task.clone(), by.clone(), Some(parts.get().join(", "))].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n"))
            }),
            col().child_if(move || mine.with(Vec::len) > LISTED, move || more(every_one, move || mine.with(Vec::len) - LISTED)),
        ])
    })
}

/// What the card shows of a chat. Of a new chat there are only the actions.
pub fn context(app: App, tab_id: &str, card: ContextCard) -> El {
    let Some(tab) = app.tab_signals(tab_id) else { return col() };
    let id = tab_id.to_owned();
    let chat = memo(move || !tab.head.with(|t| on_start_page(t)));
    let docked = card.docked;
    col().gap(6.0).child_if(chat, {
        let card = card.clone();
        move || {
            let running = memo(move || tab.head.with(|t| t.running));
            let turns = turns_of(tab, running);
            let all = memo(move || turns.with(|t| sort_agents(&list_agents(t))));
            let items = memo(move || tab.items.with(|i| i.iter().cloned().collect::<Vec<Item>>()));
            let (around, done) = (Rc::new(card.around.clone()), card.done.clone());
            let show: Rc<dyn Fn(&AgentEntry)> = {
                let (show, done) = (around.show_agent.clone(), done.clone());
                Rc::new(move |e| {
                    done();
                    if let Some(show) = &show {
                        show(e);
                    }
                })
            };
            let commands = show.clone();
            let (around_list, chat_id, jobs) = (around.clone(), tab.head.with_peek(|t| t.chat_id.clone()), card.jobs.clone());
            let own = id.clone();
            col().gap(6.0).child(place(app, tab, &card))
                .child_if(docked, move || col().gap(6.0).child(crate::checklist::margin(app, tab, &own, around_list.clone())).child(margin(Tasks::new(app, tab, || true), around_list.clone())))
                .child(files(app, items, done.clone()))
                .child(limits(app, tab))
                .child_if(move || !docked.get(), move || col().gap(6.0).child(agents("Agents", false, all, show.clone())).child(agents("Commands", true, all, commands.clone())))
                .children(jobs.zip(chat_id).map(|(draw, id)| draw(&id, done)))
        }
    }).child(actions(card))
}

fn actions(card: ContextCard) -> El {
    let all = {
        let list = card.actions.clone();
        move || list().into_iter().filter(|a| !card.docked.get() || !a.shown_docked).collect::<Vec<_>>()
    };
    let (labels, find, done) = (all.clone(), all, card.done);
    let shown = memo(move || labels().into_iter().map(|a| (a.label, a.icon.name, a.hint)).collect::<Vec<_>>());
    col().each(shown, |a| a.clone(), move |a| {
        let (label, _, hint) = a.peek();
        let mark = untrack(|| find()).into_iter().find(|x| x.label == label).map(|x| icon(x.icon, 14.0));
        let (find, done, name) = (find.clone(), done.clone(), label.clone());
        line(mark, label, None, hint.map(|h| words(h, META).color(|| tokens().muted)), signal(false), move || {
            done();
            if let Some(a) = untrack(|| find()).into_iter().find(|a| a.label == name) {
                (a.run)();
            }
        })
    })
}
