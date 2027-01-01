//! The chat's colours for a page that is part of it (viz-theme.ts).

use hayai::Color;
use klein_look::{Tokens, tokens};
use serde_json::{Value, json};

/// As `getComputedStyle` writes it. Hayai keeps red in the lowest byte.
fn css(color: Color) -> String {
    let part = |shift: u32| (color.0 >> shift) & 255;
    let (red, green, blue, alpha) = (part(0), part(8), part(16), part(24));
    if alpha == 255 {
        format!("rgb({red}, {green}, {blue})")
    } else {
        let alpha = (f64::from(alpha) / 255.0 * 1000.0).round() / 1000.0;
        format!("rgba({red}, {green}, {blue}, {alpha})")
    }
}

/// The theme now: a `VizTheme` of shared/visualizations.ts. Follows the window's in an effect.
pub fn viz_theme() -> Value {
    of(&tokens())
}

fn of(t: &Tokens) -> Value {
    let vars = [
        ("accent", t.faint),
        ("background", t.background),
        ("foreground", t.foreground),
        ("muted-foreground", t.muted),
        ("muted", t.faint),
        ("card", t.card),
        ("card-foreground", t.foreground),
        ("popover", t.popover),
        ("popover-foreground", t.foreground),
        ("border", t.border),
        ("input", t.border),
        ("ring", t.accent),
        ("primary", t.action),
        ("primary-foreground", t.on_action),
        ("secondary", t.faint),
        ("secondary-foreground", t.foreground),
        ("destructive", t.danger),
        ("destructive-foreground", t.on_danger),
        ("blue", t.blue),
        ("green", t.green),
        ("orange", t.orange),
        ("red", t.rose),
        ("purple", t.violet),
        ("yellow", t.amber),
        ("teal", t.teal),
        ("viz-series-1", t.accent),
        ("viz-series-2", t.orange),
        ("viz-series-3", t.teal),
        ("viz-series-4", t.violet),
        ("viz-series-5", t.amber),
        ("viz-series-6", t.rose),
        ("accent-foreground", t.foreground),
    ];
    let vars: serde_json::Map<String, Value> = vars.into_iter().map(|(name, color)| (name.to_owned(), css(color).into())).collect();
    let part = |shift: u32| f64::from((t.background.0 >> shift) & 255);
    let light = (0.2126 * part(0) + 0.7152 * part(8) + 0.0722 * part(16)) / 255.0;
    json!({ "dark": light < 0.4, "vars": vars })
}

#[cfg(test)]
mod tests {
    use super::*;
    use klein_look::Choice;

    #[test]
    fn the_theme_is_told_in_css() {
        let dark = of(&Choice::klein(true).tokens());
        assert_eq!((&dark["dark"], &dark["vars"]["background"]), (&json!(true), &json!("rgb(0, 0, 0)")));
        assert_eq!(dark["vars"]["foreground"], "rgb(237, 237, 238)");
        assert!(dark["vars"]["accent"].as_str().unwrap().starts_with("rgba(237, 237, 238, 0.05"));
        let light = of(&Choice::klein(false).tokens());
        assert_eq!((&light["dark"], &light["vars"]["background"]), (&json!(false), &json!("rgb(251, 251, 250)")));
        assert_eq!(light["vars"].as_object().unwrap().len(), 32);
    }
}
