//! `onboarding.tsx`: the way in. Two steps: the privacy choice, then an account. Someone already signed in can chat from
//! the first one. Folders, editor and command line are extras behind their own button. "Show welcome" in the command
//! palette reopens it.

use hayai::*;
use klein_app::{App, Onboarding, editor_name};
use klein_kit::{
    Bar, Button, Feel, Select, Size, Variant, checkbox, edge, radio_keys, ring, scroller, spinner,
    underlined,
};
use klein_look::icons::{self, Icon};
use klein_look::motion::{BASE, EASE, EASE_CSS, SLOW, eased};
use klein_look::{Type, marks, size, tokens, words};
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::shortcuts::keys_for;
use klein_wire::{
    AgentSetupStateStatus, MenuCommand, ProviderId, ProviderStatus, SetupAction, TabStatus,
    ThemeSetting,
};
use std::{cell::Cell, rc::Rc, time::Duration};

use crate::account_step::{
    Around, Next, account_step, accounts, narrow, ready_mark, under, wrapping,
};
use crate::parts::{Body, alert, arrive, ground, hidden, line, peek, rise, status};
use crate::pets::pointer_in;
use crate::pigment::{Scene, pigment};
use crate::setup::{account_name, agent_confirmed, agent_ready};

const STEPS: [&str; 3] = ["Welcome", "Account", "Extras"];
const ACCOUNT: usize = 1;
const EXTRAS: usize = STEPS.len() - 1;

const COLUMN: f32 = 640.0;

/// Everything the steps read and do.
#[derive(Clone)]
struct Way {
    app: App,
    /// The pigment alone fills the window, until someone begins.
    opening: Signal<bool>,
    index: Signal<usize>,
    /// What comes after the opening waits until the pigment has made room for it.
    arriving: Signal<bool>,
    leaving: Signal<bool>,
    around: Around,
    confirmed: Signal<Vec<ProviderStatus>>,
    /// From the first step one goes on to the accounts, unless a sign-in is sure.
    first: Signal<bool>,
    resume: Signal<bool>,
    /// The footer's button to go on.
    onward: Rc<Cell<Option<El>>>,
    /// Set while the welcome fades, after which it is over.
    ending: Rc<Cell<Option<Timer>>>,
}

/// The welcome, over everything but dialogs and menus.
pub(crate) fn onboarding(app: App) -> El {
    let start = if peek(app.onboarding, |step| *step == Some(Onboarding::Account)) {
        ACCOUNT
    } else {
        0
    };
    // An account opened from a chat goes without the scene.
    let opening = signal(start == 0);
    let index = signal(start);
    let accounts = accounts(app);

    let usable = memo(move || {
        accounts.list.with(|list| {
            let all = list.iter().flatten().filter(|status| agent_ready(status));
            all.cloned().collect::<Vec<_>>()
        })
    });
    let confirmed = memo(move || {
        usable.with(|all| {
            let sure = all.iter().filter(|status| agent_confirmed(status));
            sure.cloned().collect::<Vec<_>>()
        })
    });
    // One Klein can't tell about may work too, but never goes before one it is sure of.
    let startable = memo(move || {
        if confirmed.with(Vec::is_empty) {
            usable.get()
        } else {
            confirmed.get()
        }
    });
    let picked = signal(None::<ProviderId>);
    let chosen = memo(move || {
        // Whoever just connected an account means to use it.
        let connected = accounts.setup.with(|setup| {
            let setup = setup.as_ref()?;
            (setup.status == AgentSetupStateStatus::Done && setup.action == SetupAction::SignIn)
                .then(|| setup.provider.clone())
        });
        let usual = app
            .settings
            .with(|settings| settings.default_model.as_ref().map(|one| one.provider.clone()));
        startable.with(|all| {
            let there = |provider: &ProviderId| all.iter().any(|one| one.provider == *provider);
            [picked.get(), connected, usual]
                .into_iter()
                .flatten()
                .find(there)
                .or_else(|| all.first().map(|status| status.provider.clone()))
        })
    });
    // Over a chat that goes on afterwards, finishing leads back to it and not to a new one.
    let resume = memo(move || {
        app.active_tab.with(|tab| {
            tab.as_ref().is_some_and(|tab| {
                tab.status != TabStatus::Draft || tab.connection_id != LOCAL_CONNECTION_ID
            })
        })
    });
    let first = memo(move || index.get() == 0 && confirmed.with(Vec::is_empty));

    let root = col();
    let body = Body(root);
    let next: Next = Rc::default();
    let way = Way {
        app,
        opening,
        index,
        arriving: signal(opening.peek()),
        leaving: signal(false),
        around: Around {
            accounts,
            startable,
            chosen: memo(move || chosen.get().filter(|_| !resume.get())),
            picked,
            body,
            next,
        },
        confirmed,
        first,
        resume,
        onward: Rc::default(),
        ending: Rc::default(),
    };

    app.modals.update(|open| *open += 1);
    let ending = way.ending.clone();
    on_cleanup(move || {
        app.modals.update(|open| *open -= 1);
        // Something else ended it first.
        if let Some(timer) = ending.take() {
            timer.stop();
        }
    });
    way.keep_the_keyboard();

    let muted = signal(false);
    // Someone reaching for the mouse wants to begin.
    let reaching = signal(false);
    let (pointer, taken) = (pointer_in(root), signal(false));
    let scene = pigment(
        memo(move || {
            if opening.get() {
                "Opening"
            } else {
                STEPS[index.get()]
            }
        }),
        move || usable.with(|all| all.iter().map(|one| one.provider.clone()).collect()),
        muted,
        pointer,
        taken,
    );
    let window = window_size(this_window());
    let beside = memo(move || panel(window.get().0));
    let gone = eased(
        move || if way.leaving.get() { 1.0 } else { 0.0 },
        BASE,
        EASE_CSS,
    );
    let content = {
        let way = way.clone();
        col()
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .swap(opening, move |opening| {
                if opening {
                    the_opening(&way, scene.state, muted, reaching, taken)
                } else {
                    let page = the_steps(&way).grow();
                    effect(move || _ = page.pad_each(beside.get(), 0.0, 0.0, 0.0));
                    page
                }
            })
    };
    ground(root.pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).clip()).children([
        scene.el,
        // The window's own title bar is hidden: it can be dragged here.
        col()
            .pin(Some(0.0), Some(0.0), Some(0.0), None)
            .h(40.0)
            .title_zone(Zone::Drag),
        content,
    ]);
    root.on_event(move |event| {
        if matches!(event, Event::Move(_)) {
            reaching.set(true);
        }
        false
    });
    root.role(Role::Dialog)
        .label("Welcome to Klein")
        .semantics(|says| says.modal = true)
        .focusable()
        .skip_tab()
        .focus_ring(false)
        .focus_scope()
        .opacity(move || 1.0 - gone.get())
        .scale(move || 1.0 + 0.015 * gone.get());
    root.on_key(move |key| {
        if key.key != Key::Escape {
            return false;
        }
        if key.down {
            if opening.peek() {
                opening.set(false);
            } else {
                way.finish(None);
            }
        }
        true
    });
    if reduced_motion() {
        root
    } else {
        root.play(EASE.from(Motion::NONE.opacity(0.0), SLOW))
    }
}

