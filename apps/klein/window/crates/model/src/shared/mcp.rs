//! `shared/mcp.ts`: the command lines of MCP servers as people type them, and what keeps one from starting.

use std::collections::HashSet;

use klein_wire::McpServerSetting;

use crate::js;

/// Splits a command line into words the way a POSIX shell quotes them: '…' is literal, "…" takes \" for a quote, and
/// outside quotes a backslash escapes a space or quote. Other backslashes stay, so Windows paths type as they are. An
/// unterminated quote runs to the end of the line.
pub fn split_command_line(line: &str) -> Vec<String> {
    let (mut words, mut word, mut in_word) = (Vec::new(), String::new(), false);
    let mut quote = None;
    let mut chars = line.chars().peekable();
    while let Some(char) = chars.next() {
        match quote {
            Some(open) if char == open => quote = None,
            Some('"') if char == '\\' && chars.peek() == Some(&'"') => word.extend(chars.next()),
            Some(_) => word.push(char),
            None if js::is_space(char) => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                }
                in_word = false;
            }
            None => {
                in_word = true;
                let escapes = |next: &char| js::is_space(*next) || matches!(next, '\'' | '"');
                match char {
                    '\'' | '"' => quote = Some(char),
                    '\\' if chars.peek().is_some_and(escapes) => word.extend(chars.next()),
                    _ => word.push(char),
                }
            }
        }
    }
    if in_word {
        words.push(word);
    }
    words
}

/// One word for a command line that `split_command_line` reads back unchanged.
pub fn quote_word(word: &str) -> String {
    let plain = |char: char| !js::is_space(char) && !matches!(char, '\'' | '"');
    if !word.is_empty() && word.chars().all(plain) && !word.ends_with('\\') {
        return word.to_owned();
    }
    format!("'{}'", word.replace('\'', r"'\''"))
}

pub fn join_command_line(command: Option<&str>, args: &[String]) -> String {
    let command = command.filter(|command| !command.is_empty());
    let words = command.into_iter().chain(args.iter().map(String::as_str));
    words.map(quote_word).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpField {
    Name,
    Command,
    Url,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpProblem {
    /// The server's position in the list.
    pub index: usize,
    pub field: McpField,
    pub message: String,
}

fn valid_url(text: &str) -> bool {
    url::Url::parse(js::trim(text)).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

/// What stops each enabled server from starting, at most one per server. Disabled ones may be left half done; they are
/// checked when switched on.
pub fn mcp_problems(servers: &[McpServerSetting]) -> Vec<McpProblem> {
    let mut names = HashSet::new();
    let mut problems = Vec::new();
    for (index, server) in servers.iter().enumerate().filter(|(_, server)| server.enabled) {
        let name = js::trim(&server.name);
        let found = if name.is_empty() {
            Some((McpField::Name, "Give this server a name.".to_owned()))
        } else if names.contains(name) {
            Some((McpField::Name, format!("Another server is already called “{name}”.")))
        } else if server.url.as_deref().is_some_and(|url| !valid_url(url)) {
            Some((McpField::Url, "Enter the server’s http:// or https:// address.".to_owned()))
        } else if server.url.is_none() && js::trim(server.command.as_deref().unwrap_or_default()).is_empty() {
            Some((McpField::Command, "Enter the command that starts this server.".to_owned()))
        } else {
            None
        };
        problems.extend(found.map(|(field, message)| McpProblem { index, field, message }));
        names.insert(name);
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(all: &[&str]) -> Vec<String> {
        all.iter().map(|word| (*word).to_owned()).collect()
    }

    #[test]
    fn splits_on_space_and_honours_both_kinds_of_quote() {
        for (line, want) in [
            ("  npx -y  @scope/server --flag ", &["npx", "-y", "@scope/server", "--flag"][..]),
            (r#"node '{"root": "/tmp"}'"#, &["node", r#"{"root": "/tmp"}"#]),
            (r#""/opt/My App/server" --name "it's""#, &["/opt/My App/server", "--name", "it's"]),
            (r#"--root="/my dir" ''"#, &["--root=/my dir", ""]),
            (r#"say "a \"b\"""#, &["say", r#"a "b""#]),
            (r"/opt/My\ App/server it\'s", &["/opt/My App/server", "it's"]),
            (r"C:\tools\server.exe --dir C:\data", &[r"C:\tools\server.exe", "--dir", r"C:\data"]),
            (r#"node '{"a": 1"#, &["node", r#"{"a": 1"#]),
        ] {
            assert_eq!(split_command_line(line), words(want), "{line}");
        }
    }

    #[test]
    fn quotes_only_what_needs_it_and_reads_it_back() {
        assert_eq!(join_command_line(Some("npx"), &words(&["-y", "@scope/server"])), "npx -y @scope/server");
        assert_eq!(quote_word(""), "''");
        assert_eq!(quote_word("it's"), r"'it'\''s'");
        assert_eq!(quote_word(r"C:\dir\"), r"'C:\dir\'");
        let args = words(&["it's", "a \"b\" c", "", r"back\", r"C:\a b\", "--x=1"]);
        let line = join_command_line(Some("/opt/My App/run"), &args);
        assert_eq!(split_command_line(&line)[1..], args[..]);
    }

    #[test]
    fn says_what_keeps_a_server_from_starting() {
        let server = |name: &str, command: Option<&str>, url: Option<&str>, enabled| McpServerSetting {
            name: name.into(), command: command.map(Into::into), url: url.map(Into::into), enabled, ..Default::default()
        };
        let found = mcp_problems(&[
            server("  ", Some("run"), None, true),
            server("docs", Some("run"), None, true),
            server("docs", Some("run"), None, true),
            server("blank", Some(" "), None, true),
            server("web", None, Some("ftp://example.com"), true),
            server("", None, None, false),
            server("fine", None, Some(" https://example.com/mcp"), true),
        ]);
        let found: Vec<_> = found.iter().map(|problem| (problem.index, problem.field)).collect();
        assert_eq!(found, [(0, McpField::Name), (2, McpField::Name), (3, McpField::Command), (4, McpField::Url)]);
    }
}
