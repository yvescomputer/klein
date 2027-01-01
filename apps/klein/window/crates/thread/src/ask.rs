//! What asks the user before work goes on: approvals, the agent's questions, and Klein Computer's own.

use hayai::*;
use klein_kit::{At, Button, Entry, Feel, Kind, Menu, MenuItem, Opened, Size, TextField, Tip, Variant, fading, item_button, radio_keys};
use klein_look::{Type, icons, icons::Icon, motion::{BASE, EASE}, size, surface::Surfaces, tokens, words};
use klein_model::{item_words::{Proposal, approve_chord, proposed_changes}, items::PermissionItem, reveal, shared::checks::rememberable_check, workgroups::{PathBase, short_path}};
use klein_prose::{DiffLook, diff_stat, diff_view};
use klein_wire::{ComputerPrompt, FileChangeKind, Map, PermissionKind, PermissionQuestion, PermissionQuestionNumeric, PromptAnswer, PromptTab, RiskCategory, ServicePrompt, ServicePromptAccessPlatform, ServicePromptEnablePlatform, TimelineItemPermissionAnswer, TimelineItemPermissionResolved, TimelineItemPermissionScope as Scoped};
use std::{rc::Rc, sync::Arc};

use crate::{bits::*, cx::{Cx, It, Untracked}};

/// Whether the approve chords can answer this card. A question and a card of Klein Computer have answers of their own.
pub(crate) fn takes_chord(card: &PermissionItem) -> bool {
    card.computer.is_none() && card.request.kind != PermissionKind::Question && card.responding != Some(true)
}

fn questions(card: &PermissionItem) -> &[PermissionQuestion] {
    card.request.questions.as_deref().filter(|_| card.request.kind == PermissionKind::Question).unwrap_or_default()
}

/// One of the requests in the thread. Waiting it is a card, and answered a step like the others.
pub(crate) fn permission(cx: &Cx, row: Signal<It>) -> El {
    let id = row.peek().id().to_owned();
    // What a card shows only changes with these. An answer on its way just stops the buttons.
    let card = memo(move || row.with(|item| {
        let mut card = item.permission().cloned().unwrap_or_default();
        card.responding = None;
        Same(Arc::new(card))
    }));
    let busy = memo(move || row.with(|item| item.permission().is_some_and(|card| card.responding == Some(true))));
    let me = cx.clone();
    let all = col().dynamic(move || {
        let card = card.get().0;
        let cx = &me;
        vec![if let Some(prompt) = card.computer.clone() {
            computer(cx, &card, prompt, busy)
        } else if !questions(&card).is_empty() {
            if card.resolved.is_some() { told(&card) } else { question(cx, &card, busy) }
        } else if card.resolved.is_some() {
            answered(cx, &card)
        } else {
            approval(cx, &card, busy)
        }]
    });
    // The approve keys on this card never answer another one.
    let (facts, mine) = (cx.facts, id.clone());
    all.on_key(move |key| crate::is_chord(key) && facts.with_untracked(|facts| facts.chorded.as_ref() != Some(&mine)));
    cx.mark(&id, cx.arrive(&id, all))
}

#[derive(Clone)]
struct Same(Arc<PermissionItem>);
impl PartialEq for Same {
    fn eq(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}

// ---- the line ----

/// An answer on the line: words in the accent for yes, quiet ones for the rest.
struct Answer {
    label: &'static str,
    yes: bool,
    icon: Option<Icon>,
    tip: Option<Signal<Option<String>>>,
    chord: Signal<bool>,
    /// The other ways to say yes are right beside it.
    joined: Signal<bool>,
}
impl Answer {
    fn new(label: &'static str, yes: bool) -> Answer {
        Answer { label, yes, icon: None, tip: None, chord: signal(false), joined: signal(false) }
    }
    fn tip(self, tip: &'static str) -> Answer {
        Answer { tip: Some(signal(Some(tip.to_owned()))), ..self }
    }
    fn icon(self, icon: Icon) -> Answer {
        Answer { icon: Some(icon), ..self }
    }
    fn el(self, busy: Signal<bool>, act: impl Fn() + 'static) -> El {
        let e = row().center().gap(6.0).pad(8.0, 6.0).min_h(28.0).shrink(0.0);
        let feel = Feel::of(e, busy);
        let yes = self.yes;
        let ink = fading(move || if yes { tokens().accent } else if feel.hover() { foreground() } else { muted() });
        if let Some(icon) = self.icon {
            e.child(klein_look::icon(icon, 12.0).color(ink).shrink(0.0));
        }
        e.child(words(self.label, Type::new(size::TEXT_META, 16.0).weight(if yes { size::MEDIUM } else { 450.0 })).color(ink).one_line());
        let chord = self.chord;
        e.child(row().pad_each(6.0, 0.0, 0.0, 0.0).visible(chord).child(words(chord_words(false), Type::new(size::TEXT_MICRO, 16.0).weight(if yes { size::MEDIUM } else { 450.0 })).color(muted).one_line()));
        if let Some(tip) = self.tip {
            e.title(move || tip.get().unwrap_or_default());
        }
        let joined = self.joined;
        effect(move || {
            let inner = if joined.get() { 0.0 } else { size::RADIUS_SM };
            e.radius_each(size::RADIUS_SM, inner, inner, size::RADIUS_SM);
        });
        pressed(e, feel, busy, act).label(self.label)
    }
}
fn pressed(e: El, feel: Feel, busy: Signal<bool>, act: impl Fn() + 'static) -> El {
    e.bg(fading(move || if feel.hover() { tokens().hover } else { Color::CLEAR }));
    e.opacity(move || if busy.get() { size::DISABLED_OPACITY } else { 1.0 });
    e.role(Role::Button).disabled(busy).on_click(act).outline(size::RADIUS_SM, 1.0, move || feel.key())
}

fn mac() -> bool {
    cfg!(target_os = "macos")
}
pub(crate) fn chord_words(session: bool) -> &'static str {
    approve_chord(session, mac())
}

