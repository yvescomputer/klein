//! `provider-accounts.tsx`: the accounts of a provider, which of them is in use, and a sign-in on its way. Settings and
//! the welcome show the same rows.

use hayai::*;
use klein_app::{App, Ask};
use klein_kit::{
    Button, ConfirmDialog, Entry, MenuButton, MenuItem, Segment, SettingsRow, Size, TextField,
    Variant, segmented, spinner,
};
use klein_look::{Type, icons, tokens, words};
use klein_model::account_standing::{
    ACCOUNT_LABELS, OWN_ACCOUNT, account_in_use, can_sign_in, held_up, is_unfinished,
};
use klein_wire::{
    AccountSignIn, AccountSignInStatus, AccountSwitching, ProviderAccountChange,
    ProviderAccountStatus, ProviderId,
};
use std::{cell::Cell, rc::Rc, time::Duration};

use crate::parts::{alert, line, status};
use crate::setup::account_name;

// ---- What happens once an account is used up ----

fn switching_hint(switching: &AccountSwitching) -> &'static str {
    match switching {
        AccountSwitching::Manual => "When one is used up, the chat stops and asks you.",
        _ => "When one is used up, Klein goes on with the next and says so in the chat.",
    }
}

/// For the search in Settings.
pub fn accounts_search() -> String {
    let (automatic, manual) = (&AccountSwitching::Automatic, &AccountSwitching::Manual);
    format!(
        "Switching accounts Automatic {} Manual {}",
        switching_hint(automatic),
        switching_hint(manual)
    )
}

/// What happens once an account is used up, for Settings. Nothing until it is known.
pub fn switching_row(app: App) -> El {
    switching(app, |control, hint| SettingsRow::new("Switching accounts").hint(hint).el(control))
}

/// The same in the setup, once there are two: closer, and the control has a column of its own.
pub(crate) fn switching_in_setup(app: App) -> El {
    switching(app, |control, hint| {
        let title = words("Switching accounts", Type::UI).color(|| tokens().foreground);
        control.labelled_by(title).describe(hint);
        let hint = words(hint, Type::META.line(20.0)).color(|| tokens().muted);
        row()
            .align(Align::Center)
            .gap(16.0)
            .pad(0.0, 5.0)
            .children([
                col().grow().w(0.0).gap(1.0).children([title, hint]),
                row().justify(Justify::End).min_w(220.0).shrink(0.0).child(control),
            ])
    })
}

fn switching(app: App, row: impl Fn(El, Signal<String>) -> El + 'static) -> El {
    // It is the same for every provider.
    app.load_standing(&ProviderId::Claude);
    let chosen = signal(None::<AccountSwitching>);
    let value = memo(move || {
        chosen.get().or_else(|| {
            app.standing(&ProviderId::Claude)
                .map(|all| all.switching.clone())
        })
    });
    let now = move || value.get().unwrap_or(AccountSwitching::Automatic);
    col().child_if(
        memo(move || value.get().is_some()),
        move || {
            let options = [
                Segment::new(AccountSwitching::Automatic, "Automatic"),
                Segment::new(AccountSwitching::Manual, "Manual"),
            ];
            let control = segmented(options, now, false, move |next: AccountSwitching| {
                chosen.set(Some(next.clone()));
                app.accounts_set_switching(&next).then(move |saved| {
                    if saved.is_err() {
                        chosen.set(None);
                    }
                });
            });
            row(control, memo(move || switching_hint(&now()).to_owned()))
        },
    )
}

// ---- The list ----

/// The accounts of one provider, read again whenever something may have changed.
#[derive(Clone)]
pub struct AccountList {
    app: App,
    provider: ProviderId,
    /// `None` until they are first read.
    pub accounts: Signal<Option<Vec<ProviderAccountStatus>>>,
    pub error: Signal<Option<String>>,
    /// The account whose label is being written.
    naming: Signal<Option<String>>,
    latest: Rc<Cell<u32>>,
    /// Once the element is no more, an answer that is still on its way is for nobody.
    gone: Rc<Cell<bool>>,
}

