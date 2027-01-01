//! `shared/presets.ts`: named looks. A colour theme, its mode, the background and the pet, saved together and applied as
//! one. The image itself stays in the backdrop library.

use klein_model::settings_patch::SettingsPatch;
use klein_wire::{AppearancePreset, BackdropSetting, Settings};
use serde_json::json;

/// How many looks Settings keeps.
pub const PRESET_LIMIT: usize = 24;
/// A name has to fit on a card.
pub const PRESET_NAME_MAX: usize = 40;

fn first(text: &str, units: usize) -> String {
    let mut out = String::new();
    let mut length = 0;
    for letter in text.chars() {
        length += letter.len_utf16();
        if length > units {
            break;
        }
        out.push(letter);
    }
    out
}

/// A name without extra spaces and short enough for a card. Empty when nothing is left.
pub fn preset_name(value: &str) -> String {
    let words: Vec<&str> = value.split_whitespace().collect();
    first(&words.join(" "), PRESET_NAME_MAX)
}

/// Older settings with an image predate the background switch.
pub fn backdrop_active(backdrop: &BackdropSetting) -> bool {
    backdrop.enabled && !backdrop.image.is_empty()
}

pub fn same_backdrop(a: &BackdropSetting, b: &BackdropSetting) -> bool {
    backdrop_active(a) == backdrop_active(b)
        && BackdropSetting {
            enabled: b.enabled,
            ..a.clone()
        } == *b
}

/// The preset is the look on screen: same theme, mode, background, and pet, if it has one.
pub fn same_appearance(preset: &AppearancePreset, settings: &Settings) -> bool {
    preset.theme == settings.theme
        && preset.color_theme == settings.color_theme
        && same_backdrop(&preset.backdrop, &settings.backdrop)
        && preset
            .pet
            .as_ref()
            .is_none_or(|pet| *pet == settings.pet.id)
}

/// The settings that put a preset's look on screen; a preset from before pets leaves the pet alone.
pub fn preset_look(preset: &AppearancePreset, settings: &Settings) -> SettingsPatch {
    let mut patch = SettingsPatch::new();
    patch.insert("theme".to_owned(), json!(preset.theme));
    patch.insert("colorTheme".to_owned(), json!(preset.color_theme));
    patch.insert("backdrop".to_owned(), json!(preset.backdrop));
    if let Some(pet) = &preset.pet {
        let mut own = settings.pet.clone();
        own.id.clone_from(pet);
        patch.insert("pet".to_owned(), json!(own));
    }
    patch
}

/// The theme's name, or "Name 2" when that look is already saved under it.
pub fn suggest_preset_name(theme_name: &str, presets: &[AppearancePreset]) -> String {
    let base = match preset_name(theme_name) {
        name if name.is_empty() => "Look".to_owned(),
        name => name,
    };
    let taken = |name: &str| presets.iter().any(|preset| preset.name == name);
    if !taken(&base) {
        return base;
    }
    for n in 2..1000 {
        let suffix = format!(" {n}");
        let candidate = format!("{}{suffix}", first(&base, PRESET_NAME_MAX - suffix.len()));
        if !taken(&candidate) {
            return candidate;
        }
    }
    base
}

/// The current theme, mode, background and pet, under this name.
pub fn capture_preset(settings: &Settings, name: &str, id: &str) -> AppearancePreset {
    AppearancePreset {
        id: id.to_owned(),
        name: preset_name(name),
        theme: settings.theme.clone(),
        color_theme: settings.color_theme.clone(),
        backdrop: settings.backdrop.clone(),
        pet: Some(settings.pet.id.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use klein_model::shared::ipc::default_settings;

    fn preset(name: &str) -> AppearancePreset {
        capture_preset(default_settings(), name, name)
    }

    #[test]
    fn names_fit_on_a_card() {
        assert_eq!(preset_name("  My   look \n"), "My look");
        assert_eq!(preset_name(&"a".repeat(60)).len(), PRESET_NAME_MAX);
        assert_eq!(suggest_preset_name("", &[]), "Look");
        assert_eq!(suggest_preset_name("Klein", &[preset("Klein")]), "Klein 2");
        let long = "b".repeat(40);
        assert_eq!(
            suggest_preset_name(&long, &[preset(&long)]),
            format!("{} 2", "b".repeat(38))
        );
    }

    #[test]
    fn a_background_switched_off_is_the_same_as_none() {
        let mut look = preset("Look");
        let mut settings = default_settings().clone();
        assert!(same_appearance(&look, &settings));
        settings.backdrop.image = String::new();
        look.backdrop.image = String::new();
        look.backdrop.enabled = !settings.backdrop.enabled;
        assert!(same_appearance(&look, &settings));
        look.pet = Some("other".to_owned());
        assert!(!same_appearance(&look, &settings));
        look.pet = None;
        assert!(same_appearance(&look, &settings));
        assert!(!preset_look(&look, &settings).contains_key("pet"));
    }
}
