//! `shared/sites.ts`: a page or folder an agent publishes, and the card its reply shows for it.

use klein_wire::{SiteAccess, SiteHost};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js::{self, re};

pub const SITES_SERVER_NAME: &str = "klein-sites";
pub const SITES_PUBLISH_TOOL: &str = "publish_site";

const RESULT_MARK: &str = "klein-site:";

pub fn site_host_label(host: &SiteHost) -> &str {
    match host {
        SiteHost::Cloudflare => "Cloudflare Pages",
        SiteHost::Github => "GitHub Pages",
        SiteHost::Tailnet => "Tailscale",
        SiteHost::Funnel => "Tailscale Funnel",
        SiteHost::Unknown(name) => name,
    }
}

/// What the tool result names, for the chat to draw the site's card from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShownSite {
    pub id: String,
    pub title: String,
    pub host: SiteHost,
    pub access: SiteAccess,
    pub url: String,
    pub updated: bool,
}

pub fn is_site_id(id: &str) -> bool {
    re!(r"^[a-z0-9][a-z0-9-]{2,62}$").is_match(id)
}

pub fn site_result_line(site: &ShownSite) -> String {
    format!(
        "{RESULT_MARK} {}",
        serde_json::to_string(site).expect("plain data")
    )
}

/// Whether a tool call is publish_site, as Claude Code (mcp__server__tool) or Codex (server/tool) names it.
pub fn is_site_tool(name: &str) -> bool {
    matches!(
        name,
        "mcp__klein-sites__publish_site" | "klein-sites/publish_site"
    )
}

/// Whether a tool call is any of klein-sites' tools.
pub fn is_sites_server_tool(name: &str) -> bool {
    name.starts_with("mcp__klein-sites__") || name.starts_with("klein-sites/")
}

/// The site a publish_site call published, from the result Klein gave it.
pub fn shown_site(output: &str) -> Option<ShownSite> {
    let line = re!(r"(?m)^klein-site: (.+)$").captures(output)?;
    let value: Value = serde_json::from_str(&line[1]).ok()?;
    let text = |key| value.get(key).and_then(Value::as_str);
    let host = SiteHost::from(text("host")?);
    let access = SiteAccess::from(text("access")?);
    let site = ShownSite {
        id: text("id").filter(|id| is_site_id(id))?.to_owned(),
        title: text("title")
            .map(js::trim)
            .filter(|title| !title.is_empty())
            .unwrap_or("Site")
            .to_owned(),
        url: text("url")
            .filter(|url| url::Url::parse(url).is_ok_and(|url| url.scheme() == "https"))?
            .to_owned(),
        updated: value.get("updated") == Some(&Value::Bool(true)),
        host,
        access,
    };
    (!matches!(site.host, SiteHost::Unknown(_)) && !matches!(site.access, SiteAccess::Unknown(_)))
        .then_some(site)
}
