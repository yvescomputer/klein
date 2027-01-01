//! `account-step.tsx`: the welcome's second step. The accounts people know, and what it takes to use each one here. Klein
//! runs an install or sign-in only after showing its command.

use hayai::*;
use klein_app::App;
use klein_kit::{
    Appearance, Button, CopyButton, Size, Variant, radio, spinner,
};
use klein_look::marks::brand_icon_in_color;
use klein_look::motion::{EASE, SLOW, eased};
use klein_look::{Type, icons, size, tokens, words};
use klein_model::account_standing::can_sign_in;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, provider_label};
use klein_model::time::now;
use klein_prose::{AnsiStyle, parse_ansi};
use klein_wire::{
    AgentSetupRequest, AgentSetupState, AgentSetupStateStatus, ProviderId, ProviderStatus,
    SetupAction,
};
use std::{cell::{Cell, RefCell}, collections::HashMap, rc::Rc};

use crate::accounts::{account_list, account_rows, switching_in_setup};
use crate::parts::{Body, alert, fold, hidden, line, peek, rise, status};
use crate::setup::{
    AGENT_SETUP, account_name, agent_confirmed, agent_ready, install_command, setup_command,
    sign_in_steps, source_of,
};

/// Coming back to Klein looks again, but not on every glance.
const FOCUS_MS: f64 = 3_000.0;

fn busy(state: Option<&AgentSetupState>) -> bool {
    state.is_some_and(|state| {
        matches!(
            state.status,
            AgentSetupStateStatus::Running | AgentSetupStateStatus::Checking
        )
    })
}

/// What detection found, plus what Claude Code and Antigravity say themselves about their sign-in, plus the setup step at
/// work.
#[derive(Clone, Copy)]
pub(crate) struct Accounts {
    pub app: App,
    /// `None` while Klein is still looking for the first time.
    pub list: Signal<Option<Vec<ProviderStatus>>>,
    pub setup: Signal<Option<AgentSetupState>>,
}

pub(crate) fn accounts(app: App) -> Accounts {
    // One that ended before the welcome was opened is no news in it.
    let old = Rc::new(Cell::new(!peek(app.agent_setup, |setup| busy(setup.as_ref()))));
    let setup = signal(None::<AgentSetupState>);
    effect(move || {
        let state = app.agent_setup.get();
        if !old.replace(false) || busy(state.as_ref()) {
            setup.set(state);
        }
    });

    let providers = memo(move || {
        app.providers
            .with(|all| all.get(LOCAL_CONNECTION_ID).cloned().flatten())
    });
    let known = signal(HashMap::<String, bool>::new());
    effect(move || {
        let Some(providers) = providers.get() else {
            return;
        };
        for status in providers.iter() {
            // Detection can't tell for these; they say when asked.
            let asked = matches!(
                status.provider,
                ProviderId::Claude | ProviderId::Antigravity
            );
            if !asked || !status.installed || status.authenticated.is_some() {
                continue;
            }
            let provider = status.provider.as_str().to_owned();
            app.agent_setup_signed_in(&status.provider).then(move |answer| {
                if let Ok(Some(answer)) = answer {
                    known.update(|known| _ = known.insert(provider, answer));
                }
            });
        }
    });

    // Set up in a terminal, or signed in on a page: back here, Klein looks by itself.
    let state = window_state(this_window());
    let front = memo(move || state.get().active);
    let (was, last) = (Cell::new(front.peek()), Cell::new(0.0));
    effect(move || {
        let active = front.get();
        if !was.replace(active) && active && !peek(setup, |setup| busy(setup.as_ref())) {
            let at = now();
            if at - last.get() >= FOCUS_MS {
                last.set(at);
                drop(untrack(|| app.recheck_agents()));
            }
        }
    });

    let list = memo(move || {
        let providers = providers.get()?;
        let known = known.get();
        let found = AGENT_SETUP.iter().filter_map(|recipe| {
            let mut status = providers
                .iter()
                .find(|status| status.provider == recipe.provider)?
                .clone();
            if status.installed && status.authenticated.is_none() {
                status.authenticated = known.get(status.provider.as_str()).copied();
            }
            Some(status)
        });
        Some(found.collect())
    });
    Accounts { app, list, setup }
}

