//! `shared/image-reads.ts`.

use serde_json::Value;

use crate::js::re;

/// The image file a tool call that reads files was given, if it was one.
pub fn image_input_path(input: &Value) -> Option<&str> {
    let path = input.as_str().or_else(|| {
        ["file_path", "filePath", "path"]
            .iter()
            .filter_map(|key| input.get(key)?.as_str())
            .find(|path| !path.is_empty())
    })?;
    re!(r"(?i)\.(png|jpe?g|gif|webp)$")
        .is_match(path)
        .then_some(path)
}
