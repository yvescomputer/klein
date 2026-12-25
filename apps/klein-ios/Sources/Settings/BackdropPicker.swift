import PhotosUI
import SwiftUI

/// A picture behind the threads, drawn in characters: from Wallhaven, from
/// the ones kept, or from Photos. The page itself stands on it.
@MainActor
struct BackdropPicker: View {
    private enum Source: String, CaseIterable, Identifiable {
        case search = "Wallhaven", saved = "Saved"
        var id: String { rawValue }
    }

    @Bindable private var store = BackdropStore.shared
    @State private var source = Source.search
    @State private var query = ""
    @State private var sorting: Wallhaven.Sorting = .toplist
    @State private var portrait = true
    @State private var results: [Wallhaven.Wallpaper] = []
    @State private var page = 0
    @State private var lastPage = 1
    @State private var seed: String?
    @State private var searching: Task<Void, Never>?
    /// Bumped by every search: an answer to an older one is dropped.
    @State private var generation = 0
    @State private var applying: String?
    @State private var problem: String?
    @State private var photo: PhotosPickerItem?

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                if store.currentId != nil { look }
                Picker("Pictures", selection: $source) { ForEach(Source.allCases) { Text($0.rawValue).tag($0) } }
                    .pickerStyle(.segmented)
                if let problem { ProblemText(message: problem) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 10)], spacing: 10) {
                    if source == .search { found } else { kept }
                }
                if let nothing { Text(nothing).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).multilineTextAlignment(.center).padding(24) }
                if searching != nil, source == .search { ProgressView().padding(24) }
            }
            .padding(Metrics.margin)
            .frame(maxWidth: Metrics.readableWidth)
            .frame(maxWidth: .infinity)
        }
        .background { BackdropLayer(ground: Theme.grouped) }
        .navigationTitle("Background")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search Wallhaven")
        .onSubmit(of: .search) {
            source = .search
            search(fresh: true)
        }
        .onChange(of: query) { if query.isEmpty { search(fresh: true) } }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                PhotosPicker(selection: $photo, matching: .images) { Label("Photos", systemImage: "photo.on.rectangle") }
                Menu("Filter", systemImage: "line.3.horizontal.decrease") {
                    Picker("Sort", selection: $sorting) { ForEach(Wallhaven.Sorting.allCases) { Text($0.label).tag($0) } }
                    Toggle("Portrait Only", isOn: $portrait)
                }
            }
        }
        .task { if results.isEmpty { search(fresh: true) } }
        .onChange(of: sorting) { search(fresh: true) }
        .onChange(of: portrait) { search(fresh: true) }
        .onChange(of: photo) { photo.map(usePhoto) }
        .animation(.easeOut(duration: 0.25), value: store.currentId == nil)
    }

    // MARK: - how it looks

    private var look: some View {
        VStack(spacing: 0) {
            row("Style") {
                Picker("Style", selection: $store.style) { ForEach(BackdropStore.Style.allCases) { Text($0.label).tag($0) } }
            }
            Divider()
            row("Characters") {
                Picker("Characters", selection: $store.density) { ForEach(BackdropStore.Density.allCases) { Text($0.label).tag($0) } }
            }
            Divider()
            row("Strength") {
                Slider(value: $store.strength, in: 0.05...1)
                    .frame(maxWidth: 220)
                    .accessibilityLabel("Strength")
                    .accessibilityValue("\(Int((store.strength * 100).rounded()))%")
            }
            Divider()
            Button("Remove Background", role: .destructive) {
                Haptics.selection()
                store.clear()
            }
            .foregroundStyle(Theme.red)
            .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func row<Control: View>(_ title: String, @ViewBuilder _ control: () -> Control) -> some View {
        HStack {
            Text(title).foregroundStyle(Theme.label)
            Spacer(minLength: 16)
            control().tint(Theme.secondary)
        }
        .frame(minHeight: 50)
    }

    // MARK: - the pictures

    private var nothing: String? {
        if source == .saved { return store.saved.isEmpty ? "Touch and hold a picture to save it. Your own photos are saved here too." : nil }
        return results.isEmpty && searching == nil && problem == nil ? "No pictures match." : nil
    }

    private var found: some View {
        ForEach(Array(results.enumerated()), id: \.element.id) { index, wallpaper in
            tile(wallpaper.entryId, "Picture \(index + 1)", saved: store.isSaved(wallpaper.entryId)) {
                AsyncImage(url: URL(string: wallpaper.thumbs.large)) { $0.resizable().scaledToFill() } placeholder: { Theme.quiet }
            } onSave: {
                toggleSaved(wallpaper)
            } onUse: {
                apply(wallpaper.entryId) { try await store.use(Wallhaven.download(wallpaper.path), id: wallpaper.entryId) }
            }
            .onAppear { if wallpaper.id == results.last?.id { search(fresh: false) } }
        }
    }

    private var kept: some View {
        ForEach(Array(store.saved.enumerated()), id: \.element.id) { index, entry in
            tile(entry.id, "Saved picture \(index + 1)", saved: true) {
                if let image = store.thumbnail(entry.id) { Image(uiImage: image).resizable().scaledToFill() } else { Theme.quiet }
            } onSave: {
                store.unsave(entry.id)
            } onUse: {
                apply(entry.id) { try await store.useSaved(entry) }
            }
        }
    }

    private func tile<Thumb: View>(
        _ id: String, _ label: String, saved: Bool, @ViewBuilder image: () -> Thumb, onSave: @escaping () -> Void, onUse: @escaping () -> Void
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous)
        let picked = store.currentId == id
        return Button(action: onUse) {
            Color.clear
                .aspectRatio(0.62, contentMode: .fit)
                .overlay { image().allowsHitTesting(false) }
                .overlay { if applying == id { ProgressView().tint(.white).padding(12).background(.black.opacity(0.5), in: Circle()) } }
                .overlay(alignment: .bottomTrailing) {
                    if saved, source == .search {
                        Image(systemName: "bookmark.fill").font(.klein(.footnote)).foregroundStyle(.white).shadow(radius: 3).padding(10)
                    }
                }
                .clipShape(shape)
                .pickRing(picked, radius: Metrics.inner)
        }
        .buttonStyle(.kleinContent)
        .contentShape(.contextMenuPreview, shape)
        .contextMenu {
            Button(saved ? "Remove From Saved" : "Save", systemImage: saved ? "bookmark.slash" : "bookmark", action: onSave)
        }
        .accessibilityLabel(label)
        .accessibilityValue(applying == id ? "Applying" : saved ? "Saved" : "")
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    // MARK: - finding and using them

    /// A fresh one replaces whatever is running; the next page waits for the one loading.
    private func search(fresh: Bool) {
        if fresh {
            searching?.cancel()
            results = []
            page = 0
            seed = nil
        } else if searching != nil || page >= lastPage {
            return
        }
        generation += 1
        let own = generation
        searching = Task {
            do {
                let next = try await Wallhaven.search(
                    query: query, sorting: sorting, page: fresh ? 1 : page + 1, portrait: portrait, seed: fresh ? nil : seed
                )
                // Superseded: the newer search says how it went.
                guard own == generation else { return }
                results += next.data.filter { item in !results.contains { $0.id == item.id } }
                page = next.meta.current_page
                lastPage = next.meta.last_page
                seed = next.meta.seed
                problem = nil
            } catch {
                guard own == generation else { return }
                problem = error.localizedDescription
            }
            searching = nil
        }
    }

    /// One at a time, or the picture on disk and the one shown could differ.
    private func apply(_ id: String, _ work: @escaping () async throws -> Void) {
        guard applying == nil else { return }
        applying = id
        Task {
            defer { applying = nil }
            do {
                try await work()
                Haptics.selection()
                problem = nil
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    private func toggleSaved(_ wallpaper: Wallhaven.Wallpaper) {
        guard !store.isSaved(wallpaper.entryId) else { return store.unsave(wallpaper.entryId) }
        Task {
            do {
                try await store.save(Wallhaven.download(wallpaper.path), id: wallpaper.entryId, pageURL: wallpaper.url)
                Haptics.selection()
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    private func usePhoto(_ item: PhotosPickerItem) {
        photo = nil
        let id = "photo-" + UUID().uuidString.lowercased()
        apply(id) {
            guard let data = try await item.loadTransferable(type: Data.self) else { return }
            // Search can't find it again, so it is kept.
            try await store.save(data, id: id)
            try await store.use(data, id: id)
        }
    }
}