impl Accounts {
    /// The provider whose step is at work.
    fn working(self) -> Option<ProviderId> {
        self.setup.with(|setup| {
            setup
                .as_ref()
                .filter(|setup| busy(Some(setup)))
                .map(|setup| setup.provider.clone())
        })
    }
}

/// The button to go on with, `[data-next]`, of the step that is open.
pub(crate) type Next = Rc<RefCell<Option<(El, Signal<bool>)>>>;

/// What the step shares with the welcome around it.
#[derive(Clone)]
pub(crate) struct Around {
    pub accounts: Accounts,
    /// The accounts a first chat may start with.
    pub startable: Signal<Vec<ProviderStatus>>,
    /// The account the first chat starts with; none when this leads back to a chat that has one.
    pub chosen: Signal<Option<ProviderId>>,
    pub picked: Signal<Option<ProviderId>>,
    pub body: Body,
    pub next: Next,
}

pub(crate) fn account_step(
    around: Around,
    head: impl Fn(Signal<String>, Signal<String>) -> El,
) -> El {
    let Around {
        accounts,
        startable,
        chosen,
        body,
        ..
    } = around.clone();
    let app = accounts.app;
    let order: Vec<ProviderId> = AGENT_SETUP
        .iter()
        .map(|recipe| recipe.provider.clone())
        .collect();
    app.load_standings(&order);
    let several = memo(move || app.several_accounts(&order));
    let (checking, failed) = (signal(false), signal(false));
    // `None` follows the suggestion, `Some(None)` means the person closed it.
    let choice = signal(None::<Option<ProviderId>>);
    let ready = memo(move || startable.with(|all| all.iter().any(agent_confirmed)));
    let working = memo(move || accounts.working());
    // Nothing ready: the one that only needs signing in is the shortest way.
    let suggested = move || {
        if ready.get() {
            return None;
        }
        accounts.list.with(|list| {
            list.as_ref()?
                .iter()
                .find(|status| status.installed && !agent_ready(status))
                .map(|status| status.provider.clone())
        })
    };
    let open = memo(move || {
        working
            .get()
            .or_else(|| choice.get().unwrap_or_else(suggested))
    });
    let found = move || {
        if checking.get() || accounts.list.with(Option::is_none) {
            return "Looking for accounts on this computer…".to_owned();
        }
        if failed.get() || accounts.list.with(|list| list.as_ref().is_none_or(Vec::is_empty)) {
            return "Couldn’t check your accounts. Try again or set up later.".to_owned();
        }
        let names = startable.with(|all| {
            let names: Vec<&str> = all
                .iter()
                .map(|status| account_name(&status.provider))
                .collect();
            names.join(", ")
        });
        if ready.get() {
            format!("Signed in to {names}.")
        } else if names.is_empty() {
            "No account is signed in on this computer yet.".to_owned()
        } else {
            format!("{names}: installed. Klein can’t confirm the sign-in until you chat.")
        }
    };
    let looking = memo(move || checking.get() || accounts.list.with(Option::is_none));
    let held = memo(move || checking.get() || working.with(Option::is_some));
    let muted = || tokens().muted;
    let check = Button::new("Check again")
        .size(Size::Sm)
        .icon(icons::REFRESH_CW, 14.0)
        .disabled(held)
        .on_click(move || {
            checking.set(true);
            failed.set(false);
            app.recheck_agents().then(move |done| {
                failed.set(done.is_err());
                checking.set(false);
            });
        })
        .el();
    let title = memo(move || {
        if ready.get() {
            "You’re ready to chat."
        } else {
            "Which account do you use?"
        }
        .to_owned()
    });
    let about = memo(move || {
        match (ready.get(), chosen.with(Option::is_none)) {
            (false, _) => "Pick one to start. You can add others at any time.",
            (true, true) => "Go back, or connect another account.",
            (true, false) => "Start now, or connect another account.",
        }
        .to_owned()
    });
    let radios = Rc::new(Cell::new(false));
    let list = col().children([
        line(),
        row()
            .align(Align::Center)
            .gap(12.0)
            .min_h(48.0)
            .pad(0.0, 8.0)
            .children([
                status(row().align(Align::Center).gap(8.0).grow().min_w(0.0))
                    .child_if(looking, move || spinner(16.0).color(muted))
                    .child(words(found, Type::UI).color(muted).shrink(1.0)),
                body.mind(check, Some(held)),
            ]),
        col().each(
            move || {
                let list = accounts.list.get().unwrap_or_default();
                list.into_iter().enumerate().collect::<Vec<_>>()
            },
            |(_, status)| status.provider.as_str().to_owned(),
            move |entry| {
                account_row(Row {
                    around: around.clone(),
                    provider: peek(entry, |entry| entry.1.provider.clone()),
                    at: peek(entry, |entry| entry.0),
                    status: memo(move || entry.with(|entry| entry.1.clone())),
                    several,
                    open,
                    choice,
                    ready,
                    working,
                    radios: radios.clone(),
                })
            },
        ),
        line(),
    ]);
    col().children([head(title, about), rise(list, 0.035)])
}

