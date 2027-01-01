//! `shared/file-uris.ts`.

use crate::js;

/// Local paths named by `file://` entries in a text/uri-list.
pub fn file_uri_paths(uri_list: &str) -> Vec<String> {
    let entries = uri_list
        .split('\n')
        .map(js::trim)
        .filter(|entry| !entry.is_empty() && !entry.starts_with('#'));
    let paths = entries.filter_map(|entry| {
        let url = url::Url::parse(entry).ok()?;
        if url.scheme() != "file" || !matches!(url.host_str(), None | Some("" | "localhost")) {
            return None;
        }
        let path = js::decode_uri(url.path())?;
        // file:///C:/notes.txt names C:/notes.txt.
        Some(if js::re!(r"^/[a-zA-Z]:/").is_match(&path) {
            path[1..].to_owned()
        } else {
            path
        })
    });
    paths.collect()
}
