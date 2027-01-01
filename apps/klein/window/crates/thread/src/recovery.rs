//! Getting a chat going again from where it stopped: what went wrong in one plain line, and the one or two things that
//! help. The agent's own words, and what only sometimes helps, wait behind "Show details".
//!
//! Nothing here acts by itself: no other model, agent or account is picked, and a message goes out again only when its
//! button is pressed.

use hayai::*;
use klein_app::{Onboarding, SettingsSection};
use klein_kit::{Bar, Button, CopyButton, Size, Variant, scrollbar, spinner};
use klein_look::{Type, Typed, icons, tokens, words};
use klein_model::{
    account_standing::{antigravity_has_login, can_sign_in, is_free}, problems::{Problem, SpentLimit, is_brief, said_reset, spent_limit}, reveal, shared::{ipc::{LOCAL_CONNECTION_ID, provider_label}, model_names::capitalized}, state::handoff_blocker,
};
use klein_wire::{ProviderId, ProviderStatus, RateLimit};
use std::rc::Rc;

use crate::{bits::*, cx::Cx};

/// The agent a chat runs on, as far as putting it right needs to know.
#[derive(Clone, PartialEq)]
struct Agent {
    provider: ProviderId,
    /// What was last found about it on its computer; `None` when that isn't known.
    status: Option<ProviderStatus>,
    /// The server it runs on; `None` on this computer.
    machine: Option<String>,
    connection: String,
    model: Option<String>,
    limits: Vec<RateLimit>,
    can_choose_model: bool,
    /// Another agent is already chosen for the next message.
    next: Option<ProviderId>,
    local: bool,
    account: Option<String>,
}

fn agent_of(cx: &Cx) -> Signal<Option<Agent>> {
    let (app, head) = (cx.app, cx.tab.head);
    memo(move || head.with(|tab| {
        let provider = tab.provider.clone()?;
        let machine = app.connections.with(|all| all.iter().find(|one| !tab.local && one.id == tab.connection_id).map(|one| one.label.clone()));
        let status = app.providers.with(|all| all.get(&tab.connection_id).cloned().flatten()).and_then(|all| all.iter().find(|one| one.provider == provider).cloned());
        Some(Agent {
            provider, status, machine, connection: tab.connection_id.clone(), model: tab.model.clone(), limits: tab.limits.clone().unwrap_or_default(), can_choose_model: handoff_blocker(tab).is_none(),
            next: tab.handoff.as_ref().map(|next| next.provider.clone()), local: tab.local, account: tab.account.clone(),
        })
    }))
}

/// What installs an agent and signs in to it, as a person types it.
fn steps_of(problem: Problem, agent: &Agent, platform: &str) -> Vec<&'static str> {
    let windows = platform == "win32";
    if problem == Problem::Install {
        return vec![match (&agent.provider, windows) {
            (ProviderId::Codex, false) => "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
            (ProviderId::Codex, true) => "irm https://chatgpt.com/codex/install.ps1 | iex",
            (ProviderId::Claude, false) => "curl -fsSL https://claude.ai/install.sh | bash",
            (ProviderId::Claude, true) => "irm https://claude.ai/install.ps1 | iex",
            (ProviderId::Cursor, false) => "curl https://cursor.com/install -fsS | bash",
            (ProviderId::Cursor, true) => "irm 'https://cursor.com/install?win32=true' | iex",
            (ProviderId::Antigravity, false) => "curl -fsSL https://antigravity.google/cli/install.sh | bash",
            (ProviderId::Antigravity, true) => "irm https://antigravity.google/cli/install.ps1 | iex",
            (ProviderId::Opencode, _) => "npm i -g opencode-ai",
            _ => "npm i -g @earendil-works/pi-coding-agent",
        }];
    }
    let status = agent.status.as_ref();
    match &agent.provider {
        ProviderId::Codex => vec!["codex login"],
        ProviderId::Claude => vec!["claude auth login"],
        ProviderId::Antigravity if antigravity_has_login(status.and_then(|status| status.version.as_deref())) => vec!["agy login"],
        ProviderId::Antigravity => vec!["agy"],
        // Cursor's CLI is `agent`, or only `cursor-agent` where that name was taken or came first.
        ProviderId::Cursor => {
            let name = status.and_then(|status| status.path.as_deref()).unwrap_or_default().rsplit(['/', '\\']).next().unwrap_or_default();
            vec![if name.split('.').next() == Some("cursor-agent") { "cursor-agent login" } else { "agent login" }]
        }
        ProviderId::Opencode => vec!["opencode auth login"],
        _ => vec!["pi", "/login"],
    }
}

