//! One chat, one line: its title, and on the right a word if it waits for the user, what it left behind if that wasn't
//! read yet, a spinner while it works, or its age where that says something. Only a chat under Needs you has a second
//! line: what it asks, or why it failed. What is on the right gives way to what can be done with the chat while the
//! pointer or the keyboard is on the row.

use hayai::*;
use klein_app::TabMenu;
use klein_kit::{Kind, Tip, item_button};
use klein_look::{Type, icon, icons, mix, size, tokens, words};
use klein_model::attention::Attention;
use klein_model::shelves::Destination;
use klein_model::sidebar_navigation::{RowActions, RowCommand, RowKey, focus_after_triage, row_command};
use klein_wire::{PrCheck, PrCheckState};

use crate::base::*;
use crate::data::{RowData, Said};

const STATE: Type = Type::new(size::TEXT_META, 20.0).body().tabular();

/// The list's word for how long Snooze lasts, as Settings has it.
pub fn snooze_label(ui: Ui) -> String {
    let wanted = ui.app.settings.with(|settings| settings.snooze_for.as_str().to_owned());
    let choice = klein_model::shared::put_away::snooze_choice(&wanted);
    format!("Snooze for {}", choice.map_or("3 hours", |choice| choice.label))
}

fn threads_label(said: &Said) -> String {
    let noun = if said.threads == 1 { "subthread".to_owned() } else { format!("{} subthreads", said.threads) };
    format!("{} {noun}", if said.threads_folded { "Expand" } else { "Collapse" })
}

fn checks_label(checks: &[PrCheck]) -> String {
    checks.iter().map(|check| format!("{} {}", check.name, check.state.as_str())).collect::<Vec<_>>().join(", ")
}

/// What is on the right, in words; `None` for a spinner.
fn state_word(said: &Said) -> Option<String> {
    let kind = said.attention.or(said.ended);
    if let Some((_, label, _)) = &said.jump {
        return Some(label.clone());
    }
    match kind {
        Some(kind) if kind != Attention::Done => Some(kind.label().to_owned()),
        _ if said.running || said.threads_running > 0 && said.threads_folded => None,
        _ => Some(said.fact.clone().unwrap_or_else(|| said.time.clone())),
    }
}

fn state_kind(said: &Said) -> Option<Attention> {
    said.jump.as_ref().map(|jump| jump.2).or(said.attention).or(said.ended)
}

/// The name a screen reader says: what is written on the row.
fn spoken(said: &Said) -> String {
    let mut all = vec![said.title.clone()];
    if said.pinned {
        all.push("Pinned".into());
    }
    if !said.checks.is_empty() {
        all.push(checks_label(&said.checks));
    } else if said.branch.is_some() {
        all.push(said.branch_label.clone());
    }
    if said.computer {
        all.push("Using the computer".into());
    }
    all.extend(said.machine.as_ref().map(|machine| format!("On {machine}")));
    match &said.jump {
        Some((title, label, _)) => all.push(format!("Open {title}, {label}")),
        None => all.extend(state_word(said)),
    }
    all.extend(said.line.clone());
    all.retain(|part| !part.is_empty());
    all.join(" ")
}

fn described(said: &Said) -> String {
    let what = match said.attention {
        Some(kind) => Some(kind.description().to_owned()),
        None if said.running => Some("Working".into()),
        None if said.failed => Some("Error".into()),
        None => None,
    };
    let parts = [
        said.agent.clone(),
        what,
        said.pinned.then(|| "Pinned".into()),
        Some(said.branch_label.clone()),
        (said.threads > 0).then(|| threads_label(said)),
        said.threads_attention.map(|kind| format!("Subthread {}", kind.description().to_lowercase())),
    ];
    parts.into_iter().flatten().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(". ")
}

