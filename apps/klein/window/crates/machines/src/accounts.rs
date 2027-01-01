//! Settings → Accounts: of each provider, who is signed in, which one is in use, and one button to add another. The welcome
//! shows the same rows.

use crate::{common::*, inside::Inside};
use hayai::*;
use klein_app::{App, Ask, Onboarding, SettingsTarget};
use klein_kit::*;
use klein_look::{Type, icons, marks, tokens, words};
use klein_model::{account_standing::{ACCOUNT_LABELS, OWN_ACCOUNT, SIGN_IN_PROVIDERS, account_in_use, can_sign_in, held_up, is_unfinished}, js, shared::ipc::PROVIDER_LABELS};
use klein_wire::*;
use std::rc::Rc;

/// Who the accounts are with.
fn with_whom(provider: &ProviderId) -> &'static str {
    match provider {
        ProviderId::Codex => "ChatGPT",
        ProviderId::Claude => "Claude",
        ProviderId::Cursor => "Cursor",
        ProviderId::Antigravity => "Google",
        ProviderId::Opencode => "OpenCode",
        ProviderId::Pi => "Pi",
        _ => "",
    }
}
/// The agents here that use them, where the names differ.
fn used_by(provider: &ProviderId) -> Option<&'static str> {
    match provider {
        ProviderId::Codex => Some("Codex"),
        ProviderId::Antigravity => Some("Antigravity"),
        ProviderId::Cursor => Some("Grok, SpaceXSI"),
        _ => None,
    }
}

/// What happens once an account is used up. In Settings, and in the setup once there are two.
pub fn switching_row(app: App) -> El {
    // It is the same for every provider.
    app.load_standing(&ProviderId::Claude);
    let chosen = signal(None::<AccountSwitching>);
    let value = memo(move || chosen.get().or_else(|| app.standing(&ProviderId::Claude).map(|s| s.switching.clone())));
    col().child_if(memo(move || value.with(Option::is_some)), move || {
        let now = move || value.get().unwrap_or(AccountSwitching::Automatic);
        let pick = segmented([Segment::new(AccountSwitching::Automatic, "Automatic"), Segment::new(AccountSwitching::Manual, "Manual")], now, false, move |next| {
            chosen.set(Some(next.clone()));
            app.accounts_set_switching(&next).then(move |r| if r.is_err() { chosen.set(None) });
        });
        SettingsRow::new("Switching accounts").hint(move || if now() == AccountSwitching::Automatic { "When one is used up, Klein goes on with the next and says so in the chat." } else { "When one is used up, the chat stops and asks you." }.to_owned()).el(pick)
    })
}

/// The accounts of one provider, read again whenever they may have changed.
#[derive(Clone, Copy)]
pub struct AccountList {
    app: App,
    provider: Signal<ProviderId>,
    /// None until they are first read.
    accounts: Signal<Option<Vec<ProviderAccountStatus>>>,
    error: Signal<Option<String>>,
    /// The account whose label is being written.
    naming: Signal<Option<String>>,
    turn: Signal<u32>,
    there: Alive,
}
impl AccountList {
    pub fn new(app: App, provider: ProviderId) -> AccountList {
        let me = AccountList { app, provider: signal(provider), accounts: signal(None), error: signal(None), naming: signal(None), turn: signal(0), there: Alive::new() };
        // One may have been signed in, or used up, while the window was away.
        let (there, before) = (app.focused, signal(None::<bool>));
        effect(move || {
            let there = there.get();
            if before.peek().is_none() || there && before.peek() == Some(false) {
                untrack(|| me.look());
            }
            before.set(Some(there));
        });
        app.accounts_subscribe(move |u| if u.changed == Some(true) { me.look() });
        app.load_standing(&me.provider.peek());
        me
    }
    fn look(self) {
        self.load(move |r| if let Err(e) = r { self.error.set(Some(e)) });
    }
    fn load(self, done: impl FnOnce(Result<(), String>) + 'static) {
        self.turn.update(|n| *n += 1);
        let (turn, there) = (self.turn.peek(), self.there);
        self.app.accounts_list(&self.provider.peek()).then(move |r| {
            if !there.get() {
                return;
            }
            done(r.map(|found| if self.turn.peek() == turn { self.accounts.set(Some(found)) }));
        });
    }
    fn change<T: 'static>(self, ask: Ask<T>, and: impl FnOnce(T) + 'static) {
        self.error.set(None);
        let there = self.there;
        ask.then(move |r| {
            if !there.get() {
                return;
            }
            match r {
                Ok(v) => {
                    and(v);
                    self.look();
                }
                Err(e) => self.error.set(Some(e)),
            }
        });
    }
    /// Adds one more account, or signs in again to the one named.
    pub fn start(self, id: Option<&str>) {
        let new = id.is_none();
        self.change(self.app.accounts_sign_in(&self.provider.peek(), id), move |account| if let Some(a) = account.filter(|_| new) { self.naming.set(Some(a.id)) });
    }
    pub fn count(self) -> usize {
        self.accounts.with(|a| a.as_ref().map_or(0, Vec::len))
    }
}

