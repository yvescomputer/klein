//! The pet: which one, where it shows, one for each agent, and new ones.

use crate::ui::*;
use hayai::*;
use klein_app::{App, pets::{PetState, sheet_rows}};
use klein_kit::*;
use klein_look::{Type, Typed, found::{self, Piece}, icons, size, tokens, words};
use klein_model::shared::ipc::PROVIDER_LABELS;
use klein_wire::{PetInfo, PetSettings, PetSize, PetSource, PetVisibility};
use std::{cell::Cell, rc::Rc, time::Duration};

/// One cell of a sheet, which is 8 cells wide.
const CELL: (f32, f32) = (192.0, 208.0);

/// The pet doing something, over and over: one cell of its sheet at a time.
pub fn sprite(app: App, pet: &PetInfo, state: impl Fn() -> PetState + 'static, high: f32) -> El {
    let (w, h) = (high * CELL.0 / CELL.1, high);
    let (sheet, alive, state) = (signal(None::<Picture>), Alive::here(), memo(state));
    app.pet_sheet(pet).then(move |answer| if alive.is() && let Ok(Some(bytes)) = answer { sheet.set(Some(picture(bytes.to_vec()))) });
    let (rows, frame) = (sheet_rows(pet) as f32, signal(0u32));
    effect(move || {
        let s = state.get();
        frame.set(0);
        if !reduced_motion() {
            turn(s, 0, frame, Alive::here());
        }
    });
    row().size(w, h).shrink(0.0).clip().semantics(|s| s.hidden = true).child_if(memo(move || sheet.with(Option::is_some)), move || {
        let Some(sheet) = sheet.peek() else { return col() };
        image(sheet).fit(Fit::Fill).size(w * 8.0, h * rows).shrink(0.0).offset(move || (-(frame.get() as f32) * w, -(state.get().row() as f32) * h))
    })
}
fn turn(s: PetState, at: u32, frame: Signal<u32>, alive: Alive) {
    let all = s.durations();
    after(Duration::from_secs_f64(all[at as usize] / 1000.0), move || if alive.is() {
        let next = (at + 1) % all.len() as u32;
        frame.set(next);
        turn(s, next, frame, alive);
    });
}

fn meta(p: &PetInfo) -> &'static str {
    if p.error.is_some() {
        return "Can't be shown";
    }
    match (&p.source, p.version >= 2.0) {
        (PetSource::Codex, _) => "From Codex",
        (_, true) => "Looks around",
        _ => "Animated",
    }
}