/// Accounts show the mark of who they are with, not that of the program that uses them.
fn account_brand(provider: &ProviderId) -> &str {
    match provider {
        ProviderId::Codex => "openai",
        ProviderId::Antigravity => "gemini",
        other => other.as_str(),
    }
}

struct Row {
    around: Around,
    provider: ProviderId,
    at: usize,
    status: Signal<ProviderStatus>,
    /// Who has more than one account: asked there what happens once one is used up. It goes for every provider, and is
    /// asked once.
    several: Signal<Option<ProviderId>>,
    open: Signal<Option<ProviderId>>,
    choice: Signal<Option<Option<ProviderId>>>,
    /// Connecting one is the thing to do next; once one is ready, chatting is.
    ready: Signal<bool>,
    working: Signal<Option<ProviderId>>,
    /// A radio was just chosen with the keyboard on it, which goes along to the one chosen.
    radios: Rc<Cell<bool>>,
}

fn account_row(own: Row) -> El {
    let Row {
        around,
        provider,
        at,
        status,
        several,
        open,
        choice,
        ready,
        working,
        radios,
    } = own;
    let Around {
        accounts,
        startable,
        chosen,
        picked,
        body,
        ..
    } = around.clone();
    let app = accounts.app;
    let account = account_name(&provider).to_owned();
    let confirmed = memo(move || status.with(agent_confirmed));
    let open = {
        let provider = provider.clone();
        memo(move || open.with(|open| open.as_ref() == Some(&provider)) && !confirmed.get())
    };
    let more = {
        let provider = provider.clone();
        memo(move || confirmed.get() && can_sign_in(&provider))
    };
    let list = account_list(app, provider.clone(), move || more.get());
    let adding = {
        let list = list.clone();
        memo(move || list.here().is_some())
    };
    // One account is the row itself. From the second on, or while one is added, they are listed.
    let listed = {
        let list = list.clone();
        memo(move || {
            more.get()
                && (list.known().is_some_and(|known| known.len() > 1)
                    || list.error.with(Option::is_some)
                    || adding.get())
        })
    };
    // One choice is no choice: the button below already names it.
    let choosable = {
        let provider = provider.clone();
        memo(move || {
            chosen.with(Option::is_some)
                && startable.with(|all| {
                    all.len() > 1 && all.iter().any(|status| status.provider == provider)
                })
        })
    };
    let is_chosen = {
        let provider = provider.clone();
        memo(move || chosen.with(|chosen| chosen.as_ref() == Some(&provider)))
    };

    let brand = brand_icon_in_color(account_brand(&provider), 20.0).map(|brand| hidden(brand.color(|| tokens().muted)));
    let narrow = narrow(400.0);
    let text = col()
        .grow()
        .min_w(0.0)
        .children([
            words(account.clone(), Type::UI).color(|| tokens().foreground),
            detail(&account, status),
        ]);
    let head = row()
        .align(Align::Center)
        .gap_xy(12.0, 12.0)
        .children([
            row().center().size(20.0, 20.0).shrink(0.0).children(brand),
            text,
        ]);
    let held = memo(move || working.with(Option::is_some));
    let toggle = {
        let (account, provider) = (account.clone(), provider.clone());
        move |showing: bool| {
            let (named, provider) = (account.clone(), provider.clone());
            let name = move || {
                if open.get() {
                    format!("Hide {named} setup")
                } else if status.with(|status| status.installed) {
                    format!("Sign in to {named}")
                } else {
                    format!("Set up {named}")
                }
            };
            let button = Button::new(move || {
                match (open.get(), status.with(|status| status.installed)) {
                    (true, _) => "Hide",
                    (false, true) => "Sign in",
                    (false, false) => "Set up",
                }
                .to_owned()
            })
            .size(Size::Sm)
            .variant(if showing {
                Variant::Ghost
            } else {
                Variant::Secondary
            })
            .name(name)
            .expanded(open)
            // The step at work stays in view, and only one runs at a time.
            .disabled(held)
            .on_click(move || {
                let close = open.peek();
                choice.set(Some((!close).then(|| provider.clone())));
            });
            body.mind(button.el(), Some(held))
        }
    };
    let whole_head = wrapping(head, text, narrow, 56.0);
    let unsure = memo(move || !confirmed.get());
    // Both looks are one button to who uses the keyboard.
    let on_toggle = Rc::new(Cell::new(false));
    head.child(
        under(row(), narrow).visible(unsure).child_if(unsure, {
            move || {
                let (toggle, on_toggle) = (toggle.clone(), on_toggle.clone());
                row().swap(open, move |showing| {
                    let button = toggle(showing);
                    if on_toggle.get() {
                        button.focus();
                    }
                    let on_toggle = on_toggle.clone();
                    button.on_focus(move |has| on_toggle.set(has))
                })
            }
        }),
    );
    let can_add = memo(move || more.get() && !adding.get());
    head.child(under(row(), narrow).visible(can_add).child_if(can_add, {
        let (list, account) = (list.clone(), account.clone());
        move || {
            let list = list.clone();
            let off = memo(move || {
                app.account_sign_in.with(Option::is_some) || working.with(Option::is_some)
            });
            let button = Button::new("Add another")
                .size(Size::Sm)
                .variant(Variant::Ghost)
                .icon(icons::PLUS, 14.0)
                .name(format!("Add another {account} account"))
                .disabled(off)
                .on_click(move || list.start(None))
                .el();
            body.mind(button, Some(off))
        }
    }));
    head.child(row().shrink(0.0).visible(choosable).child_if(choosable, {
        let (account, provider) = (account.clone(), provider.clone());
        move || {
            let (account, provider, radios) = (account.clone(), provider.clone(), radios.clone());
            // Tab stops only at the one chosen, and the arrows choose: which of the two it is, is settled when it is made.
            row().swap(is_chosen, move |on| {
                let (provider, keyboard) = (provider.clone(), radios.clone());
                let pick = {
                    let (provider, keyboard) = (provider.clone(), keyboard.clone());
                    move || {
                        keyboard.set(true);
                        picked.set(Some(provider.clone()));
                    }
                };
                let one = radio(on, false, pick).label(format!("Start with {account}"));
                if on {
                    if keyboard.take() {
                        one.focus();
                    }
                } else {
                    one.skip_tab();
                }
                one.on_event(move |event| {
                    let Event::Key(key) = event else {
                        return false;
                    };
                    let by = match key.key {
                        Key::Down | Key::Right => 1,
                        Key::Up | Key::Left => peek(startable, Vec::len) - 1,
                        _ => return false,
                    };
                    if key.down && key.mods == Mods::default() {
                        let to = peek(startable, |all| {
                            let at = all.iter().position(|status| status.provider == provider)?;
                            Some(all[(at + by) % all.len()].provider.clone())
                        });
                        keyboard.set(true);
                        picked.set(to);
                    }
                    true
                })
            })
        }
    }));

    let switching = {
        let provider = provider.clone();
        memo(move || several.with(|several| several.as_ref() == Some(&provider)))
    };
    let rows = list;
    let agent = col().children([line(), whole_head]);
    agent.child_if(listed, move || {
        col()
            .pad_each(32.0, 0.0, 0.0, 8.0)
            .child(account_rows(&rows))
    });
    agent.child_if(switching, move || {
        // It starts inside the room that is free under the accounts.
        let row = switching_in_setup(app);
        let (tall, place) = (row.measured(), col());
        place
            .h(move || Len::Px(tall.get().1))
            .child(row.pin(Some(32.0), Some(-8.0), Some(0.0), None))
    });
    agent.child(unfolding(open, unsure, move || {
        setup_steps(&around, status, ready)
    }));
    rise(agent, 0.05 + at as f32 * 0.025)
}

