import SwiftUI

/// Every thread on one computer. The title is the computer, and tapping it
/// switches; the bar at the bottom narrows, searches and starts.
struct ThreadsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.fold) private var fold
    let connection: ServerConnection
    let navigator: Navigator
    let onSelect: (ServerConnection) -> Void
    let onSettings: () -> Void
    let onScreens: () -> Void
    let onPair: () -> Void

    @State private var query = ""
    /// Only this project, by key.
    @State private var filter: String?
    /// Projects shown past their first few threads, and families unfolded.
    @State private var unfolded: Set<String> = []
    /// Folded projects, kept across launches.
    @AppStorage("collapsed-project-keys") private var foldedRaw = ""

    /// A project's threads before "Show More".
    private static let preview = 5

    private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let projects = ThreadArrangement.identities(on: connection)
        let active = filter.flatMap { key in projects.first { $0.identity.key == key }?.identity }
        List {
            if needle.isEmpty {
                threads(ThreadArrangement(connection, filter: active?.key), isFiltered: active != nil)
            } else {
                results(in: active?.key)
            }
        }
        .listStyle(.plain)
        .softEdges()
        .listSectionSpacing(.compact)
        .environment(\.defaultMinListHeaderHeight, 0)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .background { BackdropLayer() }
        .overlay { empty(filter: active?.key) }
        .animation(.snappy(duration: 0.26), value: connection.sessions.map(\.sessionId))
        .refreshable {
            guard connection.status == .connected else { return connection.wake() }
            await connection.refreshSessions()
            Task { await connection.refresh() }
        }
        .searchable(text: $query, prompt: "Search")
        .modifier(ListTitle(name: connection.server.name, line: active.map { "\($0.name) only" } ?? connection.summary))
        .toolbarTitleDisplayMode(.inlineLarge)
        .toolbarTitleMenu { computers }
        .toolbar { toolbar(projects.map(\.identity), active: active) }
        .navigationDestination(for: Shelf.self) { shelf in
            ShelfView(shelf: shelf, filter: active?.key, connection: connection, navigator: navigator)
        }
        // Another computer's threads: nothing carries over.
        .onChange(of: connection.server.id) {
            query = ""
            filter = nil
            unfolded = []
        }
    }

    // MARK: - bars

    private var computers: some View {
        Group {
            if model.connections.count > 1 {
                Picker("Computer", selection: Binding(
                    get: { connection.server.id },
                    set: { id in model.connections.first { $0.server.id == id }.map(onSelect) }
                )) {
                    ForEach(model.connections) { Text($0.server.name).tag($0.server.id) }
                }
                .pickerStyle(.inline)
            }
            Button("Pair a Computer…", systemImage: "qrcode.viewfinder", action: onPair)
        }
    }

    @ToolbarContentBuilder
    private func toolbar(_ projects: [ProjectIdentity], active: ProjectIdentity?) -> some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button("Screens", systemImage: "display", action: onScreens)
                .accessibilityIdentifier("screens")
        }
        .duoAxis(.vertical)
        ToolbarItem(placement: .topBarTrailing) {
            Button("Settings", systemImage: "gearshape", action: onSettings)
                .accessibilityIdentifier("settings")
        }
        .duoAxis(.vertical)

        ToolbarItem(placement: .bottomBar) {
            Menu {
                Toggle("All Projects", isOn: Binding(get: { active == nil }, set: { _ in filter = nil }))
                Section {
                    ForEach(ThreadArrangement(connection).projects) { project in
                        Toggle(isOn: Binding(get: { active?.key == project.id }, set: { filter = $0 ? project.id : nil })) {
                            Text(project.identity.name)
                            Text(project.summary)
                        }
                    }
                }
            } label: {
                Label("Filter", systemImage: active == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
            }
            .disabled(projects.count < 2)
            .accessibilityValue(active?.name ?? "All projects")
        }
        if #available(iOS 26.0, *) {
            ToolbarSpacer(.flexible, placement: .bottomBar)
            DefaultToolbarItem(kind: .search, placement: .bottomBar)
            ToolbarSpacer(.flexible, placement: .bottomBar)
        } else {
            ToolbarItem(placement: .bottomBar) { Spacer() }
        }
        ToolbarItem(placement: .bottomBar) {
            Menu {
                Section("New Thread In") {
                    ForEach(connection.projects) { project in
                        Button(project.name) { navigator.startThread(on: connection, in: project.path) }
                    }
                }
            } label: {
                Label("New Thread", systemImage: "square.and.pencil")
            } primaryAction: {
                navigator.startThread(on: connection, in: active?.path ?? "")
            }
            .disabled(connection.status != .connected)
            .accessibilityIdentifier("new-thread")
        }
    }

    // MARK: - the list

    @ViewBuilder
    private func threads(_ arrangement: ThreadArrangement, isFiltered: Bool) -> some View {
        let requests = ScreenDirectory.requests(model.connections)
        if let trouble = ConnectionTrouble(connection, onPair: onPair) {
            TroubleRow(trouble: trouble)
        }
        if !requests.isEmpty || !arrangement.waiting.isEmpty {
            Section {
                SectionTitle("Needs You").headingRow()
                // Whichever computer it is on: an agent has stopped for this.
                ForEach(requests) { request in
                    HandoffRow(request: request) { model.screen = request.target }
                }
                ForEach(arrangement.waiting.filter { entry in
                    // Its line is the screen's, above, unless it wants an answer too.
                    entry.state != .handedOff || !requests.contains { $0.handoff.sessionId == entry.id }
                }) { entry in
                    ThreadRow(entry: entry, connection: connection, navigator: navigator, showsProject: true)
                        .id("waiting-\(entry.id)")
                }
            }
            .listSectionSeparator(.hidden)
        }
        // One whose threads all wait for the reader is at the top already.
        ForEach(arrangement.projects.filter { $0.families.isEmpty || $0.families.contains { !$0.isOnTop } }) { project in
            section(project, isFiltered: isFiltered)
        }
        if !arrangement.ended.isEmpty || !arrangement.archived.isEmpty {
            Section {
                if !arrangement.ended.isEmpty { shelf(.ended, arrangement.ended.count) }
                if !arrangement.archived.isEmpty { shelf(.archived, arrangement.archived.count) }
            } header: {
                Color.clear.frame(height: 8)
            }
            .listSectionSeparator(.hidden)
        }
    }

    @ViewBuilder
    private func section(_ project: ThreadArrangement.Project, isFiltered: Bool) -> some View {
        let key = "\(connection.server.id.uuidString)::\(project.id)"
        let isFolded = !isFiltered && folded.contains(key) && !project.families.isEmpty
        let families = project.families.filter { !$0.isOnTop }
        let capped = !isFiltered && families.count > Self.preview
        let isWhole = unfolded.contains(key)
        Section {
            header(project, key: key, isFolded: isFolded, canFold: !isFiltered).headingRow()
            if !isFolded {
                ForEach(capped && !isWhole ? Array(families.prefix(Self.preview)) : families) { family in
                    self.family(family)
                }
                if capped {
                    MoreRow(title: isWhole ? "Show Fewer" : "Show \(families.count - Self.preview) More") { toggle(key) }
                }
            }
        }
        .listSectionSeparator(.hidden)
    }

    private func header(_ project: ThreadArrangement.Project, key: String, isFolded: Bool, canFold: Bool) -> some View {
        let isEmpty = project.families.isEmpty
        return Button {
            Haptics.selection()
            if isEmpty {
                navigator.startThread(on: connection, in: project.identity.path ?? "")
            } else if canFold {
                withAnimation(.snappy(duration: 0.24)) { setFolded(key, !isFolded) }
            }
        } label: {
            HStack(spacing: 8) {
                SectionTitle(project.identity.name)
                if isFolded, project.waiting > 0 {
                    Circle().fill(Theme.tint).frame(width: 8, height: 8).accessibilityLabel("Needs you")
                }
                Spacer(minLength: 8)
                if isFolded {
                    Text(project.working > 0 ? "\(project.working) working" : "\(project.families.count)")
                        .font(.klein(.subheadline))
                        .foregroundStyle(Theme.secondary)
                }
                if isEmpty {
                    Image(systemName: "plus").font(.klein(.subheadline).weight(.medium)).foregroundStyle(Theme.secondary)
                } else if canFold {
                    Chevron(open: !isFolded)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.kleinContent)
        .disabled(isEmpty && connection.status != .connected)
        .contextMenu {
            Button("New Thread", systemImage: "square.and.pencil") {
                navigator.startThread(on: connection, in: project.identity.path ?? "")
            }
            .disabled(connection.status != .connected)
            Button("Show Only \(project.identity.name)", systemImage: "line.3.horizontal.decrease") { filter = project.id }
        }
        .accessibilityLabel(isEmpty ? "New thread in \(project.identity.name)" : project.identity.name)
        .accessibilityValue(isEmpty ? "" : isFolded ? "Folded, \(project.families.count) threads" : "Open")
    }

    @ViewBuilder
    private func family(_ family: ThreadArrangement.Family) -> some View {
        ThreadRow(entry: family.top, connection: connection, navigator: navigator)
        if !family.others.isEmpty {
            let isOpen = unfolded.contains(family.id)
            MoreRow(title: Self.others(family), open: isOpen) { toggle(family.id) }
            if isOpen {
                ForEach(family.others) { ThreadRow(entry: $0, connection: connection, navigator: navigator, indent: 18) }
            }
        }
    }

    private static func others(_ family: ThreadArrangement.Family) -> String {
        let count = family.others.count == 1 ? "1 subthread" : "\(family.others.count) subthreads"
        return family.working > 0 ? "\(count), \(family.working) working" : count
    }

    private func shelf(_ shelf: Shelf, _ count: Int) -> some View {
        NavigationLink(value: shelf) {
            LabeledContent {
                Text("\(count)").foregroundStyle(Theme.secondary)
            } label: {
                Text(shelf.title).foregroundStyle(Theme.label)
            }
        }
        .listRowInsets(EdgeInsets(top: 10, leading: 12 + Metrics.gutter, bottom: 10, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
    }

    @ViewBuilder
    private func results(in filter: String?) -> some View {
        Section {
            ForEach(ThreadArrangement.matches(needle, on: connection, filter: filter)) { entry in
                ThreadRow(entry: entry, connection: connection, navigator: navigator, showsProject: true)
            }
        }
        .listSectionSeparator(.hidden)
    }

    @ViewBuilder
    private func empty(filter: String?) -> some View {
        if !needle.isEmpty {
            if ThreadArrangement.matches(needle, on: connection, filter: filter).isEmpty { ContentUnavailableView.search(text: needle) }
        } else if connection.loaded, connection.sessions.isEmpty, connection.projects.isEmpty, connection.status == .connected {
            ContentUnavailableView {
                Label("No Threads", systemImage: "text.bubble")
            } description: {
                Text("Start one here and it runs on \(connection.server.name).")
            } actions: {
                Button("New Thread") { navigator.startThread(on: connection) }
                    .buttonStyle(.klein(.primary))
            }
        } else if !connection.loaded, ConnectionTrouble(connection, onPair: onPair) == nil {
            ProgressView().controlSize(.large)
        }
    }

    // MARK: - folding

    private var folded: Set<String> { Set(foldedRaw.split(separator: "\n").map(String.init)) }

    private func setFolded(_ key: String, _ on: Bool) {
        var keys = folded
        if on { keys.insert(key) } else { keys.remove(key) }
        foldedRaw = keys.sorted().joined(separator: "\n")
    }

    private func toggle(_ key: String) {
        Haptics.selection()
        withAnimation(.snappy(duration: 0.24)) {
            if unfolded.remove(key) == nil { unfolded.insert(key) }
        }
    }
}

// MARK: - pieces of the list

struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.klein(.title3).weight(.semibold))
            .foregroundStyle(Theme.label)
            .lineLimit(1)
            .textCase(nil)
            .padding(.vertical, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// A heading is a row of its own: the list would pin a real one, on top of
    /// the row that is scrolling away under it.
    func headingRow() -> some View {
        listRowInsets(EdgeInsets(top: 18, leading: 16, bottom: 4, trailing: 16))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

/// The computer's name, and under it how its threads stand. Before iOS 26 the
/// bar has no second line, so that opens the list.
private struct ListTitle: ViewModifier {
    let name: String
    let line: String

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.navigationTitle(name).navigationSubtitle(Text(line).font(.klein(.subheadline)))
        } else {
            content.navigationTitle(name).safeAreaInset(edge: .top, spacing: 0) {
                Text(line)
                    .font(.klein(.subheadline))
                    .foregroundStyle(Theme.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Metrics.margin)
                    .padding(.bottom, 6)
                    .background(.bar)
            }
        }
    }
}

/// A quiet line that unfolds more of what is above it.
private struct MoreRow: View {
    let title: String
    var open: Bool?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
                if let open { Chevron(open: open) }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .listRowInsets(EdgeInsets(top: 8, leading: 12 + Metrics.gutter, bottom: 10, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden, edges: .bottom)
        .accessibilityValue(open.map { $0 ? "Shown" : "Hidden" } ?? "")
    }
}

/// Threads put away, each kind on a page of its own.
enum Shelf: Hashable {
    case ended, archived
    var title: String { self == .ended ? "Ended" : "Archived" }
}

private struct ShelfView: View {
    let shelf: Shelf
    let filter: String?
    let connection: ServerConnection
    let navigator: Navigator

    var body: some View {
        let arrangement = ThreadArrangement(connection, filter: filter)
        let entries = shelf == .ended ? arrangement.ended : arrangement.archived
        List {
            Section {
                ForEach(entries) { ThreadRow(entry: $0, connection: connection, navigator: navigator, showsProject: true) }
            }
            .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background { BackdropLayer() }
        .overlay {
            if entries.isEmpty { ContentUnavailableView("Nothing \(shelf.title)", systemImage: "archivebox") }
        }
        .navigationTitle(shelf.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - when the computer can't be reached

/// Something the reader has to know or do about the connection.
struct ConnectionTrouble {
    let title: String
    let detail: String
    let button: String
    let action: () -> Void

    @MainActor
    init?(_ connection: ServerConnection, onPair: @escaping () -> Void) {
        let name = connection.server.name
        let retry = { connection.retryNow() }
        switch connection.status {
        case .connecting, .reconnecting:
            return nil
        case .connected:
            guard !connection.server.isEncrypted else { return nil }
            self.init(title: "This connection isn’t encrypted", detail: "Pair \(name) again to protect it.", button: "Pair Again", action: onPair)
        case .offline:
            self.init(
                title: "Can’t reach \(name)", detail: "Check that Klein is open there and that Tailscale is connected on both devices.",
                button: "Try Again", action: retry
            )
        case .incompatible(let theirs):
            self.init(
                title: "Update needed",
                detail: theirs > Wire.protocolVersion
                    ? "\(name) runs a newer Klein. Update this app to connect." : "Klein on \(name) is out of date. Update it, then try again.",
                button: "Try Again", action: retry
            )
        case .blocked(let reason):
            self.init(title: "Connection blocked", detail: "\(reason). Pair again to continue.", button: "Pair Again", action: onPair)
        case .revoked:
            self.init(title: "Pairing revoked", detail: "\(name) no longer accepts this phone.", button: "Pair Again", action: onPair)
        }
    }

    private init(title: String, detail: String, button: String, action: @escaping () -> Void) {
        self.title = title
        self.detail = detail
        self.button = button
        self.action = action
    }
}

private struct TroubleRow: View {
    let trouble: ConnectionTrouble

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(trouble.title).font(.klein(.headline)).foregroundStyle(Theme.label)
            Text(trouble.detail).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
            Button(trouble.button) {
                Haptics.selection()
                trouble.action()
            }
            .buttonStyle(.klein(.secondary, size: .small))
            .padding(.top, 6)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .listRowInsets(EdgeInsets(top: 8, leading: Metrics.margin, bottom: 8, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}