/// The arrow beside a yes, with the other ways to say it.
fn more(busy: Signal<bool>, entries: impl Fn() -> Vec<Entry> + 'static) -> El {
    let open = Opened::new();
    let e = row().center().size(24.0, 28.0).shrink(0.0).radius_each(0.0, size::RADIUS_SM, size::RADIUS_SM, 0.0);
    let feel = Feel::of(e, busy);
    e.child(klein_look::icon(icons::CHEVRON_DOWN, 14.0).color(|| tokens().accent));
    let over = e.hovered();
    let toggle = move || {
        if open.peek() {
            return open.close();
        }
        open.set(Menu::new(At::El(e), entries()).keyboard(true).keeps(move || over.peek()).on_close(move || open.gone()).open());
    };
    pressed(e, feel, busy, toggle).bg(fading(move || if feel.hover() || open.is() { tokens().hover } else { Color::CLEAR }))
        .label("More ways to allow").title("More ways to allow").expanded(move || open.is())
}

/// What an asking line says.
struct Line {
    title: String,
    icon: Icon,
    summary: Option<String>,
    code: bool,
    warning: bool,
    /// A card of Klein Computer: its title is never cut for the note after it.
    computer: bool,
    stat: Option<(u32, u32)>,
    opens: bool,
}

/// What is asked on one line, with the answers. All of it is a click away, right under it, so that nothing is ever allowed
/// unseen.
fn ask_line(cx: &Cx, id: &str, line: Line, busy: Signal<bool>, answers: Vec<El>, details: impl Fn() -> El + 'static) -> El {
    let Line { title, icon, summary, code, warning, computer, stat, opens } = line;
    let open = cx.open.get(&reveal::fold(&format!("{id}:command")), false);
    let summary = summary.filter(|summary| !summary.is_empty());
    // A title that repeats the command gives its place to it until the line opens.
    let repeats = summary.as_ref().is_some_and(|summary| title.contains(summary.as_str()));
    let what = row().align(Align::Center).gap(8.0).pad(8.0, 4.0).min_h(28.0).min_w(0.0).radius(size::RADIUS_MD);
    let off = signal(!opens);
    let feel = Feel::of(what, off);
    what.bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR });
    let long = summary.clone();
    let (beside, name) = (long.is_some(), title.clone());
    let shown = memo(move || (open.get(), !open.get() && !repeats));
    what.child(glyph(icon));
    let called = row().min_w(0.0).visible(move || shown.get().0 || shown.get().1).swap(open, move |open: bool| {
        let name = name.clone();
        sought(move || name.clone(), LINE, !open, foreground).shrink(1.0)
    });
    // Beside the start of what is asked it gives up no more than half.
    let halved = beside && !(computer && !warning);
    effect(move || {
        let whole = open.get() || !halved;
        called.max_w(if whole { Len::Auto } else { Len::Part(0.5) }).shrink(if whole { 1.0 } else { 0.0 });
    });
    what.child(cx.mark(&format!("{id}:title"), called));
    if let Some(summary) = long {
        let flat: String = summary.chars().map(|c| if matches!(c, '\r' | '\n' | '\t') { ' ' } else { c }).collect();
        let ty = if code { LINE_META.mono() } else { LINE };
        let words = sought(move || flat.clone(), ty, true, move || if warning { tokens().amber } else { tokens().secondary });
        if computer && !warning {
            words.grow();
        }
        what.child(cx.mark(&format!("{id}:summary"), words.shrink(1.0)).visible(move || !open.get()));
    }
    if let Some((add, del)) = stat {
        what.child(row().shrink(0.0).visible(move || !open.get()).child(diff_stat(move || add, move || del)));
    }
    if opens {
        let turned = klein_look::motion::eased(move || if open.get() { 180.0 } else { 0.0 }, klein_look::motion::FAST, EASE);
        what.child(arrow(true, turned));
    }
    what.role(Role::Button).disabled(off).on_click(move || open.update(|open| *open = !*open)).unselectable();
    unfolds(what, signal(opens), open);
    let what = what.outline(size::RADIUS_MD, -size::FOCUS_RING, move || feel.key());
    let top = row().wrap().align(Align::Center).gap_xy(8.0, 2.0).children([
        what.w(Len::Px(220.0)).grow(),
        row().gap(2.0).shrink(0.0).align(Align::Center).children(answers),
    ]);
    let card = framed(col().pad(4.0, 4.0)).role(Role::Group).label(title).child(top);
    effect(move || {
        let busy = busy.get();
        card.semantics(|s| s.busy = busy);
    });
    if opens {
        card.child(fold(move || open.get(), || false, false, move || col().gap(8.0).pad_each(30.0, 4.0, 8.0, 8.0).child(details())));
    }
    card
}
use crate::work::unfolds;

/// The edge of a card in the thread.
fn framed(el: El) -> El {
    el.radius(size::CARD_RADIUS).border(1.0, || tokens().border)
}

/// The command or the detail of a request, whole.
fn printed(s: String, ty: Type, most: bool) -> El {
    let link = (s.starts_with("http://") || s.starts_with("https://")) && !s.contains(char::is_whitespace);
    let content = if link {
        let (url, over) = (s.clone(), signal(false));
        let el = klein_kit::underlined(s, ty, memo(foreground), 2.0, || true);
        col().align(Align::Start).child(el.role(Role::Link).cursor(Cursor::Hand).on_hover(move |on| over.set(on)).on_click(move || request(Request::OpenUrl(url.clone()))))
    } else {
        sought(move || s.clone(), ty, false, || tokens().secondary)
    };
    if !most {
        return content;
    }
    let view = col().max_h(180.0).scroll().scrollbars(Bars::Never).focus_ring(false).child(content);
    col().children([view, klein_kit::scrollbar(view, klein_kit::Bar::PAGE)])
}
fn command_type() -> Type {
    Type::new(size::TEXT_CODE, 20.0).body().mono()
}

