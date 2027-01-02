//! What went wrong, said over the text with what helps, and how agents are installed and signed in to.

use hayai::*;
use klein_app::{App, Onboarding, SettingsSection};
use klein_kit::*;
use klein_look::{icon, icons, *};
use klein_model::account_standing::{antigravity_has_login, can_sign_in};
use klein_model::composer_attachments::NoticeTone;
use klein_model::problems::*;
use klein_model::shared::ipc::provider_label;
use klein_model::time::now;
use klein_wire::*;

use crate::controls::META;
use crate::state::*;

const UI: Type = Type::new(size::TEXT_UI, 20.0);

/// The commands that install each agent, for sh and for Windows, and what signs in to it: a command, then anything to
/// enter inside it.
pub fn install_command(provider: &ProviderId, windows: bool) -> &'static str {
    match (provider, windows) {
        (ProviderId::Codex, false) => "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        (ProviderId::Codex, true) => "irm https://chatgpt.com/codex/install.ps1 | iex",
        (ProviderId::Claude, false) => "curl -fsSL https://claude.ai/install.sh | bash",
        (ProviderId::Claude, true) => "irm https://claude.ai/install.ps1 | iex",
        (ProviderId::Cursor, false) => "curl https://cursor.com/install -fsS | bash",
        (ProviderId::Cursor, true) => "irm 'https://cursor.com/install?win32=true' | iex",
        (ProviderId::Antigravity, false) => "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        (ProviderId::Antigravity, true) => "irm https://antigravity.google/cli/install.ps1 | iex",
        (ProviderId::Opencode, _) => "npm i -g opencode-ai",
        (ProviderId::Pi, _) => "npm i -g @earendil-works/pi-coding-agent",
        _ => "",
    }
}
pub fn sign_in_steps(provider: &ProviderId, path: Option<&str>, version: Option<&str>) -> Vec<&'static str> {
    match provider {
        ProviderId::Codex => vec!["codex login"],
        ProviderId::Claude => vec!["claude auth login"],
        // Its program is `agent`, or only `cursor-agent` where that name was taken or came first.
        ProviderId::Cursor => {
            let name = path.and_then(|p| p.rsplit(['/', '\\']).next()).unwrap_or_default();
            vec![if name.split('.').next() == Some("cursor-agent") { "cursor-agent login" } else { "agent login" }]
        }
        ProviderId::Antigravity => vec![if antigravity_has_login(version) { "agy login" } else { "agy" }],
        ProviderId::Opencode => vec!["opencode auth login"],
        ProviderId::Pi => vec!["pi", "/login"],
        _ => vec![],
    }
}

/// The agent a chat runs on, as far as putting it right needs to know.
#[derive(Clone, PartialEq)]
pub(crate) struct Agent {
    provider: ProviderId,
    status: Option<ProviderStatus>,
    machine: Option<String>,
    offline: bool,
    model: Option<String>,
    can_choose: bool,
    connection: String,
}
fn agent(c: Ctx) -> Option<Agent> {
    c.view.with(|v| {
        let provider = v.provider.clone()?;
        Some(Agent {
            status: v.agents.providers.as_ref().and_then(|all| all.iter().find(|s| s.provider == provider).cloned()),
            machine: v.agents.machine.clone(),
            offline: v.agents.offline,
            model: v.model.clone(),
            can_choose: v.waiting.is_none() && !v.disabled,
            connection: v.connection_id.clone(),
            provider,
        })
    })
}

fn lower(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or(String::new(), |f| f.to_lowercase().chain(c).collect())
}
fn upper(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}

