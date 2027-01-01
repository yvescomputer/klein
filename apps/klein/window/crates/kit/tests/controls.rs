//! What each control does with the keyboard and the pointer, and what a screen reader hears of it.

mod scenes;

use hayai::{testing::TestApp, *};
use klein_kit::*;
use klein_look::icons;
use scenes::{rest, window};
use std::{cell::RefCell, rc::Rc};

fn show(build: impl FnOnce() -> El) -> TestApp {
    window(true, 800, 600, 1.0, build)
}
fn page(all: impl IntoIterator<Item = El>) -> El {
    col().pad(40.0, 40.0).gap(16.0).align(Align::Start).children(all)
}
const SHIFT: Mods = Mods { shift: true, ctrl: false, alt: false, meta: false };
const ALT: Mods = Mods { shift: false, ctrl: false, alt: true, meta: false };

/// What happened, in order.
#[derive(Clone, Default)]
struct Log(Rc<RefCell<Vec<String>>>);
impl Log {
    fn add(&self, s: impl Into<String>) {
        self.0.borrow_mut().push(s.into());
    }
    fn act(&self, s: &'static str) -> impl Fn() + 'static + Clone {
        let me = self.clone();
        move || me.add(s)
    }
    fn take(&self) -> Vec<String> {
        self.0.take()
    }
}

#[track_caller]
fn focus_is(app: &TestApp, role: Role, name: &str) {
    let all = app.elements();
    let at = app.focused().and_then(|e| all.iter().find(|f| f.el == e));
    assert!(at.is_some_and(|f| f.role == role && f.name.contains(name)), "the keyboard is on {:?}, not on {role:?} \"{name}\"\n{}", at.map(|f| (f.role, &f.name)), app.tree());
}

#[test]
fn buttons_press_with_enter_space_and_the_pointer() {
    let log = Log::default();
    let (l, off) = (log.clone(), signal(true));
    let mut app = show(move || {
        page([
            Button::new("Save").variant(Variant::Primary).on_click(l.act("save")).el(),
            Button::new("Not now").disabled(off).on_click(l.act("off")).el(),
            IconButton::new("Search", icons::SEARCH).on_click(l.act("search")).pressed(true).el(),
            SendButton::new().name("Send").on_click(l.act("send")).el(),
            Button::new("Website").link_to("https://klein.example/").el(),
        ])
    });
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::Button, "Save");
    app.key(Key::Enter);
    app.key(Key::Space);
    app.key(Key::Tab);
    focus_is(&app, Role::Toggle, "Search");
    app.key(Key::Space);
    let (no, send) = (app.get_role(Role::Button, "Not now"), app.get_role(Role::Button, "Send"));
    app.click(no);
    app.click(send);
    assert_eq!(log.take(), ["save", "save", "search", "send"]);
    off.set(false);
    app.advance_ms(50);
    app.click(no);
    assert_eq!(log.take(), ["off"]);
    let site = app.get_role(Role::Link, "Website");
    app.click(site);
    assert!(app.requests.iter().any(|r| matches!(r, Request::OpenUrl(u) if u == "https://klein.example/")));
}

#[test]
fn a_ring_shows_for_the_keyboard_only() {
    let mut app = show(|| page([Button::new("Save").el(), Button::new("After").el()]));
    let b = app.get_role(Role::Button, "Save");
    let r = b.bounds();
    // A point of the ring, just outside of the button.
    let (x, y) = ((r.x + r.w / 2.0) as u32, (r.y - 2.0) as u32);
    let none = app.picture().pixel(x, y);
    app.click(b);
    app.move_to(700.0, 500.0);
    rest(&mut app);
    assert_eq!(app.picture().pixel(x, y), none);
    app.key(Key::Tab);
    app.key_with(Key::Tab, SHIFT);
    rest(&mut app);
    assert_eq!(app.focused(), Some(b));
    assert_ne!(app.picture().pixel(x, y), none);
}

