//! Back after a while: what was asked last, how it ended, what is next, and the way to each.

use hayai::*;
use klein_kit::{Button, IconButton, Kind, Size, Tip, Variant, item_button, underlined};
use klein_look::{Type, icons, words};
use klein_model::{panel_surfaces::SingletonKind, return_line::WhereItStopped, reveal::RevealRequest, state::format_age_ago};

use crate::{bits::*, cx::Cx};

const LINE: Type = Type::UI.line(24.0);

/// Words that go somewhere, underlined under the pointer.
fn way(s: String, tip: &'static str, act: impl Fn() + 'static) -> El {
    let name = s.clone();
    item_button(Kind::Inline, false, act, move |feel| {
        let ink = memo(foreground);
        vec![row().min_w(0.0).swap(memo(move || feel.hover()), move |over| {
            // What wraps has no line to draw under it, and keeps its words.
            if over { underlined(s.clone(), LINE, ink, 3.0, || true) } else { words(s.clone(), LINE).color(ink) }
        })]
    }).min_w(0.0).shrink(1.0).label(name).title(tip)
}

fn line(cx: &Cx, at: &WhereItStopped, since: f64) -> El {
    let (app, local) = (cx.app, cx.is(|facts| facts.local));
    let last = || words(format!("Last here {}", format_age_ago(klein_model::time::now() - since)), LINE).color(muted);
    let said = |s: &'static str| words(s, LINE).color(muted).one_line();
    let held = |all: Vec<El>| row().wrap().gap_xy(10.0, 0.0).min_w(0.0).children(all);
    let rows = grid([Track::Auto, Track::Fr(1.0)]).gap_xy(14.0, 0.0).grow().min_w(0.0);
    let me = cx.clone();
    let asked = at.asked_id.clone();
    let go = way(at.asked.clone(), "Go to this message", move || {
        // Its work stays folded.
        me.show_middle(&RevealRequest { chain: vec![], segment: asked.clone(), start: 0, length: 0 });
    });
    rows.child(said("You asked"));
    rows.child(held(if at.ended.is_some() { vec![go] } else { vec![go, last()] }));
    if let Some(ended) = &at.ended {
        let ended = ended.replace(" \u{b7} ", ", ");
        rows.child(said("Since then"));
        rows.child(held(vec![
            if at.files > 0 && local { way(ended, "Review changes", move || app.open_review(SingletonKind::Review)) } else { words(ended, LINE).color(foreground).min_w(0.0) },
            last(),
        ]));
    }
    if let Some(next) = &at.next {
        rows.child(said("Next"));
        let mut all = vec![words(next.clone(), LINE).color(foreground).min_w(0.0)];
        if let Some(step) = at.step.clone() {
            let tab = cx.id.clone();
            all.push(row().h(24.0).align(Align::Center).child(Button::new("Continue").size(Size::Sm).variant(Variant::Link).tip("Ask the agent to do this step").on_click(move || app.run_step(&tab, &step)).el()));
        }
        rows.child(held(all));
    }
    row().gap(6.0).pad(0.0, 2.0).align(Align::Start).role(Role::Group).label("Where you left off").children([
        rows,
        IconButton::new("Dismiss", icons::X).size(Size::Xs).tip("Dismiss").on_click(move || app.dismiss_return()).el(),
    ])
}

pub(crate) fn return_line(cx: &Cx) -> El {
    let (app, tab) = (cx.app, cx.tab);
    // Only the chat in front has one.
    let at = memo(move || {
        let chat = tab.head.with(|tab| tab.chat_id.clone());
        let back = app.returned.get().filter(|back| Some(&back.chat_id) == chat.as_ref())?;
        Some((app.return_line()?, back.since))
    });
    let me = cx.clone();
    col().dynamic(move || at.get().map(|(at, since)| line(&me, &at, since)).into_iter().collect())
}