/// What an account is called, written in place. Most are one of two words.
fn label_field(account: &ProviderAccountStatus, taken: &[String], done: impl Fn(Option<String>) + 'static) -> El {
    let text = signal(account.label.clone().unwrap_or_default());
    let over = std::cell::Cell::new(false);
    let finish = Rc::new(move |label: Option<String>| if !over.replace(true) { done(label) });
    let (save, enter, out) = (finish.clone(), finish.clone(), finish.clone());
    let inside = Inside::new(move || save(Some(text.peek())));
    let field = TextField::new(text).label(format!("Label for {}", account.email.as_ref().unwrap_or(&account.name))).hint("Label").autofocus().selected().on_change(move |t| {
        // At most 60, as JavaScript counts them.
        if t.encode_utf16().count() > 60 {
            let mut n = 0;
            text.set(t.chars().take_while(|c| { n += c.len_utf16(); n <= 60 }).collect());
        }
    }).on_submit(move |t| enter(Some(t.to_owned()))).el().w(180.0);
    let e = row().wrap().align(Align::Center).gap(6.0).pad(0.0, 6.0).grow().min_w(0.0).child(inside.part(field));
    for label in ACCOUNT_LABELS.into_iter().filter(|l| !taken.iter().any(|t| t == l)) {
        let finish = finish.clone();
        // The field keeps the keyboard, or it would save what it had.
        e.child(inside.part(Button::new(label).size(Size::Sm).on_click(move || finish(Some(label.to_owned()))).el().keep_focus()));
    }
    e.on_key(move |k| {
        let escape = is_escape(k);
        if escape {
            out(None);
        }
        escape
    })
}