// ---- an approval ----

fn base_of(cx: &Cx, card: &PermissionItem) -> PathBase {
    let base = cx.base.peek();
    match &card.request.cwd {
        Some(cwd) => PathBase { cwd: Some(cwd.clone()), ..base },
        None => base,
    }
}

fn respond(cx: &Cx, card: &PermissionItem) -> impl Fn(bool, Scoped, Option<Map<Vec<String>>>) + Clone + 'static {
    let (app, tab, id) = (cx.app, cx.id.clone(), card.request.id.clone());
    move |allow, scope, answers| _ = app.respond_permission(&tab, &id, allow, scope, answers)
}

fn given(text: &Option<String>) -> Option<&String> {
    text.as_ref().filter(|text| !text.is_empty())
}

/// How many lines all of it adds and takes away.
fn lines_of(all: &[Proposal]) -> (u32, u32) {
    use klein_model::diff::LineKind;
    let mut sum = (0, 0);
    for line in all.iter().flat_map(Proposal::lines) {
        match line.kind {
            LineKind::Add => sum.0 += 1,
            LineKind::Del => sum.1 += 1,
            _ => (),
        }
    }
    sum
}

fn approval(cx: &Cx, card: &Arc<PermissionItem>, busy: Signal<bool>) -> El {
    let request = &card.request;
    let respond = respond(cx, card);
    let (facts, mine) = (cx.facts, card.id.clone());
    let chorded = memo(move || facts.with(|facts| facts.chorded.as_ref() == Some(&mine)));
    // A tool whose card is the interaction can't be waved through for the whole chat.
    let scoped = request.requires_user_interaction != Some(true);
    let check = rememberable_check(request).filter(|_| card.klein.is_none());
    let (once, check) = (check.is_some(), Rc::new(check));
    let several = memo(move || scoped || once && facts.with(|facts| facts.project_scope));
    let yes = respond.clone();
    let lasting = move || {
        let mut all = vec![];
        if scoped {
            let (yes, chord) = (yes.clone(), if chorded.peek() { format!(" \u{b7} {}", chord_words(true)) } else { String::new() });
            all.push(Entry::Item(MenuItem::new("Allow for this chat", move || yes(true, Scoped::Session, None)).hint(format!("Don't ask again here for this kind of request{chord}"))));
        }
        if let Some(check) = check.as_ref().as_ref().filter(|_| facts.peek().project_scope) {
            let yes = yes.clone();
            all.push(Entry::Item(MenuItem::new("Allow in this project", move || yes(true, Scoped::Project, None)).hint(format!("Always run exactly \u{201c}{check}\u{201d}. Undo in project settings."))));
        }
        all
    };
    let (no, allow) = (respond.clone(), respond);
    let mut answer = Answer::new("Allow", true);
    (answer.chord, answer.joined) = (chorded, several);
    answer.tip = Some(memo(move || chorded.get().then(|| format!("Allow once  {}", chord_words(false)))));
    let lasting = Rc::new(lasting);
    let answers = vec![
        Answer::new("Deny", false).el(busy, move || no(false, Scoped::Once, None)),
        row().gap(1.0).shrink(0.0).child(answer.el(busy, move || allow(true, Scoped::Once, None))).child(row().child_if(several, move || {
            let lasting = lasting.clone();
            more(busy, move || lasting())
        })),
    ];
    let proposals = proposed_changes(request.changes.as_deref().unwrap_or_default());
    let stat = lines_of(&proposals);
    let base = base_of(cx, card);
    let paths = proposals.iter().map(|one| short_path(&one.change.path, &base)).collect::<Vec<_>>().join(", ");
    let (command, detail) = (given(&request.command), given(&request.detail));
    let line = Line {
        title: request.title.clone(),
        icon: if command.is_some() { icons::TERMINAL } else { icons::SHIELD_QUESTION },
        summary: Some(command.or(detail).cloned().unwrap_or(paths)),
        code: command.is_some(),
        warning: false,
        computer: false,
        stat: Some(stat).filter(|_| proposals.iter().any(|one| one.lines().iter().any(|line| line.kind != klein_model::diff::LineKind::Hunk))),
        opens: command.is_some() || detail.is_some() || !proposals.is_empty(),
    };
    let (me, all) = (cx.clone(), card.clone());
    ask_line(cx, &card.id, line, busy, answers, move || asked(&me, &all))
}

/// Everything a request would do.
fn asked(cx: &Cx, card: &Arc<PermissionItem>) -> El {
    let request = &card.request;
    let parts = col().gap(8.0);
    if let Some(command) = given(&request.command) {
        parts.child(cx.mark(&format!("{}:command", card.id), printed(command.clone(), command_type(), true)));
    }
    let count = request.changes.as_ref().map_or(0, Vec::len);
    if count > 0 {
        let base = base_of(cx, card);
        parts.child(col().gap(2.0).children(proposed_changes(request.changes.as_deref().unwrap_or_default()).iter().enumerate().map(|(at, one)| proposed(cx, &card.id, at, one, &base)).collect::<Vec<_>>()));
    }
    if let Some(detail) = given(&request.detail).filter(|_| given(&request.command).is_none()) {
        parts.child(cx.mark(&format!("{}:command", card.id), printed(detail.clone(), command_type(), true)));
    }
    parts
}