/// The whole of it in a line.
fn title_of(problem: Problem, agent: &Agent, spent: Option<&SpentLimit>, message: &str, account: Option<&str>) -> String {
    let name = provider_label(&agent.provider);
    let on = agent.machine.as_ref().map(|machine| format!(" on {machine}")).unwrap_or_default();
    match problem {
        Problem::Install => format!("{name} isn't installed."),
        Problem::SignIn => format!("{name} is signed out."),
        Problem::Model => "This model isn't available.".into(),
        Problem::Limit => {
            let limit = spent.map_or_else(|| "plan limit".to_owned(), |spent| {
                let mut all = spent.name.chars();
                all.next().map(|first| first.to_lowercase().chain(all).collect()).unwrap_or_default()
            });
            if spent.is_some_and(|spent| spent.passed) {
                return format!("{name}'s {limit} should have reset by now.");
            }
            let used = format!("{name}'s {limit}{} is used up.", account.map(|account| format!(" on {account}")).unwrap_or_default());
            let known = spent.and_then(|spent| spent.resets.clone());
            let Some(resets) = known.clone().or_else(|| said_reset(message)) else { return used };
            // "In 2 hours" in its message counts from when it was said, which may be a while ago.
            let since = known.is_none() && resets.to_lowercase().split_once("in ").is_some_and(|(before, after)| {
                !before.ends_with(char::is_alphanumeric) && (after.trim_start().starts_with(|c: char| c.is_ascii_digit()) || after.trim_start().split(' ').next().is_some_and(|word| word == "a" || word == "an"))
            });
            if since { format!("{used} It said “{resets}”.") } else { format!("{used} {}.", capitalized(&resets)) }
        }
        Problem::Credits => format!("{name} is out of credits."),
        Problem::Context => "This chat is too long. Start a new one, or choose a model with more room.".into(),
        Problem::Busy => format!("{name} is busy. Try again in a minute."),
        Problem::Network => format!("{name} couldn't connect. Check the internet connection{on}."),
        Problem::Server => format!("Can't reach {}.", agent.machine.as_deref().unwrap_or("the server")),
    }
}

/// Everything that is drawn, worked out anew when what it rests on changes.
#[derive(Clone, PartialEq)]
struct Shown {
    agent: Agent,
    problem: Option<Problem>,
    title: String,
    /// The message itself is the line.
    said: bool,
    setup: Option<Problem>,
    /// The welcome sets up the agents of this computer only. Elsewhere there is the command.
    guided: bool,
    onward: Option<(String, String)>,
    add_account: bool,
    other_model: bool,
    recheck: bool,
    elsewhere: Option<String>,
}

/// The agent of this chat is known, so that its failure can be told with what helps.
pub(crate) fn can_tell(cx: &Cx) -> bool {
    cx.tab.head.with(|tab| tab.provider.is_some())
}

