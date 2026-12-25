import SwiftUI
import UniformTypeIdentifiers

/// The pet on the composer: who, how big, and when. The one in use stands on
/// top, and shows what it can do when tapped.
struct PetPicker: View {
    private let store = PetStore.shared
    @State private var act = 0
    @State private var importing = false
    @State private var failure: Failure?
    @State private var removing: Pet?

    private static let acts: [(state: PetState, label: String)] = [
        (.idle, "Resting"), (.running, "Working"), (.waiting, "Waiting for you"), (.review, "Done"),
        (.failed, "Stuck"), (.waving, "Waving"), (.jumping, "Jumping"),
    ]

    var body: some View {
        @Bindable var store = store
        GroupedList(title: "Pet") {
            if let pet = store.selected {
                Section { stage(pet).listRowBackground(Color.clear).listRowInsets(EdgeInsets()) }
            }
            if let computer = store.desktopComputer {
                Section {
                    Toggle("Match \(computer)", isOn: $store.followsDesktop)
                } footer: {
                    Footer {
                        if store.fetching > 0 { Text("Loading \(store.fetching) of its pets…") }
                    }
                }
            }
            Section {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 88), spacing: 12)], spacing: 16) {
                    tile("None", picked: store.selected == nil) {
                        Image(systemName: "nosign").font(.klein(.title2)).foregroundStyle(Theme.faint)
                    } action: {
                        store.choose("")
                    }
                    ForEach(store.pets) { pet in
                        tile(pet.name, picked: store.selected?.id == pet.id) {
                            PetSprite(pet: pet, state: .idle, height: 60)
                        } action: {
                            store.choose(pet.id)
                            act = 5
                        }
                        .contextMenu {
                            if !pet.isBuiltin && !pet.isDesktop {
                                Button("Remove…", systemImage: "trash", role: .destructive) { removing = pet }
                            }
                        }
                    }
                }
                .padding(.vertical, 6)
            }
            Section {
                Picker("Size", selection: $store.size) { ForEach(PetStore.Size.allCases) { Text($0.label).tag($0) } }
                Picker("Show", selection: $store.visibility) { ForEach(PetStore.Visibility.allCases) { Text($0.label).tag($0) } }
            }
            Section {
                Button("Add a Codex Pet…") { importing = true }.foregroundStyle(Theme.tint)
            } footer: {
                Footer {
                    Text("A pet’s folder, a ZIP file or a sprite sheet.")
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.zip, .folder, .png, .webP]) { result in
            do {
                try store.importPet(from: result.get())
                Haptics.success()
                act = 5
            } catch {
                Haptics.failure()
                failure = Failure(title: "Couldn’t Add That Pet", message: error.localizedDescription)
            }
        }
        .failureAlert($failure)
        .confirm("Remove this pet?", item: $removing, button: "Remove") { "\($0.name) is deleted from this device." } action: { store.remove($0) }
    }

    private func stage(_ pet: Pet) -> some View {
        Button {
            Haptics.selection()
            act = (act + 1) % Self.acts.count
        } label: {
            VStack(spacing: 10) {
                PetSprite(pet: pet, state: Self.acts[act].state, height: 132)
                    .id(pet.id)
                    .transition(.scale(scale: 0.6, anchor: .bottom).combined(with: .opacity))
                Text(Self.acts[act].label)
                    .font(.klein(.subheadline))
                    .foregroundStyle(Theme.secondary)
                    .contentTransition(.opacity)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
        }
        .buttonStyle(.kleinContent)
        .animation(.spring(duration: 0.35), value: pet.id)
        .accessibilityLabel(pet.name)
        .accessibilityValue(Self.acts[act].label)
        .accessibilityHint("Shows what it does next")
    }

    private func tile<Picture: View>(
        _ name: String, picked: Bool, @ViewBuilder picture: () -> Picture, action: @escaping () -> Void
    ) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            VStack(spacing: 6) {
                picture().frame(height: 60)
                Text(name).font(.klein(.footnote)).foregroundStyle(Theme.label).lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(picked ? Theme.quiet : .clear, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
        }
        .buttonStyle(.kleinContent)
        .accessibilityLabel(name)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}
