//! `shared/agent-setup.ts`: the fixed commands that install each agent and sign in to it. The window shows one and asks;
//! the service looks the same one up and runs nothing else.

use klein_model::account_standing::antigravity_has_login;
use klein_wire::{ProviderId, ProviderStatus, SetupAction};

pub struct Recipe {
    pub provider: ProviderId,
    /// The account people have, which isn't always the name of the program Klein drives.
    pub account: &'static str,
    install: &'static str,
    /// Windows PowerShell's, where the other one is for sh.
    windows_install: Option<&'static str>,
    /// What a person types in a terminal: a command, then anything to enter inside it.
    sign_in: &'static [&'static str],
    /// The sign-in finishes in the browser. The others ask questions in a terminal.
    in_browser: bool,
}

/// The accounts most people have, first.
pub const AGENT_SETUP: [Recipe; 6] = [
    Recipe {
        provider: ProviderId::Codex,
        account: "ChatGPT",
        install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        windows_install: Some("irm https://chatgpt.com/codex/install.ps1 | iex"),
        sign_in: &["codex login"],
        in_browser: true,
    },
    Recipe {
        provider: ProviderId::Claude,
        account: "Claude",
        install: "curl -fsSL https://claude.ai/install.sh | bash",
        windows_install: Some("irm https://claude.ai/install.ps1 | iex"),
        sign_in: &["claude auth login"],
        in_browser: true,
    },
    Recipe {
        provider: ProviderId::Cursor,
        account: "Cursor",
        install: "curl https://cursor.com/install -fsS | bash",
        windows_install: Some("irm 'https://cursor.com/install?win32=true' | iex"),
        sign_in: &["agent login"],
        in_browser: true,
    },
    Recipe {
        provider: ProviderId::Antigravity,
        account: "Google",
        install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        windows_install: Some("irm https://antigravity.google/cli/install.ps1 | iex"),
        sign_in: &["agy"],
        in_browser: true,
    },
    Recipe {
        provider: ProviderId::Opencode,
        account: "OpenCode",
        install: "npm i -g opencode-ai",
        windows_install: None,
        sign_in: &["opencode auth login"],
        in_browser: false,
    },
    Recipe {
        provider: ProviderId::Pi,
        account: "Pi",
        install: "npm i -g @earendil-works/pi-coding-agent",
        windows_install: None,
        sign_in: &["pi", "/login"],
        in_browser: false,
    },
];

fn recipe(provider: &ProviderId) -> Option<&'static Recipe> {
    AGENT_SETUP
        .iter()
        .find(|recipe| recipe.provider == *provider)
}

/// What people call the account an agent runs on.
pub fn account_name(provider: &ProviderId) -> &str {
    recipe(provider).map_or(provider.as_str(), |recipe| recipe.account)
}

pub fn install_command(provider: &ProviderId, platform: &str) -> &'static str {
    recipe(provider).map_or("", |recipe| {
        recipe
            .windows_install
            .filter(|_| platform == "win32")
            .unwrap_or(recipe.install)
    })
}

/// Cursor's CLI is `agent`, or only `cursor-agent` where that name was taken or came first.
pub fn sign_in_steps(status: &ProviderStatus) -> &'static [&'static str] {
    match status.provider {
        ProviderId::Antigravity if antigravity_has_login(status.version.as_deref()) => {
            &["agy login"]
        }
        ProviderId::Cursor if only_cursor_agent(status.path.as_deref().unwrap_or_default()) => {
            &["cursor-agent login"]
        }
        _ => recipe(&status.provider).map_or(&[], |recipe| recipe.sign_in),
    }
}

/// `/[\\/]cursor-agent(?:\.\w+)?$/`
fn only_cursor_agent(path: &str) -> bool {
    let Some(at) = path.rfind(['/', '\\']) else {
        return false;
    };
    let file = &path[at + 1..];
    let word = |end: &str| {
        !end.is_empty()
            && end
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    };
    file.strip_prefix("cursor-agent")
        .is_some_and(|rest| rest.is_empty() || rest.strip_prefix('.').is_some_and(word))
}

