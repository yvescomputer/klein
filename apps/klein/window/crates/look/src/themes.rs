//! Colour themes: those Klein ships, and the user's own from files. From `shared/themes.ts`, whose comments say why.
//! What a palette becomes has to be the same to the last digit, so the sums are kept as they are there.

use crate::generated::themes::THEMES;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Which of the two sides of a theme shows.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Light,
    Dark,
}

/// One mode of a theme, and the format of a theme file's `light` and `dark`. Colours are `#rrggbb`.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Palette {
    pub background: String,
    pub foreground: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidebar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub popover: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub red: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orange: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub yellow: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub green: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cyan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub magenta: Option<String>,
}

/// Where a theme is from.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Builtin,
    Omarchy,
    Custom,
}

/// `ThemeInfo` of the wire.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Theme {
    /// "klein", "catppuccin", "omarchy", or `custom:<file>`.
    pub id: String,
    pub name: String,
    pub source: Source,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<Palette>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark: Option<Palette>,
    /// Custom themes: the file it was read from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Custom themes: why the file couldn't be used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Omarchy: the theme it follows, e.g. "hatsune-miku".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub following: Option<String>,
}

pub const DEFAULT_THEME: &str = "klein";

/// A palette in the program itself.
pub(crate) struct Shipped {
    pub background: &'static str,
    pub foreground: &'static str,
    pub accent: Option<&'static str>,
    pub sidebar: Option<&'static str>,
    pub muted: Option<&'static str>,
    pub popover: Option<&'static str>,
    pub red: Option<&'static str>,
    pub orange: Option<&'static str>,
    pub yellow: Option<&'static str>,
    pub green: Option<&'static str>,
    pub cyan: Option<&'static str>,
    pub blue: Option<&'static str>,
    pub magenta: Option<&'static str>,
}

impl From<&Shipped> for Palette {
    fn from(s: &Shipped) -> Palette {
        let own = |c: Option<&str>| c.map(String::from);
        Palette {
            background: s.background.into(), foreground: s.foreground.into(), accent: own(s.accent), sidebar: own(s.sidebar), muted: own(s.muted),
            popover: own(s.popover), red: own(s.red), orange: own(s.orange), yellow: own(s.yellow), green: own(s.green), cyan: own(s.cyan),
            blue: own(s.blue), magenta: own(s.magenta),
        }
    }
}

/// The themes Klein ships, Klein's own first.
pub fn builtin_themes() -> Vec<Theme> {
    let themes = THEMES.iter().map(|(id, name, light, dark)| Theme {
        id: (*id).into(), name: (*name).into(), source: Source::Builtin, light: light.as_ref().map(Into::into), dark: dark.as_ref().map(Into::into),
        file: None, error: None, following: None,
    });
    themes.collect()
}

impl Theme {
    /// Its palette for a mode, if it has one.
    pub fn palette(&self, mode: Mode) -> Option<&Palette> {
        match mode {
            Mode::Light => self.light.as_ref(),
            Mode::Dark => self.dark.as_ref(),
        }
    }
    /// The mode to show it in: the wanted one if it has it, else the one it has.
    pub fn mode(&self, wanted: Mode) -> Mode {
        match (self.palette(wanted), wanted) {
            (Some(_), _) => wanted,
            (None, Mode::Dark) => Mode::Light,
            (None, Mode::Light) => Mode::Dark,
        }
    }
    /// A theme in one mode only forces it; otherwise the appearance setting stands.
    pub fn forced_mode(&self) -> Option<Mode> {
        match (&self.light, &self.dark) {
            (Some(_), None) => Some(Mode::Light),
            (None, Some(_)) => Some(Mode::Dark),
            _ => None,
        }
    }
}

/// The theme `id` names, or Klein's while it is missing or broken (a custom file deleted, say).
pub fn find_theme(themes: &[Theme], id: &str) -> Theme {
    let found = themes.iter().find(|t| t.id == id).filter(|t| t.light.is_some() || t.dark.is_some());
    found.cloned().unwrap_or_else(|| builtin_themes().swap_remove(0))
}