/// One file an approval would change: what happens to it, and the diff.
fn proposed(cx: &Cx, id: &str, at: usize, one: &Proposal, base: &PathBase) -> El {
    let (verb, icon) = match one.change.kind {
        FileChangeKind::Create => ("Create", icons::FILE_PLUS),
        FileChangeKind::Delete => ("Delete", icons::FILE_MINUS),
        FileChangeKind::Rename => ("Rename", icons::FILE_SYMLINK),
        _ => ("Edit", icons::FILE_PEN),
    };
    let open = cx.open.get(&format!("proposed:{id}:{at}"), one.default_open);
    let path = short_path(&one.change.path, base);
    let path = one.change.from_path.as_ref().map_or(path.clone(), |from| format!("{} \u{2192} {path}", short_path(from, base)));
    let (add, del) = lines_of(std::slice::from_ref(one));
    // A hunk with no lines in it (an empty file) has nothing to open onto.
    let opens = one.lines().iter().any(|line| line.kind != klein_model::diff::LineKind::Hunk);
    let full = one.change.path.clone();
    let button = line(true, move || !opens, move || open.update(|open| *open = !*open), |feel, ink| {
        let mut all = vec![
            glyph(icon),
            words(verb, LINE).color(ink).one_line().shrink(0.0),
            whole(cut(move || path.clone(), LINE_META.mono(), move || ink.get()), move || full.clone()),
            row().shrink(0.0).child(diff_stat(move || add, move || del)),
        ];
        if opens {
            all.push(caret(feel, open, false, false));
        }
        all
    });
    unfolds(button, signal(opens), open);
    let (patch, numbered): (Rc<str>, bool) = (one.patch.as_ref().into(), one.numbered);
    let all = col().child(outset(button));
    if opens {
        all.child(fold(move || open.get(), || false, false, move || {
            let patch = patch.clone();
            let view = col().max_h(320.0).scroll().scrollbars(Bars::Never).focus_ring(false).child(diff_view(move || patch.clone(), DiffLook { numbered, pad: 0.0, surface: |tokens| tokens.card }));
            col().pad_each(0.0, 4.0, 0.0, 8.0).child(col().radius(size::RADIUS_MD).bg(|| tokens().card).clip().children([view, klein_kit::scrollbar(view, klein_kit::Bar::PAGE)]))
        }));
    }
    all
}

/// What came of an approval, on a line that opens onto what was asked.
fn answered(cx: &Cx, card: &Arc<PermissionItem>) -> El {
    let request = &card.request;
    let open = cx.open.get(&reveal::fold(&format!("{}:command", card.id)), false);
    let answer = match (&card.expired, &card.resolved, &card.scope) {
        (Some(true), ..) => "Not answered",
        (_, Some(TimelineItemPermissionResolved::Deny), _) => "Denied",
        (.., Some(Scoped::Session)) => "Allowed for this chat",
        (.., Some(Scoped::Project)) => "Allowed in this project",
        _ => "Allowed once",
    };
    let command = given(&request.command).is_some();
    let what = request.command.clone().or(request.detail.clone());
    let first = what.as_ref().unwrap_or(&request.title).split('\n').next().unwrap_or_default().to_owned();
    let button = line(false, || false, move || open.update(|open| *open = !*open), |feel, ink| vec![
        glyph(if command { icons::TERMINAL } else { icons::SHIELD_QUESTION }),
        row().gap(8.0).min_w(0.0).grow().align(Align::Center).children([
            words(answer, LINE).color(ink).one_line().shrink(0.0),
            cut(move || first.clone(), if command { LINE_META.mono() } else { LINE }, move || ink.get()),
        ]),
        caret(feel, open, true, true),
    ]).expanded(open);
    if let Some(what) = what {
        button.title(what);
    }
    let (me, all) = (cx.clone(), card.clone());
    col().child(outset(button)).child(fold(move || open.get(), || false, false, move || col().pad_each(24.0, 4.0, 0.0, 8.0).child(asked(&me, &all))))
}

// ---- a question ----

fn head(title: &str, step: Option<Signal<String>>) -> El {
    let top = row().gap(10.0).align(Align::Center).children([
        glyph(icons::MESSAGE_CIRCLE_QUESTION),
        words(title.to_owned(), Type::new(size::TEXT_BODY, 20.0).body().weight(size::MEDIUM)).color(foreground).min_w(0.0).shrink(1.0),
    ]);
    if let Some(step) = step {
        top.child(row().grow());
        top.child(words(move || step.get(), Type::new(size::TEXT_META, 20.0).body().tabular()).color(muted).one_line().shrink(0.0).role(Role::Status).live(Say::Polite));
    }
    top
}

/// The answers somebody gave, or that there are none.
fn told(card: &PermissionItem) -> El {
    let quiet = |s: &str| words(s.to_owned(), Type::new(size::TEXT_UI, 20.0).body()).color(muted);
    let all = col().gap(4.0).pad(0.0, 4.0).role(Role::Group).label(card.request.title.clone()).child(row().gap(10.0).align(Align::Center).children([
        glyph(icons::MESSAGE_CIRCLE_QUESTION),
        quiet(&card.request.title).min_w(0.0).shrink(1.0),
    ]));
    if let Some(detail) = given(&card.request.detail).filter(|_| card.klein.is_some()) {
        all.child(printed(detail.clone(), command_type(), false));
    }
    let given: Vec<(String, String)> = questions(card).iter().filter_map(|question| {
        let answer = card.answers.as_ref()?.get(&question.id)?;
        Some((question.header.clone().unwrap_or(question.question.clone()), if question.secret == Some(true) { "\u{2022}".repeat(6) } else { answer.join(", ") }))
    }).collect();
    if card.expired == Some(true) {
        return all.child(quiet("Not answered"));
    }
    if card.resolved == Some(TimelineItemPermissionResolved::Deny) || given.is_empty() {
        return all.child(quiet("Skipped"));
    }
    all.child(col().gap(2.0).pad_each(24.0, 0.0, 0.0, 0.0).children(given.into_iter().map(|(asked, answer)| row().gap(8.0).children([
        words(asked, Type::META.line(20.0)).color(muted).min_w(0.0).shrink(1.0),
        words(answer, Type::META.line(20.0)).color(foreground).min_w(0.0).shrink(1.0),
    ])).collect::<Vec<_>>()))
}