/// `--onb-panel`: how much room the pigment takes beside the steps. A narrow window has none for it.
pub(crate) fn panel(wide: f32) -> f32 {
    if wide < 900.0 {
        0.0
    } else {
        (0.38 * wide).clamp(340.0, 560.0)
    }
}

impl Way {
    fn finish(&self, provider: Option<ProviderId>) {
        if self.leaving.peek() {
            return;
        }
        self.leaving.set(true);
        let app = self.app;
        let wait = if reduced_motion() { 0 } else { 180 };
        let timer = after(Duration::from_millis(wait), move || {
            app.finish_onboarding(provider.as_ref());
        });
        self.ending.set(Some(timer));
    }

    fn go(&self, to: usize) {
        if self.leaving.peek() || to >= STEPS.len() || to == self.index.peek() {
            return;
        }
        self.arriving.set(false);
        self.index.set(to);
    }

    fn back(&self) {
        if let Some(to) = self.index.peek().checked_sub(1) {
            self.go(to);
        }
    }

    /// The account the button chats with.
    fn chat(&self) -> Option<ProviderId> {
        if self.first.get() {
            None
        } else {
            self.around.chosen.get()
        }
    }

    fn next(&self) {
        if self.opening.peek() {
            self.opening.set(false);
        } else if self.first.peek() {
            self.go(self.index.peek() + 1);
        } else {
            self.finish(untrack(|| self.chat()));
        }
    }

    fn primary(&self) -> String {
        if self.first.get() {
            return "Get started".to_owned();
        }
        if self.resume.get() {
            return "Back to chat".to_owned();
        }
        self.chat().map_or_else(
            || "Set up later".to_owned(),
            |provider| format!("Chat with {}", account_name(&provider)),
        )
    }

    /// The button just pressed gave way to the next thing to do: the keyboard goes on there.
    fn keep_the_keyboard(&self) {
        let way = self.clone();
        effect(move || {
            let app = way.app;
            way.around.accounts.list.with(|_| ());
            way.around.accounts.setup.with(|_| ());
            app.settings.with(|_| ());
            app.projects.with(|_| ());
            app.editors.with(|_| ());
            if way.index.get() != ACCOUNT {
                return;
            }
            let way = way.clone();
            // Once what it is about has been built.
            after(Duration::ZERO, move || {
                if !way.around.body.0.is_focused() {
                    return;
                }
                let open = way
                    .around
                    .next
                    .borrow()
                    .filter(|(_, off)| !off.peek())
                    .map(|(button, _)| button);
                if let Some(button) = open.or(way.onward.get()) {
                    button.focus();
                }
            });
        });
    }
}

// ---- The opening ----

