//! The parts of `shared/visualizations.ts` a timeline needs. Frames themselves are the web crate's.

use serde_json::{Map, Value};

use crate::js::{self, re};
use crate::shared::sites::ShownSite;

pub const VIZ_SCHEME: &str = "klein-viz";
pub const VIZ_SERVER_NAME: &str = "klein-visualize";
pub const VIZ_TOOL_NAME: &str = "show_visualization";

const RESULT_MARK: &str = "klein-visualization:";

pub fn viz_result_line(id: &str) -> String {
    format!("{RESULT_MARK} {id}")
}

pub fn is_viz_id(id: &str) -> bool {
    re!(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").is_match(id)
}

/// The frame address of a visualization Klein keeps.
pub fn viz_snapshot_url(id: &str) -> String {
    format!("{VIZ_SCHEME}://v/{id}")
}

/// Local HTML documents use the sandbox without the inline visualization's height or snapshot limits.
pub fn html_document_url(path: &str) -> String {
    format!("{VIZ_SCHEME}://document/{}", js::base64_url(path))
}

pub fn is_html_path(path: &str) -> bool {
    re!(r"(?i)\.html?$").is_match(path)
}

/// The frame address of a fragment Codex wrote, wherever it wrote it.
pub fn viz_codex_url(path: &str) -> String {
    format!("{VIZ_SCHEME}://codex/{}", js::base64_url(path))
}

/// Which klein-visualize tool a call is, as Claude Code (mcp__server__tool), Codex (server/tool) or Antigravity
/// (mcp_server_tool, the server's `-` kept or made `_`) names it.
pub fn viz_tool_of(name: &str) -> Option<&'static str> {
    [VIZ_TOOL_NAME, "show_media"].into_iter().find(|tool| {
        name.strip_suffix(tool).is_some_and(|start| {
            matches!(
                start,
                "mcp__klein-visualize__"
                    | "klein-visualize/"
                    | "mcp_klein-visualize_"
                    | "mcp_klein_visualize_"
            )
        })
    })
}

/// Whether a tool call is show_visualization or show_media.
pub fn is_viz_tool(name: &str) -> bool {
    viz_tool_of(name).is_some()
}

/// Whether a tool's output already names what it showed.
pub fn has_viz_result(output: &str) -> bool {
    output.contains(RESULT_MARK) || re!(r"(?m)^klein-media: ").is_match(output)
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownMedia {
    pub video: bool,
    pub source: String,
    pub caption: String,
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownViz {
    /// A site publish_site put online: drawn as its card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<ShownSite>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ShownMedia>,
    pub id: String,
    pub title: String,
    pub wide: bool,
}

/// What a show_visualization or show_media call showed, from its input and the result Klein gave it; `None` until it
/// has one.
pub fn shown_viz(input: &Value, output: &str) -> Option<ShownViz> {
    if let Some(line) = re!(r"(?m)^klein-media: (.+)$").captures(output) {
        let media: Value = serde_json::from_str(&line[1]).ok()?;
        let text = |key| media.get(key).and_then(Value::as_str);
        let id = text("id").filter(|id| is_viz_id(id))?;
        let video = match text("kind")? {
            "image" => false,
            "video" => true,
            _ => return None,
        };
        let source = text("source")?;
        let url = url::Url::parse(source).ok()?;
        if !matches!(url.scheme(), "https" | "http")
            && source != format!("klein-media://files/{id}")
        {
            return None;
        }
        if !url.username().is_empty() || url.password().is_some_and(|password| !password.is_empty())
        {
            return None;
        }
        return Some(ShownViz {
            id: id.to_owned(),
            title: text("title").unwrap_or("Media").to_owned(),
            media: Some(ShownMedia {
                video,
                source: source.to_owned(),
                caption: text("caption").unwrap_or_default().to_owned(),
            }),
            ..ShownViz::default()
        });
    }
    let found = re!(r"klein-visualization:\s*([0-9a-f-]{36})").captures(output)?;
    let id = Some(&found[1]).filter(|id| is_viz_id(id))?;
    let args = viz_arguments(input);
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(js::trim)
        .filter(|title| !title.is_empty());
    Some(ShownViz {
        id: id.to_owned(),
        title: title.unwrap_or("Visualization").to_owned(),
        wide: args.get("wide") == Some(&Value::Bool(true)),
        ..ShownViz::default()
    })
}

/// A call's arguments: Claude Code's input is them, Codex's call holds them.
pub fn viz_arguments(input: &Value) -> &Map<String, Value> {
    static NONE: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);
    let record = input.as_object().unwrap_or(&NONE);
    record
        .get("arguments")
        .and_then(Value::as_object)
        .unwrap_or(record)
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexViz {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub wide: bool,
}

/// Codex's reference to a fragment it wrote, from the object in `visualize{"path":...}`.
pub fn codex_viz(json: &str) -> Option<CodexViz> {
    let value: Value = serde_json::from_str(json).ok()?;
    let text = |key| value.get(key).and_then(Value::as_str);
    Some(CodexViz {
        path: text("path").filter(|path| !path.is_empty())?.to_owned(),
        title: text("title")
            .map(js::trim)
            .filter(|title| !title.is_empty())
            .map(str::to_owned),
        wide: text("mode") == Some("wide"),
    })
}
