//! `account-standing.ts` and `shared/provider-accounts.ts`: several accounts of one provider, and how each stands.

use klein_wire::{AccountSwitching, ProviderAccountStatus, ProviderId};

use crate::js::re;
use crate::time::until_time;

/// The account each agent's own command line tool is signed in with.
pub const OWN_ACCOUNT: &str = "default";

/// The providers whose accounts Klein signs in to itself, in the browser. The others take a key.
pub const SIGN_IN_PROVIDERS: [ProviderId; 4] = [
    ProviderId::Claude,
    ProviderId::Codex,
    ProviderId::Antigravity,
    ProviderId::Cursor,
];

/// What most people call theirs; anything else can be typed.
pub const ACCOUNT_LABELS: [&str; 2] = ["Personal", "Work"];

pub fn can_sign_in(provider: &ProviderId) -> bool {
    SIGN_IN_PROVIDERS.contains(provider)
}

/// Added by a sign-in that was never finished. Nobody knows of it, so it isn't shown, and the next try takes it over.
pub fn is_unfinished(account: &ProviderAccountStatus) -> bool {
    account.id != OWN_ACCOUNT
        && !account.enabled
        && account.login_command.is_some()
        && account.email.is_none()
        && account.label.is_none()
        && re!(r"^Account \d+$").is_match(&account.name)
}

/// On, signed in as far as anyone knows, and not used up.
pub fn is_free(account: &ProviderAccountStatus, now: f64) -> bool {
    account.enabled
        && account.signed_in != Some(false)
        && account.limited_until.unwrap_or(0.0) <= now
}

/// The one a new chat runs on: the preferred one, or while that is used up the next one, unless the user switches.
pub fn account_in_use<'a>(
    accounts: &'a [ProviderAccountStatus],
    now: f64,
    switching: &AccountSwitching,
) -> Option<&'a ProviderAccountStatus> {
    let preferred = accounts
        .iter()
        .find(|account| account.preferred == Some(true));
    preferred
        .filter(|account| *switching == AccountSwitching::Manual || is_free(account, now))
        .or_else(|| accounts.iter().find(|account| is_free(account, now)))
}

/// Whether `agy login` exists in this version, which opens the browser by itself. Older ones sign in inside a terminal.
pub fn antigravity_has_login(version: Option<&str>) -> bool {
    let found = re!(r"\d+(?:\.\d+)+").find(version.unwrap_or_default());
    let mut parts = found
        .map_or("", |found| found.as_str())
        .split('.')
        .map(|part| part.parse().unwrap_or(0u64));
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    major > 1 || (major == 1 && minor >= 6)
}

/// What keeps an account from being used now, in a few words.
pub fn held_up(account: &ProviderAccountStatus, now: f64) -> Option<String> {
    if !account.enabled {
        return Some("Off".to_owned());
    }
    if account.signed_in == Some(false) {
        return Some("Signed out".to_owned());
    }
    account
        .limited_until
        .filter(|until| *until > now)
        .map(|until| format!("Used up until {}", until_time(until, now)))
}