fn the_opening(way: &Way, scene: Signal<Scene>, muted: Signal<bool>, reaching: Signal<bool>, taken: Signal<bool>) -> El {
    let white = || rgb(0xFFFFFF);
    let begin = {
        let way = way.clone();
        let e = row()
            .center()
            .pad(16.0, 10.0)
            .min_h(size::CONTROL_LARGE)
            .min_w(128.0)
            .radius(size::CONTROL_RADIUS);
        let feel = Feel::of(e, signal(false));
        e.bg(klein_kit::fading(move || {
            if feel.hover() {
                rgb(0xDFE6FF)
            } else {
                white()
            }
        }));
        e.role(Role::Button)
            .on_click(move || way.next())
            .child(words("Begin", Size::Lg.words().weight(450.0)).color(rgb(0x001C78)));
        edge(e, size::CONTROL_RADIUS, 3.0, 2.0, move || {
            if feel.key() { white() } else { Color::CLEAR }
        });
        // It comes once the name is written, unless there is nothing to watch or someone reaches for it.
        let there = signal(reduced_motion());
        let waited = signal(false);
        after(Duration::from_secs(9), move || waited.set(true));
        effect(move || {
            if waited.get() || feel.key() || reaching.get() || scene.get() == Scene::Still {
                if feel.key() {
                    return there.set(true);
                }
                let wait = if waited.get() { 0 } else { 200 };
                after(Duration::from_millis(wait), move || there.set(true));
            }
        });
        e.opacity(eased(
            move || if there.get() { 1.0 } else { 0.0 },
            0.9,
            EASE,
        ))
    };
    let sound = {
        let e = row()
            .center()
            .gap(6.0)
            .pad(10.0, 6.0)
            .min_h(size::CONTROL_COMPACT)
            .radius(size::RADIUS_SM);
        let feel = Feel::of(e, signal(false));
        e.role(Role::Button)
            .on_click(move || muted.update(|muted| *muted = !*muted))
            .children([
                klein_look::icon(icons::VOLUME2, 16.0).color(white()).shrink(0.0),
                words(
                    move || {
                        if muted.get() { "Sound off" } else { "Sound on" }.to_owned()
                    },
                    Size::Sm.words().weight(450.0),
                )
                .color(white()),
            ]);
        e.opacity(move || if feel.hover() || feel.key() { 1.0 } else { 0.75 });
        edge(e, size::RADIUS_SM, 1.0, 2.0, move || {
            if feel.key() { white() } else { Color::CLEAR }
        })
    };
    // Without the scene there is no sound to turn off, nor is there where it holds still.
    let heard = memo(move || scene.get() == Scene::Alive && !reduced_motion());
    // The pointer ploughs the powder, but not through these.
    effect(move || taken.set(begin.hovered().get() || sound.hovered().get()));
    let stage = col().fill().children([
        col().grow(),
        row().justify(Justify::Center).child(begin),
        sound
            .pin(None, None, Some(20.0), Some(20.0))
            .visible(heard),
    ]);
    let window = window_size(this_window());
    effect(move || _ = stage.pad_each(0.0, 0.0, 0.0, window.get().1 * 0.1));
    on_stage(stage, way).label("Klein")
}

/// Where the keyboard is at the start of each step: Enter goes on, and the left arrow back, as long as it is on the page
/// itself and on nothing in it.
fn on_stage(stage: El, way: &Way) -> El {
    let way = way.clone();
    stage
        .role(Role::Group)
        .focusable()
        .skip_tab()
        .focus_ring(false)
        .on_key(move |key| {
            if !stage.is_focused() || key.mods != Mods::default() {
                return false;
            }
            match key.key {
                Key::Enter if key.down && !key.repeat => way.next(),
                Key::Left if key.down && !key.repeat => way.back(),
                Key::Enter | Key::Left => {}
                _ => return false,
            }
            true
        })
        .focus()
}

// ---- The steps ----

fn the_steps(way: &Way) -> El {
    let app = way.app;
    let window = window_size(this_window());
    // The column is as wide as it may be, in the middle of what the pigment leaves.
    let room = memo(move || {
        let (wide, _) = window.get();
        wide - panel(wide)
    });
    let side = memo(move || if window.get().0 <= 400.0 { 14.0 } else { 24.0 });
    let column = memo(move || room.get().min(COLUMN));
    let gutter = Bar::PAGE.strip;
    let low = memo(move || window.get().1 <= 730.0);

    let header = top(way).w(move || Len::Px(column.get()));
    let stage = {
        let way = way.clone();
        col()
            .grow()
            .min_h(0.0)
            .align(Align::Center)
            .swap(way.index, move |index| {
                let page = match index {
                    0 => welcome_step(&way),
                    ACCOUNT => account_step(way.around.clone(), step_head),
                    _ => extras_step(&way),
                };
                effect(move || {
                    let (_, high) = window.get();
                    let sides = side.get() + gutter;
                    let above = (high * 0.08).clamp(24.0, 72.0);
                    page.pad_each(sides, above, sides, if low.get() { 16.0 } else { 24.0 });
                });
                let pages = scroller(page.shrink(0.0), Bar::PAGE);
                on_stage(pages.view, &way).label(if index == EXTRAS {
                    "Extras, optional".to_owned()
                } else {
                    format!("{}, step {} of {EXTRAS}", STEPS[index], index + 1)
                });
                pages
                    .el
                    .grow()
                    .min_h(0.0)
                    .w(move || Len::Px(room.get().min(COLUMN + 2.0 * gutter)))
            })
    };
    let footer = foot(way).w(move || Len::Px(column.get()));
    effect(move || {
        let below = if low.get() { (10.0, 20.0) } else { (16.0, 36.0) };
        footer.pad_each(side.get(), below.0, side.get(), below.1);
    });
    let failed = memo(move || app.settings_error.with(Option::is_some));
    let error = alert(row())
        .justify(Justify::Center)
        .pad(24.0, 0.0)
        .visible(failed)
        .child(
            words(
                "Couldn’t save your preferences. Check Settings after setup.",
                Type::UI,
            )
            .color(|| tokens().rose),
        );
    let parts = [
        header,
        stage,
        error,
        footer,
    ];
    if way.arriving.peek() {
        for part in [header, stage, footer] {
            arrive(part);
        }
    }
    col().fill().align(Align::Center).children(parts)
}