/// Whether the window is at most this wide.
pub(crate) fn narrow(wide: f32) -> Signal<bool> {
    let window = window_size(this_window());
    memo(move || window.get().0 <= wide)
}

/// In the narrowest window what a row does comes under its words.
pub(crate) fn wrapping(head: El, text: El, narrow: Signal<bool>, high: f32) -> El {
    let wide = head.measured();
    head.wrap();
    effect(move || {
        // Wide, they share one line whatever the words would like.
        let (all, narrow) = (wide.get().0, narrow.get());
        if narrow {
            text.w((all - 36.0).max(0.0)).shrink(0.0);
        } else {
            text.w(0.0).shrink(1.0);
        }
    });
    // Lines that may wrap are not centred in more height than they need, so that height is around them.
    col()
        .justify(Justify::Center)
        .min_h(high)
        .pad(0.0, 8.0)
        .child(head)
}
/// The button of such a row.
pub(crate) fn under(button: El, narrow: Signal<bool>) -> El {
    effect(move || _ = button.pad_each(if narrow.get() { 32.0 } else { 0.0 }, 0.0, 0.0, 0.0));
    button.shrink(0.0)
}

fn detail(account: &str, status: Signal<ProviderStatus>) -> El {
    let account = account.to_owned();
    let muted = || tokens().muted;
    row()
        .wrap()
        .align(Align::Center)
        .gap_xy(4.0, 0.0)
        .dynamic(move || {
            let status = status.get();
            let agent = provider_label(&status.provider).to_owned();
            if !agent_confirmed(&status) {
                let stands = match (status.installed, status.authenticated) {
                    (false, _) => "Not installed",
                    (true, Some(false)) => "Installed, needs sign-in",
                    (true, _) => "Installed, sign-in not confirmed",
                };
                let stands = words(stands, Type::META).color(muted);
                if agent == account {
                    return vec![stands];
                }
                let agent = words(agent, Type::META).color(muted);
                return vec![row().wrap().gap_xy(8.0, 0.0).children([agent, stands])];
            }
            // What follows keeps the room that stands for its dot.
            let after = |fact: String| {
                row()
                    .pad_each(8.0, 0.0, 0.0, 0.0)
                    .child(words(fact, Type::META).color(muted))
            };
            let version = status
                .version
                .as_deref()
                .map(|version| format!(" {}", version.strip_prefix('v').unwrap_or(version)))
                .unwrap_or_default();
            let mut all = vec![ready_mark("Signed in"), after(format!("{agent}{version}"))];
            if let Some(method) = status
                .auth_method
                .filter(|method| method.to_lowercase() != account.to_lowercase())
            {
                all.push(after(method));
            }
            all
        })
}