/// Belongs to the element it is called for. Asks nothing while it isn't `enabled`.
pub fn account_list(
    app: App,
    provider: ProviderId,
    enabled: impl Fn() -> bool + 'static,
) -> AccountList {
    let list = AccountList {
        app,
        provider,
        accounts: signal(None),
        error: signal(None),
        naming: signal(None),
        latest: Rc::default(),
        gone: Rc::default(),
    };
    let gone = list.gone.clone();
    on_cleanup(move || gone.set(true));
    let (own, enabled) = (list.clone(), memo(enabled));
    // One may have been signed in, or used up, while the window was away.
    let front = window_state(this_window());
    let front = memo(move || front.get().active);
    let was = Cell::new(None::<(bool, u64)>);
    effect(move || {
        let (active, changed) = (front.get(), app.accounts_changed.get());
        if !enabled.get() {
            was.set(None);
            return;
        }
        let before = was.replace(Some((active, changed)));
        if before.is_none_or(|(before, count)| (active && !before) || count != changed) {
            let own = own.clone();
            untrack(|| own.look());
        }
    });
    list
}

impl AccountList {
    /// The finished ones.
    pub fn known(&self) -> Option<Vec<ProviderAccountStatus>> {
        self.accounts.with(|all| {
            all.as_ref().map(|all| {
                all.iter()
                    .filter(|account| !is_unfinished(account))
                    .cloned()
                    .collect()
            })
        })
    }

    fn look(&self) {
        let list = self.clone();
        self.load(move |failure| list.error.set(Some(failure)));
    }

    fn load(&self, failed: impl FnOnce(String) + 'static) {
        let turn = self.latest.get() + 1;
        self.latest.set(turn);
        let (latest, accounts, gone) = (self.latest.clone(), self.accounts, self.gone.clone());
        self.app
            .accounts_list(&self.provider)
            .then(move |found| match found {
                _ if gone.get() => {}
                Ok(found) if latest.get() == turn => accounts.set(Some(found)),
                Ok(_) => {}
                Err(failure) => failed(failure),
            });
    }

    /// Does this, then reads the list again.
    fn change<T: 'static>(&self, work: Ask<T>, done: impl FnOnce(T) + 'static) {
        self.error.set(None);
        let list = self.clone();
        work.then(move |answer| match answer {
            _ if list.gone.get() => {}
            Ok(answer) => {
                done(answer);
                list.look();
            }
            Err(failure) => list.error.set(Some(failure)),
        });
    }

    /// Adds one more account, or signs in again to the one named.
    pub fn start(&self, id: Option<&str>) {
        let (naming, fresh) = (self.naming, id.is_none());
        self.change(self.app.accounts_sign_in(&self.provider, id), move |account| {
            if let Some(account) = account.filter(|_| fresh) {
                naming.set(Some(account.id));
            }
        });
    }

    fn write(&self, id: &str, change: &ProviderAccountChange) {
        self.change(self.app.accounts_change(&self.provider, id, change), |()| ());
    }

    fn signing_in(&self) -> Option<AccountSignIn> {
        self.app.account_sign_in.get()
    }

    /// The sign-in on its way, if it is for this provider.
    pub fn here(&self) -> Option<AccountSignIn> {
        self.signing_in()
            .filter(|sign_in| sign_in.provider == self.provider)
    }
}

