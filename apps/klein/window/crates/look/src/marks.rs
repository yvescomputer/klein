//! Logos: of the agents and their makers, of code editors, and Klein's own. They belong to their owners; where each was
//! taken from is said in `src/renderer/brand-icons.tsx` and `editor-icons.tsx`.

use crate::{generated::marks::*, motion::{self, EASE_CSS}};
use hayai::*;

pub(crate) struct Logo {
    pub svg: &'static str,
    /// Drawn in the colour of the text.
    pub tinted: bool,
}

fn show(l: &'static Logo, size: f32) -> El {
    // The name is always beside it.
    if l.tinted { hayai::icon(l.svg).color(|| crate::tokens().foreground) } else { image(l.svg.as_bytes()) }.size(size, size).semantics(|s| s.hidden = true)
}
fn find(list: &'static [(&str, Logo)], name: &str) -> Option<&'static Logo> {
    list.iter().find(|l| l.0 == name).map(|l| &l.1)
}

/// A brand's mark ("claude", "codex", ..) in the colour of the text, which is set like that of text. Klein shows them 13 px
/// wide unless a place says otherwise. None for a brand there is no mark for.
pub fn brand_icon(brand: &str, size: f32) -> Option<El> {
    find(BRANDS, brand).map(|l| show(l, size))
}
/// The drawing itself, for where only that will do, such as a sign in an editor.
pub fn brand_svg(brand: &str) -> Option<&'static str> {
    find(BRANDS, brand).map(|l| l.svg)
}
/// The same in its own colours, where it has some.
pub fn brand_icon_in_color(brand: &str, size: f32) -> Option<El> {
    find(BRANDS_IN_COLOR, brand).or_else(|| find(BRANDS, brand)).map(|l| show(l, size))
}

/// The mark of an agent itself: the program one talks to.
pub fn provider_brand(provider: &str) -> Option<&'static str> {
    PROVIDERS.iter().find(|p| p.0 == provider).map(|p| p.1)
}
/// The mark people know an agent by: Claude's burst, not that of its program.
pub fn agent_brand(agent: &str) -> Option<&'static str> {
    if agent == "claude" { Some("claude") } else { provider_brand(agent) }
}
/// Which mark to show next to a model: that of its maker if the id tells, else the agent's own.
pub fn model_brand(provider: &str, model: Option<&str>) -> Option<&'static str> {
    let model = model.unwrap_or("").to_ascii_lowercase();
    // At the start of a word: names follow on `-` or `/`.
    let says = |name: &str| model.match_indices(name).any(|(i, _)| i == 0 || matches!(model.as_bytes()[i - 1], b'-' | b'/'));
    let makers: [(&[&str], &str); 3] = [
        (&["anthropic", "claude", "opus", "sonnet", "haiku", "fable"], "claude"),
        (&["openai", "gpt", "codex", "o1", "o3", "o4"], "openai"),
        (&["google", "gemini"], "gemini"),
    ];
    makers.iter().find(|(names, _)| names.iter().any(|n| says(n))).map(|m| m.1).or_else(|| provider_brand(provider))
}

/// An editor's logo by its name ("Neovim"); None for one Klein has none for. Some are in the colour of the text.
pub fn editor_icon(name: &str, size: f32) -> Option<El> {
    find(EDITORS, name).map(|l| show(l, size))
}
pub(crate) fn known_editor(name: &str) -> Option<&'static str> {
    EDITORS.iter().find(|e| e.0 == name).map(|e| e.0)
}

// ---- Klein ----

/// Klein's mark: a tile in Klein's blue with two eyes, which blink now and then.
pub fn klein_mark(size: f32) -> El {
    klein_mark_looking(size, blinking())
}
/// The same with eyes as far open as one says, 0 to 1.
pub fn klein_mark_looking(size: f32, open: Signal<f32>) -> El {
    let k = size / 36.0;
    let eye = || col().w(4.5 * k).h(move || Len::from(7.5 * k * open.get())).radius(2.25 * k).bg(rgb(0xFFFFFF));
    let eyes = row().pin(Some(11.75 * k), Some(14.25 * k), None, None).h(7.5 * k).gap(3.5 * k).align(Align::Center).children([eye(), eye()]);
    col().size(size, size).children([image(MARK_TILE.as_bytes()).pin(Some(0.0), Some(0.0), None, None).size(size, size), eyes])
}

/// `klein-blink`: how far open the eyes are. 6.5 s a round, and closed for a moment near its end.
fn blinking() -> Signal<f32> {
    const ROUND: f32 = 6.5;
    let (shut, still) = (0.025 * ROUND, 0.94 * ROUND);
    let open = signal(1.0f32);
    if !reduced_motion() {
        fn round(open: Signal<f32>, shut: f32, still: f32) {
            after(std::time::Duration::from_secs_f32(still), move || motion::over(ROUND - still, move |t| {
                let at = t * (ROUND - still);
                let closing = at < shut;
                let k = EASE_CSS.at(if closing { at / shut } else { (at - shut) / (ROUND - still - shut) });
                open.set(if closing { 1.0 - 0.9 * k } else { 0.1 + 0.9 * k });
            }));
        }
        round(open, shut, still);
    }
    open
}

/// The mark in one colour, the text's, its eyes cut out: for rows.
pub fn mono_klein_mark(size: f32) -> El {
    hayai::icon(MARK_MONO).size(size, size)
}
/// The mark looking glum, for an image that's gone.
pub fn sad_klein_mark(size: f32) -> El {
    hayai::icon(MARK_SAD).size(size, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_wear_the_mark_of_their_maker() {
        assert_eq!(model_brand("pi", Some("anthropic/claude-opus-5")), Some("claude"));
        assert_eq!(model_brand("opencode", Some("GPT-5.6-sol")), Some("openai"));
        assert_eq!(model_brand("opencode", Some("openrouter/o3-mini")), Some("openai"));
        assert_eq!(model_brand("cursor", Some("auto")), Some("cursor"));
        assert_eq!(model_brand("claude", None), Some("claude-code"));
        assert_eq!((agent_brand("claude"), agent_brand("pi"), agent_brand("?")), (Some("claude"), Some("pi"), None));
    }
}