/// What is picked and typed for one question, kept while its card is out of reach.
#[derive(Clone, Copy)]
struct Given {
    picks: Signal<Vec<String>>,
    typed: Signal<String>,
}
impl Given {
    fn answer(self) -> Vec<String> {
        let typed = self.typed.get();
        if typed.trim().is_empty() { self.picks.get() } else { vec![typed.trim().to_owned()] }
    }
    /// An answer where the agent needs one, and a number where it wants one: its own dialog wouldn't send a partial answer
    /// either.
    fn ready(self, question: &PermissionQuestion) -> bool {
        if self.answer().is_empty() {
            return question.optional == Some(true);
        }
        let typed = self.typed.get();
        if typed.trim().is_empty() {
            return true;
        }
        question.numeric.as_ref().is_none_or(|kind| {
            let number = typed.trim().parse::<f64>().unwrap_or(f64::NAN);
            number.is_finite() && (*kind != PermissionQuestionNumeric::Integer || number.fract() == 0.0)
        })
    }
}

/// An agent asking the user something, one question at a time: Next keeps the answer and turns the page, and the last page
/// sends them all. A lone question with one choice answers on the click. A typed answer stands in for the picks wherever
/// the agent accepts one.
fn question(cx: &Cx, card: &Arc<PermissionItem>, busy: Signal<bool>) -> El {
    let all: Rc<Vec<(PermissionQuestion, Given)>> = Rc::new(questions(card).iter().map(|question| {
        let key = format!("{}:{}", card.request.id, question.id);
        (question.clone(), Given { picks: cx.picks.get(&key, vec![]), typed: cx.texts.get(&key, String::new()) })
    }).collect());
    let page = cx.pages.get(&card.request.id, 0);
    let count = all.len();
    let instant = count == 1 && all[0].0.multi_select != Some(true);
    let respond = respond(cx, card);
    let last = memo(move || page.get() + 1 >= count);
    let (each, send) = (all.clone(), respond.clone());
    let advance: Rc<dyn Fn()> = Rc::new(move || {
        let at = page.peek().min(count - 1);
        untrack(|| {
            if !each[at].1.ready(&each[at].0) || busy.peek() {
                return;
            }
            if !last.peek() {
                page.set(at + 1);
            } else if each.iter().all(|(question, given)| given.ready(question)) {
                let answers = each.iter().map(|(question, given)| (question.id.clone(), given.answer())).filter(|(_, answer)| !answer.is_empty()).collect();
                send(true, Scoped::Once, Some(answers));
            }
        });
    });
    let card_el = framed(col().gap(12.0).pad(13.0, 13.0)).role(Role::Group).label(card.request.title.clone());
    effect(move || {
        let busy = busy.get();
        card_el.semantics(|s| s.busy = busy);
    });
    card_el.child(head(&card.request.title, (count > 1).then(|| memo(move || format!("{} of {count}", page.get() + 1)))));
    // Klein's own question (a site to publish) shows what would go out.
    if let Some(detail) = given(&card.request.detail).filter(|_| card.klein.is_some()) {
        card_el.child(printed(detail.clone(), command_type(), false));
    }
    let (each, send, go) = (all.clone(), respond.clone(), advance.clone());
    let turned = Rc::new(std::cell::Cell::new(false));
    card_el.child(col().swap(page, move |at: usize| {
        // A new request must never take the focus. Only moving between its pages puts the next answer within reach.
        let focus = turned.replace(true);
        let (question, given) = &each[at.min(count - 1)];
        let (pick, send) = (question.id.clone(), send.clone());
        let now: Rc<dyn Fn(&str)> = Rc::new(move |label| send(true, Scoped::Once, Some([(pick.clone(), vec![label.to_owned()])].into_iter().collect())));
        question_page(question, *given, instant, busy, focus, now, go.clone()).play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE))
    }));
    let skip = respond;
    let small = |label: &'static str, variant| Button::new(label).size(Size::Sm).variant(variant);
    let foot = row().wrap().gap(8.0).pad_each(0.0, 4.0, 0.0, 0.0).align(Align::Center);
    if !instant || all[0].0.allow_other == Some(true) {
        let ready = memo(move || {
            let (question, given) = &all[page.get().min(count - 1)];
            given.ready(question)
        });
        foot.child(Button::new(move || if last.get() { "Answer" } else { "Next" }.to_owned()).size(Size::Sm).variant(Variant::Primary).disabled(move || !ready.get() || busy.get()).on_click(move || advance()).el());
        foot.child(small("Skip", Variant::Ghost).disabled(busy).on_click(move || skip(false, Scoped::Once, None)).el());
    } else {
        // Alone it stands where the words start.
        foot.pad_each(-10.0, 4.0, 0.0, 0.0);
        foot.child(small("Skip", Variant::Ghost).disabled(busy).on_click(move || skip(false, Scoped::Once, None)).el());
    }
    foot.child(row().child_if(move || page.get() > 0, move || small("Back", Variant::Ghost).disabled(busy).on_click(move || page.update(|page| *page -= 1)).el()));
    card_el.child(foot)
}