/// A card to choose, with `stage` over the name.
fn card(off: bool, on: Signal<bool>, name: String, about: &'static str, act: impl Fn() + 'static, stage: impl FnOnce(Feel, Signal<bool>) -> El) -> El {
    let (e, off) = (col(), signal(off));
    let feel = Feel::of(e, off);
    let focus = e.focused();
    e.on_click(act).disabled(off).role(Role::Radio).checked(on).label(name.clone()).describe(about);
    e.align(Align::Center).gap(4.0).min_w(0.0).pad_each(9.0, 13.0, 9.0, 11.0).radius(size::RADIUS_LG).opacity(if off.peek() { 0.6 } else { 1.0 });
    e.bg(move || if on.get() { tokens().selected } else if feel.hover() { tokens().hover } else { Color::CLEAR });
    e.children([
        col().h(72.0).center().child(stage(feel, focus)),
        words(name, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().max_w(Len::Part(1.0)),
        words(about, Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted).one_line().max_w(Len::Part(1.0)),
    ]);
    e.child(col().click_through().pin(Some(-3.0), Some(-3.0), Some(-3.0), Some(-3.0)).radius(size::RADIUS_LG + 3.0).border(2.0, move || if feel.key() { tokens().focus_ring } else { Color::CLEAR }))
}

fn change(app: App, f: impl FnOnce(&mut PetSettings)) {
    let mut p = app.settings.peek().pet.clone();
    f(&mut p);
    put(app, "pet", p);
}

fn cards(app: App, title: El, current: Signal<Option<PetInfo>>, removing: Signal<Option<PetInfo>>) -> El {
    let none = memo(move || current.with(Option::is_none));
    let id = memo(move || current.with(|c| c.as_ref().map(|c| c.id.clone())));
    let g = grid(Columns::Fill(112.0)).gap(4.0).labelled_by(title);
    g.dynamic(move || {
        let mut out = vec![card(false, none, "None".into(), "No pet", move || change(app, |p| p.id.clear()), |_, _| klein_look::icon(icons::CIRCLE_SLASH, 20.0).color(|| tokens().muted))];
        out.extend(app.pets.get().iter().map(|pet| {
            let (own, picked, broken) = (pet.id.clone(), pet.id.clone(), pet.error.is_some());
            let on = memo(move || id.with(|i| i.as_ref() == Some(&own)));
            let c = card(broken, on, pet.name.clone(), meta(pet), move || change(app, |p| p.id.clone_from(&picked)), |feel, focus| if broken {
                words("?", ui()).color(|| tokens().muted)
            } else {
                col().h(72.0).justify(Justify::End).child(sprite(app, pet, move || if feel.hover() || focus.get() { PetState::Waving } else { PetState::Idle }, 68.0))
            });
            let c = titled(c, match &pet.error {
                Some(e) => format!("{}: {e}", pet.folder),
                None if pet.description.is_empty() => pet.name.clone(),
                None => pet.description.clone(),
            });
            let whole = col().child(c);
            if pet.source == PetSource::Klein {
                let gone = pet.clone();
                let x = IconButton::painted(format!("Remove {}", pet.name), |ink| klein_look::icon(icons::X, 12.0).color(ink)).danger().over_image().size(Size::Xs).tip("Remove").on_click(move || removing.set(Some(gone.clone()))).el();
                let (over, here) = (whole.hovered(), x.focused_by_key());
                whole.child(x.pin(None, Some(6.0), Some(6.0), None).opacity(move || if over.get() || here.get() { 1.0 } else { 0.0 }));
            }
            whole
        }));
        out
    });
    radio_keys(g)
}
fn ui() -> Type {
    Type::new(size::TEXT_UI, 20.0).body()
}

/// Choices for the chats of an agent or a project: the pet above it, none, or any.
fn choices(app: App, inherit: &str) -> Vec<(Option<String>, String)> {
    let mut all = vec![(None, inherit.to_string()), (Some(String::new()), "No pet".into())];
    app.pets.with(|p| all.extend(p.iter().filter(|p| p.error.is_none()).map(|p| (Some(p.id.clone()), p.name.clone()))));
    all
}

pub fn page(app: App) -> El {
    let current = memo(move || {
        let id = app.settings.with(|s| s.pet.id.clone());
        app.pets.with(|p| p.iter().find(|p| p.id == id && p.error.is_none()).cloned())
    });
    let (removing, failed, open, alive) = (signal(None::<PetInfo>), signal(None::<String>), signal(false), Alive::here());
    let hint = move || Some(current.with(|c| c.as_ref().map_or_else(|| "None".to_string(), |c| c.name.clone())));
    let (added, gone) = (alive.clone(), alive);
    let whole = col().child(disclosure_of("Pet", hint, open, move || {
        // The grid is called what the section is.
        let name = words("Pet", ui()).semantics(|s| s.hidden = true).visible(false);
        let small = |label: &'static str, icon, act: Rc<dyn Fn()>| Button::new(label).size(Size::Sm).icon(icon, 14.0).on_click(move || act()).el();
        let actions = row().wrap().gap(8.0).children([
            small("Create with Claude\u{2026}", icons::SPARKLES, Rc::new(move || app.hatch_open.set(true))),
            small("Add from file\u{2026}", icons::PLUS, Rc::new(move || {
                failed.set(None);
                let alive = added.clone();
                app.import_pet().then(move |answer| match answer {
                    // The picker can have been open for a while: this goes on top of what the settings are by now.
                    Ok(Some(id)) => change(app, |p| p.id = id),
                    Ok(None) => (),
                    Err(e) => if alive.is() { failed.set(Some(e)) },
                });
            })),
            small("Open folder", icons::FOLDER_OPEN, Rc::new(move || app.open_pets_folder().then(|_| ()))),
        ]);
        let code = |s: &str| Piece::styled(s, SpanStyle { color: Some(tokens().foreground), ..Type::CODE.span() });
        let sources = found::pieces(move || vec![Piece::plain("Klein includes your Codex pets. Import a "), code("pet.json"), Piece::plain(", "), code(".zip"), Piece::plain(" or sprite sheet.")]);
        col().children([
            name,
            col().pad_each(0.0, 0.0, 0.0, 20.0).child(cards(app, name, current, removing)),
            col().pad_each(0.0, 0.0, 0.0, 20.0).child(actions),
            col().pad_each(0.0, 0.0, 0.0, 12.0).child(sources.typed(note_type()).color(|| tokens().muted).max_w(NOTE)),
            failure(failed),
            when(move || current.with(Option::is_some), move || {
                let states = row().wrap().gap(4.0).pad_each(0.0, 8.0, 0.0, 0.0);
                states.dynamic(move || current.get().map_or(vec![], |pet| [(PetState::Idle, "Idle"), (PetState::Running, "Working"), (PetState::Waiting, "Needs you"), (PetState::Review, "Done"), (PetState::Jumping, "Finished"), (PetState::Failed, "Failed")].into_iter().map(|(s, label)| {
                    let e = col().align(Align::Center).gap(2.0).pad_each(7.0, 7.0, 7.0, 5.0).radius(size::RADIUS_MD);
                    let over = e.hovered();
                    titled(e.bg(move || if over.get() { tokens().faint } else { Color::CLEAR }).children([sprite(app, &pet, move || s, 44.0), words(label, Type::new(size::TEXT_META, 20.0)).color(move || if over.get() { tokens().foreground } else { tokens().muted })]), label)
                }).collect()));
                let agents = signal(false);
                col().children([states, col().pad_each(0.0, 8.0, 0.0, 0.0).child(settings_group([
                    SettingsRow::new("Show").el(segmented([Segment::new(PetVisibility::Always, "Always"), Segment::new(PetVisibility::Busy, "Working or waiting")], move || app.settings.with(|s| s.pet.visibility.clone()), false, move |v| change(app, |p| p.visibility = v))),
                    SettingsRow::new("Size").divided().el(segmented([Segment::new(PetSize::Small, "Small"), Segment::new(PetSize::Medium, "Medium"), Segment::new(PetSize::Large, "Large")], move || app.settings.with(|s| s.pet.size.clone()), false, move |v| change(app, |p| p.size = v))),
                    SettingsRow::new("In the chat list").hint("For active chats and unread replies.").divided().el(toggle(setting(app, |s| s.pet.chat_list), false, move |on| change(app, |p| p.chat_list = on))),
                ])), col().pad_each(0.0, 8.0, 0.0, 0.0).child(disclosure_of("Per agent", None::<String>, agents, move || settings_group(PROVIDER_LABELS.iter().enumerate().map(|(i, (p, label))| {
                    let (own, key) = (p.as_str().to_string(), p.as_str().to_string());
                    let r = SettingsRow::new(*label);
                    (if i > 0 { r.divided() } else { r }).el(Select::new(move || choices(app, "Same as above"), move || app.settings.with(|s| s.pet.by_provider.get(&own).cloned()), move |id: Option<String>| change(app, |p| {
                        match id {
                            Some(id) => _ = p.by_provider.insert(key.clone(), id),
                            None => _ = p.by_provider.shift_remove(&key),
                        }
                    })).el().w(200.0))
                }))))])
            }),
        ])
    }));
    let asking = memo(move || removing.with(Option::is_some));
    whole.child(col().child_if(asking, move || {
        let Some(pet) = removing.peek() else { return col() };
        let (id, alive) = (pet.id.clone(), gone.clone());
        let o = ConfirmDialog::new(format!("Remove {}?", pet.name), format!("{}'s folder goes to the trash.", pet.name), "Move to Trash", move || {
            let alive = alive.clone();
            app.remove_pet(&id).then(move |answer| if alive.is() && let Err(e) = answer { failed.set(Some(e)) });
        }).danger().on_close(move || removing.set(None)).open();
        crate::opened(app, o)
    }))
}

/// What a new pet should be. Claude draws it in a chat of its own, and it shows up in Settings once it is done.
pub fn hatch(app: App) -> Overlay {
    let (name, about) = (signal(String::new()), signal(String::new()));
    let sent = Rc::new(Cell::new(false));
    Dialog::new("New pet").compact().on_close(move || app.hatch_open.set(false)).open(move |close| {
        let (cancel, done) = (close.act(), close.act());
        let submit: Rc<dyn Fn()> = Rc::new(move || if !sent.replace(true) {
            let (name, about) = (name.peek(), about.peek());
            done();
            app.hatch_pet(name.trim(), about.trim()).then(|_| ());
        });
        let (by_key, start) = (submit.clone(), submit);
        let look = TextField::area(about, 4).label("What it looks like").hint("What it looks like: a sleepy capybara in a raincoat, pixel art. Or leave it to Claude.").el();
        look.on_key(move |k| {
            let go = k.down && k.key == Key::Enter && (k.mods.ctrl || k.mods.meta);
            if go {
                by_key();
            }
            go
        });
        col().gap(12.0).children([
            dialog_title("New pet"),
            words("Claude draws it in a new chat with the hatch-pet skill, which takes a while. It shows up in Settings when it's done.", ui()).color(|| tokens().muted),
            TextField::new(name).label("Name").hint("Name (optional)").autofocus().el(),
            look,
            dialog_actions([Button::new("Cancel").on_click(cancel).el(), Button::new("Start in Claude").variant(Variant::Primary).on_click(move || start()).el()]),
        ])
    })
}
