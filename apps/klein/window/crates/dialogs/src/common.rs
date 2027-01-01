//! What several of the dialogs need.

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, INSET, scrollbar, spinner};
use klein_look::{Type, size, tokens, words};
use klein_wire::ProjectColor;
use std::{cell::Cell, rc::Rc};

/// Takes what a dialog was opened for away again, unless it has been opened for something else since.
pub type Done = Rc<dyn Fn()>;

/// Shows a dialog while `wanted` has something, and another one when it has something else.
pub fn follow<T: 'static>(wanted: impl Fn() -> Option<T> + 'static, clear: impl Fn() + 'static, open: impl Fn(T, Done) -> Overlay + 'static) {
    let (turn, shown, clear) = (Rc::new(Cell::new(0u32)), Cell::new(None::<Overlay>), Rc::new(clear));
    effect(move || {
        let want = wanted();
        let mine = turn.get() + 1;
        turn.set(mine);
        if let Some(o) = shown.take() {
            untrack(|| o.close());
        }
        if let Some(want) = want {
            let (turn, clear) = (turn.clone(), clear.clone());
            let done: Done = Rc::new(move || if turn.get() == mine { clear() });
            shown.set(Some(untrack(|| open(want, done))));
        }
    });
}

/// Whether what is built now is still there. An answer may come when the dialog that asked is long gone, with its signals.
pub fn here() -> impl Fn() -> bool + Clone + 'static {
    let there = Rc::new(Cell::new(true));
    let gone = there.clone();
    on_cleanup(move || gone.set(false));
    move || there.get()
}

/// Counts a dialog the app itself does not know of among those that are open, until what comes back is called.
pub fn counted(app: App) -> impl Fn() + 'static {
    app.modals.update(|n| *n += 1);
    let there = Cell::new(true);
    move || if there.replace(false) { app.modals.update(|n| *n -= 1) }
}

/// What a dialog is about, under its title.
pub fn note<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::UI).color(|| tokens().secondary).shrink(0.0)
}

/// The last part of a path, whichever separator it uses.
pub fn leaf(path: &str) -> &str {
    path.split(['/', '\\']).rfind(|p| !p.is_empty()).unwrap_or(path)
}

pub fn project_color(c: &ProjectColor) -> Color {
    let t = tokens();
    match c.as_str() {
        "violet" => t.violet,
        "teal" => t.teal,
        "green" => t.green,
        "amber" => t.amber,
        "rose" => t.rose,
        "slate" => t.slate,
        _ => t.blue,
    }
}

/// The picture in a `data:` address.
pub fn data_picture(url: &str) -> Option<Picture> {
    let (head, data) = url.strip_prefix("data:")?.split_once(',')?;
    if !head.ends_with(";base64") {
        return None;
    }
    let (mut out, mut held, mut bits) = (Vec::with_capacity(data.len() * 3 / 4), 0u32, 0);
    for b in data.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => return None,
        };
        held = held << 6 | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    Some(picture(out))
}

// ---- Layout ----

/// What scrolls in a dialog without room of its own, up to its edges. Like a scrollbar of CSS the bar takes room from what is
/// beside it, but only once there is something to scroll. `x` is free at both sides.
pub fn scrolling(content: El, x: f32, top: f32, bottom: f32) -> (El, El) {
    let inner = col().child(content);
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).shrink(1.0).min_h(0.0).child(inner);
    let (size, all) = (view.measured(), view.content_size());
    let over = memo(move || all.get().1 > size.get().1 + 0.5);
    effect(move || _ = inner.pad_each(x, top, x + if over.get() { Bar::PAGE.strip } else { 0.0 }, bottom));
    (col().shrink(1.0).min_h(0.0).children([view, scrollbar(view, Bar::PAGE)]), view)
}

/// A part of a dialog without room of its own, which keeps the usual distance to its edges.
pub fn inset(e: El) -> El {
    col().shrink(0.0).pad(INSET, 0.0).child(e)
}

/// At most this part of the window high.
pub fn part_high(e: El, part: f32, most: f32) -> El {
    let window = window_size(this_window());
    effect(move || _ = e.max_h((window.get().1 * part).min(most)));
    e
}