/// The one command Klein may run for this step here; none when it's for a terminal.
pub fn setup_command(
    action: &SetupAction,
    status: &ProviderStatus,
    platform: &str,
) -> Option<&'static str> {
    if *action == SetupAction::Install {
        return Some(install_command(&status.provider, platform));
    }
    let step = *sign_in_steps(status).first()?;
    // Started without a terminal, `agy` alone has nowhere to ask.
    (recipe(&status.provider)?.in_browser && step != "agy").then_some(step)
}

/// Where an install command gets the program from.
pub(crate) fn source_of(install: &str) -> String {
    if install.starts_with("npm ") {
        return "npm, and needs Node.js".to_owned();
    }
    let rest = install
        .split_once("https://")
        .map_or(install, |(_, rest)| rest);
    rest.split(['/', ' ', '\'', '?'])
        .next()
        .unwrap_or_default()
        .to_owned()
}

/// Signed in or not knowing otherwise: an agent a chat can start with.
pub fn agent_ready(status: &ProviderStatus) -> bool {
    status.installed && status.authenticated != Some(false)
}

/// Klein knows this one is signed in. Some agents don't say until a chat starts.
pub fn agent_confirmed(status: &ProviderStatus) -> bool {
    status.installed && status.authenticated == Some(true)
}

/// The step that gets an agent going: its install command, else how to sign in.
pub fn agent_steps(status: &ProviderStatus, platform: &str) -> Vec<&'static str> {
    if status.installed {
        sign_in_steps(status).to_vec()
    } else {
        vec![install_command(&status.provider, platform)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(provider: ProviderId, path: &str, version: &str) -> ProviderStatus {
        ProviderStatus {
            provider,
            installed: true,
            path: Some(path.to_owned()),
            version: Some(version.to_owned()),
            ..ProviderStatus::default()
        }
    }

    #[test]
    fn runs_only_what_finishes_in_a_browser() {
        let run = |status: &ProviderStatus| setup_command(&SetupAction::SignIn, status, "linux");
        assert_eq!(
            run(&status(ProviderId::Codex, "", "")),
            Some("codex login")
        );
        assert_eq!(run(&status(ProviderId::Opencode, "", "")), None);
        assert_eq!(run(&status(ProviderId::Antigravity, "", "1.5.9")), None);
        assert_eq!(
            run(&status(ProviderId::Antigravity, "", "1.6.0")),
            Some("agy login")
        );
        assert_eq!(
            setup_command(
                &SetupAction::Install,
                &status(ProviderId::Claude, "", ""),
                "win32"
            ),
            Some("irm https://claude.ai/install.ps1 | iex")
        );
        assert_eq!(install_command(&ProviderId::Pi, "win32"), install_command(&ProviderId::Pi, "linux"));
    }

    #[test]
    fn cursor_goes_by_the_name_it_was_found_under() {
        let of = |path: &str| sign_in_steps(&status(ProviderId::Cursor, path, ""))[0];
        assert_eq!(of("/usr/bin/cursor-agent"), "cursor-agent login");
        assert_eq!(of("C:\\bin\\cursor-agent.cmd"), "cursor-agent login");
        assert_eq!(of("/usr/bin/agent"), "agent login");
        assert_eq!(of("/opt/cursor-agent/agent"), "agent login");
        assert_eq!(of("/opt/cursor-agent.old.x"), "agent login");
    }

    #[test]
    fn says_where_a_program_comes_from() {
        let from = |provider| source_of(install_command(&provider, "linux"));
        assert_eq!(from(ProviderId::Codex), "chatgpt.com");
        assert_eq!(from(ProviderId::Cursor), "cursor.com");
        assert_eq!(from(ProviderId::Pi), "npm, and needs Node.js");
        assert_eq!(
            source_of(install_command(&ProviderId::Cursor, "win32")),
            "cursor.com"
        );
    }
}