/// The whole of it in a line. On a server, installing and signing in go on with their command.
fn title_of(problem: Problem, a: &Agent, spent: Option<&SpentLimit>, message: Option<&str>) -> String {
    let name = provider_label(&a.provider);
    match problem {
        Problem::Install => format!("{name} isn't installed."),
        Problem::SignIn => format!("{name} is signed out."),
        Problem::Model => "This model isn't available.".into(),
        Problem::Limit => {
            let limit = spent.map_or_else(|| "plan limit".into(), |s| lower(&s.name));
            if spent.is_some_and(|s| s.passed) {
                return format!("{name}'s {limit} should have reset by now.");
            }
            let used = format!("{name}'s {limit} is used up.");
            let own = spent.and_then(|s| s.resets.clone());
            let Some(resets) = own.clone().or_else(|| message.and_then(said_reset)) else { return used };
            // "In 2 hours" in its message counts from when it was said, which may be a while ago.
            let low = resets.to_lowercase();
            let counts = low.split_whitespace().zip(low.split_whitespace().skip(1)).any(|(a, b)| a == "in" && (b.starts_with(|c: char| c.is_ascii_digit()) || b == "a" || b == "an"));
            if own.is_none() && counts {
                return format!("{used} It said \u{201c}{resets}\u{201d}.");
            }
            format!("{used} {}.", upper(&resets))
        }
        Problem::Credits => format!("{name} is out of credits."),
        Problem::Context => "This chat is too long. Start a new one, or choose a model with more room.".into(),
        Problem::Busy => format!("{name} is busy. Try again in a minute."),
        Problem::Network => format!("{name} couldn't connect. Check the internet connection{}.", a.machine.as_ref().map_or(String::new(), |m| format!(" on {m}"))),
        Problem::Server => format!("Can't reach {}.", a.machine.as_deref().unwrap_or("the server")),
    }
}

/// What to run to install or sign in.
fn command(a: &Agent, install: bool) -> El {
    let steps: Vec<&'static str> = if install {
        vec![install_command(&a.provider, a.machine.is_none() && cfg!(target_os = "windows"))]
    } else {
        sign_in_steps(&a.provider, a.status.as_ref().and_then(|s| s.path.as_deref()), a.status.as_ref().and_then(|s| s.version.as_deref()))
    };
    let text = |s: String| words(s, UI).color(|| tokens().foreground);
    let line = row().wrap().align(Align::Center).gap(4.0).min_w(0.0).child(text("Run".into()));
    for (i, step) in steps.iter().enumerate() {
        if i > 0 {
            line.child(text(", then".into()));
        }
        line.child(words(*step, Type::new(size::TEXT_META, 20.0).mono()).color(|| tokens().foreground).min_w(0.0));
        if i == 0 {
            let step = *step;
            line.child(CopyButton::new("Copy command", move || Some(step.to_owned())).size(Size::Sm).el());
        }
    }
    line.child(text(format!("in a terminal{}.", a.machine.as_ref().map_or(String::new(), |m| format!(" on {m}")))))
}

/// Looks at the agent again, and says what it found.
fn recheck(app: App, a: &Agent) -> El {
    let looking = signal(false);
    let found = signal(String::new());
    let (connection, provider) = (a.connection.clone(), a.provider.clone());
    let (wanted, on) = (a.connection.clone(), looking);
    let asked = signal(false);
    effect(move || {
        let busy = app.detecting.with(|d| d.contains(&wanted));
        if !asked.get() || busy {
            return;
        }
        let status = app.providers.with(|all| all.get(&wanted).cloned().flatten()).and_then(|all| all.iter().find(|s| s.provider == provider).cloned());
        on.set(false);
        asked.set(false);
        found.set(match status {
            None => "Couldn't check",
            Some(s) if !s.installed => "Still not found",
            Some(s) if s.authenticated == Some(false) => "Still signed out",
            Some(s) if s.authenticated == Some(true) => "Signed in",
            Some(_) => "Installed",
        }.into());
    });
    let button = Button::new(move || if looking.get() { "Checking\u{2026}" } else { "Check again" }.to_owned())
        .size(Size::Sm)
        .unavailable(looking)
        .lead(move |_| row().child_if(looking, || spinner(12.0)))
        .on_click(move || if !looking.peek() {
            looking.set(true);
            found.set(String::new());
            app.refresh_providers(&connection);
            after(std::time::Duration::from_millis(50), move || asked.set(true));
        });
    row().align(Align::Center).gap(8.0).child(button.el()).child(words(found, UI).color(|| tokens().secondary).role(Role::Status).live(Say::Polite))
}

fn act(label: &str, f: impl Fn() + 'static) -> El {
    Button::new(label.to_owned()).size(Size::Sm).on_click(f).el()
}

type More = std::rc::Rc<dyn Fn() -> El>;

