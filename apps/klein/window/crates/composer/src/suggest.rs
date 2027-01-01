//! What `@` and `/` offer, over the field (under a new chat's when only there is room).

use hayai::*;
use klein_kit::*;
use klein_look::icons::{self, Icon};
use klein_look::motion::{Appear, FAST, Moves};
use klein_look::surface::menu_surface;
use klein_look::{icon, *};
use klein_model::time::now;
use klein_wire::*;

use crate::actions::Suggestion;
use crate::field::mention_icon;
use crate::state::*;

// The rows are buttons, which do not inherit the letter spacing.
const UI: Type = Type::new(size::TEXT_UI, 20.0);
const META: Type = Type::new(size::TEXT_META, 18.0);
const MOST: f32 = 360.0;

fn builtin_icon(name: &str) -> Icon {
    match name {
        "new" => icons::SQUARE_PEN,
        "clear" => icons::ERASER,
        "fork" => icons::GIT_FORK,
        "review" => icons::GIT_COMMIT_HORIZONTAL,
        "model" => icons::BOX,
        "mode" => icons::HAND,
        "effort" => icons::GAUGE,
        "fast" => icons::ZAP,
        "retry" => icons::ROTATE_CCW,
        "settings" => icons::SETTINGS,
        _ => icons::TERMINAL,
    }
}

struct Shown {
    mark: El,
    label: String,
    argument: Option<String>,
    hint: Option<String>,
    section: Option<&'static str>,
}

fn section(s: &Suggestion) -> Option<&'static str> {
    match s {
        Suggestion::Model(_) => Some("Models"),
        Suggestion::Machine(_) => Some("Machines"),
        Suggestion::Thread(_) => Some("Chats"),
        Suggestion::File(_) => Some("Files"),
        _ => None,
    }
}

fn key(s: &Suggestion) -> String {
    match s {
        Suggestion::Model(m) => format!("m:{}:{}", m.agent.as_str(), m.model.as_deref().unwrap_or_default()),
        Suggestion::Machine(o) => format!("c:{}", o.mention.machine),
        Suggestion::Thread(t) => format!("t:{}", t.id),
        Suggestion::File(f) => format!("f:{}", f.path),
        Suggestion::Builtin(b) => format!("b:{}", b.name),
        Suggestion::Custom { name, .. } => format!("c:/{name}"),
    }
}

fn shown(s: &Suggestion) -> Shown {
    let plain = |i: Icon| icon(i, 14.0);
    let (mark, label, argument, hint) = match s {
        Suggestion::File(m) => {
            // The name first, then where it is: paths that share a long start stay apart.
            let path = m.path.strip_suffix('/').unwrap_or(&m.path);
            let (place, name) = path.rsplit_once('/').map_or((None, path), |(p, n)| ((!p.is_empty()).then_some(p), n));
            let folder = m.directory;
            (plain(if folder { icons::FOLDER } else { icons::FILE }), format!("{name}{}", if folder { "/" } else { "" }), None, place.map(str::to_owned))
        }
        Suggestion::Model(m) => {
            let agent = agent_label(Some(&m.agent), "");
            let hint = if m.model.is_none() { "Its default model".into() } else if m.name == m.label { agent } else { format!("{} \u{b7} {agent}", m.name) };
            (mention_icon(&Reference::Mention(Mention::Model(m.clone())), 14.0), m.label.clone(), None, Some(hint))
        }
        Suggestion::Machine(o) => (mention_icon(&Reference::Mention(Mention::Machine(o.mention.clone())), 14.0), o.mention.label.clone(), None, Some(o.hint.clone())),
        Suggestion::Thread(t) => {
            // The age tells chats with the same title apart, as in the sidebar.
            let age = klein_model::state::format_age_ago(now() - t.updated_at);
            (plain(icons::MESSAGES_SQUARE), t.title.clone(), None, Some(t.project.as_ref().map_or(age.clone(), |p| format!("{p} \u{b7} {age}"))))
        }
        Suggestion::Builtin(b) => (plain(builtin_icon(b.name)), format!("/{}", b.name), b.argument.map(str::to_owned), Some(b.description.to_owned())),
        Suggestion::Custom { command, name } => {
            (plain(icons::SPARKLES), format!("/{name}"), None, Some(command.description.clone().unwrap_or_else(|| format!("{} {}", command.source.as_str(), command.kind.as_str()))))
        }
    };
    Shown { mark, label, argument, hint, section: section(s) }
}

#[derive(Clone, PartialEq)]
struct Line {
    key: String,
    at: usize,
    item: Suggestion,
    heading: Option<&'static str>,
}