fn account(list: AccountList, a: Signal<ProviderAccountStatus>, all: Signal<Vec<ProviderAccountStatus>>, using: Signal<Option<String>>) -> El {
    let app = list.app;
    let id = a.peek().id;
    let own = id == OWN_ACCOUNT;
    let alone = memo(move || all.with(|a| a.len() < 2));
    let busy = memo(move || app.account_sign_in.with(Option::is_some));
    let of = id.clone();
    let status = memo(move || a.with(|a| held_up(a, app.now.get())).unwrap_or_else(|| {
        if alone.get() {
            ""
        } else if using.with(|u| u.as_ref() == Some(&of)) {
            "In use"
        } else if app.standing(&list.provider.peek()).is_none_or(|s| s.switching == AccountSwitching::Automatic) {
            "Next"
        } else {
            "Ready"
        }.into()
    }));
    let signs_in = memo(move || can_sign_in(&list.provider.peek()) && (own || a.with(|a| a.login_command.is_some())));
    let off = memo(move || a.with(|a| !a.enabled));
    let of = id.clone();
    let naming = memo(move || list.naming.with(|n| n.as_ref() == Some(&of)));
    let of = id.clone();
    let who = row().grow().min_w(0.0).swap(naming, move |naming| {
        if naming {
            let now = a.peek();
            let taken: Vec<String> = all.with(|all| all.iter().filter(|x| x.id != now.id).filter_map(|x| x.label.clone()).collect());
            let (of, had) = (of.clone(), now.label.clone().unwrap_or_default());
            return label_field(&now, &taken, move |label| {
                list.naming.set(None);
                if let Some(label) = label.filter(|l| js::trim(l) != had) {
                    list.change(app.accounts_change(&list.provider.peek(), &of, &ProviderAccountChange { label: Some(label), ..Default::default() }), |_| ());
                }
            });
        }
        let name = words(move || a.with(|a| a.name.clone()), Type::UI).color(move || if off.get() { tokens().muted } else { tokens().foreground }).one_line();
        let email = memo(move || a.with(|a| a.email.clone().filter(|_| a.label.is_some())));
        row().gap(8.0).grow().min_w(0.0).child(name).child_if(memo(move || email.with(Option::is_some)), move || words(move || email.get().unwrap_or_default(), Type::UI).color(muted).one_line().min_w(0.0).shrink(1.0))
    });
    let e = row().align(Align::Center).gap(8.0).min_h(43.0).role(Role::ListItem).child(who).child(words(status, Type::UI).color(move || if status.with(|s| s == "In use") { tokens().foreground } else { tokens().muted }).shrink(0.0));
    let of = id.clone();
    e.child_if(memo(move || signs_in.get() && a.with(|a| a.signed_in == Some(false) && a.enabled)), move || {
        let of = of.clone();
        Button::new("Sign in").size(Size::Sm).name(move || format!("Sign in to {}", a.with(|a| a.name.clone()))).disabled(busy).on_click(move || list.start(Some(&of))).el()
    });
    e.child(MenuButton::new(move || format!("More for {}", a.with(|a| a.name.clone())), move || {
        let now = a.peek();
        let provider = list.provider.peek();
        let mut items: Vec<Entry> = vec![];
        if !alone.peek() && now.preferred != Some(true) && now.enabled && now.signed_in != Some(false) {
            let id = now.id.clone();
            let provider = provider.clone();
            items.push(MenuItem::new("Use this account", move || list.change(app.accounts_prefer(&provider, &id), |_| ())).into());
        }
        let id = now.id.clone();
        items.push(MenuItem::new(if now.label.is_none() { "Add label" } else { "Edit label" }, move || list.naming.set(Some(id.clone()))).into());
        if signs_in.peek() {
            let id = now.id.clone();
            items.push(MenuItem::new("Sign in again", move || list.start(Some(&id))).disabled(busy.peek()).into());
        }
        if !own {
            let (id, on, at) = (now.id.clone(), now.enabled, provider.clone());
            items.push(MenuItem::new(if on { "Turn off" } else { "Turn on" }, move || list.change(app.accounts_change(&at, &id, &ProviderAccountChange { enabled: Some(!on), ..Default::default() }), |_| ())).into());
            items.push(MenuItem::new("Remove", move || {
                let (id, at) = (now.id.clone(), provider.clone());
                confirm(app, ConfirmDialog::new(format!("Remove {}?", now.name), "Klein stops using this account. Your chats stay.", "Remove", move || list.change(app.accounts_remove(&at, &id), |_| ())).danger(), || ());
            }).divided().danger().into());
        }
        items
    }).el());
    col().children([col().h(1.0).bg(hairline), e])
}