/// A failure and the way on. `again` is the button its place already has.
fn recovery(c: Ctx, a: Agent, problem: Option<Problem>, message: Option<String>, title: Option<String>, again: Option<More>) -> El {
    let app = c.app;
    if problem == Some(Problem::Limit) && a.machine.is_none() {
        untrack(|| app.load_plans());
    }
    let spent = if matches!(problem, Some(Problem::Limit | Problem::Busy)) {
        let plan = app.plans.with(|p| p.get(&a.provider).filter(|_| a.machine.is_none() && problem == Some(Problem::Limit)).cloned().unwrap_or_default());
        spent_limit(&[], &plan, a.model.as_deref(), now())
    } else {
        None
    };
    // "Too many requests" with a limit used up is that limit.
    let shown = if problem == Some(Problem::Busy) && spent.is_some() { Some(Problem::Limit) } else { problem };
    let setup = match shown {
        Some(Problem::Install) => Some(true),
        Some(Problem::SignIn) => Some(false),
        _ => None,
    };
    let said = shown.is_none() && message.as_deref().is_some_and(is_brief);
    // The welcome sets up the agents of this computer only. Elsewhere there is the command.
    let guided = setup.is_some() && a.machine.is_none();
    // Setup looks by itself, and trying again finds out; looking again leads only where neither is there.
    let leads = !guided && again.is_none();
    let text = if said { message.clone().unwrap_or_default() } else {
        title.unwrap_or_else(|| shown.map_or_else(|| format!("{} stopped with an error.", provider_label(&a.provider)), |p| title_of(p, &a, spent.as_ref(), message.as_deref())))
    };
    let heading = col().gap(2.0).grow().min_w(0.0).shrink(1.0).child(words(text, UI).color(|| tokens().foreground));
    if let Some(install) = setup.filter(|_| !guided) {
        heading.child(command(&a, install));
    }
    // The actions extend 3 px above and below the line. Wrapped buttons still have 4 px between them.
    let actions = row().wrap().align(Align::Center).gap_xy(8.0, 10.0);
    let action = |button: El| {
        actions.child(row().h(size::CONTROL_COMPACT - 6.0).align(Align::Center).child(button));
    };
    if matches!(shown, Some(Problem::Limit | Problem::Credits)) && a.machine.is_none() && can_sign_in(&a.provider) {
        let p = a.provider.clone();
        action(act("Add another account", move || app.open_accounts(Some(&p))));
    }
    if matches!(shown, Some(Problem::Model | Problem::Limit | Problem::Credits | Problem::Context)) && a.can_choose {
        action(act("Choose a model", move || c.choose_model.update(|n| *n += 1)));
    }
    if shown == Some(Problem::Server) {
        action(act("Open Machines", move || app.show_machines(None, None)));
    }
    if guided {
        action(act("Open setup", move || app.show_welcome(Onboarding::Welcome)));
    }
    if let Some(again) = &again {
        action(again());
    }
    if leads && setup.is_some() {
        action(recheck(app, &a));
    }
    let open = signal(false);
    let details = message.filter(|_| !said);
    let more = guided || shown == Some(Problem::Limit) || setup.is_some() && !leads;
    if details.is_some() || more {
        action(Button::new(move || if open.get() { "Hide details" } else { "Show details" }.to_owned()).size(Size::Sm).variant(Variant::Ghost).expanded(open).on_click(move || open.update(|o| *o = !*o)).el());
    }
    let panel = move || {
        let panel = col().gap(8.0).w(Len::Part(1.0)).min_w(0.0);
        if let Some(text) = details.clone() {
            let copied = text.clone();
            let message = scroller(words(text, UI).color(|| tokens().secondary).selectable(), Bar::LIST);
            panel.child(row().align(Align::Start).gap(8.0).child(message.el.max_h(160.0).grow().min_w(0.0)).child(CopyButton::new("Copy details", move || Some(copied.clone())).size(Size::Sm).el()));
        }
        if let Some(install) = setup.filter(|_| guided) {
            panel.child(command(&a, install));
        }
        if shown == Some(Problem::Limit) || setup.is_some() && !leads {
            let line = row().wrap().gap(8.0);
            if shown == Some(Problem::Limit) {
                line.child(act("See usage", move || app.open_settings_at(SettingsSection::Usage)));
            }
            if setup.is_some() && !leads {
                line.child(recheck(app, &a));
            }
            panel.child(line);
        }
        panel
    };
    row().wrap().align(Align::Start).gap_xy(12.0, 10.0).grow().min_w(0.0).child(heading).child(actions).child(row().w(Len::Part(1.0)).child_if(open, panel).visible(open))
}