/// A provider's accounts in the order Klein uses them, and a sign-in on its way.
pub fn account_rows(list: &AccountList) -> El {
    let app = list.app;
    app.load_standing(&list.provider);
    let shown = {
        let list = list.clone();
        memo(move || list.known())
    };
    let switching = {
        let provider = list.provider.clone();
        memo(move || {
            app.standing(&provider)
                .map_or(AccountSwitching::Automatic, |all| all.switching.clone())
        })
    };
    let using = memo(move || {
        let accounts = shown.get().unwrap_or_default();
        account_in_use(&accounts, app.now.get(), &switching.get()).map(|one| one.id.clone())
    });
    let here = {
        let list = list.clone();
        memo(move || list.here())
    };
    let name = format!("{} accounts", account_name(&list.provider));
    let all = Shown {
        alone: memo(move || shown.with(|all| all.as_ref().map_or(0, Vec::len)) < 2),
        using,
        switching,
        labels: shown,
    };
    let rows = list.clone();
    let error = list.error;
    col().children([
        col()
            .role(Role::List)
            .label(name)
            .visible(memo(move || shown.with(Option::is_some)))
            .each(
                move || shown.get().unwrap_or_default(),
                |account| account.id.clone(),
                move |account| account_row(&rows, all, account),
            ),
        col().child_if(memo(move || here.with(Option::is_some)), move || {
            progress(app, here)
        }),
        col().child_if(
            memo(move || here.with(Option::is_none) && error.with(Option::is_some)),
            move || {
                alert(
                    words(move || error.get().unwrap_or_default(), Type::UI)
                        .color(|| tokens().rose),
                )
                .pad(0.0, 8.0)
            },
        ),
    ])
}

/// What a row has to know of the others.
#[derive(Clone, Copy)]
struct Shown {
    alone: Signal<bool>,
    using: Signal<Option<String>>,
    switching: Signal<AccountSwitching>,
    labels: Signal<Option<Vec<ProviderAccountStatus>>>,
}

impl Shown {
    fn standing(self, account: &ProviderAccountStatus, now: f64) -> String {
        held_up(account, now).unwrap_or_else(|| {
            let words = if self.alone.get() {
                ""
            } else if self.using.get().as_ref() == Some(&account.id) {
                "In use"
            } else if self.switching.get() == AccountSwitching::Automatic {
                "Next"
            } else {
                "Ready"
            };
            words.to_owned()
        })
    }
}

fn account_row(list: &AccountList, all: Shown, account: Signal<ProviderAccountStatus>) -> El {
    let app = list.app;
    let id = account.with(|account| account.id.clone());
    let signs_in = can_sign_in(&list.provider)
        && (id == OWN_ACCOUNT || account.with(|account| account.login_command.is_some()));
    let naming = {
        let (list, id) = (list.clone(), id.clone());
        memo(move || list.naming.with(|naming| naming.as_ref() == Some(&id)))
    };
    let standing = memo(move || account.with(|account| all.standing(account, app.now.get())));
    let busy = memo(move || app.account_sign_in.with(Option::is_some));

    let who = {
        let (list, id) = (list.clone(), id.clone());
        row().grow().min_w(0.0).swap(naming, move |naming| {
            if naming {
                label_field(&list, &id, all, account)
            } else {
                identity(account)
            }
        })
    };
    let status = words(standing, Type::UI)
        .color(move || {
            if standing.with(|status| status == "In use") {
                tokens().foreground
            } else {
                tokens().muted
            }
        })
        .one_line()
        .shrink(0.0);
    let signed_out = memo(move || {
        signs_in && account.with(|account| account.signed_in == Some(false) && account.enabled)
    });
    let sign_in = {
        let (list, id) = (list.clone(), id.clone());
        row().shrink(0.0).visible(signed_out).child_if(signed_out, move || {
            let (list, id) = (list.clone(), id.clone());
            Button::new("Sign in")
                .size(Size::Sm)
                .name(move || account.with(|account| format!("Sign in to {}", account.name)))
                .disabled(busy)
                .on_click(move || list.start(Some(&id)))
                .el()
        })
    };
    let more = MenuButton::new(
        move || account.with(|account| format!("More for {}", account.name)),
        {
            let list = list.clone();
            move || menu(&list, all.alone.peek(), signs_in, &account.peek())
        },
    )
    .el();
    col().role(Role::ListItem).children([
        line(),
        row()
            .align(Align::Center)
            .gap(8.0)
            .min_h(43.0)
            .children([who, status, sign_in, more]),
    ])
}

