import Observation
import SwiftUI
import UIKit

/// A theme: one accent and the neutrals it sits on, each in a light and a
/// dark shade. Named after Yves Klein's work, as the app is: every theme is
/// one of his monochromes.
struct Palette: Identifiable, Equatable {
    let id: String
    let name: String
    /// The gallery placard under its swatch.
    let placard: String

    let accent: Color
    /// The accent under `onAccent` text and glyphs.
    let accentFill: Color
    let onAccent: Color
    /// Behind threads and plain lists.
    let screen: Color
    /// Behind grouped lists and sheets.
    let grouped: Color
    /// Rows and cards on `grouped`.
    let card: Color
    /// Behind the reader's own messages, on `screen`.
    let bubble: Color
    let foreground: Color
    /// Less important text: at least 4.5:1 on the screen and on cards.
    let muted: Color
    /// Chevrons and disabled symbols; too faint for text.
    let tertiary: Color
    let syntaxKeyword: Color
    /// Set when the theme comes in one mode only: it forces that mode.
    var scheme: ColorScheme?
    /// Swatch for the picker: the accent in each mode.
    var swatch: (light: Color, dark: Color)?

    static func == (lhs: Palette, rhs: Palette) -> Bool { lhs.id == rhs.id }

    /// A desktop theme, carried over: its palettes give the screen, the text
    /// and the accent; the in-between greys are mixed from them.
    init?(desktop theme: AppearanceInfo.ThemeInfo, computer: String) {
        guard let light = theme.light ?? theme.dark, let dark = theme.dark ?? theme.light else { return nil }
        func colors(_ palette: AppearanceInfo.Palette) -> [String: UIColor]? {
            guard let background = UIColor(hexString: palette.background),
                  let foreground = UIColor(hexString: palette.foreground) else { return nil }
            let accent = palette.accent.flatMap(UIColor.init(hexString:))
                ?? palette.blue.flatMap(UIColor.init(hexString:)) ?? foreground
            return [
                "accent": accent,
                // Whichever of black and white stands out more on it (WCAG's
                // crossover: past 0.179, black text has the better contrast).
                "onAccent": accent.luminance > 0.179 ? .black : .white,
                "screen": background,
                "card": palette.popover.flatMap(UIColor.init(hexString:)) ?? background.mixed(with: foreground, 0.05),
                "foreground": foreground,
                "bubble": background.mixed(with: foreground, 0.09),
                "muted": palette.muted.flatMap(UIColor.init(hexString:)) ?? foreground.mixed(with: background, 0.42),
                "tertiary": foreground.mixed(with: background, 0.6),
            ]
        }
        guard let lightColors = colors(light), let darkColors = colors(dark) else { return nil }
        func pair(_ key: String, raised: UIColor? = nil) -> Color {
            Self.dynamic(light: lightColors[key]!, dark: darkColors[key]!, raised: raised)
        }
        let raised = darkColors["card"]!
        id = "desktop:\(theme.id)"
        name = theme.name
        placard = "From \(computer)"
        accent = pair("accent")
        accentFill = pair("accent")
        onAccent = pair("onAccent")
        screen = pair("screen", raised: raised)
        grouped = pair("screen", raised: raised)
        card = pair("card", raised: raised.mixed(with: darkColors["foreground"]!, 0.07))
        bubble = pair("bubble")
        foreground = pair("foreground")
        muted = pair("muted")
        tertiary = pair("tertiary")
        syntaxKeyword = pair("accent")
        scheme = theme.light == nil ? .dark : theme.dark == nil ? .light : nil
        swatch = (Color(lightColors["screen"]!), Color(darkColors["screen"]!))
    }

    /// Light and dark as hex, e.g. `0x002FA7`.
    private typealias Pair = (light: UInt32, dark: UInt32)

    private init(
        id: String,
        name: String,
        placard: String,
        accent: Pair,
        accentFill: Pair,
        onAccent: Pair = (0xFFFFFF, 0xFFFFFF),
        screen: Pair,
        grouped: Pair? = nil,
        card: Pair,
        foreground: Pair = (0x000000, 0xFFFFFF),
        muted: Pair = (0x6A6A6F, 0x98989F),
        tertiary: Pair = (0xB5B5BA, 0x5B5B60),
        keyword: Pair
    ) {
        self.id = id
        self.name = name
        self.placard = placard
        self.accent = Self.dynamic(accent)
        self.accentFill = Self.dynamic(accentFill)
        self.onAccent = Self.dynamic(onAccent)
        let raised = UIColor(hex: card.dark), ink = UIColor(hex: foreground.dark)
        self.screen = Self.dynamic(screen, raised: raised)
        self.grouped = Self.dynamic(grouped ?? screen, raised: raised)
        self.card = Self.dynamic(card, raised: raised.mixed(with: ink, 0.07))
        bubble = Color(UIColor { traits in
            guard traits.userInterfaceStyle == .dark else {
                return UIColor(hex: screen.light).mixed(with: UIColor(hex: foreground.light), 0.07)
            }
            return (traits.userInterfaceLevel == .elevated ? raised : UIColor(hex: screen.dark)).mixed(with: ink, 0.14)
        })
        self.foreground = Self.dynamic(foreground)
        self.muted = Self.dynamic(muted)
        self.tertiary = Self.dynamic(tertiary)
        syntaxKeyword = Self.dynamic(keyword)
    }

