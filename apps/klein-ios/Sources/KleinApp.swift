import SwiftUI

@main
struct KleinApp: App {
    @UIApplicationDelegateAdaptor(OrientationGate.self) private var orientation
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    init() { Typeface.dressBars() }

    var body: some Scene {
        WindowGroup {
            ThemedRoot {
                RootView()
            }
            .environment(model)
            // Larger Text scales everything; past this, a phone's width holds
            // too few words to a line for code and commands.
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            // iPhone Duo: the hinge and the crease, for the spread layout.
            .readsFold()
            .onOpenURL { url in
                model.handle(url: url)
            }
            .onChange(of: scenePhase) { _, phase in
                // iOS suspends sockets in the background; track away time so
                // returning can reconnect dead sockets immediately without stalling.
                if phase == .background {
                    model.noteBackgrounded()
                } else if phase == .active {
                    model.wake()
                }
            }
        }
    }
}

/// Applies the theme: bars and menus in its text colour, and light or dark if
/// the reader chose one. What takes the accent asks for it. A view, so it redraws when the theme changes.
private struct ThemedRoot<Content: View>: View {
    @ViewBuilder let content: () -> Content
    private let themes = ThemeStore.shared

    var body: some View {
        tinted
            .font(.klein(.body))
            .preferredColorScheme(themes.colorScheme)
    }

    /// Since iOS 26 bars and menus are black or white by themselves, and a
    /// tint would colour what is red in a menu.
    @ViewBuilder
    private var tinted: some View {
        if #available(iOS 26.0, *) { content() } else { content().tint(Theme.label) }
    }
}
