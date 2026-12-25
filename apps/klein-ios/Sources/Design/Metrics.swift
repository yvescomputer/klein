import Foundation

/// Shared sizes in points, and the default fill. Portable: checked by
/// `Tests/ComponentChecks.swift` without UIKit.
enum Metrics {
    /// Klein's own blue under white text, light and dark.
    static let fill: (light: UInt32, dark: UInt32) = (0x1B4ED8, 0x346BF1)

    /// The smallest thing a finger should have to hit.
    static let target: CGFloat = 44
    /// The page margin.
    static let margin: CGFloat = 20
    /// Where a list row's text starts: the column before it holds its state.
    static let gutter: CGFloat = 26
    /// Lists, threads and the composer never run wider than this.
    static let readableWidth: CGFloat = 700

    /// Corner radii: something inside a panel, a panel, and the composer.
    static let inner: CGFloat = 14
    static let panel: CGFloat = 32
    static let composer: CGFloat = 26

    enum ButtonSize: CaseIterable {
        /// The one thing to do on a page or panel.
        case large
        /// Beside or under text.
        case small
        /// A symbol in a circle.
        case icon

        var height: CGFloat {
            switch self {
            case .large: return 50
            case .small: return 34
            case .icon: return 34
            }
        }

        var target: CGFloat { max(height, Metrics.target) }
        var padding: CGFloat {
            switch self {
            case .large: return 20
            case .small: return 15
            case .icon: return 0
            }
        }
    }
}