fn question_page(question: &PermissionQuestion, given: Given, instant: bool, busy: Signal<bool>, focus: bool, now: Rc<dyn Fn(&str)>, go: Rc<dyn Fn()>) -> El {
    let all = col().gap(8.0);
    if let Some(header) = question.header.as_ref().filter(|header| **header != question.question) {
        all.child(words(header.clone(), Type::META.line(20.0)).color(muted));
    }
    all.child(words(question.question.clone(), Type::new(size::TEXT_BODY, 22.0).body()).color(foreground));
    let multi = question.multi_select == Some(true);
    if !question.options.is_empty() {
        let options = col().label(question.question.clone());
        let mut ways: Vec<(El, Rc<dyn Fn()>)> = vec![];
        for (at, option) in question.options.iter().enumerate() {
            let (label, mine) = (option.label.clone(), option.label.clone());
            let on = memo(move || given.picks.with(|picks| picks.contains(&mine)));
            let (now, typed) = (now.clone(), given.typed);
            let choose = move || {
                if instant {
                    return now(&label);
                }
                typed.set(String::new());
                given.picks.update(|picks| match picks.iter().position(|pick| *pick == label) {
                    Some(at) if multi => _ = picks.remove(at),
                    Some(_) => (),
                    None if multi => picks.push(label.clone()),
                    None => *picks = vec![label.clone()],
                });
            };
            let choose: Rc<dyn Fn()> = Rc::new(choose);
            let pick = choose.clone();
            let row = option_row(option, instant, multi, on, busy, move || pick());
            ways.push((row, choose));
            if focus && at == 0 {
                row.focus();
            }
            options.child(row);
        }
        let options = if instant || multi { options.role(Role::Group) } else { radio_keys(arrows(options, ways)) };
        all.child(outset(options));
    }
    let (kind, secret) = (question.numeric.clone(), question.secret == Some(true));
    let asked = question.clone();
    let invalid = memo(move || asked.numeric.is_some() && !given.typed.with(|typed| typed.trim().is_empty()) && !given.ready(&asked));
    if question.allow_other == Some(true) {
        let field = TextField::new(given.typed).inline().label(question.question.clone()).hint(if question.options.is_empty() { "Your answer\u{2026}" } else { "Something else\u{2026}" }).disabled(busy).invalid(invalid)
            .on_change(move |text| if !text.trim().is_empty() { given.picks.set(vec![]) }).on_submit(move |_| go());
        let field = if secret { field.password() } else { field }.el();
        let on = field.focused();
        field.h(32.0).pad(13.0, 5.0).radius(size::CONTROL_RADIUS).bg(|| tokens().well).border(1.0, fading(move || if on.get() { tokens().accent } else if invalid.get() { tokens().danger } else { tokens().border }));
        field.opacity(move || if busy.get() { size::DISABLED_OPACITY } else { 1.0 });
        if focus && question.options.is_empty() {
            field.focus();
        }
        all.child(field);
    }
    let wrong = if kind == Some(PermissionQuestionNumeric::Integer) { "Enter a whole number." } else { "Enter a number." };
    all.child_if(invalid, move || words(wrong, Type::META.line(20.0)).color(|| tokens().danger).role(Role::Status).live(Say::Polite))
}

/// The arrow keys choose as they move. In a virtual list Hayai takes them for the list's own rows, so they are answered here.
fn arrows(options: El, ways: Vec<(El, Rc<dyn Fn()>)>) -> El {
    options.on_key(move |key| {
        let step = match key.key {
            Key::Down | Key::Right => 1,
            Key::Up | Key::Left => ways.len() - 1,
            _ => return false,
        };
        let Some(at) = ways.iter().position(|(row, _)| row.is_focused()).filter(|_| key.mods == Mods::default()) else { return false };
        if key.down {
            let (row, choose) = &ways[(at + step) % ways.len()];
            row.focus();
            choose();
        }
        true
    })
}

fn option_row(option: &klein_wire::PermissionQuestionOption, instant: bool, multi: bool, on: Signal<bool>, busy: Signal<bool>, choose: impl Fn() + 'static) -> El {
    let (label, description) = (option.label.clone(), option.description.clone());
    let e = item_button(Kind::Row, busy, choose, |_| {
        let ink = move || if on.get() && !instant { foreground() } else { muted() };
        let mark = move |on: bool| klein_look::icon(match (instant, multi, on) {
            (true, ..) => icons::ARROW_RIGHT,
            (_, true, true) => icons::SQUARE_CHECK,
            (_, true, false) => icons::SQUARE,
            (_, false, true) => icons::CIRCLE_DOT,
            (_, false, false) => icons::CIRCLE,
        }, 14.0).color(ink);
        let mut lines = vec![row().gap(10.0).align(Align::Center).children([
            row().size(14.0, 14.0).shrink(0.0).swap(on, mark),
            words(label.clone(), Type::new(size::TEXT_UI, 20.0)).color(foreground).min_w(0.0).shrink(1.0),
        ])];
        if let Some(description) = description.clone() {
            lines.push(words(description, LINE_META).color(muted).pad_each(24.0, 2.0, 0.0, 0.0));
        }
        vec![col().grow().min_w(0.0).children(lines)]
    });
    let over = e.hovered();
    let key = e.focused_by_key();
    e.radius(size::RADIUS_MD).min_h(36.0).pad(8.0, 8.0).label(option.label.clone());
    e.bg(fading(move || if on.get() && !instant { tokens().selected } else if (over.get() || key.get()) && !busy.get() { tokens().hover } else { Color::CLEAR }));
    e.opacity(move || if busy.get() { 0.5 } else { 1.0 });
    if let Some(description) = &option.description {
        e.describe(description.clone());
    }
    match (instant, multi) {
        (true, _) => e.describe("Sends this answer immediately"),
        (_, true) => e.role(Role::Checkbox).checked(on),
        _ => e.role(Role::Radio).checked(on),
    }
}

