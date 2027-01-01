//! A reply boiled down, under it: the one sentence first and largest, then whichever of the key numbers, takeaways or a
//! small table the model found worth adding.

use hayai::*;
use klein_app::App;
use klein_kit::{IconButton, Size};
use klein_look::{Type, icons, motion::{BASE, EASE}, size, tokens, words};
use klein_model::shared::model_names::capitalized;
use klein_wire::{ReplySummary, SummaryStatTone};
use std::rc::Rc;

use crate::{bits::*, cx::Cx};

const ASKING: &str = "asking";

/// Asks for a reply's summary. It goes on while the reply is out of reach.
#[derive(Clone, Copy)]
pub(crate) struct Asking {
    app: App,
    tab: Signal<Rc<str>>,
    item: Signal<String>,
    /// Empty, `asking`, or `!` and why it failed.
    pub now: Signal<String>,
}
impl Asking {
    pub fn new(cx: &Cx, item: &str) -> Asking {
        Asking { app: cx.app, tab: signal(cx.id.clone()), item: signal(item.to_owned()), now: cx.texts.get(&format!("summary:{item}"), String::new()) }
    }
    pub fn ask(self, text: &str) {
        let Asking { app, now, .. } = self;
        let (tab, item) = (self.tab.peek(), self.item.peek());
        now.set(ASKING.to_owned());
        app.summarize_reply(text).then(move |answer| {
            // Closed meanwhile.
            if now.peek() != ASKING {
                return;
            }
            match answer {
                Ok(summary) => {
                    now.set(String::new());
                    app.set_reply_summary(&tab, &item, Some(summary));
                }
                Err(why) => now.set(format!("!{why}")),
            }
        });
    }
    fn dismiss(self) {
        self.now.set(String::new());
        self.app.set_reply_summary(&self.tab.peek(), &self.item.peek(), None);
    }
}

/// `gpt-6.1-sol` is "GPT-6.1 Sol", `claude-haiku-4-5` "Claude Haiku 4.5". A vendor prefix is left out.
fn text_model_label(id: &str) -> String {
    let name = id.rsplit('/').next().unwrap_or(id);
    let mut parts = name.split('-').filter(|part| !part.is_empty()).peekable();
    let Some(head) = parts.next() else { return id.to_owned() };
    let lead = if head.eq_ignore_ascii_case("gpt") && parts.peek().is_some() { format!("GPT-{}", parts.next().unwrap_or_default()) } else { capitalized(head) };
    let mut all = vec![lead];
    for part in parts {
        let version = |s: &str| s.split('.').all(|n| (1..=2).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()));
        // A version written with dashes (`4-5`) reads as one (`4.5`).
        if version(part) && !part.contains('.') && all.len() > 1 && all.last().is_some_and(|last| version(last)) {
            let last = all.last_mut().expect("there is one");
            *last = format!("{last}.{part}");
        } else {
            all.push(capitalized(part));
        }
    }
    all.join(" ")
}

pub(crate) fn card(_cx: &Cx, summary: Signal<Option<ReplySummary>>, ask: Asking, text: Signal<Rc<str>>) -> El {
    let asking = memo(move || ask.now.with(|now| now == ASKING));
    let failed = memo(move || ask.now.with(|now| now.strip_prefix('!').map(str::to_owned)));
    let by = move || if asking.get() { "Reading the reply…".to_owned() } else { summary.with(|summary| summary.as_ref().map(|summary| text_model_label(&summary.model)).unwrap_or_default()) };
    let head = row().align(Align::Center).gap(6.0).min_h(24.0).children([
        words("TL;DR", Type::META.weight(size::MEDIUM)).color(foreground).shrink(0.0),
        words(by, Type::META).color(muted).one_line().grow().min_w(0.0),
        row().gap(2.0).shrink(0.0)
            .child_if(move || !asking.get(), move || IconButton::new("Summarize again", icons::ROTATE_CCW).size(Size::Xs).tip("Summarize again").on_click(move || ask.ask(&text.peek())).el())
            .child(IconButton::new("Close summary", icons::X).size(Size::Xs).tip("Close").on_click(move || ask.dismiss()).el()),
    ]);
    let head = col().pad_each(0.0, 0.0, -6.0, 0.0).child(head);
    #[derive(Clone, PartialEq)]
    enum Now {
        Asking,
        Failed(String),
        Here(Box<ReplySummary>),
        Nothing,
    }
    let now = memo(move || match (asking.get(), failed.get(), summary.get()) {
        (true, ..) => Now::Asking,
        (_, Some(why), _) => Now::Failed(why),
        (.., Some(summary)) => Now::Here(Box::new(summary)),
        _ => Now::Nothing,
    });
    let all = anew(col().gap(12.0).pad_each(16.0, 14.0, 16.0, 16.0).radius(size::CARD_RADIUS).bg(|| tokens().card).role(Role::Group).label("Summary").child(head), now, |now| match now {
        Now::Asking => waiting(),
        Now::Failed(why) => words(why, Type::UI).color(|| tokens().rose).selectable().live(Say::Now),
        Now::Here(summary) => body(&summary),
        Now::Nothing => col(),
    });
    effect(move || {
        let busy = asking.get();
        all.semantics(|s| s.busy = busy);
    });
    if reduced_motion() { all } else { all.play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE)) }
}

