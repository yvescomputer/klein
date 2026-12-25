import SwiftUI

/// Every button that isn't in a bar, a menu, a list or an alert: those stay
/// the system's own. One `primary` per screen at most.
struct KleinButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, plain }

    @Environment(\.isEnabled) private var enabled
    let kind: Kind
    var size = Metrics.ButtonSize.large
    /// As wide as there is room, for a panel's buttons.
    var wide = false

    func makeBody(configuration: Configuration) -> some View {
        let destructive = configuration.role == .destructive
        configuration.label
            .font(font)
            // A symbol's circle has one size, so the symbol stops growing in it.
            .dynamicTypeSize(size == .icon ? ...DynamicTypeSize.xxxLarge : ...DynamicTypeSize.accessibility5)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .padding(.horizontal, kind == .plain && size != .icon ? 4 : size.padding)
            .frame(maxWidth: wide ? .infinity : nil)
            .frame(minWidth: size == .icon ? size.height : nil, minHeight: size.height)
            .foregroundStyle(ink(destructive))
            .background { ground(destructive) }
            .opacity(configuration.isPressed ? 0.6 : 1)
            .scaleEffect(configuration.isPressed && kind != .plain ? 0.98 : 1)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
            .frame(minWidth: Metrics.target, minHeight: size.target)
            .contentShape(Rectangle())
    }

    private var font: Font {
        switch size {
        case .large: return .klein(.body).weight(kind == .primary ? .semibold : .medium)
        case .small: return .klein(.subheadline).weight(.medium)
        case .icon: return .klein(.body).weight(.semibold)
        }
    }

    private func ink(_ destructive: Bool) -> Color {
        guard enabled else { return kind == .primary ? Theme.secondary : Theme.faint }
        if kind == .primary { return destructive ? .white : Theme.onFill }
        return destructive ? Theme.red : Theme.label
    }

    @ViewBuilder
    private func ground(_ destructive: Bool) -> some View {
        switch kind {
        case .primary: Capsule().fill(enabled ? (destructive ? Theme.red : Theme.fill) : Theme.quiet)
        case .secondary: Capsule().fill(Theme.quiet)
        case .plain: Color.clear
        }
    }
}

extension ButtonStyle where Self == KleinButtonStyle {
    static func klein(_ kind: KleinButtonStyle.Kind, size: Metrics.ButtonSize = .large, wide: Bool = false) -> Self {
        Self(kind: kind, size: size, wide: wide)
    }
}

/// Content that is itself the button: it dims, nothing more.
struct KleinContentStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == KleinContentStyle {
    static var kleinContent: Self { Self() }
}

/// One symbol floating on its own over the page, in glass.
struct KleinFloatingStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.klein(.body).weight(.semibold))
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .foregroundStyle(Theme.label)
            .frame(width: Metrics.target, height: Metrics.target)
            .contentShape(Circle())
            .glass(Circle(), interactive: true)
    }
}

extension ButtonStyle where Self == KleinFloatingStyle {
    static var kleinFloating: Self { Self() }
}