#[test]
fn switches_boxes_and_radios() {
    let (on, ticked, one) = (signal(false), signal(false), signal(0));
    let mut app = show(move || {
        page([
            toggle(on, false, move |v| on.set(v)).label("Awake"),
            toggle(true, true, |_| panic!("it is disabled")).label("Locked"),
            checkbox(memo(move || Tick::from(ticked.get())), false, move |v| ticked.set(v)).label("Include files"),
            checkbox(Tick::Some, false, |_| ()).label("All"),
            radio_group([0, 1, 2].map(|i| radio(memo(move || one.get() == i), false, move || one.set(i)).label(format!("Option {i}")))).label("Options"),
        ])
    });
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::Switch, "Awake");
    app.key(Key::Space);
    assert!(on.peek());
    assert_eq!(app.semantics(app.get_role(Role::Switch, "Awake")).checked, Some(true));
    app.key(Key::Tab);
    focus_is(&app, Role::Checkbox, "Include files");
    app.key(Key::Space);
    assert!(ticked.peek());
    assert!(app.semantics(app.get_role(Role::Checkbox, "All")).mixed);
    app.key(Key::Tab);
    app.key(Key::Tab);
    focus_is(&app, Role::Radio, "Option 0");
    // The arrows choose, and go round.
    app.key(Key::Down);
    assert_eq!(one.peek(), 1);
    focus_is(&app, Role::Radio, "Option 1");
    app.key(Key::Left);
    app.key(Key::Up);
    assert_eq!(one.peek(), 2);
    let locked = app.get_role(Role::Switch, "Locked");
    app.click(locked);
}

#[test]
fn segments_are_radios() {
    let at = signal("b");
    let mut app = show(move || page([segmented([Segment::new("a", "Off"), Segment::new("b", "Island"), Segment::new("c", "System")], move || at.get(), false, move |v| at.set(v)).label("Alerts"), Button::new("After").el()]));
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::Radio, "Island");
    app.key(Key::Right);
    assert_eq!(at.peek(), "c");
    app.key(Key::Right);
    assert_eq!(at.peek(), "a");
    app.key(Key::End);
    assert_eq!(at.peek(), "c");
    app.key(Key::Home);
    assert_eq!(at.peek(), "a");
    // One stop for all of them.
    app.key(Key::Tab);
    focus_is(&app, Role::Button, "After");
    let island = app.get_role(Role::Radio, "Island");
    app.click(island);
    assert_eq!(at.peek(), "b");
}

#[test]
fn a_slider_goes_by_steps() {
    let v = signal(50.0f32);
    let mut app = show(move || page([slider(v, 0.0..=100.0, 5.0, false, move |n| v.set(n)).label("Volume").w(200.0)]));
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::Slider, "Volume");
    app.key(Key::Right);
    app.key(Key::Up);
    assert_eq!(v.peek(), 60.0);
    app.key(Key::Left);
    assert_eq!(v.peek(), 55.0);
    app.key(Key::Home);
    assert_eq!(v.peek(), 0.0);
    app.key(Key::End);
    assert_eq!(v.peek(), 100.0);
    let r = app.get_role(Role::Slider, "Volume").bounds();
    app.drag((r.x + r.w - 8.0, r.y + r.h / 2.0), (r.x + r.w / 2.0, r.y + r.h / 2.0));
    assert_eq!(v.peek(), 50.0);
}

#[test]
fn fields_take_text_and_send_it() {
    let (log, text, notes, find) = (Log::default(), signal(String::new()), signal(String::new()), signal(String::new()));
    let l = log.clone();
    let mut app = show(move || {
        let (e, input) = search_field(TextField::new(find).label("Search chats"), "Search chats", []);
        page([
            labeled_field("Name", TextField::new(text).on_submit(move |s| l.add(s)).el().w(200.0)).w(300.0),
            labeled_field("Notes", TextField::area(notes, 3).el()).w(300.0),
            e.child(clear_button("Clear search", find, input)).w(300.0),
        ])
    });
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::TextInput, "Name");
    app.type_text("Pearl");
    app.key(Key::Enter);
    assert_eq!((text.peek().as_str(), log.take()), ("Pearl", vec!["Pearl".to_string()]));
    app.key(Key::Tab);
    app.type_text("one");
    app.key(Key::Enter);
    app.type_text("two");
    assert_eq!(notes.peek(), "one\ntwo");
    app.key(Key::Tab);
    assert!(app.find("Clear search").is_none());
    app.type_text("port");
    rest(&mut app);
    let clear = app.get_role(Role::Button, "Clear search");
    app.click(clear);
    rest(&mut app);
    assert_eq!(find.peek(), "");
    focus_is(&app, Role::TextInput, "Search chats");
    assert!(app.find("Clear search").is_none());
}