/// A provider's accounts in the order Klein uses them, and a sign-in on its way.
pub fn account_rows(list: AccountList) -> El {
    let app = list.app;
    let all = memo(move || list.accounts.with(|a| a.iter().flatten().filter(|a| !is_unfinished(a)).cloned().collect::<Vec<_>>()));
    let using = memo(move || {
        let switching = app.standing(&list.provider.peek()).map_or(AccountSwitching::Automatic, |s| s.switching.clone());
        all.with(|a| account_in_use(a, app.now.get(), &switching).map(|a| a.id.clone()))
    });
    let here = memo(move || app.account_sign_in.with(|s| s.clone().filter(|s| s.provider == list.provider.peek())));
    col().child_if(memo(move || list.accounts.with(Option::is_some)), move || {
        col().role(Role::List).label(format!("{} accounts", with_whom(&list.provider.peek()))).each(move || all.get(), |a| a.id.clone(), move |a| account(list, a, all, using))
    }).child_if(memo(move || here.with(Option::is_some)), move || {
        let state = memo(move || here.with(|h| h.as_ref().map(|h| h.status.clone())));
        let said = words(move || match state.get() {
            Some(AccountSignInStatus::Checking) => "Checking…",
            Some(AccountSignInStatus::Starting) => "Opening your browser…",
            _ => "Sign in to the account in your browser.",
        }.to_owned(), Type::UI).color(secondary);
        let page = memo(move || here.with(|h| h.as_ref().filter(|h| h.status == AccountSignInStatus::Browser).and_then(|h| h.url.clone())));
        let line = row().wrap().align(Align::Center).gap_xy(8.0, 4.0).pad(0.0, 7.5)
            .child(row().align(Align::Center).gap(8.0).grow().role(Role::Status).live(Say::Polite).children([spinner(14.0).color(secondary), said]))
            .child_if(memo(move || page.with(Option::is_some)), move || {
                Button::new("Open page").size(Size::Sm).variant(Variant::Ghost).trail(|ink| klein_look::icon(icons::EXTERNAL_LINK, 14.0).color(ink)).on_click(move || if let Some(url) = page.peek() { request(Request::OpenUrl(url)) }).el().role(Role::Link)
            })
            .child(Button::new("Cancel").size(Size::Sm).variant(Variant::Ghost).on_click(move || app.accounts_stop().then(|_| ())).el());
        col().children([col().h(1.0).bg(hairline), line])
    }).child_if(memo(move || here.with(Option::is_none) && list.error.with(Option::is_some)), move || account_error(move || list.error.get().unwrap_or_default()).pad(0.0, 8.0))
}
fn account_error<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::UI).color(|| tokens().rose).role(Role::Alert)
}

fn group(app: App, provider: ProviderId, adding: Signal<Option<ProviderId>>) -> El {
    let name = with_whom(&provider);
    let list = AccountList::new(app, provider.clone());
    if adding.peek().as_ref() == Some(&provider) {
        adding.set(None);
        list.start(None);
    }
    let head = row().align(Align::Center).gap(8.0).min_h(32.0);
    if let Some(mark) = marks::provider_brand(provider.as_str()).and_then(|b| marks::brand_icon(b, 16.0)) {
        head.child(mark.color(foreground).shrink(0.0));
    }
    head.child(section_title(name));
    if let Some(by) = used_by(&provider) {
        head.child(words(by, Type::UI).color(muted));
    }
    if can_sign_in(&provider) {
        // The first one comes first: its row has the button.
        let off = memo(move || app.account_sign_in.with(Option::is_some) || list.accounts.with(|a| a.iter().flatten().any(|a| a.id == OWN_ACCOUNT && a.signed_in == Some(false))));
        head.child(col().grow()).child(Button::new("Add account").size(Size::Sm).icon(icons::PLUS, 14.0).name(format!("Add account for {name}")).disabled(off).on_click(move || list.start(None)).el());
    }
    col().role(Role::Group).label(name).children([head.pad_each(0.0, 0.0, 0.0, 8.0), account_rows(list)])
}

