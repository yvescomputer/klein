import SwiftUI

/// The computer's folders, to pick the one the agent works in. It opens at
/// the home folder with the way up behind it; a computer that keeps agents to
/// its projects starts with those.
struct FolderBrowser: View {
    let connection: ServerConnection
    let onChoose: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var stack: [String] = []
    /// Nil until the first answer says where the top is.
    @State private var top: Top?
    @State private var showsHidden = false
    @State private var problem: String?
    @State private var attempt = 0

    private enum Top { case root, projects }

    var body: some View {
        NavigationStack(path: $stack) {
            Group {
                if let top {
                    page(top == .projects ? nil : "/")
                } else if let problem {
                    ContentUnavailableView {
                        Label("Can’t Browse \(connection.server.name)", systemImage: "folder")
                    } description: {
                        Text(problem)
                    } actions: {
                        Button("Try Again") {
                            self.problem = nil
                            attempt += 1
                        }
                        .buttonStyle(.klein(.primary))
                    }
                } else {
                    ProgressView()
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly)
                }
            }
            .navigationDestination(for: String.self) { page($0) }
        }
        .task(id: attempt) {
            do {
                let start = try await connection.listFolders(nil)
                top = start.restricted ? .projects : .root
                if !start.restricted { stack = Self.ancestors(of: start.path ?? "/", below: "/") }
            } catch {
                problem = error.plain
            }
        }
    }

    private func page(_ path: String?) -> some View {
        FolderPage(connection: connection, path: path, showsHidden: $showsHidden, stack: $stack) { chosen in
            onChoose(chosen)
            dismiss()
        }
    }

    /// Every folder from just below `base` down to `path`, in order.
    static func ancestors(of path: String, below base: String) -> [String] {
        let base = base.split(separator: "/"), parts = path.split(separator: "/")
        guard parts.count > base.count, Array(parts.prefix(base.count)) == base else { return parts == base ? [] : [path] }
        return (base.count + 1...parts.count).map { "/" + parts.prefix($0).joined(separator: "/") }
    }
}

private struct FolderPage: View {
    let connection: ServerConnection
    /// Nil for the project list of a computer that offers nothing else.
    let path: String?
    @Binding var showsHidden: Bool
    @Binding var stack: [String]
    let onChoose: (String) -> Void

    @State private var listing: DirectoryListing?
    @State private var problem: String?
    @State private var needle = ""
    @State private var asksForName = false
    @State private var name = ""
    @State private var asksForPath = false
    @State private var typedPath = ""
    @State private var making = false

    var body: some View {
        let visible = visible
        List {
            if let problem { ProblemText(message: problem).listRowSeparator(.hidden) }
            Section {
                ForEach(visible) { entry in
                    NavigationLink(value: entry.path) {
                        Label {
                            HStack {
                                Text(entry.name).foregroundStyle(Theme.label).lineLimit(1).truncationMode(.middle)
                                Spacer(minLength: 8)
                                if entry.repo == true { Text("Git").font(.klein(.subheadline)).foregroundStyle(Theme.secondary) }
                            }
                        } icon: {
                            Image(systemName: "folder").foregroundStyle(Theme.secondary)
                        }
                    }
                    .contextMenu { Button("Use “\(entry.name)”", systemImage: "checkmark") { onChoose(entry.path) } }
                    .swipeActions { Button("Use") { onChoose(entry.path) }.tint(Theme.fill) }
                }
            }
            .listSectionSeparator(.hidden)
            if listing?.truncated == true {
                Text("Only the first 2,000 folders are shown.").font(.klein(.footnote)).foregroundStyle(Theme.secondary).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .overlay {
            if listing == nil && problem == nil {
                ProgressView()
            } else if visible.isEmpty, problem == nil {
                if !needle.isEmpty {
                    ContentUnavailableView.search(text: needle)
                } else if path == nil {
                    ContentUnavailableView("No Projects", systemImage: "folder", description: Text("\(connection.server.name) doesn’t offer any."))
                } else {
                    ContentUnavailableView("No Folders", systemImage: "folder")
                }
            }
        }
        .searchable(text: $needle, prompt: "Filter")
        .refreshable { await load() }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Folder", systemImage: "ellipsis") {
                    if path != nil {
                        Button("New Folder…", systemImage: "folder.badge.plus") {
                            name = ""
                            asksForName = true
                        }
                    }
                    Button("Go to Folder…", systemImage: "arrow.right") {
                        typedPath = path ?? ""
                        asksForPath = true
                    }
                    Toggle("Show Hidden Folders", systemImage: "eye", isOn: $showsHidden)
                }
            }
        }
        .floatingBar {
            if let path {
                Button("Use “\(path == "/" ? "/" : title)”") { onChoose(path) }
                    .buttonStyle(.klein(.primary, wide: true))
                    .disabled(making)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, Metrics.margin)
                    .padding(.bottom, 8)
            }
        }
        .alert("New Folder", isPresented: $asksForName) {
            TextField("Name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Create") { Task { await make() } }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Go to Folder", isPresented: $asksForPath) {
            TextField("Path", text: $typedPath).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Go") { Task { await go() } }
            Button("Cancel", role: .cancel) {}
        }
        .task { await load() }
    }

    private var title: String {
        guard let path else { return "Projects" }
        return path == "/" ? connection.server.name : (path as NSString).lastPathComponent
    }

    private var visible: [DirectoryEntry] {
        let needle = needle.trimmingCharacters(in: .whitespaces)
        return (listing?.entries ?? []).filter { entry in
            (showsHidden || path == nil || !entry.name.hasPrefix(".")) && (needle.isEmpty || entry.name.localizedStandardContains(needle))
        }
    }

    private func load() async {
        do {
            listing = try await connection.listFolders(path)
            problem = nil
        } catch {
            problem = error.plain
        }
    }

    private func make() async {
        let name = name.trimmingCharacters(in: .whitespaces)
        guard let path, !name.isEmpty else { return }
        making = true
        defer { making = false }
        do {
            let made = try await connection.makeFolder(parent: path, name: name)
            await load()
            // Inside it, ready to use it.
            stack.append(made)
        } catch {
            problem = error.plain
        }
    }

    private func go() async {
        let target = typedPath.trimmingCharacters(in: .whitespaces)
        guard !target.isEmpty else { return }
        do {
            let found = try await connection.listFolders(target)
            guard let resolved = found.path else { return }
            if found.restricted, let root = found.root {
                stack = [root] + FolderBrowser.ancestors(of: resolved, below: root)
            } else {
                stack = FolderBrowser.ancestors(of: resolved, below: "/")
            }
        } catch {
            problem = error.plain
        }
    }
}