fn identity(account: Signal<ProviderAccountStatus>) -> El {
    let email = memo(move || {
        account.with(|account| account.email.clone().filter(|_| account.label.is_some()))
    });
    row()
        .grow()
        .gap(8.0)
        .min_w(0.0)
        .child(
            words(move || account.with(|account| account.name.clone()), Type::UI)
                .color(move || {
                    if account.with(|account| account.enabled) {
                        tokens().foreground
                    } else {
                        tokens().muted
                    }
                })
                .one_line()
                .shrink(0.0),
        )
        .child_if(memo(move || email.with(Option::is_some)), move || {
            words(move || email.get().unwrap_or_default(), Type::UI)
                .color(|| tokens().muted)
                .one_line()
                .shrink(1.0)
                .min_w(0.0)
        })
}

fn menu(
    list: &AccountList,
    alone: bool,
    signs_in: bool,
    account: &ProviderAccountStatus,
) -> Vec<Entry> {
    let app = list.app;
    let own = account.id == OWN_ACCOUNT;
    let with = |act: fn(&AccountList, &str)| {
        let (list, id) = (list.clone(), account.id.clone());
        move || act(&list, &id)
    };
    let mut items: Vec<Entry> = vec![];
    if !alone
        && account.preferred != Some(true)
        && account.enabled
        && account.signed_in != Some(false)
    {
        items.push(
            MenuItem::new(
                "Use this account",
                with(|list, id| {
                    list.change(list.app.accounts_prefer(&list.provider, id), |()| ());
                }),
            )
            .into(),
        );
    }
    let label = if account.label.is_none() {
        "Add label"
    } else {
        "Edit label"
    };
    items.push(
        MenuItem::new(
            label,
            with(|list, id| list.naming.set(Some(id.to_owned()))),
        )
        .into(),
    );
    if signs_in {
        items.push(
            MenuItem::new("Sign in again", with(|list, id| list.start(Some(id))))
                .disabled(app.account_sign_in.peek().is_some())
                .into(),
        );
    }
    if !own {
        let turn = if account.enabled {
            MenuItem::new("Turn off", with(|list, id| turn(list, id, false)))
        } else {
            MenuItem::new("Turn on", with(|list, id| turn(list, id, true)))
        };
        items.push(turn.into());
        items.push(Entry::Separator);
        let (list, id, name) = (list.clone(), account.id.clone(), account.name.clone());
        items.push(
            MenuItem::new("Remove", move || {
                let (list, id, closed) = (list.clone(), id.clone(), list.app.counted());
                ConfirmDialog::new(
                    format!("Remove {name}?"),
                    "Klein stops using this account. Your chats stay.",
                    "Remove",
                    move || list.change(list.app.accounts_remove(&list.provider, &id), |()| ()),
                )
                .danger()
                .on_close(closed)
                .open();
            })
            .danger()
            .into(),
        );
    }
    items
}

fn turn(list: &AccountList, id: &str, on: bool) {
    let change = ProviderAccountChange {
        enabled: Some(on),
        ..ProviderAccountChange::default()
    };
    list.write(id, &change);
}