/// Settings → Accounts. An account asked for elsewhere starts its sign-in once.
pub fn accounts(app: App) -> El {
    let adding = signal(match app.settings_target.peek() {
        SettingsTarget::Account { provider, .. } => Some(provider),
        _ => None,
    });
    // The agents that only take a key are here once somebody gave them one.
    let (keyed, there) = (signal(Vec::<ProviderId>::new()), Alive::new());
    let look = move || {
        for provider in [ProviderId::Opencode, ProviderId::Pi] {
            app.accounts_list(&provider).then(move |r| if let Ok(found) = r {
                let on = found.len() > 1;
                if there.get() && keyed.with(|k| k.contains(&provider) != on) {
                    keyed.update(|k| if on { k.push(provider.clone()) } else { k.retain(|p| *p != provider) });
                    keyed.update(|k| k.sort_by_key(|p| *p != ProviderId::Opencode));
                }
            });
        }
    };
    look();
    app.accounts_subscribe(move |u| if u.changed == Some(true) { look() });
    // None until they were looked for; then those installed, or none when that failed and all are shown.
    let agents = memo(move || app.providers.with(|p| p.get("local").cloned()));
    let installed = move |provider: &ProviderId| agents.with(|a| a.as_ref().and_then(|a| a.as_ref()).is_none_or(|a| a.iter().any(|a| a.provider == *provider && a.installed)));
    let shown = memo(move || if agents.with(Option::is_none) { vec![] } else { SIGN_IN_PROVIDERS.iter().filter(|p| installed(p)).cloned().chain(keyed.get()).collect::<Vec<_>>() });
    let missing = memo(move || SIGN_IN_PROVIDERS.iter().filter(|p| !installed(p)).map(with_whom).collect::<Vec<_>>().join(", "));
    let e = col().gap(24.0).child(switching_row(app));
    e.child(col().gap(24.0).each(move || shown.get(), |p| p.as_str().to_owned(), move |p| group(app, p.peek(), adding)).visible(memo(move || !shown.with(Vec::is_empty))));
    e.child_if(memo(move || !missing.with(String::is_empty)), move || {
        row().wrap().gap_xy(Type::UI.size * 0.27, 0.0).children([words(move || format!("Not set up here: {}.", missing.get()), Type::UI).color(muted), Button::new("Open setup").variant(Variant::Link).on_click(move || app.show_welcome(Onboarding::Account)).el()])
    });
    e.child(disclosure("Use an API key or another profile", None, signal(false), key_form(app)))
}

fn profile_variable(provider: &ProviderId) -> &'static str {
    match provider {
        ProviderId::Claude => "CLAUDE_CONFIG_DIR",
        ProviderId::Codex => "CODEX_HOME",
        ProviderId::Cursor => "GROK_HOME",
        ProviderId::Pi => "PI_CODING_AGENT_DIR",
        _ => "API_KEY",
    }
}

fn credentials(provider: &ProviderId, by_environment: bool, environment: &str, key: &str, model_provider: &str) -> Result<Map<String>, String> {
    if by_environment {
        // Parser errors can include a part of the credential itself.
        return serde_json::from_str(environment).map_err(|_| "Enter the variables as JSON.".to_owned());
    }
    let key = js::trim(key).to_owned();
    let one = |name: &str| Ok([(name.to_owned(), key.clone())].into_iter().collect());
    match provider {
        ProviderId::Claude => one("ANTHROPIC_API_KEY"),
        ProviderId::Cursor => one("CURSOR_API_KEY"),
        ProviderId::Antigravity => one("GEMINI_API_KEY"),
        _ => {
            let config = serde_json::json!({ "provider": { js::trim(model_provider): { "options": { "apiKey": key } } } });
            Ok([("OPENCODE_CONFIG_CONTENT".to_owned(), config.to_string())].into_iter().collect())
        }
    }
}

