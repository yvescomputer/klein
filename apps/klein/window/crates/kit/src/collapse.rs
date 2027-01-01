//! What folds open and shut.

use crate::base::*;
use hayai::*;
use klein_look::{Type, found, icons, motion::{BASE, EASE, EASE_CSS, FAST, SLOW, eased}, size, tokens, words};
use std::{cell::Cell, rc::Rc, time::Duration};

/// Eases open from no height, also when it is there for the first time, and plays it backwards before `build`'s element goes.
/// With `keep` that stays once it was shown, out of reach while shut. It takes the width of what it is in.
pub fn collapse<M>(open: impl Prop<bool, M>, keep: bool, build: impl Fn() -> El + 'static) -> El {
    /// A little after the motion.
    const GONE: Duration = Duration::from_millis(280);
    let open = live(open, false);
    // Shut at first: what is open from the start opens now.
    let (on, mounted) = (signal(false), signal(open.peek()));
    let turn = Rc::new(Cell::new(0u32));
    effect(move || {
        let want = open.get();
        on.set(want);
        turn.set(turn.get() + 1);
        if want {
            mounted.set(true);
        } else if !keep {
            let (turn, mine) = (turn.clone(), turn.get());
            after(GONE, move || if turn.get() == mine { mounted.set(false) });
        }
    });
    let part = eased(move || if on.get() { 1.0 } else { 0.0 }, SLOW, EASE);
    let seen = eased(move || if on.get() { 1.0 } else { 0.0 }, BASE, EASE_CSS);
    let up = eased(move || if on.get() { 0.0 } else { -2.0 }, BASE, EASE);
    let inner = col().opacity(seen).offset(move || (0.0, up.get())).child_if(mounted, build);
    let tall = inner.measured();
    // Rows in it reach 8 past the column, and are not to be cut off there.
    let clip = col().pin(Some(-8.0), Some(0.0), Some(-8.0), Some(0.0)).pad(8.0, 0.0).clip().child(inner);
    let e = col().h(move || Len::Px(tall.get().1 * part.get())).child(clip);
    effect(move || {
        let out = !open.get();
        clip.semantics(|s| s.hidden = out);
    });
    e
}

/// A section that folds: its title, a hint and an arrow, with what belongs to it below. `open` is changed by a press.
pub fn disclosure<M, N>(title: impl Prop<String, M>, hint: impl Prop<Option<String>, N>, open: Signal<bool>, body: El) -> El {
    disclosure_of(title, hint, open, move || body)
}
/// The same, where a search on the page finds what is in it and opens it for that.
pub fn disclosure_of<M, N>(title: impl Prop<String, M>, hint: impl Prop<Option<String>, N>, open: Signal<bool>, body: impl FnOnce() -> El) -> El {
    folding(None, title, hint, open, move || col().gap(8.0).pad_each(0.0, 4.0, 0.0, 14.0).child(body()))
}
/// One of several things, with its mark before the name: a provider. What it holds lines up with the name.
pub fn disclosure_marked<M, N>(mark: El, title: impl Prop<String, M>, hint: impl Prop<Option<String>, N>, open: Signal<bool>, body: impl FnOnce() -> El) -> El {
    folding(Some(mark), title, hint, open, move || col().pad_each(26.0, 0.0, 0.0, 8.0).child(body()))
}
fn folding<M, N>(mark: Option<El>, title: impl Prop<String, M>, hint: impl Prop<Option<String>, N>, open: Signal<bool>, body: impl FnOnce() -> El) -> El {
    let (top, inner) = found::fold(open, move || body().visible(open), move || disclosure_head(mark, title, hint, open));
    col().children([col().h(1.0).bg(|| tokens().page_line), top, inner])
}
fn disclosure_head<M, N>(mark: Option<El>, title: impl Prop<String, M>, hint: impl Prop<Option<String>, N>, open: Signal<bool>) -> (El, Option<El>) {
    let (title, hint) = (live(title, String::new()), live(hint, None));
    let head = row().align(Align::Center).gap(10.0).min_h(48.0).pad(8.0, 8.0).radius(size::CONTROL_RADIUS);
    let feel = Feel::of(head, signal(false));
    let warm = move || if feel.hover() || feel.key() { tokens().foreground } else { tokens().muted };
    let arrow = klein_look::icon(icons::CHEVRON_RIGHT, 16.0).color(warm).shrink(0.0).rotate(eased(move || if open.get() { 90.0 } else { 0.0 }, FAST, EASE));
    let said = row().shrink(1.0).child_if(memo(move || hint.get().is_some()), move || crate::facts(move || hint.get().unwrap_or_default(), Type::UI.sized(size::TEXT_META), || tokens().muted));
    let name = memo(move || title.with(|t| hint.with(|h| h.as_ref().map_or_else(|| t.clone(), |h| format!("{t} {h}")))));
    let weight = if mark.is_some() { 400.0 } else { 450.0 };
    head.children(mark).role(Role::Button).label(name).expanded(open).on_click(move || open.update(|o| *o = !*o)).children([
        found::title(words(title, Type::new(size::TEXT_UI, 20.0).weight(weight)).color(|| tokens().foreground)).grow(),
        said,
        arrow,
    ]);
    ring(head, size::CONTROL_RADIUS, -2.0, move || feel.key());
    // The head reaches 8 past the column at both sides, so that the ring has room around the words.
    let top = col().h(48.0).child(head.pin(Some(-8.0), Some(0.0), Some(-8.0), None));
    let tall = head.measured();
    effect(move || _ = top.h(tall.get().1.max(48.0)));
    (top, Some(said))
}

trait Sized {
    fn sized(self, size: f32) -> Type;
}
impl Sized for Type {
    fn sized(self, size: f32) -> Type {
        // The spacing is inherited as a length.
        Type { size, ..self }.body()
    }
}