/// A tick and a word in green.
pub(crate) fn ready_mark(word: &str) -> El {
    let green = || tokens().green;
    row().align(Align::Center).gap(6.0).children([
        klein_look::icon(icons::CHECK, 14.0)
            .color(green)
            .shrink(0.0),
        words(word, Type::META).color(green),
    ])
}

/// Grows open from no height. What goes takes no time: it is gone at once, as in React.
fn unfolding(
    open: Signal<bool>,
    there: Signal<bool>,
    build: impl Fn() -> El + 'static,
) -> El {
    let part = eased(move || if open.get() { 1.0 } else { 0.0 }, SLOW, EASE);
    let inner = col().child_if(memo(move || open.get() && there.get()), build);
    let tall = inner.measured();
    col()
        .h(move || Len::Px(tall.get().1 * part.get()))
        .child(
            col()
                .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .clip()
                .child(inner.shrink(0.0)),
        )
}

// ---- What it takes ----

fn step_text(text: String) -> El {
    col()
        .pad_each(0.0, 2.0, 0.0, 0.0)
        .child(words(text, Type::UI).color(|| tokens().muted))
}

fn setup_steps(around: &Around, status: Signal<ProviderStatus>, ready: Signal<bool>) -> El {
    // Another command, or the next step, is another page of it.
    let around = around.clone();
    col().swap(
        memo(move || {
            let status = status.get();
            (
                status.installed,
                status.path.unwrap_or_default(),
                status.version.unwrap_or_default(),
            )
        }),
        move |_: (bool, String, String)| steps(&around, &status.peek(), ready),
    )
}