fn rows(c: Ctx, all: Signal<Vec<Suggestion>>, stale: Signal<bool>) -> El {
    let lines = memo(move || all.with(|all| all.iter().enumerate().map(|(at, item)| {
        let heading = section(item).filter(|_| at == 0 || section(&all[at - 1]) != section(item));
        Line { key: key(item), at, item: item.clone(), heading }
    }).collect::<Vec<_>>()));
    col().opacity(move || if stale.get() { 0.55 } else { 1.0 }).each(lines, |l| (l.key.clone(), l.heading), move |line| {
        let now = line.peek();
        let s = shown(&now.item);
        let model = matches!(now.item, Suggestion::Model(_));
        let on = memo(move || c.selected.get() == line.with(|l| l.at));
        let words_of = Rich::new().span(&s.label, SpanStyle::default());
        let words_of = match &s.argument {
            Some(a) => words_of.span(&format!(" {a}"), SpanStyle { color: Some(tokens().muted), ..SpanStyle::default() }),
            None => words_of,
        };
        let said = [Some(s.label.clone()), s.argument.clone(), s.hint.clone()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        let e = row().align(Align::Center).gap(10.0).min_h(32.0).pad(10.0, 6.0).radius(size::MENU_ROW_RADIUS).cursor(Cursor::Hand).keep_focus()
            .bg(move || if on.get() { tokens().selected } else { Color::CLEAR })
            .role(Role::ListItem).label(said).selected(on)
            .child(col().shrink(0.0).child(s.mark.color(move || if model { tokens().foreground } else { tokens().muted })))
            .child(rich(words_of).typed(UI).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End).max_w(Len::Part(0.7)).shrink(0.0))
            .children(s.hint.map(|h| row().grow().min_w(0.0).child(facts_line(h, META, || tokens().muted).grow())));
        if let Some(name) = s.section {
            e.describe(name);
        }
        let moved = std::cell::Cell::new(None);
        e.on_event(move |ev| match ev {
            // On the press, while the caret is still in the field.
            Event::Down(p) if p.button == hayai::PointerButton::Left => {
                let item = line.peek().item;
                c.pick(&item, false);
                true
            }
            Event::Move(p) => {
                if moved.replace(Some((p.wx, p.wy))).is_some_and(|was| was != (p.wx, p.wy)) {
                    c.selected.set(line.peek().at);
                }
                false
            }
            _ => false,
        });
        effect(move || if on.get() { _ = e.reveal() });
        col().children(now.heading.map(|h| words(h, Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted).pad_each(10.0, 8.0, 10.0, 4.0))).child(e)
    })
}

/// Opens and closes with what is typed.
pub(crate) fn follow(c: Ctx, anchor: El) {
    let open = memo(move || c.menu_open.get() && c.active.get());
    let now: Signal<Option<Overlay>> = signal(None);
    // They outlive one menu, which is still seen while it goes.
    let (natural, most) = (signal(0.0f32), signal(MOST));
    on_cleanup(move || if let Some(o) = now.peek() { o.close() });
    effect(move || {
        let want = open.get();
        untrack(|| {
            if let Some(o) = now.peek() {
                now.set(None);
                o.close();
            }
            if want {
                now.set(Some(menu(c, anchor, natural, most)));
            }
        });
    });
}

fn menu(c: Ctx, anchor: El, natural: Signal<f32>, most: Signal<f32>) -> Overlay {
    let place = move |r: Room| {
        let (a, h) = (r.anchor, r.size.1);
        let pane = c.pane.get().map_or(Rect { x: 0.0, y: 0.0, w: r.window.0, h: r.window.1 }, |p| p.placed().get());
        // 8 from the composer, and 16 clear of the pane's edge. It stays above, shortened to fit, unless that side can't
        // show a few rows and the other has more room.
        let (above, below) = (a.y - pane.y - 24.0, pane.y + pane.h - a.y - a.h - 24.0);
        let up = above >= natural.get().min(160.0) || above >= below;
        most.set(MOST.min(if up { above } else { below }.max(0.0).floor()));
        (a.x, if up { a.y - 8.0 - h } else { a.y + a.h + 8.0 })
    };
    Popover::new(At::El(anchor), place).no_focus().keeps(|| true).open(move |_| {
        let all = memo(move || c.suggested());
        let command = memo(move || c.token.with(|t| t.as_ref().is_none_or(|t| t.command)));
        let loading = memo(move || if command.get() { c.project_commands().is_none() } else { !c.files_current() });
        let error = memo(move || c.file_rows().and_then(|f| f.error));
        let inside = col().pad_each(0.0, 0.0, 6.0, 0.0).child(rows(c, all, loading));
        inside.child(col().child_if(move || all.with(Vec::is_empty), move || {
            words(move || {
                if loading.get() {
                    "Searching\u{2026}".into()
                } else if command.get() {
                    "No matching commands".into()
                } else if let Some(e) = error.get() {
                    format!("Couldn't list files: {e}")
                } else if c.view.with(|v| v.mentions.is_none()) {
                    "No matches".into()
                } else {
                    "No matching files".into()
                }
            }, UI.body()).color(move || if error.with(Option::is_some) && !loading.get() && !command.get() { tokens().rose } else { tokens().muted }).pad(10.0, 6.0).role(Role::Status)
        }));
        let s = scroller(inside, Bar::MENU);
        s.el.shrink(1.0).min_h(0.0);
        // What goes over the pad at the right is the bar.
        let headed = memo(move || !command.get());
        let panel = menu_surface().pad_each(6.0, 6.0, 0.0, 6.0).keep_focus().child(s.el)
            .role(Role::List).label(move || if command.get() { "Commands" } else { "Mentions" }.to_owned())
            .appear_sharp(Appear::Pop, FAST);
        let wide = anchor.placed();
        effect(move || {
            let w = wide.get().w;
            panel.w(if headed.get() && !c.hero { w.min(460.0) } else { w }).max_h(most.get());
        });
        let (whole, tall) = (s.view.content_size(), signal(12.0f32));
        effect(move || natural.set(whole.get().1 + tall.get()));
        panel
    })
}