#[test]
fn a_select_opens_finds_and_takes() {
    let at = signal(1);
    let all = || ["Small", "Medium", "Large", "Largest"].into_iter().enumerate().map(|(i, s)| (i, s.to_string())).collect::<Vec<_>>();
    let mut app = show(move || page([Select::new(all(), move || at.get(), move |v| at.set(v)).label("Size").el().w(200.0), Button::new("After").el()]));
    app.assert_accessible();
    app.key(Key::Tab);
    focus_is(&app, Role::ComboBox, "Size");
    let b = app.get_role(Role::ComboBox, "Size");
    assert_eq!((b.bounds().w, b.bounds().h), (200.0, 32.0));
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    assert_eq!(app.semantics(b).expanded, Some(true));
    assert!(app.find_role(Role::ListItem, "Largest").is_some());
    app.key(Key::Down);
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(at.peek(), 2);
    assert_eq!(app.semantics(b).expanded, Some(false));
    focus_is(&app, Role::ComboBox, "Size");
    // Escape leaves it as it was.
    app.key(Key::Enter);
    rest(&mut app);
    app.key(Key::Home);
    app.key(Key::Escape);
    rest(&mut app);
    assert_eq!(at.peek(), 2);
    app.key(Key::Enter);
    rest(&mut app);
    app.type_text("sm");
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(at.peek(), 0);
    // And with the pointer, whose press beside it closes it.
    app.click(b);
    rest(&mut app);
    let medium = app.get_role(Role::ListItem, "Medium");
    app.click(medium);
    rest(&mut app);
    assert_eq!(at.peek(), 1);
    app.click(b);
    rest(&mut app);
    app.click_at(700.0, 500.0);
    rest(&mut app);
    assert!(app.find_role(Role::ListItem, "Medium").is_none());
}

fn entries(l: &Log) -> Vec<Entry> {
    vec![
        MenuItem::new("Rename…", l.act("rename")).into(),
        MenuItem::new("Pin", l.act("pin")).disabled(true).hint("Only saved chats").into(),
        MenuItem::new("Mute", l.act("mute")).checked(true).into(),
        MenuItem::new("Delete", l.act("delete")).danger().divided().into(),
    ]
}

#[test]
fn a_menu_button_opens_and_gets_the_keyboard_back() {
    let log = Log::default();
    let l = log.clone();
    let mut app = show(move || page([MenuButton::new("Chat actions", move || entries(&l)).el(), Button::new("After").el()]));
    app.assert_accessible();
    app.key(Key::Tab);
    let b = app.focused().unwrap();
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::MenuItem, "Rename…");
    assert_eq!(app.semantics(b).expanded, Some(true));
    // Over the one that cannot be used.
    app.key(Key::Down);
    focus_is(&app, Role::MenuItem, "Mute");
    app.key(Key::End);
    focus_is(&app, Role::MenuItem, "Delete");
    app.key(Key::Down);
    focus_is(&app, Role::MenuItem, "Rename…");
    app.key(Key::Up);
    app.key(Key::Home);
    focus_is(&app, Role::MenuItem, "Rename…");
    app.key(Key::Escape);
    rest(&mut app);
    assert!(app.find_role(Role::MenuItem, "Mute").is_none());
    assert_eq!(app.focused(), Some(b));
    assert!(log.take().is_empty());
    app.key(Key::Enter);
    rest(&mut app);
    app.key(Key::End);
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(log.take(), ["delete"]);
    assert_eq!(app.focused(), Some(b));
    // Pressing the button again closes it, rather than opening it anew.
    app.click(b);
    rest(&mut app);
    assert!(app.find_role(Role::MenuItem, "Mute").is_some());
    app.click(b);
    rest(&mut app);
    assert!(app.find_role(Role::MenuItem, "Mute").is_none());
}