/// A failure and the way on. `message` is the agent's own.
pub(crate) fn recovery(cx: &Cx, id: &str, problem: Option<Problem>, message: String, before: Signal<Option<String>>, retry: impl Fn() + Clone + 'static) -> El {
    let (app, agent) = (cx.app, agent_of(cx));
    let first = agent.peek();
    let here = first.as_ref().is_some_and(|agent| agent.machine.is_none());
    if problem == Some(Problem::Limit) && here {
        app.load_plans();
    }
    if let Some(first) = first.filter(|agent| agent.local && here && matches!(problem, Some(Problem::Limit | Problem::Credits | Problem::SignIn | Problem::Busy))) {
        app.load_standing(&first.provider);
    }
    let text = message.clone();
    let shown = memo(move || agent.get().map(|agent| {
        let now = app.now.get().max(klein_model::time::now() - 60_000.0);
        let here = agent.machine.is_none();
        let capped = matches!(problem, Some(Problem::Limit | Problem::Busy));
        let spent = capped.then(|| app.plans.with(|plans| {
            let plan = plans.get(&agent.provider).filter(|_| problem == Some(Problem::Limit)).map_or(&[][..], Vec::as_slice);
            spent_limit(&agent.limits, plan, agent.model.as_deref(), now)
        })).flatten();
        // "Too many requests" with a limit used up is that limit.
        let problem = if problem == Some(Problem::Busy) && spent.is_some() { Some(Problem::Limit) } else { problem };
        let setup = problem.filter(|problem| matches!(problem, Problem::Install | Problem::SignIn));
        let by_account = matches!(problem, Some(Problem::Limit | Problem::Credits | Problem::SignIn)) && here && agent.local;
        let standing = by_account.then(|| app.standing(&agent.provider)).flatten().filter(|standing| standing.accounts.len() > 1);
        let accounts = standing.as_ref().map_or(&[][..], |standing| &standing.accounts[..]);
        let current = accounts.iter().find(|one| Some(&one.id) == agent.account.as_ref()).or_else(|| accounts.iter().find(|one| one.preferred == Some(true)));
        let is_current = |one: &klein_wire::ProviderAccountStatus| current.is_some_and(|current| current.id == one.id);
        // The one picked since it stopped, or the next with something left.
        let free: Vec<_> = accounts.iter().filter(|one| is_free(one, now) && (problem != Some(Problem::SignIn) || !is_current(one))).collect();
        let onward = free.iter().find(|one| is_current(one)).or(free.first()).copied();
        let blocked = current.filter(|current| onward.is_none_or(|onward| onward.id != current.id) && !is_free(current, now)).map(|current| current.name.clone());
        let said = problem.is_none() && is_brief(&text);
        let name = provider_label(&agent.provider);
        Shown {
            title: if said { text.clone() } else { problem.map_or_else(|| format!("{name} stopped with an error."), |problem| title_of(problem, &agent, spent.as_ref(), &text, blocked.as_deref())) },
            problem, said, setup, guided: setup.is_some() && here,
            add_account: onward.is_none() && matches!(problem, Some(Problem::Limit | Problem::Credits)) && here && can_sign_in(&agent.provider),
            onward: onward.map(|one| (one.id.clone(), one.name.clone())),
            other_model: matches!(problem, Some(Problem::Model | Problem::Limit | Problem::Credits | Problem::Context)) && agent.can_choose_model,
            recheck: setup.is_some(),
            elsewhere: agent.next.as_ref().filter(|next| **next != agent.provider).map(|next| format!("Retry stays with {name}. Your next message goes to {}.", provider_label(next))),
            agent,
        }
    }));
    let open = cx.open.get(&reveal::details(id), false);
    let (me, retry) = (cx.clone(), Rc::new(retry));
    let (key, raw) = (id.to_owned(), message);
    anew(row().grow().min_w(0.0), shown, move |shown| {
        let Some(shown) = shown else { return col() };
        let (cx, retry) = (me.clone(), retry.clone());
        let again = move || {
            let retry = retry.clone();
            small("Retry").icon(icons::ROTATE_CCW, 12.0).on_click(move || retry()).el()
        };
        let said = shown.title.clone();
        let title = sought(move || said.clone(), Type::UI, false, foreground).selectable();
        let title = if shown.said { cx.mark(&key, title) } else { title };
        let text = col().min_w(0.0).shrink(1.0).grow().child(title);
        if let (Some(setup), false) = (shown.setup, shown.guided) {
            text.child(command(&cx, setup, &shown.agent));
        }
        if shown.onward.is_none() {
            text.child_if(move || before.with(Option::is_some), move || words(move || before.with(|before| format!("A retry may repeat its {}.", before.as_deref().unwrap_or_default())), Type::UI).color(|| tokens().secondary));
        }
        if let Some(elsewhere) = &shown.elsewhere {
            text.child(words(elsewhere.clone(), Type::UI).color(|| tokens().secondary));
        }
        let actions = row().wrap().align(Align::Center).gap_xy(8.0, 4.0);
        if let Some((account, name)) = shown.onward.clone() {
            let cx = cx.clone();
            actions.child(Button::new(format!("Continue with {name}")).variant(Variant::Primary).size(Size::Sm).on_click(move || cx.app.retry_last(&cx.id, Some(&account))).el());
        }
        if shown.add_account {
            let provider = shown.agent.provider.clone();
            actions.child(small("Add another account").on_click(move || app.open_accounts(Some(&provider))).el());
        }
        if shown.other_model {
            actions.child(small("Choose a model").on_click(move || app.choose_model()).el());
        }
        if shown.problem == Some(Problem::Server) {
            actions.child(small("Open Machines").on_click(move || app.show_machines(None, None)).el());
        }
        if shown.guided {
            actions.child(small("Open setup").on_click(move || app.show_welcome(Onboarding::Welcome)).el());
        }
        if shown.onward.is_none() {
            actions.child(again());
        }
        let more = shown.guided || shown.problem == Some(Problem::Limit) || shown.onward.is_some() || shown.recheck;
        let details = !shown.said || more;
        if details {
            actions.child(Button::new(move || if open.get() { "Hide details" } else { "Show details" }.to_owned()).variant(Variant::Ghost).size(Size::Sm).expanded(open).on_click(move || open.update(|open| *open = !*open)).el());
        }
        let (cx, key, raw) = (cx.clone(), key.clone(), raw.clone());
        let panel = move || {
            let all = col().w(Len::Part(1.0)).gap(8.0);
            if !shown.said {
                let text = raw.clone();
                all.child(row().align(Align::Start).gap(8.0).children([cx.mark(&key, whole_message(&raw)), CopyButton::new("Copy details", move || Some(text.clone())).size(Size::Sm).el()]));
            }
            if let (Some(setup), true) = (shown.setup, shown.guided) {
                all.child(command(&cx, setup, &shown.agent));
            }
            let actions = row().wrap().align(Align::Center).gap_xy(8.0, 4.0);
            // Trying the same account again is the lesser choice then.
            if shown.onward.is_some() {
                actions.child(again());
            }
            if shown.problem == Some(Problem::Limit) {
                actions.child(small("See usage").on_click(move || app.open_settings_at(SettingsSection::Usage)).el());
            }
            if shown.recheck {
                actions.child(recheck(&cx, &shown.agent));
            }
            if shown.onward.is_some() || shown.problem == Some(Problem::Limit) || shown.recheck { all.child(actions) } else { all }
        };
        col().grow().min_w(0.0).child(
            row().wrap().align(Align::Start).gap_xy(12.0, 10.0).children([text, col().pad(0.0, -3.0).child(actions)]),
        ).child_if(move || details && open.get(), move || col().pad_each(0.0, 10.0, 0.0, 0.0).child(panel()))
    })
}