fn tip(said: &Said) -> String {
    let join = |parts: Vec<Option<String>>, between: &str| parts.into_iter().flatten().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(between);
    let place = join(vec![said.project.clone(), said.agent.clone(), said.machine.as_ref().map(|machine| format!("on {machine}"))], ", ");
    join(
        vec![
            Some(said.title.clone()),
            Some(place),
            Some(said.branch_label.replace(" · ", ", ")),
            said.result.clone(),
            said.line.clone(),
            said.attention.map(|kind| kind.description().to_owned()),
        ],
        "\n",
    )
}

/// The small marks before the state: the pull request, the computer, where it runs.
fn marks(said: &Said) -> Vec<El> {
    let mut all = vec![];
    let mark = |label: String, tip: String, el: El| row().h(20.0).align(Align::Center).role(Role::Image).label(label).title(tip).child(el);
    if !said.checks.is_empty() {
        let dots = said.checks.iter().take(6).map(|check| {
            let state = check.state.clone();
            dot(5.0, move || match state {
                PrCheckState::Passed => tokens().green,
                PrCheckState::Failed => tokens().rose,
                PrCheckState::Pending => tokens().amber,
                _ => muted(),
            })
        });
        let label = checks_label(&said.checks);
        all.push(mark(label.clone(), label, row().gap(3.0).children(dots)));
    } else if let Some(pr) = said.branch.clone() {
        all.push(mark(said.branch_label.clone(), said.branch_label.replace(" · ", ", "), icon(icons::GIT_BRANCH, 12.0).color(move || pr_color(&pr))));
    }
    if said.computer {
        all.push(mark("Using the computer".into(), "Using the computer".into(), icon(icons::MONITOR, 12.0).color(muted)));
    }
    if let Some(machine) = &said.machine {
        let place = if said.remote { icons::SERVER } else { icons::LAPTOP };
        all.push(mark(format!("On {machine}"), format!("On {machine}"), icon(place, 12.0).color(muted)));
    }
    all
}

/// The number of chats it started, which unfolds them. Folded, it only shows where the user is.
fn threads(ui: Ui, said: &Said, near: Signal<bool>) -> El {
    let (label, lit) = (threads_label(said), said.threads_folded && said.threads_active);
    let tip = if said.threads_running > 0 { format!("{label}, {} working", said.threads_running) } else { label.clone() };
    let (folded, count) = (said.threads_folded, said.threads);
    let chat = said.chat_id.clone().unwrap_or_default();
    let e = item_button(Kind::Inline, false, move || ui.app.toggle_subthreads(&chat), |feel| {
        let ink = move || if lit || feel.hover() { tokens().foreground } else { muted() };
        vec![
            words(count.to_string(), Type::new(size::TEXT_META, 20.0).tabular()).color(ink),
            icon(icons::CHEVRON_RIGHT, 12.0).color(ink).rotate(if folded { 0.0 } else { 90.0 }),
        ]
    });
    e.h(20.0).align(Align::Center).gap(2.0).label(label).expanded(!folded).title(tip).skip_tab().keep_focus().visible(move || !folded || near.get())
}