fn steps(around: &Around, status: &ProviderStatus, ready: Signal<bool>) -> El {
    let app = around.accounts.app;
    let provider = status.provider.clone();
    let account = account_name(&provider).to_owned();
    let agent = provider_label(&provider).to_owned();
    let platform = app.platform.peek();
    let installed = status.installed;
    let install = install_command(&provider, &platform);
    let sign_in = sign_in_steps(status);
    let in_browser = setup_command(&SetupAction::SignIn, status, &platform);
    let site = source_of(install);
    let list = col().gap(16.0).pad_each(0.0, 4.0, 0.0, 0.0).role(Role::List);
    if !installed {
        let how = if agent == account {
            format!("Klein runs this command on your computer. It downloads {agent} from {site}.")
        } else {
            format!(
                "Klein reaches {account} through {agent}. It runs this command on your computer, which downloads {agent} from {site}."
            )
        };
        let label = format!("Install {agent}");
        list.child(step(
            Some(1),
            &label,
            true,
            vec![
                step_text(how),
                setup_run(around, &provider, SetupAction::Install, install, &label, ready),
            ],
        ));
    }
    let how = if in_browser.is_none() {
        let then = if sign_in.len() > 1 {
            ", then enter the second line inside it"
        } else {
            ""
        };
        format!(
            "{agent} signs you in from a terminal. Run this there{then}. Klein looks again when you come back."
        )
    } else {
        format!(
            "Opens {account}’s own sign-in page in your browser. Klein never sees your password."
        )
    };
    let mut body = vec![step_text(how)];
    if installed {
        body.push(match in_browser {
            None => commands(sign_in),
            Some(command) => setup_run(
                around,
                &provider,
                SetupAction::SignIn,
                command,
                "Sign in",
                ready,
            ),
        });
    }
    list.child(step(
        (!installed).then_some(2),
        &format!("Sign in to {account}"),
        installed,
        body,
    ));

    let all = col().pad_each(0.0, 0.0, 0.0, 16.0).child(list);
    let indent = narrow(560.0);
    effect(move || _ = all.pad_each(if indent.get() { 0.0 } else { 32.0 }, 0.0, 0.0, 16.0));
    if !installed || in_browser.is_some() {
        let which = if installed || sign_in.is_empty() {
            "this"
        } else {
            "these in order"
        };
        let what = format!("Run {which}. Klein looks again when you come back to this window.");
        let mut all_steps: Vec<&'static str> = if installed { vec![] } else { vec![install] };
        all_steps.extend(sign_in);
        all.child(
            col()
                .pad_each(0.0, 8.0, 0.0, 0.0)
                .child(fold("Use a terminal instead", move || {
                    col().gap(8.0).children([step_text(what.clone()), commands(&all_steps)])
                })),
        );
    }
    all
}