/// What an account is called, written in place. Most are one of two words.
fn label_field(
    list: &AccountList,
    id: &str,
    all: Shown,
    account: Signal<ProviderAccountStatus>,
) -> El {
    let now = account.peek();
    let before = now.label.clone().unwrap_or_default();
    let text = signal(before.clone());
    // 60 characters, as `maxLength` counts them.
    effect(move || {
        let typed = text.get();
        if typed.encode_utf16().count() > 60 {
            let mut room = 60;
            let kept = typed
                .chars()
                .take_while(|letter| {
                    room -= letter.len_utf16() as i32;
                    room >= 0
                })
                .collect();
            text.set(kept);
        }
    });
    let done = Rc::new(Cell::new(false));
    let finish: Rc<dyn Fn(Option<String>)> = {
        let (list, id) = (list.clone(), id.to_owned());
        Rc::new(move |label| {
            if done.replace(true) {
                return;
            }
            list.naming.set(None);
            if let Some(label) = label.filter(|label| label.trim() != before) {
                let change = ProviderAccountChange {
                    label: Some(label),
                    ..ProviderAccountChange::default()
                };
                list.write(&id, &change);
            }
        })
    };
    let field = {
        let finish = finish.clone();
        TextField::new(text)
            .label(format!("Label for {}", now.email.as_ref().unwrap_or(&now.name)))
            .hint("Label")
            .autofocus()
            .selected()
            .on_submit(move |label| finish(Some(label.to_owned())))
            .el()
    };
    // Saved once the keyboard is on nothing of it any more, which is known only when it has arrived elsewhere.
    let inside = Rc::new(Cell::new(0_i32));
    let watch = {
        let finish = finish.clone();
        move |el: El| {
            let (inside, finish) = (inside.clone(), finish.clone());
            el.on_focus(move |has| {
                inside.set(inside.get() + if has { 1 } else { -1 });
                if !has {
                    let (inside, finish, label) = (inside.clone(), finish.clone(), text.peek());
                    after(Duration::ZERO, move || {
                        if inside.get() == 0 {
                            finish(Some(label));
                        }
                    });
                }
            })
        }
    };
    let form = row()
        .grow()
        .wrap()
        .gap_xy(6.0, 6.0)
        .min_w(0.0)
        .pad(0.0, 6.0)
        .align(Align::Center)
        .child(watch(field).w(180.0).min_w(96.0).shrink(1.0));
    let taken: Vec<String> = all
        .labels
        .peek()
        .unwrap_or_default()
        .into_iter()
        .filter(|entry| entry.id != id)
        .filter_map(|entry| entry.label)
        .collect();
    for label in ACCOUNT_LABELS {
        if taken.iter().any(|entry| entry == label) {
            continue;
        }
        let finish = finish.clone();
        // The field would let go at the press otherwise, and save what it had.
        let button = Button::new(label)
            .size(Size::Sm)
            .on_click(move || finish(Some(label.to_owned())))
            .el()
            .keep_focus();
        form.child(watch(button));
    }
    form.on_key(move |key| {
        let escape = key.key == Key::Escape;
        if escape && key.down {
            finish(None);
        }
        escape
    })
}

fn progress(app: App, here: Signal<Option<AccountSignIn>>) -> El {
    let doing = move || {
        here.with(|here| match here.as_ref().map(|here| &here.status) {
            Some(AccountSignInStatus::Checking) => "Checking…",
            Some(AccountSignInStatus::Starting) => "Opening your browser…",
            _ => "Sign in to the account in your browser.",
        })
        .to_owned()
    };
    let page = memo(move || {
        here.with(|here| {
            let here = here.as_ref()?;
            here.url
                .clone()
                .filter(|_| here.status == AccountSignInStatus::Browser)
        })
    });
    let secondary = || tokens().secondary;
    col().children([
        line(),
        col().justify(Justify::Center).min_h(43.0).pad(0.0, 4.0).child(row()
            .wrap()
            .align(Align::Center)
            .gap_xy(8.0, 4.0)
            .children([
                status(row().align(Align::Center).gap(8.0).grow()).children([
                    spinner(14.0).color(secondary),
                    words(doing, Type::UI).color(secondary),
                ]),
                row()
                    .shrink(0.0)
                    .visible(memo(move || page.with(Option::is_some)))
                    .swap(page, |page: Option<String>| {
                        page.map_or_else(row, |page| {
                            Button::new("Open page")
                                .size(Size::Sm)
                                .variant(Variant::Ghost)
                                .trail(|ink| klein_look::icon(icons::EXTERNAL_LINK, 14.0).color(ink))
                                .link_to(page)
                                .el()
                        })
                    }),
                Button::new("Cancel")
                    .size(Size::Sm)
                    .variant(Variant::Ghost)
                    .on_click(move || drop(app.accounts_stop()))
                    .el(),
            ])),
    ])
}