/// A chat's row. `room` is how far its words stand in from the list's own rows.
pub fn chat_row(ui: Ui, zone: Part, room: f32, data: Signal<RowData>) -> El {
    let app = ui.app;
    let id = data.peek().id;
    let said = memo(move || data.with(|data| data.said.clone()));
    let active = memo(move || data.with(|data| data.active));
    let e = col();
    let (over, keyed) = (e.hovered(), e.focused_by_key());
    let near = memo(move || over.get() || keyed.get());
    let own = id.clone();
    let menu = memo(move || app.tab_menu.with(|menu| menu.as_ref().is_some_and(|menu| menu.tab_id == own)));
    let left = memo(move || PAD + room + if said.with(|said| said.nested) { 16.0 } else { 0.0 });
    let acts = memo(move || near.get() && said.with(|said| said.can_snooze || said.can_archive || said.can_wake));

    // ---- how it looks ----

    let quiet = move || if active.get() { tokens().secondary } else { muted() };
    let strong = memo(move || active.get() || said.with(|said| said.attention.is_some()));
    // Read, and a clear step below what is not.
    let ink = move || if strong.get() { tokens().foreground } else { mix(tokens().foreground, 0.46, muted()) };
    effect(move || {
        let lined = said.with(|said| said.line.is_some());
        e.min_h(if lined { 50.0 } else { 30.0 }).pad_each(left.get(), 5.0, 0.0, if lined { 6.0 } else { 5.0 });
    });
    e.gap(1.0).radius(size::RADIUS_MD).bg(move || {
        if active.get() {
            tokens().selected
        } else if over.get() || menu.get() {
            tokens().hover
        } else {
            Color::CLEAR
        }
    });
    let digit_of = id.clone();
    let digit = memo(move || ui.digits.with(|digits| digits.get(&(zone, digit_of.clone())).copied()));
    e.child_if(move || digit.get().is_some(), move || {
        words(move || digit.get().map(|digit| digit.to_string()).unwrap_or_default(), Type::new(10.0, 20.0).body())
            .color(|| tokens().secondary).pin(Some(3.0), Some(5.0), None, None).semantics(|s| s.hidden = true)
    });

    let row_id = id.clone();
    e.child(row().h(20.0).align(Align::Center).dynamic(move || {
        said.with(|said| {
            let mut line = vec![];
            if let Some((pet, state)) = &said.pet {
                line.push(row().h(20.0).pad_each(0.0, 0.0, 6.0, 0.0).offset((-4.0, 0.0)).child(klein_welcome::list_pet(app, pet, signal(*state))));
            }
            let weight = if said.attention.is_some() { size::MEDIUM } else { 400.0 };
            let draft = said.draft;
            let title = words(said.title.clone(), Type::UI.weight(weight)).color(move || if draft && !active.get() { quiet() } else { ink() });
            if said.pinned {
                // Leave the last 16 px empty on short titles. A long title fades through that
                // space, with the pin 6 px past the last fully visible letter (list.css).
                let faded = row().shrink(1.0).min_w(0.0).clip().fade_edges(0.0, 16.0, 0.0, 0.0)
                    .child(title.one_line().ellipsis(Ellipsis::None).shrink(0.0)).child(col().w(16.0));
                let pin = icon(icons::PIN, 12.0).color(muted).role(Role::Image).label("Pinned");
                // The following gap already accounts for 4 px of the title's negative margin.
                let end = row().size(6.0, 12.0).shrink(0.0).child(pin.pin(Some(-10.0), Some(0.0), None, None));
                line.push(row().grow().shrink(1.0).min_w(0.0).align(Align::Center).children([faded, end]));
            } else {
                line.push(fading_out(title));
            }

            // What stands on the right: marks, the chats it started, its state, and what can be done. The title reaches 4
            // points into the gap after it, and so does the button with the count at both its ends.
            let marks = marks(said);
            let marked = !marks.is_empty();
            if marked {
                line.push(row().shrink(0.0).gap(6.0).pad_each(4.0, 0.0, 0.0, 0.0).children(marks));
            }
            let (has_threads, folded) = (said.threads > 0, said.threads_folded);
            let counted = memo(move || has_threads && (!folded || near.get()));
            if has_threads {
                line.push(row().shrink(0.0).pad_each(if marked { 8.0 } else { 4.0 }, 0.0, 0.0, 0.0).visible(counted).child(threads(ui, said, near)));
            }
            let after = move || if counted.get() || !marked { 4.0 } else { 8.0 };
            let (word, kind, bad) = (state_word(said), state_kind(said), said.fact_bad);
            let waits = kind.is_some_and(Attention::is_waiting);
            let jumps = said.jump.is_some();
            let empty = word.as_deref() == Some("");
            let shown = memo(move || !empty && (waits || jumps || !acts.get()));
            let state_ink = move || match kind {
                Some(Attention::Approval | Attention::Question) => tokens().amber,
                Some(Attention::Failed) => tokens().rose,
                _ if bad => tokens().rose,
                _ => quiet(),
            };
            let state = match (&said.jump, word) {
                (Some((title, label, _)), _) => {
                    let (own, label) = (row_id.clone(), label.clone());
                    let name = format!("Open {title}, {label}");
                    item_button(Kind::Inline, false, move || app.jump_from(&own), move |feel| {
                        let ink = memo(state_ink);
                        vec![klein_kit::underlined(label, Type::new(size::TEXT_META, 20.0).tabular(), ink, 3.0, move || feel.hover())]
                    })
                    .label(name).title(format!("Open {title}")).keep_focus()
                }
                (None, Some(word)) => words(word, STATE).color(state_ink).one_line(),
                (None, None) => klein_kit::spinner(14.0).color(quiet),
            };
            line.push(row().shrink(0.0).h(20.0).align(Align::Center).visible(shown).children([gap(after), state]));

            let mut buttons = vec![];
            if said.can_wake {
                let own = row_id.clone();
                buttons.push(item_button(Kind::Inline, false, move || app.move_row(&own, Destination::Active), |feel| {
                    vec![words("Wake", SMALL).color(move || if feel.hover() { tokens().foreground } else { tokens().secondary })]
                }).pad(6.0, 2.0).keep_focus());
            }
            if said.can_snooze {
                let own = row_id.clone();
                buttons.push(small_button("Snooze chat", snooze_label(ui), icons::CLOCK3, move || app.move_row(&own, Destination::Snoozed)));
            }
            if said.can_archive {
                let own = row_id.clone();
                buttons.push(small_button("Archive chat", "Archive", icons::ARCHIVE, move || _ = app.archive_row(&own)));
            }
            if !buttons.is_empty() {
                let lead = move || if shown.get() { 8.0 } else { after() };
                line.push(row().shrink(0.0).align(Align::Center).visible(acts).children([gap(lead)]).children(buttons));
            }
            // And up to the edge of the row.
            line.push(gap(move || if acts.get() { 6.0 } else if shown.get() || marked && !counted.get() { PAD } else { 8.0 }));
            line
        })
    }));
    // What a chat under Needs you asks, or why it failed.
    e.child_if(move || said.with(|said| said.line.is_some()), move || {
        row().h(18.0).pad_each(0.0, 0.0, PAD, 0.0).child(fading_out(words(move || said.with(|said| said.line.clone().unwrap_or_default()), Type::META).color(quiet)))
    });

    // ---- what it says ----

    e.role(Role::Tab).selected(active).label(memo(move || said.with(spoken))).describe(memo(move || said.with(described)));
    e.title(memo(move || said.with(tip)));

    // ---- what it does ----

    let own = id.clone();
    e.focus_ring(false).keep_focus().cursor(Cursor::Hand).on_click(move || {
        app.open_row(&own);
        // The chat already open doesn't change, so nothing else puts the cursor back.
        if active.peek() {
            app.focus_composer.update(|count| *count += 1);
        }
    });
    e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).radius(size::RADIUS_MD).border(size::FOCUS_RING, {
        let here = e.focused();
        move || if here.get() && keyed.get() { tokens().focus_ring } else { Color::CLEAR }
    }));
    let own = id.clone();
    e.on_event(move |event| {
        if let Event::Down(p) = event && p.button == PointerButton::Middle {
            app.close_row(&own);
            return true;
        }
        false
    });
    let own = id.clone();
    e.on_right_click(move |p| open_menu(ui, &own, &said.peek(), (p.wx, p.wy), false));
    let own = id.clone();
    e.on_key(move |k| k.down && e.is_focused() && key(ui, zone, &own, &said.peek(), e, k));

    if !said.peek().nested {
        let (own, look) = (id.clone(), said);
        let going = e.drag_source(move || ChatCargo(own.clone()), move || {
            row().h(30.0).align(Align::Center).pad_each(left.peek(), 0.0, PAD, 0.0).radius(size::RADIUS_MD).bg(|| tokens().hover).opacity(0.8)
                .child(fading_out(words(look.peek().title, Type::UI).color(|| tokens().foreground)))
        });
        let own = id.clone();
        let mine = std::cell::Cell::new(false);
        effect(move || {
            if going.get() {
                mine.set(true);
                ui.carried.set(Some(Carried::Chat(own.clone())));
            } else if mine.replace(false) {
                ui.carried.set(None);
            }
        });
    }

    ui.els.update(|els| _ = els.insert((zone, id.clone()), e));
    on_cleanup(move || {
        ui.els.update(|els| {
            if els.get(&(zone, id.clone())) == Some(&e) {
                els.remove(&(zone, id.clone()));
            }
        })
    });
    e
}

