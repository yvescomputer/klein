import SwiftUI

/// How the app looks. Themes are each shown as the start of a thread, and the
/// page takes on the one that is tapped.
struct AppearanceView: View {
    var body: some View {
        @Bindable var store = ThemeStore.shared
        let follows = store.followsDesktop && store.desktop != nil
        let backdrop = BackdropStore.shared
        GroupedList(title: "Appearance") {
            if let desktop = store.desktop {
                Section {
                    Toggle("Match \(desktop.computer)", isOn: $store.followsDesktop)
                } footer: {
                    Footer {
                        if follows { Text("Now \(desktop.current?.name ?? "that computer’s theme").") }
                    }
                }
            }
            Section {
                if !follows {
                    Picker("Mode", selection: $store.appearance) {
                        ForEach(ThemeStore.Appearance.allCases) { Text($0.label).tag($0) }
                    }
                    .disabled(store.palette.scheme != nil)
                }
                NavigationLink { BackdropPicker() } label: {
                    ValueRow(title: "Background", value: backdrop.currentId == nil ? "None" : backdrop.style.label)
                }
                NavigationLink { PetPicker() } label: { ValueRow(title: "Pet", value: PetStore.shared.selected?.name ?? "None") }
            }
            if let desktop = store.desktop, !desktop.themes.isEmpty {
                gallery("From \(desktop.computer)", desktop.themes)
            }
            gallery("Klein", Palette.all)
        }
    }

    private func gallery(_ title: String, _ palettes: [Palette]) -> some View {
        let store = ThemeStore.shared
        return Section {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 16, alignment: .top)], spacing: 20) {
                ForEach(palettes) { palette in
                    Button {
                        Haptics.selection()
                        withAnimation(.easeInOut(duration: 0.35)) { store.choose(palette) }
                    } label: {
                        VStack(spacing: 8) {
                            Swatch(palette: palette).pickRing(store.palette == palette, radius: 18)
                            Text(palette.name)
                                .font(.klein(.footnote))
                                .foregroundStyle(Theme.label)
                                .lineLimit(2)
                                .multilineTextAlignment(.center)
                        }
                    }
                    .buttonStyle(.kleinContent)
                    .accessibilityLabel(palette.name)
                    .accessibilityHint(palette.placard)
                    .accessibilityAddTraits(store.palette == palette ? .isSelected : [])
                }
            }
            // Room for the ring, which the row would cut off.
            .padding(8)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
        } header: {
            Header(title)
        } footer: {
            Footer {
                if palettes.contains(store.palette), !store.palette.placard.isEmpty { Text(store.palette.placard) }
            }
        }
    }
}

/// A question, an answer and the button that sends, in the theme's colours.
private struct Swatch: View {
    let palette: Palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Capsule().fill(palette.bubble).frame(width: 44, height: 16).frame(maxWidth: .infinity, alignment: .trailing)
            line(1, palette.foreground)
            line(0.8, palette.foreground)
            line(0.5, palette.muted)
            Spacer(minLength: 0)
            Circle().fill(palette.accentFill).frame(width: 18, height: 18).frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(12)
        .aspectRatio(0.8, contentMode: .fit)
        .background(palette.screen, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(palette.foreground.opacity(0.12), lineWidth: 0.5) }
        .accessibilityHidden(true)
    }

    private func line(_ share: CGFloat, _ color: Color) -> some View {
        Capsule().fill(color.opacity(0.75)).frame(height: 4).scaleEffect(x: share, anchor: .leading)
    }
}

extension View {
    /// Around the picked one in a grid, a little apart from it.
    func pickRing(_ picked: Bool, radius: CGFloat) -> some View {
        overlay {
            if picked {
                RoundedRectangle(cornerRadius: radius + 4, style: .continuous).strokeBorder(Theme.tint, lineWidth: 2.5).padding(-4)
            }
        }
    }
}