/// Three words along the column; the one you are on is the bright one.
fn top(way: &Way) -> El {
    let index = way.index;
    let window = window_size(this_window());
    let steps = {
        let way = way.clone();
        row()
            .role(Role::Group)
            .label("Setup steps")
            .gap(20.0)
            .each(
                move || (0..EXTRAS.max(index.get() + 1)).collect::<Vec<_>>(),
                |at| *at,
                move |at| segment(&way, at.peek()),
            )
    };
    let skip = {
        let way = way.clone();
        move || {
            let way = way.clone();
            Button::new("Skip setup")
                .size(Size::Sm)
                .variant(Variant::Ghost)
                .on_click(move || way.finish(None))
                .el()
        }
    };
    let bar = row()
        .align(Align::Center)
        .min_h(84.0)
        .shrink(0.0)
        .children([steps, row().grow()])
        .child_if(memo(move || index.get() == 0), skip);
    effect(move || {
        let side = if window.get().0 <= 400.0 { 14.0 } else { 24.0 };
        // The button's words end where the column does.
        let out = if index.get() == 0 { 10.0 } else { 0.0 };
        bar.pad_each(side, 56.0, side - out, 0.0);
    });
    bar
}

fn segment(way: &Way, at: usize) -> El {
    let (index, way) = (way.index, way.clone());
    let off = memo(move || at >= index.get());
    let e = row().radius(size::ITEM_RADIUS);
    let feel = Feel::of(e, off);
    let ink = eased(
        move || {
            if at == index.get() || feel.hover() {
                tokens().foreground
            } else {
                tokens().muted
            }
        },
        SLOW,
        EASE_CSS,
    );
    e.role(Role::Button)
        .disabled(off)
        .selected(move || at == index.get())
        .on_click(move || way.go(at))
        .child(words(STEPS[at], Type::new(size::TEXT_UI, 28.0)).color(ink));
    ring(e, size::ITEM_RADIUS, 1.0, move || feel.key())
}

fn foot(way: &Way) -> El {
    let index = way.index;
    let (confirmed, first) = (way.confirmed, way.first);
    let quiet = |label: &'static str, to: usize| {
        let way = way.clone();
        move || {
            let way = way.clone();
            Button::new(label)
                .size(Size::Lg)
                .variant(Variant::Ghost)
                .on_click(move || way.go(to))
                .el()
        }
    };
    let back = {
        let way = way.clone();
        move || {
            let way = way.clone();
            // It reaches 8 past the column, so that its arrow stands nearer to the edge.
            row().child(
                Button::new("Back")
                    .variant(Variant::Ghost)
                    .icon(icons::ARROW_LEFT, 16.0)
                    .on_click(move || way.back())
                    .el()
                    .shrink(0.0)
                    .offset((-8.0, 0.0)),
            )
        }
    };
    let strong = memo(move || index.get() == 0 || !confirmed.with(Vec::is_empty));
    let onward = {
        let way = way.clone();
        let step = Cell::new(index.peek());
        move |strong: bool| {
            let same_step = step.replace(index.peek()) == index.peek();
            let (words, act) = (way.clone(), way.clone());
            let button = Button::new(move || words.primary())
                .size(Size::Lg)
                .variant(if strong {
                    Variant::Primary
                } else {
                    Variant::Secondary
                })
                .trail(|ink| klein_look::icon(icons::ARROW_RIGHT, 16.0).color(ink))
                .on_click(move || act.next())
                .el();
            // The same button in another look: the keyboard stays on it, unless the next step takes it.
            if way.onward.replace(Some(button)).is_some_and(El::is_focused) && same_step {
                button.focus();
            }
            button
        }
    };
    row()
        .align(Align::Center)
        .gap(4.0)
        .shrink(0.0)
        .child(
            row()
                .grow()
                .child_if(memo(move || index.get() > 0), back),
        )
        .child_if(
            memo(move || index.get() == 0 && !first.get()),
            quiet("Accounts", ACCOUNT),
        )
        .child_if(
            memo(move || index.get() == ACCOUNT),
            quiet("Extras", EXTRAS),
        )
        .child(row().shrink(0.0).swap(strong, onward))
}

const TITLE: Type = Type::new(32.0, 40.0).weight(size::MEDIUM).tracking(-0.03);
const ABOUT: Type = Type::new(size::TEXT_BODY, 20.0).body();