// ---- Klein Computer ----

/// What a card's yes means, in a sentence or two.
fn note(prompt: &ComputerPrompt) -> String {
    use ServicePrompt as P;
    match prompt {
        ComputerPrompt::Screen(screen) if screen.computer == SELF => "Continue here or on your phone. The agent never sees what you type.".into(),
        ComputerPrompt::Screen(screen) => format!("Continue here, on {} or on your phone. The agent never sees what you type.", screen.computer_name),
        ComputerPrompt::ServicePrompt(P::Access(access)) => if access.scope == klein_wire::AccessScope::Agent {
            "The agent uses a separate profile on its private desktop."
        } else if access.platform == Some(ServicePromptAccessPlatform::Macos) {
            "The agent uses this app with your documents and logins. It waits while you work and never moves your pointer."
        } else {
            "Uses accessibility to press buttons and fill fields without your mouse or keyboard."
        }.into(),
        ComputerPrompt::ServicePrompt(P::Action(action)) => {
            let what = match action.category {
                RiskCategory::Delete => "Deletes something",
                RiskCategory::Send => "Sends or posts",
                RiskCategory::Pay => "Pays or buys",
                RiskCategory::Submit => "Submits final work",
                RiskCategory::Install => "Installs software",
                RiskCategory::Settings => "Changes settings",
                RiskCategory::Credentials => "Uses credentials",
                _ => "A risky step",
            };
            format!("{what}{}", action.app.as_ref().map(|app| format!(" in {}", app.name)).unwrap_or_default())
        }
        ComputerPrompt::ServicePrompt(P::Enable(enable)) => format!("{} Disable in Settings \u{2192} Computer use.", match enable.platform {
            Some(ServicePromptEnablePlatform::Browser) => "The Klein extension uses your login in separate tabs. The agent asks before visiting sites outside your request.",
            Some(ServicePromptEnablePlatform::Macos) => "The agent works in your Mac apps without moving your pointer. It waits while you type or click and asks about apps outside your request.",
            _ => "Apps run on a private desktop. The agent asks before using apps outside your request.",
        }),
        ComputerPrompt::ServicePrompt(P::Site(site)) => format!("The agent uses your login on all pages of {} in this chat. Always allow saves access in Settings \u{2192} Computer use.", site.site),
        ComputerPrompt::ServicePrompt(P::Handoff(handoff)) if handoff.tab.is_some() => "Complete this step in your browser\u{2019}s Klein tab group, then hand control back.".into(),
        _ => "Complete this step, then hand control back.".into(),
    }
}

/// The computer that answers, as opposed to one it relays to.
const SELF: &str = "self";

fn place_of(title: &str, url: &str) -> String {
    if title.is_empty() { url.to_owned() } else { format!("{title} \u{b7} {url}") }
}

