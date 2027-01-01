//! What the page kept in `localStorage`: small things about how the window was left, under the same keys.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Kept in memory, and in a file when there is one.
#[derive(Debug, Default)]
pub struct Keep {
    file: Option<PathBuf>,
    kept: RefCell<BTreeMap<String, String>>,
}

impl Keep {
    /// Kept only while the window is open: for the demo and tests.
    pub fn in_memory() -> Self {
        Self::default()
    }

    /// Kept in this file too. One that can't be read counts as empty.
    pub fn in_file(file: impl Into<PathBuf>) -> Self {
        let file = file.into();
        let kept = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file: Some(file),
            kept: RefCell::new(kept),
        }
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.kept.borrow().get(key).cloned()
    }

    pub fn set(&self, key: &str, value: &str) {
        if self.kept.borrow().get(key).is_some_and(|old| old == value) {
            return;
        }
        self.kept
            .borrow_mut()
            .insert(key.to_owned(), value.to_owned());
        self.write();
    }

    pub fn remove(&self, key: &str) {
        if self.kept.borrow_mut().remove(key).is_some() {
            self.write();
        }
    }

    /// A file that can't be written leaves this session's values in place, as a full `localStorage` did.
    fn write(&self) {
        let Some(file) = &self.file else { return };
        let Ok(text) = serde_json::to_vec(&*self.kept.borrow()) else {
            return;
        };
        if let Some(folder) = file.parent() {
            _ = std::fs::create_dir_all(folder);
        }
        let fresh = file.with_extension("new");
        if std::fs::write(&fresh, text).is_ok() {
            _ = std::fs::rename(&fresh, file);
        }
    }
}