fn small(label: &str) -> Button {
    Button::new(label.to_owned()).size(Size::Sm)
}

/// The agent's own words, which scroll when there are many.
pub(crate) fn whole_message(text: &str) -> El {
    let text = text.to_owned();
    let view = col().max_h(160.0).scroll().scrollbars(Bars::Never).focus_ring(false).selectable().child(sought(move || text.clone(), Type::UI, false, || tokens().secondary));
    col().grow().min_w(0.0).children([view, scrollbar(view, Bar::PAGE)])
}

/// What to run to install or sign in.
fn command(cx: &Cx, problem: Problem, agent: &Agent) -> El {
    let steps = cx.app.platform.with(|platform| steps_of(problem, agent, platform));
    let on = agent.machine.as_ref().map(|machine| format!(" on {machine}")).unwrap_or_default();
    rich(move || {
        let mut all = Rich::new().text("Run ");
        for (at, step) in steps.iter().enumerate() {
            if at > 0 {
                all = all.text(", then ");
            }
            all = all.span(step, Type::META.mono().span());
            if at == 0 {
                let step = (*step).to_owned();
                all = all.element(CopyButton::new("Copy command", move || Some(step.clone())).size(Size::Sm).el());
            }
        }
        all.text(&format!(" in a terminal{on}."))
    }).typed(Type::UI).color(foreground).selectable()
}

