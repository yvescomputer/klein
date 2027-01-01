//! Settings → Accounts: of each provider, who is signed in, which one is in use, and one button to add another. The rows
//! are those of the welcome.

use crate::common::*;
use hayai::*;
use klein_app::{App, Onboarding, SettingsTarget};
use klein_kit::*;
use klein_look::{Type, icons, marks, tokens, words};
use klein_model::{account_standing::{OWN_ACCOUNT, SIGN_IN_PROVIDERS, can_sign_in}, js, shared::ipc::PROVIDER_LABELS};
use klein_welcome::{account_list, account_rows, switching_row};
use klein_wire::*;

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

fn group(app: App, provider: ProviderId, adding: Signal<Option<ProviderId>>) -> El {
    let name = with_whom(&provider);
    let list = account_list(app, provider.clone(), || true);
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
        let accounts = list.accounts;
        let off = memo(move || app.account_sign_in.with(Option::is_some) || accounts.with(|a| a.iter().flatten().any(|a| a.id == OWN_ACCOUNT && a.signed_in == Some(false))));
        head.child(col().grow()).child(Button::new("Add account").size(Size::Sm).icon(icons::PLUS, 14.0).name(format!("Add account for {name}")).disabled(off).on_click({
            let list = list.clone();
            move || list.start(None)
        }).el());
    }
    col().role(Role::Group).label(name).children([head.pad_each(0.0, 0.0, 0.0, 8.0), account_rows(&list)])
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
        row().wrap().gap_xy(Type::UI.size * 0.27, 0.0).children([words(move || format!("Not set up here: {}.", missing.get()), Type::UI).color(muted), Button::new("Open setup").variant(Variant::Link).on_click(move || app.show_welcome(Onboarding::Welcome)).el()])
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
        pressed(said, move || _ = control.focus());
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
        row().align(Align::Center).gap(8.0).children([tick, pressed(said, move || {
            let on = !custom.peek();
            clear();
            custom.set(on);
        })])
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
        .child_if(memo(move || error.with(Option::is_some)), move || words(move || error.get().unwrap_or_default(), Type::UI).color(|| tokens().rose).role(Role::Alert)))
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
