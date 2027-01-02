//! The folder that `test/ui/parity/reference.sh` writes.

use crate::{dom, seen::Shot};
use hayai::testing::Picture;
use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, time::UNIX_EPOCH};

/// The time a picture was taken. All in milliseconds since 1970.
#[derive(Clone, PartialEq, Debug)]
pub struct Clock {
    /// When the page loaded, which the demo's times count from.
    pub loaded: f64,
    pub now: f64,
    /// Name of the time zone. None: that of this computer.
    pub zone: Option<String>,
}

/// One theme of it.
#[derive(Clone, Debug)]
pub struct Reference {
    dir: PathBuf,
}

impl Reference {
    /// `dir` is the whole folder, with one in it for each theme, or the folder of a theme.
    pub fn open(dir: &Path, theme: &str) -> Result<Reference, String> {
        let found = [dir.join(theme), dir.to_path_buf()].into_iter().find(|d| crate::tour::parts().iter().any(|p| d.join(p).is_dir()));
        found.map(|dir| Reference { dir }).ok_or_else(|| format!("{} has no pictures of the {theme} theme", dir.display()))
    }
    /// The same with parts of any name.
    pub fn in_theme(dir: &Path, theme: &str) -> Result<Reference, String> {
        Some(dir.join(theme)).filter(|d| d.is_dir()).map(|dir| Reference { dir }).ok_or_else(|| format!("{} has no {theme} theme", dir.display()))
    }
    fn file(&self, part: &str, state: &str, kind: &str) -> PathBuf {
        self.dir.join(part).join(format!("{state}.{kind}"))
    }
    pub fn has(&self, part: &str, state: &str) -> bool {
        ["json", "png"].iter().all(|k| self.file(part, state, k).is_file())
    }
    pub fn layout(&self, part: &str, state: &str) -> Result<Value, String> {
        let file = self.file(part, state, "json");
        let bytes = fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", file.display()))
    }
    pub fn shot(&self, part: &str, state: &str) -> Result<Shot, String> {
        let file = self.file(part, state, "png");
        let picture = Picture::load(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        dom::shot(&self.layout(part, state)?, picture)
    }

    /// Physical pixels per logical one, from the head of the picture alone.
    pub fn shot_scale(&self, part: &str, state: &str, width: f32) -> Result<f32, String> {
        let file = self.file(part, state, "png");
        let mut head = [0; 20];
        fs::File::open(&file).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head)).map_err(|e| format!("{}: {e}", file.display()))?;
        Ok(u32::from_be_bytes([head[16], head[17], head[18], head[19]]) as f32 / width)
    }

    /// Steps of a part that did not find what they wanted to press in Electron either.
    pub fn skipped(&self, part: &str) -> Vec<String> {
        let list = self.layout(part, &format!("tour-{part}")).ok();
        let problems = list.as_ref().and_then(|v| v["problems"].as_array()).into_iter().flatten().filter_map(Value::as_str);
        problems.filter_map(|p| p.strip_suffix(": not found")).map(String::from).collect()
    }

    pub fn clock(&self, part: &str, state: &str) -> Result<Clock, String> {
        let layout = self.layout(part, state)?;
        let c = &layout["clock"];
        if let (Some(loaded), Some(now)) = (c["loaded"].as_f64(), c["now"].as_f64()) {
            return Ok(Clock { loaded, now, zone: c["zone"].as_str().map(String::from) });
        }
        // References from before the clock was in them: the file is written right after the picture is taken.
        let file = self.file(part, state, "json");
        let taken = fs::metadata(&file).and_then(|m| m.modified()).map_err(|e| format!("{}: {e}", file.display()))?;
        let now = taken.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.0;
        let log = fs::read_to_string(self.dir.join(part).join("log.txt")).unwrap_or_default();
        Ok(Clock { loaded: started(&log, now).unwrap_or(now - 5000.0), now, zone: None })
    }
}

/// When the page loaded, by Electron's first complaint ("(electron:1): GLib: 15:04:55.680: ..."), which comes 0.4 s before.
/// Only the minutes and seconds count, so the time zone does not matter.
fn started(log: &str, now: f64) -> Option<f64> {
    const HOUR: f64 = 3_600_000.0;
    let at = log.lines().filter(|l| l.contains("(electron:")).find_map(|l| {
        l.split(' ').filter_map(|w| w.strip_suffix(':')).find_map(|w| {
            let parts: Vec<f64> = w.split(':').map_while(|p| p.parse().ok()).collect();
            (parts.len() == 3).then(|| (parts[1] * 60.0 + parts[2]) * 1000.0)
        })
    })?;
    Some(now - (now - at).rem_euclid(HOUR) + 400.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_references_tell_when_they_started() {
        let now = 1_798_815_900_270.0; // 15:05:00.270 UTC
        let log = "\n(electron:1): GLib-GIO-CRITICAL **: 15:04:55.680: g_settings: failed\nbooted in 1276 ms\n";
        assert_eq!(now - started(log, now).unwrap(), 4190.0);
        assert_eq!(started("booted in 12 ms", now), None);
    }
}