    private static func dynamic(_ pair: Pair, raised: UIColor? = nil) -> Color {
        dynamic(light: UIColor(hex: pair.light), dark: UIColor(hex: pair.dark), raised: raised)
    }

    /// In the dark a sheet can't cast a shadow, so as on the rest of the
    /// system its ground is a step lighter than the page under it.
    private static func dynamic(light: UIColor, dark: UIColor, raised: UIColor?) -> Color {
        Color(UIColor {
            guard $0.userInterfaceStyle == .dark else { return light }
            return $0.userInterfaceLevel == .elevated ? raised ?? dark : dark
        })
    }

    // MARK: the collection

    /// The system's own white, black and greys; blue only where it acts.
    static let klein = Palette(
        id: "klein",
        name: "Klein",
        placard: "IKB 79, International Klein Blue",
        accent: (Metrics.fill.light, 0x799DFF),
        accentFill: Metrics.fill,
        screen: (0xFFFFFF, 0x000000),
        grouped: (0xF2F2F7, 0x000000),
        card: (0xFFFFFF, 0x1C1C1E),
        keyword: (Metrics.fill.light, 0x8FA8FF)
    )

    static let monogold = Palette(
        id: "monogold",
        name: "Monogold",
        placard: "MG 18, gold leaf on panel",
        accent: (0x8A6100, 0xE3B54A),
        accentFill: (0x8F6406, 0x946E16),
        screen: (0xF4F0E6, 0x0D0B07),
        card: (0xFFFDF7, 0x1A170F),
        foreground: (0x2B2516, 0xF5EFE0),
        muted: (0x6F6650, 0x958B74),
        tertiary: (0x9B9177, 0x655D4A),
        keyword: (0x8A6100, 0xF0C869)
    )

    static let monopink = Palette(
        id: "monopink",
        name: "Monopink",
        placard: "MP 16, dry pigment, rose madder",
        accent: (0xA8305F, 0xF28DB5),
        accentFill: (0xA8305F, 0xB8466F),
        screen: (0xF7EFF2, 0x0F0A0C),
        card: (0xFFFFFF, 0x1B1216),
        foreground: (0x2A1E23, 0xF7EEF1),
        muted: (0x705D65, 0x97848C),
        tertiary: (0x9C8A92, 0x67575E),
        keyword: (0xA8305F, 0xF5A3C3)
    )

    static let vide = Palette(
        id: "vide",
        name: "Le Vide",
        placard: "The Void, an empty gallery, 1958",
        accent: (0x111111, 0xF2F2F2),
        accentFill: (0x111111, 0xEDEDED),
        onAccent: (0xFFFFFF, 0x0A0A0A),
        screen: (0xFFFFFF, 0x000000),
        card: (0xFAFAFA, 0x111111),
        keyword: (0x111111, 0xFFFFFF)
    )

    static let feu = Palette(
        id: "feu",
        name: "Feu",
        placard: "F 80, fire on cardboard",
        accent: (0xB93A0B, 0xFB8B4B),
        accentFill: (0xB93A0B, 0xC9480F),
        screen: (0xF6F1EE, 0x0D0907),
        card: (0xFFFFFF, 0x1A1310),
        foreground: (0x2A1F1A, 0xF7EFEA),
        muted: (0x6E5D55, 0x968780),
        tertiary: (0x9A8A82, 0x675A54),
        keyword: (0xB93A0B, 0xFFA06B)
    )

    static let cosmogonie = Palette(
        id: "cosmogonie",
        name: "Cosmogonie",
        placard: "COS 10, rain and reeds on paper",
        accent: (0x2C6A4D, 0x6FCF9F),
        accentFill: (0x2C6A4D, 0x2E7A56),
        screen: (0xEEF3EF, 0x080B09),
        card: (0xFFFFFF, 0x111713),
        foreground: (0x1D2621, 0xEEF5F0),
        muted: (0x5E6D64, 0x86968C),
        tertiary: (0x8A988F, 0x56635B),
        keyword: (0x2C6A4D, 0x86E0B2)
    )

    static let all: [Palette] = [.klein, .monogold, .monopink, .feu, .cosmogonie, .vide]
}

/// The theme in use and whether the app follows the system's light and
/// dark. A plain observable, not main-actor bound: `Theme`'s colours read it
/// from any view body, and that read is what redraws a view on a change.
///
/// By default the app follows the paired computer: the desktop app's theme,
/// light or dark as it is set there. Picking a theme here stops that.
@Observable
final class ThemeStore: @unchecked Sendable {
    static let shared = ThemeStore()