/// Holds the place of a summary while it is asked for.
fn waiting() -> El {
    let clock = klein_kit::ambient::clock(|| true);
    let bar = move |part: f32| col().w(Len::Part(part)).h(12.0).radius(6.0).bg(move || {
        let wave = ((clock.get() / 1.4).fract() * std::f64::consts::TAU).sin() as f32;
        klein_look::fade(tokens().foreground, 0.095 + 0.035 * if reduced_motion() { 0.0 } else { wave })
    });
    col().gap(8.0).pad_each(0.0, 4.0, 0.0, 2.0).children([bar(1.0), bar(0.62)]).semantics(|s| s.hidden = true)
}

fn body(summary: &ReplySummary) -> El {
    let all = col().gap(12.0).selectable().child(words(summary.tldr.clone(), Type::new(size::TEXT_TITLE, 23.0).body()).color(foreground));
    if let Some(stats) = &summary.stats {
        all.child(grid(Columns::Fit(112.0)).gap_xy(24.0, 4.0).children(stats.iter().map(|stat| {
            let tone = stat.tone.clone();
            col().min_w(0.0).gap(1.0).children([
                words(stat.value.clone(), Type::new(size::TEXT_HEADING, 20.8).weight(size::MEDIUM).tracking(-0.16).tabular()).color(move || match tone {
                    SummaryStatTone::Good => tokens().green,
                    SummaryStatTone::Bad => tokens().rose,
                    SummaryStatTone::Warn => tokens().amber,
                    _ => foreground(),
                }).one_line(),
                words(stat.label.clone(), Type::META).color(muted).one_line(),
            ])
        }).collect::<Vec<_>>()));
    }
    if let Some(points) = &summary.points {
        all.child(col().gap(6.0).role(Role::List).children(points.iter().map(|point| {
            let dot = col().size(3.0, 3.0).radius(1.5).bg(muted).pin(Some(4.0), Some(9.0), None, None);
            col().role(Role::ListItem).pad_each(16.0, 0.0, 0.0, 0.0).children([dot, words(point.clone(), Type::UI).color(foreground)])
        }).collect::<Vec<_>>()));
    }
    if let Some(table) = &summary.table {
        let columns = table.columns.len().max(1);
        let ty = Type::new(size::TEXT_META, 18.125).body();
        let cell = |s: &str, ink: fn() -> Color, last: bool, wraps: bool| {
            let s = words(s.to_owned(), ty).color(ink);
            let boxed = col().min_w(0.0).pad_each(0.0, 6.0, 16.0, 6.0).child(if wraps { s } else { s.one_line() });
            if last { boxed } else { boxed.child(col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline)) }
        };
        let mut cells: Vec<El> = table.columns.iter().map(|name| cell(name, muted, false, false)).collect();
        for (at, line) in table.rows.iter().enumerate() {
            let last = at + 1 == table.rows.len();
            cells.extend((0..columns).map(|i| cell(line.get(i).map_or("", |s| s.as_str()), foreground, last, true)));
        }
        all.child(grid(vec![Track::Auto; columns]).role(Role::Table).children(cells));
    }
    all
}

#[cfg(test)]
mod tests {
    use super::text_model_label;

    #[test]
    fn models_go_by_their_names() {
        for (id, name) in [("gpt-6.1-sol", "GPT-6.1 Sol"), ("claude-haiku-4-5", "Claude Haiku 4.5"), ("anthropic/claude-haiku-4-5", "Claude Haiku 4.5"), ("", "")] {
            assert_eq!(text_model_label(id), name);
        }
    }
}