/// One thing said over the text.
fn said(c: Ctx, message: String, role: Role, tone: NoticeTone, long: Option<String>, dismiss: Option<std::rc::Rc<dyn Fn()>>, retry: Option<More>) -> El {
    let who = long.is_some().then(|| agent(c)).flatten();
    let problem = who.as_ref().and_then(|a| start_problem(&message, a.machine.is_some().then_some(a.offline)));
    let recovers = who.is_some() && (problem.is_some() || !is_brief(&message));
    let e = row().align(if recovers { Align::Start } else { Align::Center }).gap(8.0).pad_each(16.0, 10.0, 12.0, 0.0).role(role).live(if role == Role::Alert { Say::Now } else { Say::Polite });
    match who.filter(|_| recovers) {
        Some(a) => {
            let title = if problem.is_none() { long } else { None };
            e.child(recovery(c, a, problem, Some(message), title, retry));
        }
        None => {
            let text = words(message, META).color(move || {
                let t = tokens();
                match tone {
                    NoticeTone::Warning => t.amber,
                    NoticeTone::Note => t.muted,
                    _ => t.rose,
                }
            }).selectable().grow().min_w(0.0);
            e.child(scroller(text, Bar::LIST).el.max_h(90.0).grow().min_w(0.0));
            if let Some(retry) = retry {
                e.child(retry());
            }
        }
    }
    if let Some(f) = dismiss {
        e.child(IconButton::painted("Dismiss", |ink| icon(icons::X, 14.0).color(ink)).size(Size::Xs).tip("Dismiss").on_click(move || f()).el());
    }
    e
}

pub(crate) fn errors(c: Ctx) -> El {
    let start = memo(move || c.view.with(|v| v.start_error.clone()));
    let dictation = memo(move || c.dictation_error());
    let image = memo(move || c.shown_image_warning());
    let signs = memo(move || c.shows_sign_in());
    let agent_word = move || c.view.with(|v| agent_label(v.provider.as_ref(), "The agent"));
    let spoken = memo(move || if c.dictating() { c.app.dictation.with(|d| d.status()) } else { String::new() });
    col()
        .child(row().h(0.0).clip().opacity(0.0).child(words(spoken, META)).role(Role::Status).label(spoken).live(Say::Polite))
        .child(row_of(start, move |message| {
            let again: More = std::rc::Rc::new(move || Button::new("Try again").size(Size::Sm).icon(icons::ROTATE_CCW, 12.0).on_click(move || c.app.restart(&c.id())).el());
            said(c, message, Role::Alert, NoticeTone::Error, Some(format!("{} couldn't start.", untrack(agent_word))), None, Some(again))
        }))
        .child(row_of(dictation, move |message| said(c, message, Role::Alert, NoticeTone::Error, None, Some(std::rc::Rc::new(move || c.app.cancel_dictation())), None)))
        .child(row_of(c.send_note, move |n| said(c, n.message, Role::Alert, n.tone, Some("Your message wasn't sent.".into()), Some(std::rc::Rc::new(move || c.send_note.set(None))), None)))
        .child(row_of(c.attach_note, move |n| said(c, n.message, Role::Status, n.tone, None, Some(std::rc::Rc::new(move || c.attach_note.set(None))), None)))
        .child(col().child_if(signs, move || {
            let e = row().align(Align::Start).gap(8.0).pad_each(16.0, 10.0, 12.0, 0.0).role(Role::Group).label("Sign-in");
            if let Some(a) = untrack(|| agent(c)) {
                let title = format!("{} may be signed out.", provider_label(&a.provider));
                e.child(recovery(c, a, Some(Problem::SignIn), None, Some(title), None));
            }
            e.child(IconButton::painted("Dismiss", |ink| icon(icons::X, 14.0).color(ink)).size(Size::Xs).on_click(move || c.dismiss_sign_in()).el())
        }))
        .child(row_of(image, move |(says, key)| {
            let hide = std::rc::Rc::new(move || c.hidden_image.set(Some(key.clone())));
            said(c, format!("{says} Pick a model that can, or remove the image."), Role::Status, NoticeTone::Warning, None, Some(hide), None)
        }))
}