fn title<M>(text: impl Prop<String, M>) -> El {
    words(text, TITLE)
        .color(|| tokens().foreground)
        .role(Role::Heading)
        .semantics(|says| says.level = 1)
}

fn step_head(text: Signal<String>, about: Signal<String>) -> El {
    rise(
        col().pad_each(0.0, 0.0, 0.0, 24.0).children([
            title(text),
            col()
                .pad_each(0.0, 4.0, 0.0, 0.0)
                .child(words(about, ABOUT).color(|| tokens().muted)),
        ]),
        0.0,
    )
}

// ---- Welcome ----

fn welcome_step(way: &Way) -> El {
    let app = way.app;
    let window = window_size(this_window());
    let muted = || tokens().muted;
    let (list, confirmed) = (way.around.accounts.list, way.confirmed);
    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    enum Found {
        Looking,
        Some,
        None,
    }
    let found = memo(move || match list.with(Option::is_none) {
        true => Found::Looking,
        false if confirmed.with(Vec::is_empty) => Found::None,
        false => Found::Some,
    });
    let found = status(
        row().swap(found, move |found| {
            let line = row().align(Align::Center).gap(6.0).min_h(20.0);
            let say = match found {
                Found::Looking => {
                    line.child(spinner(14.0).color(muted));
                    return line.child(
                        words("Looking for accounts on this computer…", Type::UI).color(muted),
                    );
                }
                Found::None => {
                    "Next, connect an account like ChatGPT, Claude or Cursor.".to_owned()
                }
                Found::Some => {
                    line.child(
                        klein_look::icon(icons::CHECK, 14.0)
                            .color(|| tokens().green)
                            .shrink(0.0),
                    );
                    return line.child(
                        words(
                            move || {
                                let names: Vec<String> = confirmed.with(|all| {
                                    let names = all.iter().map(|one| account_name(&one.provider));
                                    names.map(str::to_owned).collect()
                                });
                                format!(
                                    "Signed in to {}. You can start right away.",
                                    names.join(", ")
                                )
                            },
                            Type::UI,
                        )
                        .color(muted)
                        .shrink(1.0),
                    );
                }
            };
            line.child(words(say, Type::UI).color(muted).shrink(1.0))
        }),
    );

    let sharing = {
        let on = memo(move || app.settings.with(|settings| settings.telemetry_enabled));
        let change = move |on: bool| app.set_setting("telemetryEnabled", on);
        let title = words("Share usage data and check feature flags", Type::UI)
            .color(|| tokens().foreground);
        const DETAIL: &str = "PostHog receives random IDs, system country or region, usage events, token counts and reported costs. Prompts and replies stay out of analytics.";
        let tick = checkbox(on, false, change)
            .labelled_by(title)
            .describe(DETAIL);
        let label = row()
            .align(Align::Start)
            .gap(12.0)
            .pad_each(0.0, 20.0, 0.0, 0.0)
            .cursor(Cursor::Hand)
            .children([
                col().pad_each(0.0, 2.0, 0.0, 0.0).shrink(0.0).child(tick),
                col().grow().min_w(0.0).children([
                    title,
                    col()
                        .pad_each(0.0, 4.0, 0.0, 0.0)
                        .child(words(DETAIL, Type::META).color(muted)),
                ]),
            ]);
        let over_tick = tick.hovered();
        label.on_event(move |event| match event {
            Event::Down(press) => press.button == PointerButton::Left,
            // The box itself takes its own.
            Event::Up(_) if over_tick.peek() => false,
            Event::Up(_) => {
                tick.focus();
                change(!on.peek());
                true
            }
            _ => false,
        });
        col().children([line(), label])
    };

    let (sharing, look) = (
        col().child(sharing),
        col().children([
            words("Appearance", Type::UI).color(muted),
            appearance(app).pad_each(0.0, 8.0, 0.0, 0.0),
        ]),
    );
    effect(move || {
        let low = window.get().1 <= 730.0;
        sharing.pad_each(0.0, if low { 14.0 } else { 24.0 }, 0.0, 0.0);
        look.pad_each(0.0, if low { 14.0 } else { 20.0 }, 0.0, 0.0);
    });
    // The pigment has Klein in it already.
    let mark = col()
        .pad_each(0.0, 0.0, 0.0, 20.0)
        .visible(memo(move || window.get().0 < 900.0))
        
        // It stands on a line of text, which has room for what hangs below it.
        .child(row().h(46.0).child(marks::klein_mark_looking(40.0, one_blink())));
    col().children([
        rise(hidden(mark), 0.0),
        rise(title("Welcome to Klein."), 0.035),
        rise(
            col().pad_each(0.0, 4.0, 0.0, 0.0).child(
                words(
                    "Chat with the AI accounts you already have, in one window.",
                    ABOUT,
                )
                .color(muted),
            ),
            0.07,
        ),
        rise(found.pad_each(0.0, 12.0, 0.0, 0.0), 0.07),
        rise(sharing, 0.105),
        rise(look, 0.14),
    ])
}