fn step(n: Option<u32>, title: &str, current: bool, body: Vec<El>) -> El {
    let ink = move || {
        if current {
            tokens().foreground
        } else {
            tokens().muted
        }
    };
    let item = row().align(Align::Start).gap(12.0).role(Role::ListItem);
    if let Some(n) = n {
        let number = words(n.to_string(), Type::UI.tabular()).color(ink);
        item.child(hidden(
            row().center().size(20.0, 20.0).shrink(0.0).child(number),
        ));
    }
    if current {
        item.semantics(|says| says.value = Some("current step".to_owned()));
    }
    item.child(
        col()
            .grow()
            .min_w(0.0)
            .child(words(title, Type::UI).color(ink))
            .children(body),
    )
}

/// One fixed command: what it is, the button that runs exactly that, and how it goes.
fn setup_run(
    around: &Around,
    provider: &ProviderId,
    action: SetupAction,
    command: &'static str,
    label: &str,
    ready: Signal<bool>,
) -> El {
    let Around {
        accounts,
        body,
        next,
        ..
    } = around.clone();
    let app = accounts.app;
    let (asked, refused) = (signal(false), signal(None::<String>));
    let state = {
        let (provider, action) = (provider.clone(), action.clone());
        memo(move || {
            accounts.setup.with(|setup| {
                setup
                    .clone()
                    .filter(|setup| setup.provider == provider && setup.action == action)
            })
        })
    };
    let running = memo(move || asked.get() || state.with(|state| busy(state.as_ref())));
    let error = memo(move || {
        refused.get().or_else(|| {
            state.with(|state| {
                let state = state.as_ref()?;
                (state.status == AgentSetupStateStatus::Failed)
                    .then(|| state.error.clone())
                    .flatten()
            })
        })
    });
    let output = memo(move || {
        state.with(|state| {
            state.as_ref().map_or_else(String::new, |state| {
                let (parts, _) = parse_ansi(&state.output, AnsiStyle::default());
                let text: String = parts.into_iter().map(|part| part.text).collect();
                text.trim().to_owned()
            })
        })
    });
    let run = {
        let request = AgentSetupRequest {
            provider: provider.clone(),
            action: action.clone(),
            command: command.to_owned(),
        };
        move || {
            asked.set(true);
            refused.set(None);
            app.agent_setup_start(&request).then(move |started| {
                asked.set(false);
                refused.set(started.err());
            });
        }
    };
    // The keyboard goes on with what comes in the place of the button just pressed.
    let to_go_on = move |button: El, off: Signal<bool>| {
        let next = next.clone();
        *next.borrow_mut() = Some((button, off));
        on_cleanup(move || {
            // What takes its place is there before it goes.
            _ = next.borrow_mut().take_if(|now| now.0 == button);
        });
        body.mind(button, Some(off))
    };
    let muted = || tokens().muted;
    let is = move |status: AgentSetupStateStatus| {
        state.with(|state| state.as_ref().is_some_and(|state| state.status == status))
    };
    let install = action == SetupAction::Install;
    let go_on = to_go_on.clone();
    let at_work = move || {
        let doing = move || {
            if is(AgentSetupStateStatus::Checking) {
                "Checking…"
            } else if install {
                "Installing…"
            } else {
                "Finish in your browser."
            }
            .to_owned()
        };
        let page = memo(move || state.with(|state| state.as_ref()?.url.clone()));
        let off = memo(move || !is(AgentSetupStateStatus::Running));
        let stop = Button::new("Stop")
            .size(Size::Sm)
            .variant(Variant::Ghost)
            .disabled(off)
            .on_click(move || drop(app.agent_setup_stop()))
            .el();
        row()
            .wrap()
            .align(Align::Center)
            .gap_xy(8.0, 8.0)
            .children([
                status(row().align(Align::Center).gap(8.0)).children([
                    spinner(14.0).color(muted),
                    words(doing, Type::UI).color(muted),
                ]),
                row()
                    .visible(memo(move || page.with(Option::is_some)))
                    .swap(page, |page: Option<String>| {
                        page.map_or_else(row, |page| {
                            Button::new("Open sign-in page")
                                .size(Size::Sm)
                                .trail(|ink| {
                                    klein_look::icon(icons::EXTERNAL_LINK, 14.0).color(ink)
                                })
                                .link_to(page)
                                .el()
                        })
                    }),
                go_on(stop, off),
            ])
    };
    let label = label.to_owned();
    let to_run = move || {
        let (label, run, to_go_on) = (label.clone(), run.clone(), to_go_on.clone());
        let never = signal(false);
        let stopped = memo(move || {
            error.with(Option::is_none) && is(AgentSetupStateStatus::Stopped)
        });
        let wrong = memo(move || error.with(Option::is_some));
        row()
            .wrap()
            .align(Align::Center)
            .gap_xy(8.0, 8.0)
            .child(row().swap(ready, move |ready| {
                let (label, run) = (label.clone(), run.clone());
                let button = Button::new(move || {
                    if error.with(Option::is_none) {
                        label.clone()
                    } else {
                        "Try again".to_owned()
                    }
                })
                .size(Size::Sm)
                .variant(if ready {
                    Variant::Secondary
                } else {
                    Variant::Primary
                })
                .on_click(run)
                .el();
                to_go_on(button, never)
            }))
            .child(
                alert(row())
                    .grow()
                    .min_w(0.0)
                    .visible(wrong)
                    .child(
                        words(move || error.get().unwrap_or_default(), Type::UI)
                            .color(|| tokens().rose)
                            .shrink(1.0),
                    ),
            )
            .child(
                status(row())
                    .visible(stopped)
                    .child(words("Stopped.", Type::UI).color(muted)),
            )
    };
    let shown = memo(move || output.with(|output| !output.is_empty()));
    col().pad_each(0.0, 8.0, 0.0, 0.0).children([
        command_block(command, false),
        col()
            .pad_each(0.0, 8.0, 0.0, 0.0)
            .min_h(34.0)
            .swap(running, move |running| {
                if running { at_work() } else { to_run() }
            }),
        col().child_if(shown, move || {
            fold("Show output", move || {
                let text = words(output, Type::CODE)
                    .color(|| tokens().foreground)
                    .selectable();
                col()
                    .max_h(160.0)
                    .scroll()
                    .focusable()
                    .label(format!("Output of {command}"))
                    .pad(12.0, 8.0)
                    .radius(size::RADIUS_MD)
                    .bg(|| tokens().well)
                    .child(text.shrink(0.0))
            })
        }),
    ])
}

