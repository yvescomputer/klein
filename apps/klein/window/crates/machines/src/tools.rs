//! Settings → Tools and MCP: the commands Klein opens files and folders with, the MCP servers of local chats, Klein's own, and
//! published sites.

use crate::{common::*, inside::Inside, mcp_host::klein_mcp, sites::sites};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{icons, tokens, words};
use klein_model::{js, shared::{ipc::provider_label, mcp::{McpField, join_command_line, mcp_problems, split_command_line}}};
use klein_wire::*;
use std::{collections::HashSet, rc::Rc};

const PLAIN_TEXT: &str = "The workspace and backups store these settings in plain text. Keep secrets in your keychain.";

/// A command that is saved as it is typed.
fn command(app: App, name: &'static str, title: &'static str, hint: Option<&'static str>, usual: impl Fn() -> String + 'static, now: fn(&klein_wire::Settings) -> &String) -> SettingsControl {
    let text = signal(app.settings.with(|s| now(s).clone()));
    // It can be changed elsewhere, such as by a restored backup.
    effect(move || {
        let kept = app.settings.with(|s| now(s).clone());
        if text.peek() != kept {
            text.set(kept);
        }
    });
    let field = TextField::new(text).mono().hint(usual).on_change(move |t| app.set_setting(name, t)).el().w(200.0);
    let row = SettingsRow::new(title);
    (match hint {
        Some(h) => row.hint(h),
        None => row,
    }, field)
}
type SettingsControl = (SettingsRow, El);

pub fn tools(app: App) -> El {
    let (editor, terminal) = untrack(|| (app.default_editor.get(), app.default_terminal.get()));
    let (a, field) = command(app, "editorCommand", "Editor command", editor.is_none().then_some("Leave blank to auto-detect."), move || app.default_editor.get().unwrap_or_else(|| "code".into()), |s| &s.editor_command);
    let first = a.el(field);
    let (b, field) = command(app, "terminalCommand", "Terminal", terminal.is_none().then_some("No terminal found. Enter a command."), move || app.default_terminal.get().unwrap_or_default(), |s| &s.terminal_command);
    let second = b.divided().el(field);
    let remote = memo(move || app.connections.with(|all| all.iter().any(|c| c.kind == ConnectionInfoKind::Remote)));
    col().children([
        settings_group([first, second]),
        settings_subhead("MCP servers"),
        blurb("Applies only to new local Claude Code and Codex chats. A server that can’t connect is reported in one chat, then stays noted here until it works."),
        servers(app),
        col().child_if(remote, move || col().children([settings_subhead("Klein MCP"), blurb("Let MCP clients run agents on your server."), klein_mcp(app)])),
        settings_subhead("Sites"),
        sites(app),
    ])
}

fn parse_env(text: &str) -> Map<String> {
    text.split('\n').filter_map(|line| line.split_once('=')).filter(|(k, _)| !k.is_empty()).map(|(k, v)| (js::trim(k).to_owned(), v.to_owned())).collect()
}

#[derive(Clone, Copy)]
struct Mcp {
    app: App,
    draft: Signal<Vec<McpServerSetting>>,
    /// Rows keep their own text, so each has a key that stays with it when one above it goes.
    keys: Signal<Vec<u32>>,
    /// Shows problems. A fresh row isn't wrong yet; its problems wait until it's left.
    checked: Signal<bool>,
    added: Signal<Option<u32>>,
    names: Signal<Vec<(u32, El)>>,
}
impl Mcp {
    fn at(self, key: u32) -> Option<usize> {
        self.keys.with(|k| k.iter().position(|k| *k == key))
    }
    fn server(self, key: u32) -> McpServerSetting {
        self.at(key).and_then(|i| self.draft.with(|d| d.get(i).cloned())).unwrap_or_default()
    }
    /// What is not finished stays in the draft; only what can start is saved.
    fn change(self, edit: impl FnOnce(&mut Vec<McpServerSetting>)) {
        self.draft.update(edit);
        let next = self.draft.peek();
        if mcp_problems(&next).is_empty() {
            self.app.set_setting("mcpServers", next);
        }
    }
    fn edit(self, key: u32, edit: impl FnOnce(&mut McpServerSetting)) {
        let Some(i) = untrack(|| self.at(key)) else { return };
        self.change(|d| edit(&mut d[i]));
    }
}