#[test]
fn a_menu_stays_in_the_window() {
    let l = Log::default();
    let mut app = show(move || {
        after(std::time::Duration::ZERO, move || _ = Menu::new(At::Point(790.0, 590.0), entries(&l)).name("Chat").open());
        col()
    });
    rest(&mut app);
    let m = app.get_role(Role::Menu, "Chat").bounds();
    assert!(m.x >= 0.0 && m.y >= 0.0 && m.x + m.w <= 800.0 && m.y + m.h <= 600.0, "{m:?}");
    app.click_at(20.0, 20.0);
    rest(&mut app);
    assert!(app.find_role(Role::Menu, "Chat").is_none());
}

#[test]
fn a_dialog_keeps_the_keyboard_and_gives_it_back() {
    let (log, open) = (Log::default(), signal(0));
    let l = log.clone();
    let mut app = show(move || {
        page([Button::new("Ask").on_click(move || {
            open.set(open.peek() + 1);
            let l = l.clone();
            _ = Dialog::new("Server").on_close(l.act("closed")).open(|close| {
                col().gap(12.0).children([dialog_head("Server", Some(icons::SERVER), [], signal(true), close.act()), dialog_body("About it."), dialog_actions([Button::new("One").el(), Button::new("Two").el()])])
            });
        }).el()])
    });
    app.key(Key::Tab);
    let b = app.focused().unwrap();
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::Dialog, "Server");
    assert!(app.semantics(app.focused().unwrap()).modal);
    for name in ["Close", "One", "Two", "Close"] {
        app.key(Key::Tab);
        focus_is(&app, Role::Button, name);
    }
    app.key_with(Key::Tab, SHIFT);
    focus_is(&app, Role::Button, "Two");
    app.key(Key::Escape);
    rest(&mut app);
    assert_eq!((app.focused(), log.take()), (Some(b), vec!["closed".to_string()]));
    // A press that began in the dialog does not close it; one beside it does.
    app.key(Key::Enter);
    rest(&mut app);
    app.drag((400.0, 300.0), (20.0, 20.0));
    rest(&mut app);
    assert!(app.find_role(Role::Dialog, "Server").is_some());
    app.click_at(20.0, 20.0);
    rest(&mut app);
    assert!(app.find_role(Role::Dialog, "Server").is_none());
    assert_eq!(app.focused(), Some(b));
    assert_eq!(open.peek(), 2);
}

#[test]
fn a_busy_dialog_cannot_be_closed() {
    let free = signal(false);
    let mut app = show(move || {
        after(std::time::Duration::ZERO, move || _ = Dialog::new("Working").closable(free).open(|close| dialog_head("Working", None, [], free, close.act())));
        col()
    });
    rest(&mut app);
    app.key(Key::Escape);
    app.click_at(20.0, 20.0);
    rest(&mut app);
    assert!(app.find_role(Role::Dialog, "Working").is_some());
    free.set(true);
    rest(&mut app);
    app.key(Key::Escape);
    rest(&mut app);
    assert!(app.find_role(Role::Dialog, "Working").is_none());
}

#[test]
fn renaming() {
    let log = Log::default();
    let l = log.clone();
    let mut app = show(move || {
        page([Button::new("Rename").on_click(move || {
            let l = l.clone();
            _ = InputDialog::new("Rename chat", "Old name", "Save", move |s| l.add(s)).open();
        }).el()])
    });
    app.key(Key::Tab);
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::TextInput, "Rename chat");
    // Nothing to save yet.
    assert!(app.semantics(app.get_role(Role::Button, "Save")).disabled);
    app.key(Key::Enter);
    rest(&mut app);
    assert!(app.find_role(Role::Dialog, "Rename chat").is_some());
    // All of it is selected, so typing replaces it.
    app.type_text(" New name ");
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(log.take(), ["New name"]);
    assert!(app.find_role(Role::Dialog, "Rename chat").is_none());
}