fn computer(cx: &Cx, card: &Arc<PermissionItem>, prompt: ComputerPrompt, busy: Signal<bool>) -> El {
    use ServicePrompt as P;
    let service = match &prompt {
        ComputerPrompt::ServicePrompt(service) => Some(service),
        _ => None,
    };
    let id = match &prompt {
        ComputerPrompt::Screen(screen) => screen.id.clone(),
        _ => service.and_then(P::id).cloned().unwrap_or_default(),
    };
    let icon = match service {
        None | Some(P::Handoff(_)) => icons::HAND,
        Some(P::Action(_)) => icons::SHIELD_ALERT,
        Some(P::Site(_)) => icons::GLOBE,
        _ => icons::MONITOR,
    };
    let (tab, preview): (Option<PromptTab>, Option<String>) = match service {
        Some(P::Handoff(step)) => (step.tab.clone(), step.preview.clone()),
        Some(P::Action(step)) => (step.tab.clone(), step.preview.clone()),
        _ => (None, None),
    };
    let place = match service {
        Some(P::Site(site)) => Some(place_of(site.title.as_deref().unwrap_or_default(), &site.url)),
        _ => tab.as_ref().map(|tab| place_of(&tab.title, &tab.url)),
    };
    let (detail, warning) = match service {
        Some(P::Access(access)) => (access.detail.clone(), access.warning.clone()),
        _ => (None, None),
    };
    let title = card.request.title.clone();
    if let Some(answer) = &card.answer {
        use TimelineItemPermissionAnswer as A;
        let said = match answer {
            A::Allow if matches!(service, Some(P::Enable(_))) => "Turned on",
            A::Closed => "No longer needed",
            _ if matches!(service, Some(P::Enable(_))) => "Not now",
            A::Allow => "Allowed",
            A::Chat => "Allowed for this chat",
            A::Always => "Always allowed",
            A::Done => "Handed back",
            _ => "Denied",
        };
        let quiet = |s: String| words(s, Type::new(size::TEXT_UI, 20.0).body()).color(muted).min_w(0.0);
        let all = col().gap(2.0).pad(0.0, 4.0).role(Role::Group).label(title.clone()).child(row().wrap().gap_xy(8.0, 2.0).align(Align::Center).children([
            row().gap(10.0).min_w(0.0).align(Align::Center).children([glyph(icon), quiet(title)]),
            quiet(said.to_owned()),
        ]));
        if let Some(detail) = detail {
            all.child(printed(detail, Type::new(size::TEXT_UI, 20.0).body().mono(), true).color(muted).pad_each(24.0, 0.0, 0.0, 0.0));
        }
        if let Some(place) = place.filter(|_| matches!(service, Some(P::Site(_)))) {
            all.child(row().pad_each(24.0, 0.0, 0.0, 0.0).child(klein_kit::facts(place, Type::new(size::TEXT_UI, 20.0).body().mono(), muted)));
        }
        return all;
    }
    let note = note(&prompt);
    let (app, me) = (cx.app, cx.id.clone());
    let give = {
        let (me, id) = (me.clone(), id.clone());
        move |answer: PromptAnswer| {
            let (me, id) = (me.clone(), id.clone());
            move || app.respond_computer(&me, &id, &answer)
        }
    };
    let chat = match &prompt {
        ComputerPrompt::Screen(screen) => screen.chat_id.clone(),
        _ => service.and_then(P::chat_id).cloned().unwrap_or_default(),
    };
    let show_tab = tab.as_ref().and_then(|tab| tab.id.get(1..)?.parse::<f64>().ok()).map(|number| move || _ = app.show_computer_tab(&chat, number));
    let cant = || Answer::new("I can't", false).tip("The agent will not try this step itself").el(busy, give(PromptAnswer::Deny));
    let deny = || Answer::new("Deny", false).el(busy, give(PromptAnswer::Deny));
    let answers = match service {
        Some(P::Access(_) | P::Site(_)) => {
            let site = matches!(service, Some(P::Site(_)));
            // A window with no installed app behind it has nothing to save the choice under.
            let keeps = !matches!(service, Some(P::Access(access)) if access.persistable == Some(false));
            let mut yes = Answer::new("Allow for this chat", true).tip(if site { "Don't ask again for this site in this chat" } else { "Don't ask again for this app in this chat" });
            yes.joined = signal(keeps);
            let pair = row().gap(1.0).shrink(0.0).child(yes.el(busy, give(PromptAnswer::Chat)));
            if keeps {
                let always = give.clone();
                pair.child(more(busy, move || vec![Entry::Item(MenuItem::new("Always allow", always(PromptAnswer::Always)).hint("Saved in Settings > Computer use"))]));
            }
            vec![deny(), pair]
        }
        Some(P::Enable(_)) => vec![
            Answer::new("Not now", false).tip("Not in this chat").el(busy, give(PromptAnswer::Deny)),
            Answer::new("Turn on", true).tip("Saved in Settings > Computer use").el(busy, give(PromptAnswer::Allow)),
        ],
        Some(P::Action(_)) => {
            let mut all = vec![deny()];
            all.extend(show_tab.map(|show| Answer::new("Show tab", false).icon(icons::APP_WINDOW).tip("Show the agent's tab in your browser").el(busy, show)));
            all.push(Answer::new("Allow", true).el(busy, give(PromptAnswer::Allow)));
            all
        }
        None => {
            let mut all = vec![cant()];
            if let ComputerPrompt::Screen(screen) = &prompt && screen.computer != SELF {
                let (computer, reason, id) = (screen.computer.clone(), screen.reason.clone(), id.clone());
                all.push(Answer::new("Open screen", false).icon(icons::MONITOR).el(busy, move || app.show_machines(Some(&computer), Some((id.clone(), reason.clone())))));
            }
            all.push(Answer::new("Done", true).el(busy, give(PromptAnswer::Done)));
            all
        }
        _ => {
            let mut all = vec![cant()];
            if let Some(show) = show_tab {
                all.push(Answer::new("Show tab", false).icon(icons::APP_WINDOW).tip("Bring the agent's tab to the front in your browser").el(busy, show));
            } else {
                let facts = cx.facts;
                all.push(row().child_if(move || facts.with(|facts| facts.desktop), move || {
                    let (over, out) = (me.clone(), me.clone());
                    row().gap(2.0).children([
                        Answer::new("Take over", false).tip("Use the agent desktop yourself, in the Computer pane").el(busy, move || app.take_over_computer(&over)),
                        Answer::new("Show on my screen", false).icon(icons::MONITOR_UP).tip("Put the agent desktop on your screen, for your own mouse and keyboard").el(busy, move || app.pop_out_from_card(&out)),
                    ])
                }));
            }
            all.push(Answer::new("Hand back", true).el(busy, give(PromptAnswer::Done)));
            all
        }
    };
    let url = match service {
        Some(P::Site(site)) => Some(site.url.clone()),
        _ => None,
    };
    let line = Line {
        title, icon, code: false, warning: warning.is_some(), computer: true, stat: None, opens: true,
        summary: Some(warning.clone().or(detail.clone()).or(url).unwrap_or(note.clone())),
    };
    let picture = preview.and_then(|preview| klein_prose::data_picture(&format!("data:image/jpeg;base64,{preview}")));
    let named = match service {
        Some(P::Handoff(_)) if tab.is_some() => "The agent's tab",
        Some(P::Handoff(_)) => "The agent's window",
        _ => "Where it happens",
    };
    ask_line(cx, &card.id, line, busy, answers, move || {
        let all = col().gap(8.0);
        if let Some(warning) = &warning {
            all.child(words(warning.clone(), Type::META.line(20.0)).color(|| tokens().amber));
        }
        all.child(words(note.clone(), Type::new(size::TEXT_META, 18.75).body()).color(muted).pad_each(0.0, -4.0, 0.0, 0.0));
        if let Some(detail) = &detail {
            all.child(printed(detail.clone(), command_type(), true));
        }
        if let Some(place) = &place {
            all.child(klein_kit::facts(place.clone(), command_type(), || tokens().secondary));
        }
        if let Some(picture) = &picture {
            let shown = image(picture.clone()).fit(Fit::Contain).radius(size::RADIUS_SM).border(1.0, || tokens().border).role(Role::Image).label(named).align_self(Align::Start);
            if let Some(size) = picture.size() {
                let (w, h) = crate::images::within(size, (f32::MAX, 220.0));
                shown.max_w(w).aspect(w / h);
            }
            all.child(shown);
        }
        all
    })
}