/// `onb-blink`: how far open the eyes are, over three seconds.
fn one_blink() -> Signal<f32> {
    let open = signal(1.0_f32);
    if !reduced_motion() {
        let mut at = 0.0;
        let timer = Rc::new(Cell::new(None::<Timer>));
        let own = timer.clone();
        timer.set(Some(on_frame(move |passed| {
            at += passed;
            // Shut at 48 % of it, and open again 2 % to either side. Each piece has the curve of its own.
            let away = (at / 3.0 - 0.48) / 0.02;
            let k = EASE.at(1.0 - away.abs().min(1.0));
            let k = if away > 0.0 { 1.0 - EASE.at(away.min(1.0)) } else { k };
            open.set(1.0 - 0.9 * k);
            if away >= 1.0
                && let Some(timer) = own.take()
            {
                timer.stop();
            }
        })));
    }
    open
}

// ---- Appearance ----

fn appearance(app: App) -> El {
    let window = window_size(this_window());
    let one = memo(move || window.get().0 <= 400.0);
    // A radio group names itself; the word over it is only its caption.
    radio_keys(row()).label("Appearance").swap(one, move |one| {
        let cards = [
            (ThemeSetting::System, "System", icons::MONITOR),
            (ThemeSetting::Light, "Light", icons::SUN),
            (ThemeSetting::Dark, "Dark", icons::MOON),
        ]
        .map(|(theme, label, icon)| card(app, theme, label, icon));
        if one {
            col().grow().gap(16.0).children(cards)
        } else {
            row()
                .grow()
                .gap(16.0)
                .children(cards.map(|card| card.grow_by(1.0).w(0.0)))
        }
    })
}

fn card(app: App, theme: ThemeSetting, label: &'static str, icon: Icon) -> El {
    let window = window_size(this_window());
    let on = {
        let theme = theme.clone();
        memo(move || app.settings.with(|settings| settings.theme == theme))
    };
    let pictured = memo(move || {
        let (wide, high) = window.get();
        high > 580.0 && wide > 400.0
    });
    let small = memo(move || window.get().0 <= 560.0);
    let e = col();
    let feel = Feel::of(e, signal(false));
    let over = e.hovered();
    let picture = {
        let theme = theme.clone();
        move || {
            let preview = preview(&theme);
            let all = col().child(preview);
            let round = size::RADIUS_MD;
            edge(all, round, 0.0, 1.0, move || {
                let t = tokens();
                if on.get() || feel.key() {
                    Color::CLEAR
                } else if over.get() {
                    t.exact.foreground.mix(0.30, t.exact.shade).into()
                } else {
                    t.border
                }
            });
            edge(all, round, 0.0, 2.0, move || {
                if on.get() || feel.key() {
                    tokens().background
                } else {
                    Color::CLEAR
                }
            });
            edge(all, round, 2.0, 1.5, move || {
                if on.get() && !feel.key() {
                    tokens().foreground
                } else {
                    Color::CLEAR
                }
            });
            edge(all, round, 2.0, 2.0, move || {
                if feel.key() {
                    let x = &tokens().exact;
                    x.accent.mix(0.80, x.foreground).into()
                } else {
                    Color::CLEAR
                }
            });
            col().pad_each(0.0, 0.0, 0.0, 8.0).child(all)
        }
    };
    let ink = memo(move || {
        if on.get() {
            tokens().foreground
        } else {
            tokens().secondary
        }
    });
    let sign = klein_look::icon(icon, 16.0)
        .color(|| tokens().muted)
        .shrink(0.0)
        .visible(memo(move || !small.get()));
    let caption = row().align(Align::Center).children([
        sign,
        underlined(label, Type::UI, ink, 4.0, move || {
            on.get() && !pictured.get()
        }),
    ]);
    effect(move || _ = caption.gap(if small.get() { 4.0 } else { 8.0 }));
    e.child_if(pictured, picture).child(caption);
    e.role(Role::Radio)
        .label(label)
        .checked(on)
        .on_click(move || {
            if !on.peek() {
                app.set_setting("theme", &theme);
            }
        })
}