fn servers(app: App) -> El {
    let start = app.settings.with(|s| s.mcp_servers.clone());
    let m = Mcp { app, keys: signal((0..start.len() as u32).collect()), draft: signal(start.clone()), checked: signal(false), added: signal(None), names: signal(vec![]) };
    // What agents ran into, for the servers as they were on opening: an edited one hasn't been tried yet.
    let opened: Rc<HashSet<String>> = Rc::new(start.iter().map(|s| serde_json::to_string(s).unwrap_or_default()).collect());
    let standing = signal(Vec::<McpStanding>::new());
    app.mcp_standing().then(move |r| if let Ok(r) = r { standing.set(r) });
    let next = signal(start.len() as u32);
    let list = col().each(move || m.keys.get(), |k| *k, move |k| server(m, k.peek(), opened.clone(), standing));
    let add = Button::new("Add MCP server").variant(Variant::Page).icon(icons::PLUS, 14.0).on_click(move || {
        let key = next.peek();
        next.set(key + 1);
        m.added.set(Some(key));
        m.draft.update(|d| d.push(McpServerSetting { enabled: true, command: Some(String::new()), args: Some(vec![]), ..Default::default() }));
        m.keys.update(|k| k.push(key));
        m.checked.set(false);
    }).el();
    _ = m.names;
    ADD.set(Some(add));
    on_cleanup(move || if ADD.get() == Some(add) { ADD.set(None) });
    Inside::new(move || m.checked.set(true)).part(add);
    col().children([note(PLAIN_TEXT, 6.0), list, row().child(add)])
}
thread_local! {
    /// Where the keyboard goes once the last server is removed.
    static ADD: std::cell::Cell<Option<El>> = const { std::cell::Cell::new(None) };
}