#[test]
fn a_dangerous_question_starts_on_cancel() {
    let log = Log::default();
    let l = log.clone();
    let mut app = show(move || {
        let ask = |danger: bool, l: &Log| {
            let l = l.clone();
            move || {
                let d = ConfirmDialog::new("Delete chat?", "It cannot be undone.", "Delete", l.act("deleted"));
                _ = if danger { d.danger().open() } else { d.open() };
            }
        };
        page([Button::new("Risky").on_click(ask(true, &l)).el(), Button::new("Plain").on_click(ask(false, &l)).el()])
    });
    app.key(Key::Tab);
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::Button, "Cancel");
    app.key(Key::Enter);
    rest(&mut app);
    assert!(log.take().is_empty() && app.find_role(Role::Dialog, "Delete chat?").is_none());
    app.key(Key::Tab);
    app.key(Key::Enter);
    rest(&mut app);
    focus_is(&app, Role::Button, "Delete");
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(log.take(), ["deleted"]);
}

fn models(log: &Log, query: Signal<String>, at: Signal<Option<String>>, pinned: Signal<bool>) -> impl Fn() -> Vec<Choice> + 'static {
    let log = log.clone();
    move || {
        let pin = Pinning { on: pinned.get(), toggle: Rc::new(move || pinned.update(|p| *p = !*p)), unmarked: false };
        let all = match at.get() {
            None => vec![
                Choice::new("opus", "Opus", log.act("opus")).pin(pin),
                Choice::new("older", "Older", log.act("older")).disabled(true),
                Choice::new("sonnet", "Sonnet", log.act("sonnet")).selected(true),
                Choice::new("copy", "Copy name", log.act("copy")).stay(),
            ],
            Some(t) => vec![Choice::new("in", format!("In {t}"), log.act("in"))],
        };
        all.into_iter().filter(|c| query.with(|q| c.text().to_lowercase().contains(&q.to_lowercase()))).collect()
    }
}
fn listed(app: &TestApp) -> Vec<String> {
    app.elements().into_iter().filter(|f| f.role == Role::ListItem).map(|f| f.name).collect()
}

#[test]
fn a_choice_menu_finds_turns_pins_and_picks() {
    let (log, query, at, pinned) = (Log::default(), signal(String::new()), signal(None), signal(false));
    let l = log.clone();
    let mut app = show(move || {
        let b = Button::new("Model").el();
        b.on_click(move || {
            let c = l.clone();
            _ = ChoiceMenu::new(b, "Model", models(&l, query, at, pinned)).search("Find a model", "No models found", query)
                .tabs("Agents", || ["codex", "cursor"].map(|k| ChoiceTab::new(k, k, move |ink| klein_look::words(k, klein_look::Type::META).color(ink))).into(), at)
                .on_close(move |how| c.add(format!("{how:?}"))).open();
        });
        col().pad_each(40.0, 400.0, 0.0, 0.0).align(Align::Start).child(b)
    });
    app.key(Key::Tab);
    let b = app.focused().unwrap();
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::ComboBox, "Model");
    assert_eq!(listed(&app), ["Opus", "Older", "Sonnet", "Copy name"]);
    // From the selected one, over what is disabled.
    app.key(Key::Up);
    app.key_with(Key::Char('p'), ALT);
    assert!(pinned.peek());
    app.key(Key::Right);
    rest(&mut app);
    assert_eq!((at.peek().as_deref(), listed(&app)), (Some("codex"), vec!["In codex".to_string()]));
    app.key(Key::Left);
    rest(&mut app);
    assert_eq!(at.peek(), None);
    app.type_text("son");
    rest(&mut app);
    assert_eq!(listed(&app), ["Sonnet"]);
    app.type_text("x");
    rest(&mut app);
    assert!(app.find("No models found").is_some());
    // The first Escape empties the field, the second closes.
    app.key(Key::Escape);
    rest(&mut app);
    assert_eq!((query.peek().as_str(), listed(&app).len()), ("", 4));
    // One that stays open.
    let copy = app.get_role(Role::ListItem, "Copy name");
    app.click(copy);
    rest(&mut app);
    assert_eq!((log.take(), listed(&app).len()), (vec!["copy".to_string()], 4));
    app.key(Key::Escape);
    rest(&mut app);
    assert!(listed(&app).is_empty());
    assert_eq!((app.focused(), log.take()), (Some(b), vec!["Back".to_string()]));
    app.key(Key::Enter);
    rest(&mut app);
    app.key(Key::Home);
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(log.take(), ["Picked", "sonnet"]);
    let tabs = |app: &TestApp| app.get_role(Role::Tab, "cursor");
    app.key(Key::Enter);
    rest(&mut app);
    for want in [Some("cursor"), None] {
        let t = tabs(&app);
        app.click(t);
        rest(&mut app);
        assert_eq!(at.peek().as_deref(), want);
    }
    app.key(Key::Tab);
    rest(&mut app);
    assert!(listed(&app).is_empty());
}