/// A tiny window in each mode; System is split down the middle.
fn preview(theme: &ThemeSetting) -> El {
    const LIGHT: f32 = 252.0;
    const DARK: f32 = 11.0;
    let e = col().radius(size::RADIUS_MD).clip().aspect(2.0);
    let whole = e.measured();
    let grey = |v: f32| {
        let v = v.round() as u32;
        rgb(v << 16 | v << 8 | v)
    };
    // A see-through colour, its last channel apart, on a grey.
    let over = |(most, last): (f32, f32), part: f32, ground: f32| {
        let mixed = |v: f32| (ground * (1.0 - part) + v * part).round() as u32;
        rgb(mixed(most) << 16 | mixed(most) << 8 | mixed(last))
    };
    let (light, dark) = match theme {
        ThemeSetting::Light => (true, false),
        ThemeSetting::Dark => (false, true),
        _ => (true, true),
    };
    // What a shade of this much comes to on either half. Split, CSS draws it by difference.
    let on_light = move |part: f32| {
        if dark {
            grey(LIGHT * (1.0 - part) + (LIGHT - 245.0).abs() * part)
        } else {
            over((24.0, 27.0), part, LIGHT)
        }
    };
    let on_dark = move |part: f32| {
        if light {
            grey(DARK * (1.0 - part) + (245.0 - DARK) * part)
        } else {
            over((245.0, 245.0), part, DARK)
        }
    };
    // `linear-gradient(105deg, …)` over the whole picture, seen from a piece of it.
    let split = move |part: f32, place: fn(f32, f32) -> Rect| {
        memo(move || {
            let (w, h) = whole.get();
            let own = place(w, h);
            if light != dark || w <= 0.0 {
                return Fill::from(if light { on_light(part) } else { on_dark(part) });
            }
            let (own_w, own_h) = (own.w.max(1.0), own.h.max(1.0));
            let at = |by: f32| {
                let (x, y) = (w / 2.0 + 0.965_926 * by, h / 2.0 + 0.258_819 * by);
                ((x - own.x) / own_w, (y - own.y) / own_h)
            };
            let (a, b) = (on_light(part), on_dark(part));
            Fill::linear(at(-50.0), at(50.0), &[(0.0, a), (0.5, a), (0.5, b), (1.0, b)])
        })
    };
    let piece = |round: f32, part: f32, place: fn(f32, f32) -> Rect| {
        let piece = col().radius(round).bg(split(part, place));
        effect(move || {
            let (w, h) = whole.get();
            let own = place(w, h);
            piece
                .pin(Some(own.x), Some(own.y), None, None)
                .size(own.w, own.h);
        });
        piece
    };
    hidden(e.bg(split(0.0, |w, h| Rect { x: 0.0, y: 0.0, w, h })).children([
        piece(3.0, 0.14, |w, _| Rect { x: 10.0, y: 8.0, w: (w - 20.0) * 0.4, h: 6.0 }),
        piece(2.0, 0.22, |w, _| Rect { x: 10.0, y: 20.0, w: (w - 20.0) * 0.8, h: 4.0 }),
        piece(2.0, 0.22, |w, _| Rect { x: 10.0, y: 30.0, w: (w - 20.0) * 0.55, h: 4.0 }),
        piece(size::RADIUS_XS, 0.16, |w, h| Rect { x: 10.0, y: h - 21.0, w: w - 20.0, h: 14.0 }),
        piece(size::RADIUS_XS - 1.0, 0.0, |w, h| Rect { x: 11.0, y: h - 20.0, w: w - 22.0, h: 12.0 }),
    ]))
}

// ---- Extras ----

/// The editors to pick from, one per name: the default, the others found here, and the one already chosen.
pub fn editor_options(
    editors: &[String],
    default: Option<&str>,
    chosen: &str,
) -> Vec<(String, String)> {
    let name = |command: &str| editor_name(command).unwrap_or_else(|| command.to_owned());
    let mut all: Vec<(String, String)> = vec![];
    if let Some(default) = default {
        all.push((String::new(), name(default)));
    }
    for command in editors {
        let name = name(command);
        if all.iter().all(|one| one.1 != name) {
            all.push((command.clone(), name));
        }
    }
    if !chosen.trim().is_empty() {
        let name = name(chosen);
        match all.iter_mut().find(|one| one.1 == name) {
            Some(one) => chosen.clone_into(&mut one.0),
            None => all.push((chosen.to_owned(), name)),
        }
    }
    all
}

/// A row of the extras. `button` is at its end.
fn extra(first: bool, icon: El, name: El, detail: Option<El>, button: El, narrow_button: bool) -> El {
    let narrow = narrow(400.0);
    let text = col().grow().min_w(0.0).child(name).children(detail);
    let icon = row()
        .center()
        .size(20.0, 20.0)
        .shrink(0.0)
        .child(hidden(icon.color(|| tokens().muted)));
    let button = if narrow_button {
        under(row().child(button), narrow)
    } else {
        button
    };
    let all = row()
        .align(Align::Center)
        .gap_xy(12.0, 12.0)
        .children([icon, text, button]);
    wrapping(all, text, narrow, if first { 56.0 } else { 55.0 })
}