fn server(m: Mcp, key: u32, opened: Rc<HashSet<String>>, standing: Signal<Vec<McpStanding>>) -> El {
    let now = memo(move || m.server(key));
    let first = now.peek();
    let fresh = m.added.peek() == Some(key);
    let problem = memo(move || {
        if !m.checked.get() {
            return None;
        }
        let at = m.at(key)?;
        m.draft.with(|d| mcp_problems(d)).into_iter().find(|p| p.index == at).map(|p| (p.field, p.message))
    });
    let bad = move |f: McpField| memo(move || problem.with(|p| p.as_ref().is_some_and(|p| p.0 == f)));
    let why = memo(move || problem.with(|p| p.as_ref().map(|p| p.1.clone())).unwrap_or_default());
    let on = memo(move || now.with(|s| s.enabled));
    let dim = move |e: El| e.opacity(move || if on.get() { 1.0 } else { 0.6 });
    // Leaving a row, and not moving within it, is when its problems show.
    let inside = Inside::new(move || m.checked.set(true));

    let name = signal(first.name.clone());
    let mut field = TextField::new(name).label("Server name").hint("name").typed(klein_look::Type::new(klein_look::size::TEXT_UI, 20.0).weight(500.0)).invalid(bad(McpField::Name)).on_change(move |t| {
        // `replace(/\s+/g, "-")`
        let mut said = String::new();
        let mut gap = false;
        for c in t.chars() {
            if js::is_space(c) {
                if !gap {
                    said.push('-');
                }
                gap = true;
            } else {
                gap = false;
                said.push(c);
            }
        }
        if said != t {
            name.set(said.clone());
        }
        m.edit(key, |s| s.name = said);
    });
    if fresh {
        field = field.autofocus();
    }
    let name_field = dim(inside.part(field.el())).grow().min_w(0.0);
    describe(name_field, bad(McpField::Name), why);
    m.names.update(|n| n.push((key, name_field)));
    on_cleanup(move || m.names.update(|n| n.retain(|n| n.0 != key)));

    let line = signal(join_command_line(first.command.as_deref(), first.args.as_deref().unwrap_or_default()));
    let url = signal(first.url.clone().unwrap_or_default());
    let env = signal(first.env.iter().flatten().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("\n"));
    let to_command = move |s: &mut McpServerSetting, line: &str| {
        let mut all = split_command_line(line).into_iter();
        s.url = None;
        s.command = Some(all.next().unwrap_or_default());
        s.args = Some(all.collect());
    };
    let remote = memo(move || now.with(|s| s.url.is_some()));
    let turn = toggle(on, false, move |on| m.edit(key, |s| s.enabled = on)).label(move || format!("Enable {}", Some(name.get()).filter(|n| !n.is_empty()).unwrap_or_else(|| "server".into())));
    let kind = segmented([Segment::new(false, "Command"), Segment::new(true, "URL")], move || remote.get(), false, move |to_url| m.edit(key, |s| {
        if to_url {
            (s.command, s.args) = (None, None);
            s.url = Some(url.peek());
        } else {
            to_command(s, &line.peek());
        }
    })).label("Server type");
    let gone = IconButton::painted("Remove server", |ink| klein_look::icon(icons::TRASH2, 14.0).color(ink)).tip("Remove").danger().on_click(move || {
        let Some(i) = untrack(|| m.at(key)) else { return };
        m.keys.update(|k| _ = k.remove(i));
        m.change(|d| _ = d.remove(i));
        // The button goes with its row, so the one that took its place has the keyboard.
        let add = ADD.get();
        soon(move || {
            let next = m.keys.peek().get(i).copied();
            let to = next.and_then(|k| m.names.peek().iter().find(|n| n.0 == k).map(|n| n.1)).or(add);
            if let Some(e) = to {
                e.autofocus();
            }
        });
    }).el();
    inside.part(turn);
    inside.part(gone);
    let head = row().align(Align::Center).gap(8.0).children([turn, name_field, kind.shrink(0.0), gone]);

    let e = findable(ruled(col().gap(8.0).pad_each(0.0, 17.0, 0.0, 16.0), hairline)).role(Role::Group).label(move || Some(name.get()).filter(|n| !n.is_empty()).unwrap_or_else(|| "New server".into()));
    e.child(head).child(col().gap(8.0).swap(remote, move |remote| {
        if remote {
            let f = TextField::new(url).label("Server URL").hint("https://example.com/mcp").invalid(bad(McpField::Url)).on_change(move |t| m.edit(key, |s| s.url = Some(t.to_owned()))).el();
            describe(f, bad(McpField::Url), why);
            return dim(inside.part(f));
        }
        let f = TextField::new(line).mono().label("Command").hint("npx -y @modelcontextprotocol/server-filesystem .").invalid(bad(McpField::Command)).on_change(move |t| m.edit(key, |s| to_command(s, t))).el();
        describe(f, bad(McpField::Command), why);
        let vars = TextField::area(env, 2).mono().label("Environment").hint("Environment, one per line\nLOG_LEVEL=info").on_change(move |t| {
            let env = Some(parse_env(t)).filter(|e| !e.is_empty());
            m.edit(key, |s| s.env = env);
        }).el();
        col().gap(8.0).children([dim(inside.part(f)), dim(inside.part(vars))])
    }));
    e.child_if(memo(move || problem.with(Option::is_some)), move || words(why, SMALL).color(|| tokens().rose));
    let found = memo(move || {
        let s = now.get();
        if !opened.contains(&serde_json::to_string(&s).unwrap_or_default()) {
            return vec![];
        }
        let name = js::trim(&s.name).to_owned();
        standing.with(|all| all.iter().filter(|e| e.server == name).map(|e| {
            let account = e.account.as_ref().map(|a| format!(" ({a})")).unwrap_or_default();
            format!("{}{account}: {}", provider_label(&e.provider), e.message)
        }).collect::<Vec<_>>())
    });
    e.child_if(memo(move || !found.with(Vec::is_empty)), move || col().gap(8.0).dynamic(move || found.get().into_iter().map(|s| words(s, SMALL).color(|| tokens().amber).pad(2.0, 0.0)).collect()));
    if fresh {
        // The keyboard only brings the name into view; show all of it.
        soon(move || _ = e.reveal());
    }
    e
}
/// `aria-describedby`, while something is wrong with it.
fn describe(field: El, bad: Signal<bool>, why: Signal<String>) {
    field.describe(memo(move || if bad.get() { why.get() } else { String::new() }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variables_are_read_one_a_line() {
        let env = parse_env("A=1\n B = two=2 \nnothing\n=x\nC=");
        assert_eq!(env.into_iter().collect::<Vec<_>>(), [("A".into(), "1".into()), ("B".into(), " two=2 ".into()), ("C".into(), String::new())]);
    }
}