/// Looks at the agent again, and says what it found.
fn recheck(cx: &Cx, agent: &Agent) -> El {
    #[derive(Clone, Copy, PartialEq)]
    enum Look {
        Not,
        Now,
        Done,
    }
    let (app, look) = (cx.app, signal(Look::Not));
    let (connection, provider) = (agent.connection.clone(), agent.provider.clone());
    let of = connection.clone();
    let status = memo(move || app.providers.with(|all| all.get(&of).cloned().flatten()));
    let asked = connection;
    let start = move || {
        if look.peek() == Look::Now {
            return;
        }
        look.set(Look::Now);
        if asked == LOCAL_CONNECTION_ID { app.recheck_agents() } else { app.refresh_providers(&asked) }
        // The list is a new one once they were looked for, whether or not anything changed.
        let before = status.peek().map(|all| std::sync::Arc::as_ptr(&all) as usize);
        let started = std::time::Instant::now();
        let timer: Rc<std::cell::RefCell<Option<Timer>>> = Rc::default();
        let own = timer.clone();
        *timer.borrow_mut() = Some(on_frame(move |_| {
            let now = status.peek().map(|all| std::sync::Arc::as_ptr(&all) as usize);
            if now != before || started.elapsed().as_secs() > 20 {
                look.set(Look::Done);
                if let Some(timer) = own.take() {
                    timer.stop();
                }
            }
        }));
    };
    let found = move || {
        if look.get() != Look::Done {
            return String::new();
        }
        let status = status.get().and_then(|all| all.iter().find(|one| one.provider == provider).cloned());
        match status {
            None => "Couldn't check",
            Some(status) if !status.installed => "Still not found",
            Some(status) if status.authenticated == Some(false) => "Still signed out",
            Some(status) if status.authenticated == Some(true) => "Signed in",
            Some(_) => "Installed",
        }.to_owned()
    };
    let looking = memo(move || look.get() == Look::Now);
    let found = memo(found);
    row().align(Align::Center).gap(8.0).children([
        // Not disabled while it looks: that would drop the focus.
        Button::new(move || if looking.get() { "Checking…" } else { "Check again" }.to_owned()).size(Size::Sm).unavailable(looking).lead(move |ink| row().child_if(looking, move || spinner(12.0).color(ink))).on_click(start).el(),
        row().live(Say::Polite).child_if(move || found.with(|found| !found.is_empty()), move || words(found, Type::UI).color(|| tokens().secondary)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(provider: ProviderId, machine: Option<&str>) -> Agent {
        Agent { provider, status: None, machine: machine.map(str::to_owned), connection: "local".into(), model: None, limits: vec![], can_choose_model: true, next: None, local: machine.is_none(), account: None }
    }

    #[test]
    fn a_failure_is_told_in_a_line() {
        let claude = agent(ProviderId::Claude, None);
        let title = |problem, spent: Option<&SpentLimit>, message| title_of(problem, &claude, spent, message, None);
        assert_eq!(title(Problem::SignIn, None, ""), "Claude is signed out.");
        assert_eq!(title(Problem::Limit, None, ""), "Claude's plan limit is used up.");
        let week = SpentLimit { name: "Weekly limit".into(), resets: Some("resets in 2h".into()), passed: false };
        assert_eq!(title(Problem::Limit, Some(&week), ""), "Claude's weekly limit is used up. Resets in 2h.");
        assert_eq!(title(Problem::Limit, Some(&SpentLimit { passed: true, resets: None, ..week }), ""), "Claude's weekly limit should have reset by now.");
        assert_eq!(title_of(Problem::Network, &agent(ProviderId::Codex, Some("Studio")), None, "", None), "Codex couldn't connect. Check the internet connection on Studio.");
    }

    #[test]
    fn commands_are_those_of_the_computer() {
        let mut cursor = agent(ProviderId::Cursor, None);
        assert_eq!(steps_of(Problem::SignIn, &cursor, "linux"), ["agent login"]);
        cursor.status = Some(ProviderStatus { path: Some("/opt/bin/cursor-agent".into()), ..Default::default() });
        assert_eq!(steps_of(Problem::SignIn, &cursor, "linux"), ["cursor-agent login"]);
        assert!(steps_of(Problem::Install, &cursor, "win32")[0].starts_with("irm "));
        assert_eq!(steps_of(Problem::SignIn, &agent(ProviderId::Pi, None), "linux"), ["pi", "/login"]);
    }
}
