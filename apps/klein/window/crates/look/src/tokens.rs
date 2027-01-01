//! The variables of `ui/css/tokens.css`, and those of `controls.css` and `soft.css` that are still used, in light and dark
//! and with a colour theme over them. `tokens()` in a property follows all of it.

use crate::{
    color::Lab,
    themes::{DEFAULT_THEME, Mode, Theme, normalize_hex, number, theme_tokens},
};
use hayai::{Color, El, Shadow, Signal, kit::{self, Look}, menu_look, scope, set_menu_look, signal, system};
use std::cell::{Cell, OnceCell};

macro_rules! colors {
    ($($(#[$doc:meta])* $field:ident $css:literal,)*) => {
        /// Every colour, either exact (`Lab`) or ready to paint (`Color`).
        #[derive(Clone, Copy, PartialEq, Debug)]
        pub struct Colors<C> { $($(#[$doc])* pub $field: C,)* }

        impl<C: Copy> Colors<C> {
            fn map<D>(&self, f: impl Fn(C) -> D) -> Colors<D> {
                Colors { $($field: f(self.$field),)* }
            }
            /// Each with the name it has in the stylesheet.
            pub fn each(&self) -> Vec<(&'static str, C)> {
                vec![$(($css, self.$field),)*]
            }
        }
    };
}

colors! {
    background "--background",
    strip "--strip",
    /// What solid fills are mixed on: black swallows a small share of the text colour.
    shade "--shade",
    foreground "--foreground",
    muted "--muted",
    /// Between the text and the muted grey: unselected titles, secondary prose.
    secondary "--secondary",
    hover "--hover",
    selected "--selected",
    pressed "--pressed",
    well "--well",
    faint "--faint",
    row_highlight "--row-highlight",
    sidebar_hover "--sidebar-hover",
    sidebar_selected "--sidebar-selected",
    /// Outlines. `hairline` separates.
    border "--border",
    hairline "--hairline",
    page_line "--page-line",
    image_edge "--image-edge",
    card "--card",
    popover "--popover",
    raised "--raised",
    message_surface "--message-surface",
    overlay "--overlay",
    accent "--accent",
    blue "--p-blue",
    violet "--p-violet",
    teal "--p-teal",
    green "--p-green",
    amber "--p-amber",
    rose "--p-rose",
    slate "--p-slate",
    orange "--p-orange",
    danger "--danger",
    on_danger "--on-danger",
    action "--action",
    on_action "--on-action",
    computer_accent "--computer-accent",
    computer_accent_text "--computer-accent-text",
    glass "--glass",
    glass_edge "--glass-edge",
    /// The colour of `--focus-ring`, which is a line of 2 px.
    focus_ring "--focus-ring",
    action_hover "--action-hover",
    action_edge "--action-edge",
    control_border "--control-border",
    control_surface "--control-surface",
    control_active "--control-active",
    control_label "--control-label",
    /// The light on the ground of the window, top right and bottom left (soft.css). Clear on Klein's own dark ground.
    lamp "--lamp",
    lamp_below "--lamp-below",
}

/// Everything that changes with the theme. Lengths and times do not: see `size` and `motion`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Tokens {
    /// `prefers-color-scheme: dark`.
    pub dark: bool,
    /// `data-theme-overrides`: a colour theme other than Klein's is on.
    pub themed: bool,
    /// `prefers-reduced-transparency`: nothing is frosted.
    pub solid: bool,
    pub color: Colors<Color>,
    /// The same before rounding, for mixes of your own.
    pub exact: Colors<Lab>,
    /// A small lifted part. Shadows are in the order of the stylesheet; give them to `surface::stack`.
    pub elevation_1: [Shadow; 1],
    /// The composer.
    pub elevation_2: [Shadow; 2],
    /// Menus.
    pub elevation_3: [Shadow; 2],
    /// Dialogs and floating windows.
    pub elevation_4: [Shadow; 2],
    /// A line of the glass's edge around `elevation_3`.
    pub popover_shadow: [Shadow; 3],
    /// Its inner part, `inset 0 1px`, is `action_light`.
    pub action_shadow: [Shadow; 2],
    pub action_light: Shadow,
    pub control_shadow: Shadow,
    /// The light on its upper edge, only in the dark.
    pub control_light: Option<Shadow>,
}

impl std::ops::Deref for Tokens {
    type Target = Colors<Color>;
    fn deref(&self) -> &Colors<Color> {
        &self.color
    }
}

/// What decides the tokens.
#[derive(Clone, PartialEq, Debug)]
pub struct Choice {
    pub dark: bool,
    pub solid: bool,
    /// What a colour theme sets on `:root`: the result of `theme_tokens`. Empty for Klein's own.
    pub theme: Vec<(String, String)>,
    /// The accent of the desktop, for the agent's cursor.
    pub computer_accent: Option<Color>,
}

fn shadow(y: f32, blur: f32, spread: f32, color: Color) -> Shadow {
    Shadow { color, x: 0.0, y, blur, spread }
}

impl Choice {
    /// Klein's own colours.
    pub fn klein(dark: bool) -> Choice {
        Choice { dark, solid: false, theme: vec![], computer_accent: None }
    }

    /// Works out the whole stylesheet.
    pub fn tokens(&self) -> Tokens {
        let (dark, themed) = (self.dark, !self.theme.is_empty());
        let set = |name: &str| self.theme.iter().find(|t| t.0 == name).map(|t| Lab::hex(number(&t.1)));
        let by = |light: f64, in_dark: f64| if dark { in_dark } else { light };
        // A value of the sheet, unless the theme sets another.
        let var = |name: &str, light: u32, in_dark: u32| set(name).unwrap_or_else(|| Lab::hex(if dark { in_dark } else { light }));

        let background = var("--background", 0xFBFBFA, 0x000000);
        let shade = if themed { background } else { Lab::hex(if dark { 0x0B0B0C } else { 0xFBFBFA }) };
        let fg = var("--foreground", 0x1B1B1D, 0xEDEDEE);
        let muted = var("--muted", 0x6A6A70, 0x8F8F95);
        let accent = var("--accent", 0x3462D8, 0x7DA2F7);
        let popover = var("--popover", 0xFFFFFF, 0x111112);
        let action = set("--action").unwrap_or(accent);
        let (hover, selected) = (fg.fade(by(0.045, 0.05)), fg.fade(by(0.075, 0.09)));
        let hairline = fg.fade(by(0.08, 0.09));
        let computer = self.computer_accent.map_or(accent, Lab::from);
        let (black, white) = (Lab::hex(0), Lab::hex(0xFFFFFF));
        let glass_edge = fg.fade(0.09);
        // `color-mix(in oklab, var(--foreground), var(--accent) 28%)`, thinned out.
        let lamp = |tint: f64, part: f64| if dark && !themed { Lab::CLEAR } else { accent.mix(tint, fg).fade(part) };

        let exact = Colors {
            background,
            // A theme's own strip is a second ground, which Klein no longer has.
            strip: background,
            shade,
            foreground: fg,
            muted,
            secondary: fg.mix(0.68, muted),
            hover,
            selected,
            pressed: fg.fade(by(0.11, 0.13)),
            well: fg.fade(by(0.035, 0.04)),
            faint: hover,
            row_highlight: selected,
            sidebar_hover: hover,
            sidebar_selected: selected,
            border: fg.mix(if themed { 0.13 } else { by(0.11, 0.13) }, shade),
            hairline,
            page_line: hairline,
            image_edge: fg.fade(0.10),
            card: fg.mix(if themed { 0.035 } else { by(0.025, 0.035) }, shade),
            popover,
            raised: set("--raised").unwrap_or_else(|| if dark { fg.mix(0.16, shade) } else { white }),
            message_surface: fg.fade(if themed { 0.07 } else { by(0.05, 0.08) }),
            overlay: if dark { black.alpha(0.52) } else { Lab::hex(0x141416).alpha(0.26) },
            accent,
            blue: var("--p-blue", 0x2F5FD0, 0x86A9F8),
            violet: var("--p-violet", 0x6D55CF, 0xAB98F5),
            teal: var("--p-teal", 0x0F7474, 0x57BDBD),
            green: var("--p-green", 0x26763C, 0x74C083),
            amber: var("--p-amber", 0x8F5A08, 0xDCAB5C),
            rose: var("--p-rose", 0xB93152, 0xF0819B),
            slate: var("--p-slate", 0x5F6B77, 0x97A3AF),
            orange: var("--p-orange", 0xAD4A17, 0xE69263),
            danger: var("--danger", 0xB93152, 0xF0819B),
            on_danger: var("--on-danger", 0xFFFFFF, 0x1C0A0F),
            action,
            on_action: if themed { background } else { Lab::hex(if dark { 0x0B1226 } else { 0xFFFFFF }) },
            computer_accent: computer,
            // Without `--computer-accent`: the sheet derives it from the accent.
            computer_accent_text: if dark { accent } else { accent.mix(0.88, fg) },
            glass: if self.solid { popover } else { popover.fade(0.72) },
            glass_edge,
            focus_ring: accent.mix(0.80, fg),
            action_hover: action.mix(0.92, black),
            action_edge: if dark { action.mix(0.90, white) } else { action.mix(0.87, black) },
            control_border: fg.mix(by(0.15, 0.16), popover),
            control_surface: if dark { fg.mix(0.06, popover) } else { popover },
            control_active: accent.fade(by(0.10, 0.16)),
            control_label: accent.mix(0.78, fg),
            lamp: lamp(0.28, by(0.06, 0.07)),
            lamp_below: lamp(0.25, 0.04),
        };
        let color = exact.map(Color::from);
        // Shadows are blue-black on light ground.
        let ink = |light: f32, in_dark: f32| if dark { hayai::rgb(0).a(in_dark) } else { hayai::rgb(0x14141E).a(light) };
        let by = |light: f32, in_dark: f32| if dark { in_dark } else { light };
        let elevation_3 = [shadow(2.0, 6.0, 0.0, ink(0.05, 0.26)), shadow(by(12.0, 14.0), by(32.0, 36.0), by(-8.0, -6.0), ink(0.16, 0.55))];
        Tokens {
            dark,
            themed,
            solid: self.solid,
            elevation_1: [shadow(1.0, 2.0, 0.0, ink(0.06, 0.30))],
            elevation_2: [shadow(1.0, 2.0, 0.0, ink(0.04, 0.24)), shadow(by(8.0, 10.0), by(24.0, 28.0), -10.0, ink(0.12, 0.55))],
            elevation_3,
            elevation_4: [shadow(4.0, 12.0, 0.0, ink(0.06, 0.30)), shadow(by(28.0, 32.0), by(72.0, 80.0), by(-12.0, -8.0), ink(0.24, 0.70))],
            popover_shadow: [shadow(0.0, 0.0, 1.0, color.glass_edge), elevation_3[0], elevation_3[1]],
            action_shadow: [shadow(1.0, 2.0, 0.0, color.action.a(0.20)), shadow(2.0, 5.0, 0.0, hayai::rgb(0x082058).a(0.07))],
            action_light: shadow(1.0, 0.0, 0.0, hayai::rgb(0xFFFFFF).a(0.24)),
            control_shadow: shadow(1.0, 2.0, 0.0, if dark { hayai::rgb(0).a(0.18) } else { hayai::rgb(0x082058).a(0.06) }),
            control_light: dark.then(|| shadow(1.0, 0.0, 0.0, hayai::rgb(0xFFFFFF).a(0.04))),
            color,
            exact,
        }
    }
}

// ---- What is on now ----

#[derive(Clone, Copy)]
struct Now {
    choice: Signal<Choice>,
    tokens: Signal<Tokens>,
}

/// Lives as long as the app, whoever asks for it first.
pub(crate) fn forever<T: 'static>(v: T) -> Signal<T> {
    let (s, keep) = scope(|| signal(v));
    std::mem::forget(keep);
    s
}

fn now() -> Now {
    thread_local!(static NOW: OnceCell<Now> = const { OnceCell::new() });
    NOW.with(|n| {
        *n.get_or_init(|| {
            let choice = Choice::klein(system().dark.peek());
            Now { tokens: forever(choice.tokens()), choice: forever(choice) }
        })
    })
}

thread_local!(static GLASS: Cell<bool> = const { Cell::new(false) });
/// Hayai hands the look of `with_look` down to all that is built in it, also later. This one only says where it is.
const ON_GLASS: Color = hayai::rgb(0x010203);

/// To be called before the first `with_look`, and not within one, where Hayai's `menu_look` never comes back.
pub(crate) fn hayai_looks() {
    if !GLASS.replace(true) {
        // Asking for a look of Hayai's for the first time also gives its menus that look, and ours are to stay.
        let menus = menu_look();
        kit::set_look(Look::Hayai.dark(true));
        set_menu_look(menus);
    }
}

/// What `build` makes stands on glass, as dialogs do: what is behind it is not ours to choose, so the quiet grey is one
/// step stronger there. The same as `--muted: var(--secondary)` on an element of the stylesheet.
pub fn on_glass(build: impl FnOnce() -> El) -> El {
    hayai_looks();
    kit::with_look(Look::Hayai.change(|t| t.surface = ON_GLASS), build)
}

/// The same as long as `on` says so, as over a picture that people put behind the window.
pub fn on_glass_while(on: impl Fn() -> bool + 'static, build: impl FnOnce() -> El) -> El {
    hayai_looks();
    kit::with_look(move || if on() { Look::Hayai.change(|t| t.surface = ON_GLASS) } else { Look::Hayai.into() }, build)
}

/// The tokens now. In a property or effect it follows them: `.bg(|| tokens().hover)`.
pub fn tokens() -> Tokens {
    let mut t = now().tokens.get();
    if GLASS.get() && kit::theme().surface == ON_GLASS {
        (t.color.muted, t.exact.muted) = (t.secondary, t.exact.secondary);
    }
    t
}
/// The signal behind `tokens`.
pub fn tokens_signal() -> Signal<Tokens> {
    now().tokens
}
/// What they were made from.
pub fn choice() -> Choice {
    now().choice.peek()
}
/// Changes what they are made from, and repaints what reads them if that makes a difference.
pub fn choose(change: impl FnOnce(&mut Choice)) {
    let n = now();
    let mut c = n.choice.peek();
    change(&mut c);
    n.tokens.set(c.tokens());
    n.choice.set(c);
}

/// Paints `theme` in the mode the window shows (`dark`), or the one it has. Klein's theme sets nothing over the stylesheet.
pub fn apply_theme(theme: &Theme, dark: bool) {
    let mode = theme.mode(if dark { Mode::Dark } else { Mode::Light });
    let palette = theme.palette(mode).filter(|_| theme.id != DEFAULT_THEME);
    choose(|c| (c.dark, c.theme) = (dark, palette.map_or(vec![], |p| theme_tokens(p, mode))));
}

/// What to keep for the next launch, so that it paints in the theme from its first frame. None: nothing, Klein's own is on.
pub fn kept_theme() -> Option<String> {
    let theme = now().choice.peek().theme;
    let map: serde_json::Map<String, serde_json::Value> = theme.into_iter().map(|(k, v)| (k, v.into())).collect();
    (!map.is_empty()).then(|| serde_json::Value::Object(map).to_string())
}
/// The tokens the theme had last time, until the service says which it is now.
pub fn restore_theme(kept: &str) {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str(kept) else { return };
    let usable = |v: &serde_json::Value| v.as_str().filter(|v| v.len() == 7).and_then(normalize_hex);
    let theme = map.iter().filter(|(k, _)| k.starts_with("--")).filter_map(|(k, v)| Some((k.clone(), usable(v)?))).collect();
    choose(|c| c.theme = theme);
}

/// Lengths of the stylesheet, in logical pixels.
pub mod size {
    macro_rules! sizes {
        ($($(#[$doc:meta])* $name:ident $css:literal $v:expr;)*) => {
            $($(#[$doc])* pub const $name: f32 = $v;)*
            /// Each with the name it has in the stylesheet.
            pub const ALL: &[(&str, f32)] = &[$(($css, $name),)*];
        };
    }
    sizes! {
        TEXT_DISPLAY "--text-display" 22.0;
        TEXT_HEADING "--text-heading" 16.0;
        TEXT_TITLE "--text-title" 15.0;
        TEXT_BODY "--text-body" 14.0;
        TEXT_UI "--text-ui" 13.5;
        TEXT_META "--text-meta" 12.5;
        TEXT_MICRO "--text-micro" 11.5;
        TEXT_CODE "--text-code" 12.5;
        /// A weight.
        MEDIUM "--medium" 500.0;
        RADIUS_XS "--radius-xs" 4.0;
        RADIUS_SM "--radius-sm" 6.0;
        RADIUS_MD "--radius-md" 8.0;
        RADIUS_LG "--radius-lg" 12.0;
        RADIUS_XL "--radius-xl" 16.0;
        CARD_RADIUS "--card-radius" 12.0;
        MENU_RADIUS "--menu-radius" 12.0;
        ITEM_RADIUS "--item-radius" 8.0;
        CONTROL_RADIUS "--control-radius" 8.0;
        PEARL_RADIUS "--pearl-radius" 16.0;
        MENU_PAD "--menu-pad" 6.0;
        /// What sits in a corner follows it: the outer radius less the gap between them.
        MENU_ROW_RADIUS "--menu-row-radius" MENU_RADIUS - MENU_PAD;
        TAB_PAD "--tab-pad" 4.0;
        TAB_ROW_RADIUS "--tab-row-radius" PEARL_RADIUS - TAB_PAD;
        ITEM_HEIGHT "--item-height" 32.0;
        CONTROL_HEIGHT "--control-height" 32.0;
        CONTROL_COMPACT "--control-compact" 28.0;
        CONTROL_LARGE "--control-large" 40.0;
        COLUMN "--column" 736.0;
        COLUMN_GUTTER "--column-gutter" 24.0;
        BAR "--bar" 48.0;
        /// The list is drawn this much wider than the width Klein saves.
        LIST_MORE "--list-more" 32.0;
        SCROLLBAR "--scrollbar-size" 10.0;
        /// An opacity.
        DISABLED_OPACITY "--disabled-opacity" 0.45;
    }
    /// Of the line around what has the keyboard.
    pub const FOCUS_RING: f32 = 2.0;
}
