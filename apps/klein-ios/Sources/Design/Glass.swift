import SwiftUI

// Liquid Glass, for the few things that float over content: the composer, a
// question from the agent, a passing notice. Bars, menus and sheets are the
// system's own and bring theirs. Before iOS 26 a material stands in.

extension View {
    /// The panel itself. Nothing on it may be glass again.
    @ViewBuilder
    func glass(_ shape: some InsettableShape, interactive: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(.regular.interactive(interactive), in: shape)
        } else {
            background(.regularMaterial, in: shape)
                .overlay { shape.strokeBorder(Theme.separator.opacity(0.6), lineWidth: 0.5) }
                .shadow(color: .black.opacity(0.10), radius: 14, y: 4)
        }
    }

    func glassPanel(radius: CGFloat = Metrics.panel) -> some View {
        glass(RoundedRectangle(cornerRadius: radius, style: .continuous))
    }

    /// Something pinned under a scrolling page, the page running on behind it.
    @ViewBuilder
    func floatingBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
        if #available(iOS 26.0, *) {
            safeAreaBar(edge: .bottom, spacing: 0, content: bar)
        } else {
            safeAreaInset(edge: .bottom, spacing: 0, content: bar)
        }
    }

    /// The page fades out under the bars rather than ending at a line.
    /// Under a title that stands over the text itself, `solidTop` keeps it readable.
    @ViewBuilder
    func softEdges(solidTop: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            scrollEdgeEffectStyle(.soft, for: [.bottom, .horizontal]).scrollEdgeEffectStyle(solidTop ? .hard : .soft, for: .top)
        } else {
            self
        }
    }

    /// A bar that nothing shows through, for pages with small print or a title
    /// of two lines. Over the reader's own background it stays as it is.
    @ViewBuilder
    func solidBar(_ isSolid: Bool = true) -> some View {
        if isSolid {
            toolbarBackground(Theme.screen, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
                // A Duo's bar starts below the edge of the glass, and scrolls away.
                .safeAreaInset(edge: .top, spacing: 0) { Color.clear.frame(height: 0).background(Theme.screen, ignoresSafeAreaEdges: [.top, .horizontal]) }
        } else {
            self
        }
    }

    /// The page's title with a line under it, drawn here: the bar sets a
    /// subtitle in the system's font only, and has none before iOS 26.
    func title(_ title: String, subtitle: String) -> some View {
        navigationTitle(title).toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(title).font(.klein(.subheadline).weight(.semibold)).foregroundStyle(Theme.label)
                    if !subtitle.isEmpty { Text(subtitle).font(.klein(.caption2)).foregroundStyle(Theme.secondary) }
                }
                .lineLimit(1)
                // The bar keeps its height at every text size.
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            }
        }
    }
}

/// Glass shapes near each other blend and share one sampling pass.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder let content: () -> Content

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing, content: content)
        } else {
            content()
        }
    }
}