/// Keys and profiles of the user's own. They stay in main; the page never gets them back.
fn key_form(app: App) -> El {
    let text = || signal(String::new());
    let (provider, name, key, model_provider, custom, environment) = (signal(ProviderId::Claude), text(), text(), signal("anthropic".to_owned()), signal(false), text());
    let (busy, added, error) = (signal(false), signal(false), signal(None::<String>));
    // These read keys from a profile, which only an environment names.
    let profiled = memo(move || matches!(provider.get(), ProviderId::Pi | ProviderId::Codex));
    let by_environment = memo(move || custom.get() || profiled.get());
    let clear = move || {
        key.set(String::new());
        environment.set(String::new());
        custom.set(false);
        added.set(false);
    };
    let there = Alive::new();
    let fields = signal(Vec::<(Signal<String>, El)>::new());
    let submit = move || {
        if busy.peek() || js::trim(&name.peek()).is_empty() {
            return;
        }
        // Chromium stops at the first field that is needed and empty.
        if let Some(e) = fields.peek().iter().find(|(s, _)| s.peek().is_empty()).map(|f| f.1) {
            e.autofocus();
            return;
        }
        let env = match credentials(&provider.peek(), by_environment.peek(), &environment.peek(), &key.peek(), &model_provider.peek()) {
            Ok(env) => env,
            Err(e) => {
                added.set(false);
                return error.set(Some(e));
            }
        };
        busy.set(true);
        error.set(None);
        added.set(false);
        let ask = app.accounts_add(&AddProviderAccount { provider: provider.peek(), name: Some(js::trim(&name.peek()).to_owned()), env: Some(env), ..Default::default() });
        ask.then(move |r| {
            if !there.get() {
                return;
            }
            match r {
                Ok(()) => {
                    clear();
                    name.set(String::new());
                    added.set(true);
                }
                Err(e) => error.set(Some(e)),
            }
            busy.set(false);
        });
    };
    let needed = move |s: Signal<String>, e: El| {
        fields.update(|f| f.push((s, e)));
        on_cleanup(move || fields.update(|f| f.retain(|f| f.1 != e)));
        e
    };
    let line = |label: &'static str, control: El| {
        let said = words(label, Type::UI).color(foreground).w(112.0).shrink(0.0);
        control.labelled_by(said);
        said.on_click(move || _ = control.focus()).skip_tab().focus_ring(false).role(Role::Label);
        row().align(Align::Center).gap(12.0).children([said, control.grow().min_w(0.0)])
    };
    let agent = Select::new(PROVIDER_LABELS.iter().map(|(id, l)| (id.clone(), l.to_string())).collect::<Vec<_>>(), move || provider.get(), move |p| {
        provider.set(p);
        clear();
    }).el();
    let short = move |t: &str| if t.encode_utf16().count() > 60 { name.set(t.chars().take(60).collect()) };
    let form = col().gap(12.0).pad(0.0, 12.0).role(Role::Group).label("Add an account with a key").child(line("Agent", agent)).child(line("Label", needed(name, TextField::new(name).hint("Work").on_change(short).on_submit(move |_| submit()).el())));
    form.child_if(memo(move || !by_environment.get() && provider.get() == ProviderId::Opencode), move || line("Model provider", needed(model_provider, TextField::new(model_provider).hint("anthropic").on_submit(move |_| submit()).el())));
    form.child_if(move || !by_environment.get(), move || line("API key", needed(key, TextField::new(key).password().on_submit(move |_| submit()).el())));
    form.child_if(move || !profiled.get(), move || {
        let tick = checkbox(custom, false, move |on| {
            clear();
            custom.set(on);
        });
        let said = words("Set environment variables instead", Type::UI).color(foreground);
        tick.labelled_by(said);
        row().align(Align::Center).gap(8.0).children([tick, said.on_click(move || {
            let on = !custom.peek();
            clear();
            custom.set(on);
        }).skip_tab().focus_ring(false).role(Role::Label)])
    });
    form.child_if(by_environment, move || {
        let area = needed(environment, TextField::area(environment, 1).mono().hint(move || format!("{{\"{}\": \"…\"}}", profile_variable(&provider.get()))).el());
        let said = words("Environment variables, as JSON", Type::UI).color(foreground);
        area.labelled_by(said);
        col().gap(6.0).children([said, area])
    });
    form.child(row().align(Align::Center).gap(8.0)
        .child(Button::new(move || if busy.get() { "Adding…".to_owned() } else { "Add".into() }).disabled(move || busy.get() || name.with(|n| js::trim(n).is_empty())).on_click(submit).el())
        .child_if(added, || words("Added.", Type::UI).color(foreground).role(Role::Status).live(Say::Polite))
        .child_if(memo(move || error.with(Option::is_some)), move || account_error(move || error.get().unwrap_or_default())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_go_into_the_variable_of_their_agent() {
        let of = |p: ProviderId| credentials(&p, false, "", " k ", " openai ").unwrap().into_iter().next().unwrap();
        assert_eq!(of(ProviderId::Claude), ("ANTHROPIC_API_KEY".into(), "k".into()));
        assert_eq!(of(ProviderId::Opencode), ("OPENCODE_CONFIG_CONTENT".into(), r#"{"provider":{"openai":{"options":{"apiKey":"k"}}}}"#.into()));
        assert_eq!(credentials(&ProviderId::Pi, true, r#"{"A":"b"}"#, "", "").unwrap()["A"], "b");
        // Without a word of what was typed.
        assert_eq!(credentials(&ProviderId::Pi, true, "secret", "", "").unwrap_err(), "Enter the variables as JSON.");
    }
}
