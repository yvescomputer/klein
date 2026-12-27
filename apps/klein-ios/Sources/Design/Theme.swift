import SwiftUI
import UIKit

/// The app's colours. Text and grounds come from the theme in use, which is
/// the system's own black, white and greys unless someone picked another.
///
/// Colour is rare on purpose: `fill` is for the one thing to do on a screen,
/// `tint` for links and for what waits on the reader. Everything else is
/// `label` or `secondary`. Read through `ThemeStore`, so views follow it.
enum Theme {
    private static var palette: Palette { ThemeStore.shared.palette }

    static var tint: Color { palette.accent }
    static var fill: Color { palette.accentFill }
    static var onFill: Color { palette.onAccent }

    static var screen: Color { palette.screen }
    static var grouped: Color { palette.grouped }
    static var card: Color { palette.card }
    static var bubble: Color { palette.bubble }

    static var label: Color { palette.foreground }
    static var secondary: Color { palette.muted }
    /// Chevrons and disabled symbols; too faint for text.
    static var faint: Color { palette.tertiary }

    static let separator = Color(uiColor: .separator)
    /// Behind code, a field or a quiet button.
    static let quiet = Color(uiColor: .tertiarySystemFill)
    static let quieter = Color(uiColor: .quaternarySystemFill)

    static let red = dynamic(light: UIColor(hex: 0xC4281C), dark: UIColor(hex: 0xFF6961))
    static let green = dynamic(light: UIColor(hex: 0x187A33), dark: UIColor(hex: 0x4CD471))

    static var syntaxKeyword: Color { palette.syntaxKeyword }
    static let syntaxString = dynamic(light: UIColor(hex: 0x187A53), dark: UIColor(hex: 0x6BD6A8))
    static let syntaxNumber = dynamic(light: UIColor(hex: 0xA8500A), dark: UIColor(hex: 0xF2B361))

    private static func dynamic(light: UIColor, dark: UIColor) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }
}

enum Haptics {
    static func selection() { UISelectionFeedbackGenerator().selectionChanged() }
    static func impact() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func failure() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
}

// MARK: - words for numbers

/// "48s", "3m 5s", "1h 12m".
func elapsedLabel(_ seconds: Double) -> String {
    let total = max(0, Int(seconds.rounded()))
    if total < 60 { return "\(total)s" }
    if total < 3600 { return total % 60 == 0 ? "\(total / 60)m" : "\(total / 60)m \(total % 60)s" }
    return total % 3600 < 60 ? "\(total / 3600)h" : "\(total / 3600)h \(total % 3600 / 60)m"
}

/// "842", "1.2k", "38k", "1.4M".
func compactCount(_ value: Double) -> String {
    if value < 1000 { return "\(Int(value))" }
    if value < 10_000 { return String(format: "%.1fk", value / 1000) }
    if value < 1_000_000 { return "\(Int(value / 1000))k" }
    return String(format: "%.1fM", value / 1_000_000)
}

/// As Mail dates a message: the time today, then "Yesterday", the weekday,
/// and after a week the date.
func listDate(_ date: Date, now: Date = .now) -> String {
    let calendar = Calendar.current
    if now.timeIntervalSince(date) < 60 { return "Now" }
    if calendar.isDate(date, inSameDayAs: now) { return date.formatted(date: .omitted, time: .shortened) }
    if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday" }
    if now.timeIntervalSince(date) < 6 * 86_400 { return date.formatted(.dateTime.weekday(.wide)) }
    return date.formatted(date: .numeric, time: .omitted)
}

extension Error {
    /// What to tell the reader about it.
    var plain: String {
        if self is DecodingError { return "Klein on the computer answered in a way this app doesn’t know. Update both, then try again." }
        return (self as? LocalizedError)?.errorDescription ?? "The computer didn’t respond."
    }
}