/// What `build` makes of a value while there is one.
pub(crate) fn row_of<T: PartialEq + Clone + 'static>(value: Signal<Option<T>>, build: impl Fn(T) -> El + 'static) -> El {
    col().dynamic(move || value.get().map(&build).into_iter().collect::<Vec<_>>())
}

/// The start of this new chat failed because its agent is signed out.
pub(crate) fn start_wants_sign_in(c: Ctx) -> bool {
    let Some(message) = c.tab.head.with(|tab| tab.error.clone()) else { return false };
    agent(c).is_some_and(|a| start_problem(&message, a.machine.is_some().then_some(a.offline)) == Some(Problem::SignIn))
}

/// Under a new chat's box, when its start failed.
pub(crate) fn start_failed(c: Ctx, message: String) -> El {
    let line = row().align(Align::Start).gap(8.0).pad(8.0, 0.0).child(col().shrink(0.0).pad_each(0.0, 3.0, 0.0, 0.0).child(icon(icons::ALERT_CIRCLE, 14.0).color(|| tokens().rose)));
    let who = untrack(|| agent(c));
    let problem = who.as_ref().and_then(|a| start_problem(&message, a.machine.is_some().then_some(a.offline)));
    line.child(match who.filter(|_| problem.is_some() || !is_brief(&message)) {
        Some(a) => {
            let title = problem.is_none().then(|| format!("{} couldn't start.", provider_label(&a.provider)));
            recovery(c, a, problem, Some(message), title, None)
        }
        None => scroller(words(message, UI).color(|| tokens().rose).selectable(), Bar::LIST).el.max_h(240.0).grow().min_w(0.0),
    })
}

/// What to do when no agent on a connection is ready: each one's step, and a way to look again once that is done.
pub(crate) fn agent_help(c: Ctx) -> El {
    let app = c.app;
    let all = c.view.with(|v| v.agents.providers.clone()).unwrap_or_default();
    let (local, connection) = c.view.with(|v| (v.agents.machine.is_none(), v.connection_id.clone()));
    let e = col().gap(6.0).pad(8.0, 8.0).child(words(if all.is_empty() { "No agents reachable." } else { "Set up an agent to chat." }, UI).color(|| tokens().foreground));
    if !all.is_empty() {
        e.child(col().gap(4.0).children(all.iter().map(|s| {
            let ready = s.installed && s.authenticated != Some(false);
            let steps = if s.installed { sign_in_steps(&s.provider, s.path.as_deref(), s.version.as_deref()) } else { vec![install_command(&s.provider, local && cfg!(target_os = "windows"))] };
            let what = row().wrap().gap(4.0).grow().min_w(0.0);
            if ready {
                what.child(words("Ready", META).color(|| tokens().muted));
            } else {
                for (i, step) in steps.iter().enumerate() {
                    if i > 0 {
                        what.child(words(", then", META).color(|| tokens().muted));
                    }
                    what.child(words(*step, META.mono()).color(|| tokens().foreground).selectable().min_w(0.0));
                }
            }
            let mark = klein_look::marks::provider_brand(s.provider.as_str()).and_then(|b| klein_look::marks::brand_icon(b, 14.0));
            row().align(Align::Center).gap(10.0)
                .child(row().align(Align::Center).gap(6.0).w(104.0).shrink(0.0).children(mark.map(|m| m.color(|| tokens().muted))).child(words(provider_label(&s.provider).to_owned(), META).color(|| tokens().muted)))
                .child(what)
        })));
    }
    let checking = memo(move || app.detecting.with(|d| d.contains(&connection)));
    let connection = c.now().connection_id.clone();
    let actions = row().wrap().gap(8.0).pad_each(0.0, 2.0, 0.0, 0.0);
    if local {
        actions.child(act("Connect an account", move || app.show_welcome(Onboarding::Account)));
    }
    e.child(actions.child(Button::new(move || if checking.get() { "Checking\u{2026}" } else { "Check again" }.to_owned()).size(Size::Sm).disabled(checking)
        .lead(move |ink| col().child_if(checking, move || spinner(12.0).color(ink)).visible(checking)).on_click(move || app.refresh_providers(&connection)).el()))
}