// ---- Colour arithmetic ----

type Rgb = [f64; 3];

/// `#abc` or `#aabbcc` (any case) as `#aabbcc`; None for anything else.
pub fn normalize_hex(value: &str) -> Option<String> {
    let hex = value.trim().strip_prefix('#')?.to_ascii_lowercase();
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match hex.len() {
        3 => Some(hex.chars().fold("#".into(), |s, c| format!("{s}{c}{c}"))),
        6 => Some(format!("#{hex}")),
        _ => None,
    }
}

/// `#rrggbb` as a number. What is none is black.
pub(crate) fn number(hex: &str) -> u32 {
    hex.strip_prefix('#').and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0)
}
fn parts(hex: &str) -> Rgb {
    let v = number(hex);
    [v >> 16 & 255, v >> 8 & 255, v & 255].map(f64::from)
}
fn hex(c: Rgb) -> String {
    // As `Math.round`, which takes halves up.
    let [r, g, b] = c.map(|v| (v.clamp(0.0, 255.0) + 0.5).floor() as u8);
    format!("#{r:02x}{g:02x}{b:02x}")
}
fn linear(c: f64) -> f64 {
    let c = c / 255.0;
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn encode(c: f64) -> f64 {
    255.0 * if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

pub fn luminance(color: &str) -> f64 {
    let [r, g, b] = parts(color).map(linear);
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

pub fn contrast(a: &str, b: &str) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// `color-mix(in oklab, a weight, b)`, rounded to a colour of eight bits as the TypeScript does.
fn mix(a: &str, b: &str, weight: f64) -> String {
    let lms = |color: &str| {
        let [r, g, b] = parts(color).map(linear);
        [
            (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt(),
            (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt(),
            (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt(),
        ]
    };
    let (a, b) = (lms(a), lms(b));
    let [l, m, s] = [0, 1, 2].map(|i| (a[i] * weight + b[i] * (1.0 - weight)).powi(3));
    hex([
        encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ])
}

/// `color`, pulled toward `ink` just far enough to reach `ratio` against every surface.
fn readable(color: &str, surfaces: &[&str], ink: &str, ratio: f64) -> String {
    let mut weight = 1.0;
    while weight > 0.0 {
        let candidate = mix(color, ink, weight);
        if surfaces.iter().all(|s| contrast(&candidate, s) >= ratio) {
            return candidate;
        }
        weight -= 0.02;
    }
    ink.into()
}

/// The sidebar a palette implies: a step darker than the chat, as Klein's own.
pub fn sidebar_color(p: &Palette, mode: Mode) -> String {
    p.sidebar.clone().unwrap_or_else(|| match mode {
        Mode::Dark => mix(&p.background, "#000000", 0.55),
        Mode::Light => mix(&p.background, &p.foreground, 0.9),
    })
}

/// The variables of the stylesheet that paint a palette, in the order the TypeScript sets them: `("--background", "#1e1e2e")`.
pub fn theme_tokens(p: &Palette, mode: Mode) -> Vec<(String, String)> {
    let dark = mode == Mode::Dark;
    let background = &p.background;
    let sidebar = sidebar_color(p, mode);
    let foreground = readable(&p.foreground, &[background, &sidebar], if dark { "#ffffff" } else { "#000000" }, 7.0);
    let popover = p.popover.clone().unwrap_or_else(|| if dark { mix(&foreground, background, 0.04) } else { mix(background, "#ffffff", 0.4) });
    let tinted = mix(&foreground, background, 0.07);
    let surfaces = [background.as_str(), &sidebar, &popover, &tinted];
    let tint = |c: &Option<String>| c.as_ref().map(|c| readable(c, &surfaces, &foreground, 4.5));
    let accent = tint(&p.accent.clone().or(p.blue.clone()));
    let action = accent.as_ref().map(|a| if dark { mix(a, "#000000", 0.68) } else { a.clone() });
    let muted = p.muted.clone().unwrap_or_else(|| mix(&foreground, background, 0.5));
    let all = [
        ("--background", Some(background.clone())),
        ("--foreground", Some(foreground.clone())),
        ("--strip", Some(sidebar.clone())),
        ("--muted", Some(readable(&muted, &surfaces, &foreground, 4.5))),
        ("--popover", Some(popover.clone())),
        ("--raised", (!dark).then(|| mix(background, "#ffffff", 0.25))),
        ("--accent", accent),
        ("--action", action.map(|a| readable(&a, &["#ffffff"], "#000000", 4.5))),
        ("--p-blue", tint(&p.blue.clone().or(p.accent.clone()))),
        ("--p-violet", tint(&p.magenta)),
        ("--p-teal", tint(&p.cyan)),
        ("--p-green", tint(&p.green)),
        ("--p-amber", tint(&p.yellow.clone().or(p.orange.clone()))),
        ("--p-orange", tint(&p.orange.clone().or(p.yellow.clone()))),
        ("--p-rose", tint(&p.red)),
        ("--p-slate", tint(&Some(mix(&foreground, background, 0.6)))),
        ("--danger", tint(&p.red)),
        ("--on-danger", Some(if dark { background.clone() } else { "#ffffff".into() })),
    ];
    all.into_iter().filter_map(|(name, v)| Some((name.into(), v?))).collect()
}

// ---- Theme files ----

/// A palette from a theme file's object, or why it isn't one.
pub fn parse_palette(input: &Value) -> Result<Palette, String> {
    let object = input.as_object().ok_or("expected an object of colours")?;
    let color = |key: &str| object.get(key).and_then(Value::as_str).and_then(normalize_hex);
    let mut p = Palette {
        background: color("background").ok_or(r##""background" must be a colour like "#1e1e2e""##)?,
        foreground: color("foreground").ok_or(r##""foreground" must be a colour like "#cdd6f4""##)?,
        ..Default::default()
    };
    for (key, to) in [
        ("accent", &mut p.accent), ("sidebar", &mut p.sidebar), ("muted", &mut p.muted), ("popover", &mut p.popover), ("red", &mut p.red),
        ("orange", &mut p.orange), ("yellow", &mut p.yellow), ("green", &mut p.green), ("cyan", &mut p.cyan), ("blue", &mut p.blue),
        ("magenta", &mut p.magenta),
    ] {
        if object.contains_key(key) {
            *to = Some(color(key).ok_or_else(|| format!(r##""{key}" must be a colour like "#89b4fa""##))?);
        }
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        mode: Mode,
        palette: Palette,
        tokens: serde_json::Map<String, Value>,
    }

    /// Against what the TypeScript makes of every palette Klein ships, and of some that leave things out.
    #[test]
    fn palettes_become_the_same_tokens_as_in_the_page() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/themes.json")).unwrap();
        assert!(cases.len() > 20);
        for c in cases {
            let want: Vec<(String, String)> = c.tokens.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().into())).collect();
            assert_eq!(theme_tokens(&c.palette, c.mode), want, "{:?} {:?}", c.mode, c.palette);
        }
    }

    #[test]
    fn a_theme_with_one_mode_forces_it() {
        let all = builtin_themes();
        let (nord, klein) = (find_theme(&all, "nord"), find_theme(&all, "no such theme"));
        assert_eq!((nord.forced_mode(), nord.mode(Mode::Light)), (Some(Mode::Dark), Mode::Dark));
        assert_eq!((klein.id.as_str(), klein.forced_mode(), klein.mode(Mode::Light)), (DEFAULT_THEME, None, Mode::Light));
    }

    #[test]
    fn a_palette_says_what_is_wrong_with_it() {
        let parse = |s: &str| parse_palette(&serde_json::from_str(s).unwrap());
        assert_eq!(parse(r##"{"background":"#ABC","foreground":" #cdd6f4 "}"##).unwrap().background, "#aabbcc");
        assert!(parse(r##"{"background":"blue","foreground":"#fff"}"##).unwrap_err().contains("\"background\""));
        assert!(parse(r##"{"background":"#000","foreground":"#fff","red":"#12"}"##).unwrap_err().contains("\"red\""));
        assert!(parse("[]").is_err());
    }
}