/// Words that take out of a list what does not have them, in a box with a glass.
pub fn filter_box(input: El, gap: f32) -> El {
    let on = input.focused();
    let e = row().align(Align::Center).gap(gap).h(32.0).pad(12.0, 0.0).grow().min_w(0.0).radius(size::RADIUS_MD).bg(|| tokens().well)
        .border(1.0, move || if on.get() { tokens().focus_ring } else { tokens().border }).cursor(Cursor::Text).children([row_icon(klein_look::icons::SEARCH, 14.0), input]);
    e.on_event(move |e| {
        let down = matches!(e, Event::Down(_));
        if down {
            input.focus();
        }
        down
    })
}

/// A row of a dialog's list. It reaches 8 further than the words above it, at both sides.
pub fn list_row(children: impl IntoIterator<Item = El>) -> El {
    let e = row().align(Align::Center).gap(12.0).pad(8.0, 8.0).radius(size::ITEM_RADIUS).shrink(0.0).role(Role::ListItem).children(children);
    let over = e.hovered();
    e.bg(move || if over.get() { tokens().hover } else { Color::CLEAR })
}
pub fn row_icon(i: klein_look::icons::Icon, size: f32) -> El {
    klein_look::icon(i, size).color(|| tokens().muted).shrink(0.0)
}
/// Its two lines.
pub fn row_text(label: El, meta: Option<El>) -> El {
    col().grow().shrink(1.0).min_w(0.0).child(label).children(meta)
}
pub fn row_label(s: impl Into<String>) -> El {
    words(s.into(), Type::UI).color(|| tokens().foreground)
}
pub fn row_meta(s: impl Into<String>) -> El {
    words(s.into(), Type::META).color(|| tokens().muted).one_line()
}
/// The second line, of several facts. Those that warn are amber. The last is cut off where there is no room.
/// `first` is the gap after the first of them, which not every list draws alike.
pub fn row_facts(all: Vec<(String, bool)>, first: f32) -> El {
    let last = all.len().saturating_sub(1);
    row().min_w(0.0).clip().children(all.into_iter().enumerate().map(|(i, (s, warn))| {
        let s = words(s, Type::META).color(move || if warn { tokens().amber } else { tokens().muted }).one_line().min_w(0.0);
        row().min_w(0.0).shrink(if i == last { 1.0 } else { 0.0 }).pad_each([0.0, first, 10.0][i.min(2)], 0.0, 0.0, 0.0).child(s)
    }))
}

/// A row of settings as it is in a small dialog: closer, and with a fixed width for the control. A button keeps its own name.
pub fn setting<M>(title: &str, hint: impl Prop<String, M>, control: El) -> El {
    let t = words(title.to_string(), Type::UI).color(|| tokens().foreground);
    let hint = klein_kit::live(hint, String::new());
    let mut button = false;
    control.describe(hint).semantics(|s| button = s.role == Role::Button);
    if !button {
        control.labelled_by(t);
    }
    row().align(Align::Center).justify(Justify::Between).gap(16.0).min_h(40.0).pad(0.0, 5.0).shrink(0.0).children([
        col().gap(1.0).shrink(1.0).min_w(0.0).children([t, words(hint, Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted)]),
        row().w(220.0).shrink(0.0).justify(Justify::End).child(control),
    ])
}
/// The same with the control under it, as wide as the dialog.
pub fn stacked<M>(title: &str, hint: impl Prop<String, M>, control: El) -> El {
    let t = words(title.to_string(), Type::UI).color(|| tokens().foreground);
    let hint = klein_kit::live(hint, String::new());
    control.labelled_by(t).describe(hint);
    col().gap(6.0).min_h(40.0).pad(0.0, 5.0).shrink(0.0).children([
        col().gap(1.0).children([t, words(hint, Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted)]),
        control,
    ])
}

/// While something is read.
pub fn loading() -> El {
    row().pad(0.0, 8.0).shrink(0.0).role(Role::Status).label("Loading").child(spinner(14.0).color(|| tokens().muted))
}

/// For `swap`: nothing at all.
pub fn nothing() -> El {
    col()
}