fn extras_step(way: &Way) -> El {
    let app = way.app;
    let body = way.around.body;
    let muted = || tokens().muted;
    let name = |text: &str| words(text, Type::UI).color(|| tokens().foreground);

    let folder = {
        let (picking, failed) = (signal(false), signal(false));
        let added = signal(None::<String>);
        let names = memo(move || {
            app.projects.with(|all| {
                let here = all.iter().filter(|project| project.connection_id.is_none());
                here.map(|project| project.name.clone()).collect::<Vec<_>>()
            })
        });
        let latest = memo(move || added.get().or_else(|| names.with(|all| all.first().cloned())));
        let detail = status(row().wrap().align(Align::Center).gap_xy(4.0, 0.0)).dynamic(move || {
            let plain = |text: &str| vec![words(text, Type::META).color(muted)];
            if failed.get() {
                return plain("Couldn’t open that folder. Try again.");
            }
            let Some(latest) = latest.get() else {
                return plain("Agents can read and edit files here.");
            };
            let more = names.with(Vec::len);
            let which = if more > 1 {
                format!("{latest} and {} more", more - 1)
            } else {
                latest
            };
            let how = if added.with(Option::is_some) {
                "Added"
            } else {
                "Available"
            };
            vec![
                ready_mark(how),
                row()
                    .pad_each(8.0, 0.0, 0.0, 0.0)
                    .child(words(which, Type::META).color(muted)),
            ]
        });
        let button = Button::new(move || {
            if latest.with(Option::is_none) {
                "Choose folder…"
            } else {
                "Add another…"
            }
            .to_owned()
        })
        .size(Size::Sm)
        .disabled(picking)
        .on_click(move || {
            failed.set(false);
            picking.set(true);
            app.add_first_project().then(move |answer| {
                match answer {
                    Ok(Some(name)) => added.set(Some(name)),
                    Ok(None) => {}
                    Err(_) => failed.set(true),
                }
                picking.set(false);
            });
        })
        .el();
        extra(
            true,
            klein_look::icon(icons::FOLDER_PLUS, 20.0),
            name("Open a folder"),
            Some(detail),
            body.mind(button, Some(picking)),
            true,
        )
    };

    let import = extra(
        false,
        klein_look::icon(icons::DOWNLOAD, 20.0),
        name("Import past chats"),
        Some(words("From Claude Code or Codex.", Type::META).color(muted)),
        Button::new("Import…")
            .size(Size::Sm)
            .on_click(move || app.importing.set(Some(None)))
            .el(),
        true,
    );

    let chosen = memo(move || app.settings.with(|settings| settings.editor_command.clone()));
    let choices = memo(move || {
        app.editors.with(|editors| {
            app.default_editor
                .with(|default| editor_options(editors, default.as_deref(), &chosen.get()))
        })
    });
    let some = memo(move || !choices.with(Vec::is_empty));
    let editor = move || {
        let shown = memo(move || {
            let chosen = chosen.get();
            choices.with(|all| {
                let one = all.iter().find(|one| one.0 == chosen);
                one.map(|one| one.1.clone()).unwrap_or_default()
            })
        });
        let icon = row().swap(shown, move |name: String| {
            marks::editor_icon(&name, 20.0)
                .unwrap_or_else(|| klein_look::icon(icons::CODE_XML, 20.0))
                .color(muted)
        });
        col().children([
            line(),
            extra(
                false,
                icon,
                name("Code editor"),
                None,
                Select::new(
                    choices,
                    move || chosen.get(),
                    move |command: String| app.set_setting("editorCommand", command),
                )
                .label("Code editor")
                .el()
                .w(148.0)
                .shrink(0.0),
                false,
            ),
        ])
    };

    let terminal = {
        let (busy, message, failed) = (signal(false), signal(None::<String>), signal(false));
        let install = move || {
            busy.set(true);
            message.set(None);
            failed.set(false);
            app.install_cli().then(move |answer| {
                busy.set(false);
                failed.set(answer.is_err());
                message.set(Some(match answer {
                    Ok(answer) => answer.message,
                    Err(error) => error,
                }));
            });
        };
        let named = row().align(Align::Center).children([
            name("Open folders with").w(113.56).one_line().shrink(0.0),
            row()
                .shrink(0.0)
                .pad(6.0, 0.0)
                .h(18.5)
                .align(Align::Center)
                .radius(size::RADIUS_XS)
                .bg(|| tokens().well)
                .child(words("klein .", Type::CODE).color(|| tokens().foreground)),
        ]);
        let detail = words(
            move || {
                let usual = || "Setup may change your shell profile or PATH.".to_owned();
                message.get().unwrap_or_else(usual)
            },
            Type::META,
        )
        .color(move || {
            if failed.get() {
                tokens().rose
            } else {
                tokens().muted
            }
        });
        effect(move || {
            if failed.get() {
                alert(detail);
            } else {
                status(detail);
            }
        });
        let todo = memo(move || message.with(Option::is_none) || failed.get());
        let end = row().swap(todo, move |todo: bool| {
            if !todo {
                return ready_mark("Done");
            }
            let button = Button::new(move || {
                if failed.get() { "Retry" } else { "Add to PATH" }.to_owned()
            })
            .size(Size::Sm)
            .lead(move |ink| {
                row()
                    .visible(busy)
                    .child_if(busy, move || spinner(14.0).color(ink))
            })
            .disabled(busy)
            .on_click(install);
            body.mind(button.el(), Some(busy))
        });
        extra(
            false,
            klein_look::icon(icons::TERMINAL, 20.0),
            named,
            Some(detail),
            end,
            true,
        )
    };

    let list = col()
        .children([line(), folder, line(), import])
        .child_if(some, editor)
        .children([line(), terminal, line()]);
    let platform = app.platform;
    let hints = rich(move || {
        let t = tokens();
        Rich::new()
            .colored("Revisit setup with ", t.muted)
            .colored(
                &keys_for(&MenuCommand::Search, &platform.get()),
                t.foreground,
            )
            .colored(" → Show welcome.", t.muted)
    });
    col().children([
        step_head(
            signal("Extras, if you want them.".to_owned()),
            signal(
                "None of this is needed to chat. All of it is in Klein later.".to_owned(),
            ),
        ),
        rise(list, 0.035),
        rise(
            col()
                .pad_each(0.0, 20.0, 0.0, 0.0)
                .child(klein_look::Typed::typed(hints, Type::META)),
            0.07,
        ),
    ])
}