    enum Appearance: String, CaseIterable, Identifiable {
        case system, light, dark
        var id: String { rawValue }
        var label: String { rawValue.capitalized }
        var colorScheme: ColorScheme? {
            switch self {
            case .system: return nil
            case .light: return .light
            case .dark: return .dark
            }
        }
    }

    /// The computer's themes, as last heard (kept for launching offline).
    struct Desktop {
        let computer: String
        let themes: [Palette]
        /// The one in use there.
        let current: Palette?
        let appearance: Appearance
    }

    private(set) var desktop: Desktop?

    /// Look like the computer: its theme, and its light or dark.
    var followsDesktop: Bool {
        didSet { UserDefaults.standard.set(followsDesktop, forKey: "theme-follows-desktop") }
    }

    /// The theme picked here, when not following.
    private(set) var chosen: Palette

    var appearance: Appearance {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: "theme-appearance") }
    }

    /// The theme showing.
    var palette: Palette {
        if followsDesktop, let current = desktop?.current { return current }
        return chosen
    }

    /// Light, dark, or nil for the system's: a one-mode theme forces its
    /// mode; following the computer takes its setting.
    var colorScheme: ColorScheme? {
        if let forced = palette.scheme { return forced }
        if followsDesktop, let desktop { return desktop.appearance.colorScheme }
        return appearance.colorScheme
    }

    /// Picks a theme here, which stops following the computer.
    func choose(_ palette: Palette) {
        chosen = palette
        followsDesktop = false
        UserDefaults.standard.set(palette.id, forKey: "theme")
    }

    /// The computer's themes, from its appearance. Servers that don't ship
    /// themes (e.g. `klein serve`) leave any cached desktop themes intact.
    func adopt(_ info: AppearanceInfo, computer: String) {
        guard let next = Self.desktop(from: info, computer: computer) else { return }
        desktop = next
        if let data = try? JSONEncoder().encode(Cached(computer: computer, info: info)) {
            UserDefaults.standard.set(data, forKey: "theme-desktop")
        }
        // A desktop theme picked earlier, now that its colours are here.
        if let id = UserDefaults.standard.string(forKey: "theme"), chosen.id != id,
           let found = desktop?.themes.first(where: { $0.id == id }) {
            chosen = found
        }
    }

    private struct Cached: Codable {
        let computer: String
        let info: AppearanceInfo
    }

    private static func desktop(from info: AppearanceInfo, computer: String) -> Desktop? {
        guard !info.themes.isEmpty else { return nil }
        // Klein's own theme is the app's own Klein, not a copy of the desktop's.
        let themes = info.themes.compactMap { theme in
            theme.id == "klein" ? Palette.klein : Palette(desktop: theme, computer: computer)
        }
        let current = info.theme == "klein" ? Palette.klein : themes.first { $0.id == "desktop:\(info.theme)" }
        return Desktop(
            computer: computer,
            themes: themes.filter { $0.id != Palette.klein.id },
            current: current,
            appearance: Appearance(rawValue: info.mode) ?? .system
        )
    }

    private init() {
        let defaults = UserDefaults.standard
        var desktop: Desktop?
        if let data = defaults.data(forKey: "theme-desktop"),
           let cached = try? JSONDecoder().decode(Cached.self, from: data) {
            desktop = Self.desktop(from: cached.info, computer: cached.computer)
        }
        self.desktop = desktop
        // Test hook: `-theme <id>` starts in that theme.
        let arguments = CommandLine.arguments
        let forced = arguments.firstIndex(of: "-theme").flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
        let id = forced ?? defaults.string(forKey: "theme") ?? Palette.klein.id
        let known = Palette.all + (desktop?.themes ?? [])
        chosen = known.first { $0.id == id } ?? .klein
        followsDesktop = forced == nil && (defaults.object(forKey: "theme-follows-desktop") as? Bool ?? true)
        appearance = Appearance(rawValue: defaults.string(forKey: "theme-appearance") ?? "") ?? .system
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

extension UIColor {
    /// `#rgb` or `#rrggbb`.
    convenience init?(hexString: String) {
        var text = hexString.trimmingCharacters(in: .whitespaces)
        guard text.hasPrefix("#") else { return nil }
        text.removeFirst()
        if text.count == 3 { text = text.map { "\($0)\($0)" }.joined() }
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        self.init(hex: value)
    }

    /// `fraction` of the way to `other`.
    func mixed(with other: UIColor, _ fraction: CGFloat) -> UIColor {
        var (r1, g1, b1, a1): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        var (r2, g2, b2, a2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        other.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return UIColor(
            red: r1 + (r2 - r1) * fraction,
            green: g1 + (g2 - g1) * fraction,
            blue: b1 + (b2 - b1) * fraction,
            alpha: a1 + (a2 - a1) * fraction
        )
    }

    /// Relative luminance, 0 (black) to 1 (white).
    var luminance: CGFloat {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        getRed(&r, green: &g, blue: &b, alpha: &a)
        func linear(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }
}
