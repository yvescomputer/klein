//! Draws every control of the kit in both themes, at two pixels per point, without a window:
//!
//!     cargo run -p klein-kit --example gallery -- <folder> [<references>]
//!
//! With the folder of Electron's pictures, `beside-*.png` has the same part of both windows, Electron's first.
//! `controls-*.png` has them side by side; the rest are the states that `tests/boxes.rs` measures, and some more menus,
//! dialogs and states under the pointer or the keyboard.

#[path = "../tests/scenes/mod.rs"]
mod scenes;

use hayai::{testing::{Picture, TestApp}, *};
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use scenes::window;
use std::{path::PathBuf, rc::Rc, time::Duration};

fn main() {
    let to = PathBuf::from(std::env::args().nth(1).expect("the folder to draw into"));
    let references = std::env::args().nth(2).map(PathBuf::from);
    std::fs::create_dir_all(&to).expect("the folder can be made");
    // A test app belongs to its thread, so each picture can have one.
    std::thread::scope(|s| {
        for dark in [true, false] {
            let save = {
                let to = to.clone();
                move |name: &str, app: &mut TestApp| {
                    let file = to.join(format!("{name}-{}.png", if dark { "dark" } else { "light" }));
                    app.picture().save(file.to_str().expect("a plain path")).expect("it can be written");
                }
            };
            for (name, build) in scenes::ALL {
                let (save, to) = (save.clone(), to.clone());
                let theirs = references.as_ref().map(|r| r.join(if dark { "dark" } else { "light" }));
                s.spawn(move || {
                    let mut app = window(dark, 1440, 900, 2.0, build);
                    scenes::unfold(&mut app);
                    save(name, &mut app);
                    if let Some(r) = theirs {
                        let both = beside(name, &r, &app.picture());
                        both.save(to.join(format!("beside-{name}-{}.png", if dark { "dark" } else { "light" }))).expect("it can be written");
                    }
                });
            }
            let more: [(&'static str, fn() -> El); 3] = [("confirm", confirm), ("choices", choices), ("swatches", swatches)];
            for (name, build) in more {
                let save = save.clone();
                s.spawn(move || save(name, &mut window(dark, 720, 480, 2.0, build)));
            }
            let all = save.clone();
            s.spawn(move || {
                let mut app = window(dark, 1100, 1120, 2.0, controls);
                all("controls", &mut app);
                // And under the pointer, pressed, and with the keyboard.
                let button = app.get_role(Role::Button, "Default");
                app.hover(button);
                app.advance_ms(1200);
                all("hover", &mut app);
                app.press();
                app.advance_ms(300);
                all("pressed", &mut app);
                app.release();
                let select = app.get_role(Role::ComboBox, "Language");
                app.click(select);
                scenes::rest(&mut app);
                all("select", &mut app);
            });
            s.spawn(move || {
                let mut app = window(dark, 1100, 1120, 2.0, controls);
                for (i, name) in ["focus-1", "focus-2", "focus-3"].into_iter().enumerate() {
                    for _ in 0..[1, 9, 9][i] {
                        app.key(Key::Tab);
                    }
                    scenes::rest(&mut app);
                    save(name, &mut app);
                }
            });
        }
    });
}

/// The part of a scene that matters, out of Electron's window and out of ours.
fn beside(name: &str, references: &std::path::Path, ours: &Picture) -> Picture {
    let (file, [x, y, w, h]) = match name {
        "menu" => ("chat/chat-menu", [10, 130, 280, 360]),
        "sort" => ("chat/sort-and-filter", [225, 95, 315, 330]),
        "rename" => ("chat/rename", [510, 350, 420, 200]),
        "worktrees" => ("dialogs/command-clean-up-worktrees", [420, 330, 600, 240]),
        "permission" => ("chat/permission", [880, 695, 295, 145]),
        "model" => ("chat/model", [490, 655, 290, 185]),
        _ => ("settings/settings-general", [240, 80, 960, 740]),
    };
    let theirs = Picture::load(references.join(file).with_extension("png")).expect("the reference is there");
    let [a, b] = [&theirs, ours].map(|p| p.crop(x * 2, y * 2, w * 2, h * 2));
    println!("{name}: {:?}", a.difference(&b));
    // Next to each other, or a wide one below the other.
    if w > 500 {
        return Picture { w: a.w, h: a.h * 2, rgba: [a.rgba, b.rgba].concat() };
    }
    let n = a.w as usize * 4;
    Picture { w: a.w * 2, h: a.h, rgba: a.rgba.chunks(n).zip(b.rgba.chunks(n)).flat_map(|(a, b)| [a, b].concat()).collect() }
}

fn part(name: &str, all: impl IntoIterator<Item = El>) -> El {
    col().gap(8.0).children([words(name, Type::META).color(|| tokens().muted), row().wrap().align(Align::Center).gap(12.0).children(all)])
}

fn controls() -> El {
    let none = || ();
    let variants = [("Default", Variant::Secondary), ("Primary", Variant::Primary), ("Ghost", Variant::Ghost), ("Link", Variant::Link), ("Danger", Variant::Danger), ("Danger ghost", Variant::DangerGhost)];
    let text = |s: &str| signal(s.to_string());
    let (sw, ck, seg, num, rad, lang) = (signal(true), signal(true), signal(1), signal(0.4f32), signal(0), signal("en"));
    let long = col().pad(12.0, 8.0).children((1..30).map(|i| words(format!("Line {i} of a long list"), Type::UI).color(|| tokens().secondary)));
    let scroll = scroller(long, Bar::PAGE);
    let left = col().grow().w(0.0).gap(22.0).children([
        part("Buttons", variants.map(|(n, v)| Button::new(n).variant(v).on_click(none).el())),
        part("Disabled", variants.map(|(n, v)| Button::new(n).variant(v).disabled(true).name(format!("{n}, disabled")).el())),
        part("Sizes", [
            Button::new("Extra small").size(Size::Xs).el(), Button::new("Small").size(Size::Sm).el(), Button::new("Medium").el(), Button::new("Large").size(Size::Lg).el(),
            Button::new("New chat").icon(icons::SQUARE_PEN, 14.0).el(), Button::new("On").pressed(true).el(),
        ]),
        part("Icon buttons", [
            IconButton::new("Small search", icons::SEARCH).size(Size::Sm).el(), IconButton::new("Search", icons::SEARCH).el(), IconButton::new("Selected search", icons::SEARCH).on(true).el(),
            IconButton::new("Delete", icons::TRASH2).danger().el(), IconButton::new("Disabled search", icons::SEARCH).disabled(true).el(), SendButton::new().name("Send").el(),
            SendButton::new().stop(true).name("Stop").el(), SendButton::new().disabled(true).name("Nothing to send").el(),
        ]),
        part("Copy", [CopyButton::new("Copy", || Some("klein".into())).el(), CopyButton::new("Copy text", || Some("klein".into())).appearance(Appearance::Both).el()]),
        part("Switch, checkbox, radio", [
            toggle(sw, false, move |v| sw.set(v)).label("Switch on"), toggle(false, false, |_| ()).label("Switch off"), toggle(true, true, |_| ()).label("Switch, disabled"),
            checkbox(memo(move || Tick::from(ck.get())), false, move |v| ck.set(v)).label("Checked"), checkbox(false, false, |_| ()).label("Not checked"),
            checkbox(Tick::Some, false, |_| ()).label("Some checked"), checkbox(true, true, |_| ()).label("Checkbox, disabled"),
            radio_group([0, 1].map(|i| radio(memo(move || rad.get() == i), false, move || rad.set(i)).label(format!("Option {}", i + 1)))).label("Options"),
        ]),
        part("Segmented, slider, colour", [
            segmented([Segment::new(0, "Off"), Segment::new(1, "Island"), Segment::new(2, "System")], move || seg.get(), false, move |v| seg.set(v)).label("Alerts"),
            slider(num, 0.0..=1.0, 0.05, false, move |v| num.set(v)).label("Volume").w(160.0),
            color_field("#4488ff".to_string(), none).label("Accent colour"),
        ]),
        part("Select and menu buttons", [
            Select::new(vec![("en", "English".to_string()), ("de", "German".into()), ("ja", "Japanese".into())], move || lang.get(), move |v| lang.set(v)).label("Language").el().w(200.0),
            MenuButton::new("Chat actions", || vec![MenuItem::new("Rename…", || ()).into()]).el(),
        ]),
        part("Orbs", [OrbState::Working, OrbState::Searching, OrbState::Solving, OrbState::Connecting, OrbState::Weaving, OrbState::Shaping].map(|s| orb(s, false))),
        part("Progress and status", [
            spinner(14.0), usage_bar(0.3, Usage::Low, 4.0).w(80.0), usage_bar(0.8, Usage::Mid, 4.0).w(80.0), usage_bar(1.0, Usage::High, 4.0).w(80.0),
            shimmer("Thinking", Type::UI),
        ]),
        part("Badges", [Attention::Approval, Attention::Question, Attention::Done, Attention::Failed, Attention::Stopped].map(attention_badge)),
    ]);
    let (find, open) = (text("port"), signal(true));
    let (box_, input) = search_field(TextField::new(find).label("Search chats"), "Search chats", []);
    let right = col().grow().w(0.0).gap(22.0).children([
        labeled_field("Name", TextField::new(text("")).hint("My computer").el()),
        labeled_field("Address", TextField::new(text("demo.example")).el()),
        labeled_field("Port", TextField::new(text("99999")).invalid(true).el()),
        labeled_field("Token", TextField::new(text("secret")).password().el()),
        labeled_field("Locked", TextField::new(text("Cannot be changed")).disabled(true).el()),
        labeled_field("Setup script", TextField::area(text("pnpm install\npnpm build"), 3).mono().el()),
        box_.child(clear_button("Clear search", find, input)),
        col().children([
            SettingsRow::new("Keep awake").hint("While a chat runs.").more("The screen can still turn off.").el(toggle(true, false, |_| ())),
            SettingsRow::new("Export").divided().el(Button::new("Export…").el()),
            disclosure("Advanced", Some("Optional".to_string()), open, words("What is folded away.", Type::META).color(|| tokens().muted)),
        ]),
        notice(Notice::Error, "The connection was closed.", 1),
        notice(Notice::Warning, "Close to the limit.", 3),
        row().gap(6.0).children([kbd("Ctrl"), kbd("K"), words("finds anything", Type::META).color(|| tokens().muted)]),
        scroll.el.h(120.0).radius(size::RADIUS_MD).bg(|| tokens().well).label("Long list"),
    ]);
    row().fill().pad(28.0, 24.0).gap(40.0).align(Align::Start).children([left, right])
}

fn confirm() -> El {
    after(Duration::ZERO, || {
        let files = (1..=10).map(|i| format!("packages/demo/src/part-{i}.ts"));
        _ = ConfirmDialog::new("Discard changes?", "This puts 10 files back as they were. It cannot be undone.", "Discard", || ()).list(files).danger().open();
    });
    // Something to go out of focus.
    controls()
}

fn choices() -> El {
    let button = col().pin(Some(200.0), Some(380.0), None, None).size(80.0, 28.0);
    let (query, at) = (signal(String::new()), signal(Some("cursor".to_string())));
    after(Duration::ZERO, move || {
        let pin = |on| Pinning { on, toggle: Rc::new(|| ()), unmarked: false };
        _ = ChoiceMenu::new(button, "Model", move || {
            vec![
                Choice::new("a", "Opus 5.6", || ()).quiet("Opus", "5.6").pin(pin(true)).lead(scenes::brand("claude")),
                Choice::new("b", "Sonnet 5", || ()).quiet("Sonnet", "5").pin(pin(false)).selected(true).hint("fast").lead(scenes::brand("claude")),
                Choice::new("c", "Older", || ()).disabled(true).hint("not here").lead(scenes::brand("openai")),
                Choice::new("d", "Settings…", || ()).apart().hint("limit near").hint_tone(Tone::Warning),
            ]
        })
        .search("Find a model", "No models found", query)
        .tabs("Agents", || {
            let low = ChoiceTab { end: true, tone: Some(Tone::Warning), ..ChoiceTab::new("low", "Low effort", |ink| words("Low", Type::new(size::TEXT_META, 18.0)).color(ink)) };
            vec![ChoiceTab::new("codex", "Codex", scenes::brand("openai")), ChoiceTab::new("cursor", "Cursor", scenes::brand("cursor")), low]
        }, at)
        .open();
    });
    col().fill().child(button.bg(|| tokens().well))
}

fn swatches() -> El {
    after(Duration::ZERO, || {
        let all = [0xE5484D, 0xF5A623, 0x30A46C, 0x4488FF].into_iter().enumerate().map(|(i, c)| Swatch { name: format!("Colour {}", i + 1), color: rgb(c), selected: i == 2, act: Rc::new(|| ()) });
        let items: Vec<Entry> = vec![
            MenuItem::new("Rename…", || ()).into(), MenuItem::new("Pin", || ()).disabled(true).hint("Only saved chats can be pinned").into(), MenuItem::new("Delete", || ()).danger().divided().into(),
        ];
        _ = Menu::new(At::Point(120.0, 60.0), items).swatches(all).keyboard(true).open();
    });
    col().fill()
}