#[test]
fn letters_go_to_a_choice_without_a_search() {
    let (log, none) = (Log::default(), signal(None));
    let l = log.clone();
    let mut app = show(move || {
        let b = Button::new("Model").el();
        b.on_click(move || _ = ChoiceMenu::new(b, "Model", models(&l, signal(String::new()), none, signal(false))).open());
        page([b])
    });
    app.key(Key::Tab);
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    app.type_text("op");
    app.key(Key::Space);
    rest(&mut app);
    assert_eq!(log.take(), ["opus"]);
    // Another letter starts another word.
    app.key(Key::Enter);
    rest(&mut app);
    app.type_text("oc");
    rest(&mut app);
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(log.take(), ["copy"]);
}

#[test]
fn copying_says_so() {
    let mut app = show(|| page([CopyButton::new("Copy link", || Some("klein://chat/1".into())).el(), CopyButton::new("Copy nothing", || None).el()]));
    app.assert_accessible();
    let b = app.get_role(Role::Button, "Copy link");
    app.click(b);
    app.advance_ms(50);
    assert_eq!(app.clipboard, "klein://chat/1");
    assert!(app.find("Copied").is_some(), "{}", app.tree());
    app.advance_ms(5000);
    assert!(app.find("Copied").is_none(), "{}", app.tree());
}

#[test]
fn sections_fold() {
    let (open, more) = (signal(false), signal(false));
    let mut app = show(move || {
        page([
            col().w(400.0).child(disclosure("Advanced", None::<String>, open, Button::new("Inside").el())),
            SettingsRow::new("Keep awake").hint("While a chat runs.").more("The screen can turn off.").el(toggle(more, false, move |v| more.set(v))).w(400.0),
            collapse(more, false, || klein_look::words("Unfolded", klein_look::Type::UI)),
        ])
    });
    app.assert_accessible();
    assert!(app.find_role(Role::Button, "Inside").is_none());
    app.key(Key::Tab);
    focus_is(&app, Role::Button, "Advanced");
    app.key(Key::Enter);
    rest(&mut app);
    assert!(open.peek() && app.find_role(Role::Button, "Inside").is_some());
    app.key(Key::Space);
    rest(&mut app);
    assert!(app.find_role(Role::Button, "Inside").is_none());
    app.key(Key::Tab);
    focus_is(&app, Role::Button, "Learn more");
    app.key(Key::Enter);
    rest(&mut app);
    assert!(app.find("The screen can turn off.").is_some());
    app.key(Key::Tab);
    focus_is(&app, Role::Switch, "Keep awake");
    app.key(Key::Space);
    rest(&mut app);
    assert!(app.find("Unfolded").is_some());
    app.key(Key::Space);
    rest(&mut app);
    assert!(app.find("Unfolded").is_none());
}

#[test]
fn a_bar_drags_what_scrolls() {
    let mut app = show(|| {
        let s = scroller(col().children((0..50).map(|i| klein_look::words(format!("Line {i}"), klein_look::Type::UI))), Bar::PAGE);
        page([s.el.size(200.0, 200.0).label("Lines")])
    });
    app.assert_accessible();
    let line = app.get("Line 0");
    let top = app.on_screen(line).y;
    app.move_to(100.0, 100.0);
    app.wheel(0.0, 90.0);
    rest(&mut app);
    assert!(app.on_screen(line).y < top, "the wheel moves it");
    // The bar is in the last ten points, and its thumb was moved a little.
    let (x, y) = (40.0 + 200.0 - 5.0, 40.0 + 30.0);
    let before = app.on_screen(line).y;
    app.drag((x, y), (x, y + 60.0));
    rest(&mut app);
    assert!(app.on_screen(line).y < before - 100.0, "{} {before}", app.on_screen(line).y);
}