/// Room of a width that changes.
fn gap(wide: impl Fn() -> f32 + 'static) -> El {
    let e = col().shrink(0.0);
    effect(move || _ = e.w(wide()));
    e
}

pub fn open_menu(ui: Ui, id: &str, said: &Said, at: (f32, f32), keyboard: bool) {
    ui.app.tab_menu.set(Some(TabMenu {
        tab_id: id.to_owned(),
        saved_chat_id: said.chat_id.clone().filter(|_| said.saved),
        x: at.0.into(),
        y: at.1.into(),
        keyboard,
    }));
}

fn key(ui: Ui, zone: Part, id: &str, said: &Said, e: El, k: &KeyEvent) -> bool {
    let app = ui.app;
    if said.threads > 0 && (k.key == Key::Left && !said.threads_folded || k.key == Key::Right && said.threads_folded) {
        app.toggle_subthreads(said.chat_id.as_deref().unwrap_or_default());
        return true;
    }
    let pressed = RowKey { key: &web_key(k), shift: k.mods.shift, other_modifier: k.mods.ctrl || k.mods.alt || k.mods.meta, repeat: k.repeat };
    let can = RowActions { archive: said.can_archive, snooze: said.can_snooze, mark_unread: said.can_mark };
    let Some(command) = row_command(pressed, can) else { return false };
    let rows = ui.order.with_peek(|order| order.get(&zone).cloned().unwrap_or_default());
    let Some(at) = rows.iter().position(|row| row.id == id) else { return false };
    let go = |to: Option<usize>| {
        if let Some(row) = to.and_then(|to| rows.get(to)) {
            ui.focus(zone, &row.id);
        }
    };
    let triage = |whole: bool| {
        let nested: Vec<bool> = rows.iter().map(|row| row.nested).collect();
        let next = focus_after_triage(&nested, at, whole).map(|to| rows[to].id.clone());
        move || match &next {
            Some(next) => {
                ui.focus(zone, next);
                // Opening another chat can give the composer the keyboard.
                let next = next.clone();
                soon(move || ui.focus(zone, &next));
            }
            None => {
                if let Some(first) = ui.first.peek() {
                    first.focus();
                }
            }
        }
    };
    match command {
        RowCommand::Next => go(Some(at + 1)),
        RowCommand::Previous => go(at.checked_sub(1)),
        RowCommand::First => go(Some(0)),
        RowCommand::Last => go(rows.len().checked_sub(1)),
        RowCommand::Open => app.open_row(id),
        RowCommand::Archive => {
            let on = triage(true);
            app.archive_row(id);
            on();
        }
        RowCommand::Snooze => {
            let on = triage(true);
            app.move_row(id, Destination::Snoozed);
            on();
        }
        RowCommand::MarkUnread => {
            let on = triage(false);
            app.mark_chat_unread(id, said.chat_id.as_deref().filter(|_| said.saved));
            on();
        }
        // The keyboard stays in the list rather than falling back to the window.
        RowCommand::Close => {
            let next = rows.get(at + 1).or(at.checked_sub(1).and_then(|at| rows.get(at))).map(|row| row.id.clone());
            app.close_row(id);
            if let Some(next) = next {
                ui.focus(zone, &next);
                soon(move || ui.focus(zone, &next));
            }
        }
        RowCommand::Menu => {
            let at = e.bounds();
            open_menu(ui, id, said, (at.x + 8.0, at.y + at.h), true);
        }
    }
    true
}