fn commands(all: &[&'static str]) -> El {
    col()
        .gap(6.0)
        .children(all.iter().map(|command| command_block(command, true)))
}

fn command_block(command: &'static str, copy: bool) -> El {
    let failed = signal(false);
    let prompt = if command.starts_with('/') { "›" } else { "$" };
    // Chromium gives `<code>` its own font, the system's.
    let text = words(command, Type::CODE)
        .family(Font::MONO)
        .color(|| tokens().foreground)
        .selectable()
        .grow()
        .min_w(0.0);
    let block = row()
        .align(Align::Center)
        .gap(8.0)
        .max_w(520.0)
        .radius(size::RADIUS_MD)
        .bg(|| tokens().well)
        .children([
            hidden(words(prompt, Type::CODE).color(|| tokens().muted).shrink(0.0)),
            text,
        ]);
    if copy {
        block.pad_each(12.0, 4.0, 4.0, 4.0).child(
            CopyButton::new("Copy", move || Some(command.to_owned()))
                .appearance(Appearance::Both)
                .variant(Variant::Ghost)
                .size(Size::Sm)
                .name(format!("Copy {command}"))
                .on_result(move |copied| failed.set(!copied))
                .el()
                .shrink(0.0),
        );
    } else {
        block.pad(12.0, 8.0);
    }
    col().child(block).child_if(failed, || {
        alert(words(
            "Couldn’t copy. Select the command and copy it manually.",
            Type::UI,
        ))
        .color(|| tokens().foreground)
    })
}
