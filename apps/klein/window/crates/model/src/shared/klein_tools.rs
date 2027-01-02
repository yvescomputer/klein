//! `shared/klein-tools.ts`: Klein's own tools, whichever agent calls them. Each agent spells an MCP tool its own way;
//! rows need to know which are Klein's, to say what was used in plain words and draw Klein's mark.

use serde_json::Value;

use crate::js::{self, re};

/// The MCP servers built into Klein, and what a row says one of their tools used.
pub const KLEIN_SERVERS: &[(&str, &str)] = &[
    ("klein-computer", "the Computer"),
    ("klein-threads", "Threads"),
    ("klein-sites", "Sites"),
    ("klein-visualize", "Visuals"),
    ("klein-checklist", "the Checklist"),
];

/// klein-threads' tools that work on another computer rather than on a thread.
const MACHINE_TOOLS: &[&str] = &[
    "list_machines",
    "run_remote",
    "remote_job",
    "stop_remote",
    "remote_changes",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KleinTool {
    pub server: &'static str,
    /// The tool's own name, like browser_open.
    pub tool: String,
    /// What it used, as the row says it: "Using the Browser".
    pub place: &'static str,
}

/// Which of Klein's own tools a call is; `None` for any other tool.
///
/// claude: mcp__klein-computer__browser_open, pi: mcp__klein_computer__browser_open, codex: klein-computer/browser_open,
/// antigravity: mcp_klein-computer_browser_open, opencode: klein-computer_browser_open.
pub fn klein_tool(name: &str, title: Option<&str>) -> Option<KleinTool> {
    if !name.contains("klein") && name != "call_mcp_tool" {
        return None;
    }
    let found = re!(
        r"^(?:mcp__?)?(klein[-_](?:computer|threads|sites|visualize|checklist))(?:__?|/)([a-z][a-z_]*)$"
    )
    .captures(name)
    // What Antigravity titles a call it makes through call_mcp_tool.
    .or_else(|| {
        let title = title.filter(|_| name == "call_mcp_tool")?;
        re!(r"^(klein-[a-z]+) \u{b7} ([a-z][a-z_]*)$").captures(title)
    })?;
    let named = found[1].replacen('_', "-", 1);
    let (server, used) = KLEIN_SERVERS.iter().find(|(server, _)| *server == named)?;
    let tool = found[2].to_owned();
    let place = if tool.starts_with("browser_") {
        "the Browser"
    } else if MACHINE_TOOLS.contains(&tool.as_str()) {
        "Machines"
    } else {
        used
    };
    Some(KleinTool {
        server,
        tool,
        place,
    })
}

/// What the call did there, in a few words: "open example.com", "press key Enter". Text it typed stays out of the row:
/// it may be private.
pub fn klein_tool_detail(call: &KleinTool, args: &serde_json::Map<String, Value>) -> String {
    let words = call
        .tool
        .strip_prefix("browser_")
        .unwrap_or(&call.tool)
        .replace('_', " ");
    for key in ["url", "command", "keys", "app_id", "title"] {
        let Some(value) = args
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !js::is_blank(value))
        else {
            continue;
        };
        let said = if key == "url" {
            short_url(value)
        } else {
            js::trim(value)
                .split('\n')
                .next()
                .unwrap_or_default()
                .to_owned()
        };
        return format!("{words} {said}");
    }
    words
}

/// An address as people say it: no scheme, www, query or trailing slash.
fn short_url(value: &str) -> String {
    let Ok(url) = url::Url::parse(value) else {
        return value.to_owned();
    };
    let Some(host) = url.host_str().filter(|host| !host.is_empty()) else {
        return value.to_owned();
    };
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = url.path();
    format!(
        "{}{port}{}",
        host.strip_prefix("www.").unwrap_or(host),
        path.strip_suffix('/').unwrap_or(path)
    )
}