#[test]
fn a_tooltip_comes_after_a_while() {
    let mut app = show(|| page([IconButton::new("Search", icons::SEARCH).tip("Search  Ctrl+K").el()]));
    let b = app.get_role(Role::Button, "Search");
    app.hover(b);
    app.advance_ms(200);
    assert!(app.find("Search  Ctrl+K").is_none());
    app.advance_ms(700);
    assert!(app.find("Search  Ctrl+K").is_some(), "{}", app.tree());
    app.move_to(700.0, 500.0);
    app.advance_ms(300);
    assert!(app.find("Search  Ctrl+K").is_none());
}

#[test]
fn settings_go_from_page_to_page() {
    let current = signal("general".to_string());
    let mut app = show(move || {
        page([Button::new("Settings").on_click(move || {
            _ = WorkspaceDialog::new("Settings", scenes::sections(), current, move |id| current.set(id)).open(|id, _| col().pad(32.0, 8.0).child(Button::new(format!("On {id}")).el()));
        }).el()])
    });
    app.key(Key::Tab);
    let b = app.focused().unwrap();
    app.key(Key::Enter);
    rest(&mut app);
    app.assert_accessible();
    focus_is(&app, Role::Dialog, "Settings");
    app.key(Key::Tab);
    focus_is(&app, Role::Button, "General");
    // The arrows only move.
    app.key(Key::Down);
    focus_is(&app, Role::Button, "Appearance");
    app.key(Key::Right);
    focus_is(&app, Role::Button, "Chats");
    app.key(Key::Home);
    app.key(Key::Up);
    focus_is(&app, Role::Button, "Help and about");
    assert_eq!(current.peek(), "general");
    app.key(Key::Enter);
    rest(&mut app);
    assert_eq!(current.peek(), "help");
    assert!(app.find_role(Role::Button, "On help").is_some() && app.find_role(Role::Button, "On general").is_none());
    focus_is(&app, Role::Group, "Help and about");
    app.key(Key::Escape);
    rest(&mut app);
    assert_eq!(app.focused(), Some(b));
}

#[test]
fn narrow_settings_choose_the_page_in_a_select() {
    let current = signal("general".to_string());
    let mut app = window(true, 500, 600, 1.0, move || {
        after(std::time::Duration::ZERO, move || _ = WorkspaceDialog::new("Settings", scenes::sections(), current, move |id| current.set(id)).open(|id, _| klein_look::words(id, klein_look::Type::UI)));
        col()
    });
    rest(&mut app);
    app.assert_accessible();
    app.assert_rect(app.get_role(Role::Dialog, "Settings"), 0.0, 0.0, 500.0, 600.0);
    let s = app.get_role(Role::ComboBox, "Settings section");
    app.click(s);
    rest(&mut app);
    let m = app.get_role(Role::ListItem, "Models");
    app.click(m);
    rest(&mut app);
    assert_eq!(current.peek(), "models");
}

/// Everything in the references that is not a control of its own can be read and used, too.
#[test]
fn the_scenes_are_accessible() {
    for (name, build) in scenes::ALL {
        println!("{name}");
        let mut app = window(true, 1440, 900, 1.0, build);
        scenes::unfold(&mut app);
        app.assert_accessible();
    }
}

#[test]
fn what_only_shows_is_accessible() {
    let app = show(|| {
        page([
            orb(OrbState::Working, false), spinner(14.0), usage_bar(0.5, Usage::Mid, 4.0).label("Weekly limit").w(80.0), shimmer("Thinking", klein_look::Type::UI), conn_dot(Conn::Connected),
            attention_badge(Attention::Question), notice(Notice::Warning, "Close to the limit.", 2), kbd("K"), color_field("#4488ff".to_string(), || ()).label("Accent"),
            page_links([page_link("Chats", true, None, || ()), page_link("Usage", false, None, || ())]),
        ])
    });
    app.assert_accessible();
}
