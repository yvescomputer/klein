import SwiftUI
import UIKit

/// A new thread: a page to write on. Its title says where it will run and
/// changes that; who answers and how is under the text, as in a running thread.
struct NewThreadView: View {
    let onCreated: (SessionController) -> Void

    @Environment(AppModel.self) private var appModel
    @Environment(\.dismiss) private var dismiss
    /// The list's computer, until another is chosen here.
    @State private var connection: ServerConnection
    @State private var path: String
    @State private var provider: String?
    @State private var model: String?
    @State private var effort: String?
    @State private var mode: String
    /// Where was the reader's own choice, "Default Folder" included.
    @State private var hasChosen = false
    @State private var projects: [ProjectInfo]
    @State private var recents: [String] = []

    @State private var text = ""
    @State private var basket: AttachmentBasket
    @State private var picker = AttachmentPickerState()

    @State private var models: [ModelInfo] = []
    @State private var list: ModelList?

    @State private var showsOptions = false
    @State private var browses = false
    @State private var asksToDiscard = false
    @State private var asksToDrop = false
    @FocusState private var writing: Bool

    init(connection: ServerConnection, path: String, onCreated: @escaping (SessionController) -> Void) {
        _connection = State(initialValue: connection)
        self.onCreated = onCreated
        _path = State(initialValue: path)
        _projects = State(initialValue: connection.projects)
        _mode = State(initialValue: ComposerOptions.clampedMode(Remembered.mode(on: connection.server.id) ?? "accept-edits", allowed: connection.permissionModes))
        _basket = State(initialValue: AttachmentBasket(limit: { connection.uploadLimit }) { name, data in
            try await connection.upload(name: name, data: data)
        })
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let problem { problemRow(problem) }
                    AttachmentStrip(basket: basket).padding(.top, basket.isEmpty ? 0 : 14)
                    TextField("What should it do?", text: $text, axis: .vertical)
                        .font(.klein(.title3))
                        .foregroundStyle(Theme.label)
                        .tint(Theme.tint)
                        .focused($writing)
                        .padding(.vertical, 18)
                        .accessibilityIdentifier("prompt")
                }
                .padding(.horizontal, Metrics.margin)
                .frame(maxWidth: Metrics.readableWidth)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            // Anywhere below the last line is still the page to write on.
            .background { Theme.screen.ignoresSafeArea().onTapGesture { writing = true } }
            .floatingBar { bar }
            .navigationTitle("New Thread")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
        }
        .interactiveDismissDisabled(hasDraft)
        .background(DismissAttempts { cancel() })
        .confirmationDialog("Discard this thread?", isPresented: $asksToDiscard, titleVisibility: .visible) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Keep Editing", role: .cancel) {}
        }
        .confirmationDialog(AttachmentBasket.dropTitle(basket.failedCount), isPresented: $asksToDrop, titleVisibility: .visible) {
            Button(basket.failedCount == 1 ? "Start Without It" : "Start Without Them") { start(dropFailed: true) }
            Button("Cancel", role: .cancel) {}
        }
        .modifier(AttachmentPickers(basket: basket, serverName: connection.server.name, picker: $picker))
        .sheet(isPresented: $browses) { FolderBrowser(connection: connection) { path = $0 } }
        .sheet(isPresented: $showsOptions) { options }
        .task {
            writing = true
            recents = Remembered.paths(on: connection.server.id)
            await prepare()
        }
        // The agent starts up over there while the reader still writes.
        .task(id: warmKey) {
            guard !warmKey.isEmpty, let provider, let folder else { return }
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            await connection.warmSession(
                provider: provider, cwd: folder, permissionMode: allowedMode, model: model, reasoningEffort: levels.isEmpty ? nil : effort
            )
        }
        .onChange(of: provider) {
            if let provider, !ProviderStyle.takesEffort(provider) { effort = nil }
            Task { await findModels() }
        }
        .onChange(of: connection.permissionModes) { mode = allowedMode }
        // A model that isn't known yet keeps the effort chosen for it.
        .onChange(of: levels) {
            if chosen != nil, let effort, !levels.contains(effort) { self.effort = nil }
        }
        // Opened offline: ask for what is missing once the computer is back.
        .onChange(of: connection.status) {
            guard connection.status == .connected else { return }
            Task {
                await prepare()
                if provider != nil, models.isEmpty { await findModels() }
            }
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", systemImage: "xmark", action: cancel).labelStyle(.iconOnly)
        }
        ToolbarItem(placement: .principal) { place }
    }

    /// The last line of the composer in a running thread, in the same order.
    private var bar: some View {
        HStack(spacing: 0) {
            AttachMenu(serverName: connection.server.name, picker: $picker)
                .buttonStyle(.klein(.plain, size: .icon))
                .font(.klein(.title3))
            Button { showsOptions = true } label: {
                if let provider {
                    let named = model.map { models.named($0)?.label ?? ModelList.formatModelName($0) } ?? list?.fallback?.label
                    OptionsLabel(model: named ?? ProviderStyle.name(provider), effort: levels.isEmpty ? nil : effort)
                } else {
                    Text(connection.detecting ? "Looking for agents…" : "No agent").foregroundStyle(Theme.secondary)
                }
            }
            .buttonStyle(.klein(.plain, size: .small))
            .accessibilityHint(ComposerOptions.modeLabel(allowedMode))
            .accessibilityIdentifier("options")
            Spacer(minLength: 8)
            Button("Start", systemImage: "arrow.up") { start() }
                .labelStyle(.iconOnly)
                .buttonStyle(.klein(.primary, size: .icon))
                .disabled(!canStart)
                .keyboardShortcut(.return, modifiers: .command)
                .accessibilityIdentifier("start")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .frame(maxWidth: Metrics.readableWidth)
        .frame(maxWidth: .infinity)
    }

    // MARK: - where

    /// What is written stays. The rest is that computer's: its projects, its
    /// agents and what was chosen there last.
    private func move(to next: ServerConnection) {
        let project = projects.first { $0.path == folder }?.name, old = connection.server.name
        connection = next
        projects = next.projects
        // The same project over there, if it has one.
        path = projects.first { $0.name == project }?.path ?? projects.first?.path ?? ""
        hasChosen = false
        recents = Remembered.paths(on: next.server.id)
        mode = ComposerOptions.clampedMode(Remembered.mode(on: next.server.id) ?? "accept-edits", allowed: next.permissionModes)
        provider = nil
        model = nil
        effort = nil
        models = []
        list = nil
        basket.move(from: old, limit: { next.uploadLimit }) { name, data in try await next.upload(name: name, data: data) }
        Task {
            await prepare()
            // The same agent as before is no change to hear about.
            await findModels()
        }
    }

    /// "almanac on Studio": the page's title, and the menu to change it.
    private var place: some View {
        Menu {
            if appModel.connections.count > 1 {
                Menu {
                    ComputerChoices(selected: connection, needsConnection: true, onSelect: move)
                } label: {
                    Text("Computer")
                    Text(connection.server.name)
                }
            }
            Picker("Project", selection: Binding(get: { path }, set: { path = $0; hasChosen = true })) {
                ForEach(projects) { Text($0.name).tag($0.path) }
                Text("Default Folder").tag("")
            }
            .pickerStyle(.inline)
            let others = (recents + (folder.map { [$0] } ?? [])).reduce(into: [String]()) { found, path in
                if !found.contains(path), !projects.contains(where: { $0.path == path }) { found.append(path) }
            }
            if !others.isEmpty {
                Picker("Recent", selection: $path) {
                    ForEach(others, id: \.self) { Text(($0 as NSString).lastPathComponent).tag($0) }
                }
                .pickerStyle(.inline)
            }
            Section {
                Button("Other Folder…") {
                    // The folders' own button would stay above this page's keyboard.
                    writing = false
                    browses = true
                }
            }
        } label: {
            HStack(spacing: 5) {
                Text(appModel.connections.count > 1 ? "\(folderName) on \(connection.server.name)" : folderName)
                    .font(.klein(.headline))
                    .foregroundStyle(Theme.label)
                    .truncationMode(.middle)
                Image(systemName: "chevron.down").font(.klein(.caption2).weight(.bold)).foregroundStyle(Theme.secondary)
            }
            .lineLimit(1)
            // The bar keeps its height at every text size.
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .contentShape(Rectangle())
        }
        .buttonStyle(.kleinContent)
        .accessibilityHint("Picks a project or a computer")
        .accessibilityIdentifier("place")
    }

    private var options: some View {
        OptionsSheet(
            provider: provider, models: list, model: model,
            onModel: { model = $0 },
            onFindModels: { await findModels() },
            levels: levels, effort: $effort,
            modes: connection.allowedPermissionModes, mode: allowedMode,
            onMode: { next in
                mode = next
                Remembered.set(mode: next, on: connection.server.id)
            },
            agents: OptionsSheet.Agents(connection: connection, running: nil, blocker: nil) { next in
                guard next != provider else { return }
                provider = next
                model = nil
            }
        )
    }

    private var folder: String? {
        let path = path.trimmingCharacters(in: .whitespaces)
        return path.isEmpty ? nil : path
    }
    private var folderName: String {
        guard let folder else { return "Default folder" }
        return projects.first { $0.path == folder }?.name ?? (folder as NSString).lastPathComponent
    }
    private var chosen: ModelInfo? { model.map { models.named($0) } ?? models.first { $0.isDefault == true } }
    private var levels: [String] {
        guard provider.map(ProviderStyle.takesEffort) ?? true else { return [] }
        return ComposerOptions.efforts(for: chosen, in: list ?? ModelList(primary: [], more: [], fallback: nil))
    }
    private var allowedMode: String { ComposerOptions.clampedMode(mode, allowed: connection.permissionModes) }
    private var warmKey: String {
        guard connection.status == .connected, let provider, let folder else { return "" }
        return [provider, folder, mode, model ?? "", effort ?? ""].joined(separator: "|")
    }

    // MARK: - what stands in the way

    private struct Problem {
        let text: String
        var canCheck = false
    }

    private var problem: Problem? {
        let name = connection.server.name
        guard connection.status == .connected else { return Problem(text: "Not connected to \(name) right now.") }
        guard provider == nil, !connection.detecting, !connection.providers.contains(where: \.usable) else { return nil }
        if connection.detectFailed { return Problem(text: "Couldn’t ask \(name) which agents it has.", canCheck: true) }
        guard connection.providersDetected else { return nil }
        return Problem(
            text: connection.providers.isEmpty ? "Klein found no agents on \(name)."
                : "No agent on \(name) is ready. Install one or sign in to it there, then check again.",
            canCheck: true
        )
    }

    private func problemRow(_ problem: Problem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ProblemText(message: problem.text)
            if problem.canCheck {
                Button("Check Again") {
                    Task {
                        await connection.detectProviders()
                        pickProvider()
                    }
                }
                .buttonStyle(.klein(.secondary, size: .small))
            }
        }
        .padding(.vertical, 14)
    }

    // MARK: - doing

    private var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var hasDraft: Bool { hasText || !basket.isEmpty }
    private var canStart: Bool {
        provider != nil && connection.status == .connected && !basket.uploading && (hasText || !basket.readyPaths.isEmpty)
    }

    private func cancel() {
        if hasDraft { asksToDiscard = true } else { dismiss() }
    }

    /// What this page still lacks and the computer can say. Projects don't
    /// wait for the agents, each of which has to be started to be found.
    private func prepare() async {
        async let folders: Void = findProjects()
        if connection.providers.isEmpty { await connection.detectProviders() }
        pickProvider()
        await folders
    }

    private func pickProvider() {
        guard provider == nil else { return }
        let last = Remembered.provider(on: connection.server.id)
        provider = connection.providers.first { $0.usable && $0.provider == last }?.provider
            ?? connection.providers.first(where: \.usable)?.provider
    }

    private func findProjects() async {
        if projects.isEmpty {
            let asked = connection
            let found = asked.projects.isEmpty ? await asked.listProjects() : asked.projects
            guard asked === connection else { return }
            projects = found
        }
        if !hasChosen, folder == nil, let first = projects.first { path = first.path }
    }

    private func findModels() async {
        guard let provider else { return }
        let asked = connection
        models = connection.cachedModels(provider: provider)
        list = models.isEmpty ? nil : ModelList.organize(models)
        guard models.isEmpty else { return }
        let found = await connection.discoverModels(provider: provider)
        guard asked === connection, self.provider == provider else { return }
        models = found
        list = ModelList.organize(found)
    }

    private func start(dropFailed: Bool = false) {
        guard let provider, canStart || dropFailed else { return }
        // One that didn't upload would be missing without a word.
        if basket.failedCount > 0 && !dropFailed { return asksToDrop = true }
        Haptics.impact()
        let server = connection.server.id
        Remembered.set(provider: provider, on: server)
        Remembered.set(mode: allowedMode, on: server)
        if let folder { Remembered.add(path: folder, on: server) }
        // The thread opens at once, and starts over there meanwhile.
        onCreated(connection.startOptimisticSession(
            provider: provider, cwd: folder, permissionMode: allowedMode, model: model,
            reasoningEffort: levels.isEmpty ? nil : effort, prompt: text, attachments: basket.readyPaths
        ))
    }
}

/// What was chosen last on each computer.
private enum Remembered {
    private static let store = UserDefaults.standard

    static func paths(on server: UUID) -> [String] { store.stringArray(forKey: "recent-paths-\(server.uuidString)") ?? [] }
    static func add(path: String, on server: UUID) {
        store.set(Array(([path] + paths(on: server).filter { $0 != path }).prefix(6)), forKey: "recent-paths-\(server.uuidString)")
    }

    static func provider(on server: UUID) -> String? { store.string(forKey: "last-provider-\(server.uuidString)") }
    static func set(provider: String, on server: UUID) { store.set(provider, forKey: "last-provider-\(server.uuidString)") }

    static func mode(on server: UUID) -> String? { store.string(forKey: "last-mode-\(server.uuidString)") }
    static func set(mode: String, on server: UUID) { store.set(mode, forKey: "last-mode-\(server.uuidString)") }
}

/// Hears a swipe that tries to close the sheet while dismissal is disabled,
/// which SwiftUI keeps to itself. It stands in as the sheet's presentation
/// delegate and passes everything else on to SwiftUI's own.
private struct DismissAttempts: UIViewControllerRepresentable {
    let onAttempt: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onAttempt: onAttempt)
    }

    func makeUIViewController(context: Context) -> Probe {
        Probe(coordinator: context.coordinator)
    }

    func updateUIViewController(_ probe: Probe, context: Context) {
        context.coordinator.onAttempt = onAttempt
    }

    final class Coordinator: NSObject, UIAdaptivePresentationControllerDelegate {
        var onAttempt: () -> Void
        /// SwiftUI's delegate, which keeps the binding and the dismiss lock.
        weak var original: UIAdaptivePresentationControllerDelegate?

        init(onAttempt: @escaping () -> Void) {
            self.onAttempt = onAttempt
        }

        func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) {
            original?.presentationControllerDidAttemptToDismiss?(presentationController)
            onAttempt()
        }

        override func responds(to aSelector: Selector!) -> Bool {
            super.responds(to: aSelector) || original?.responds(to: aSelector) == true
        }

        override func forwardingTarget(for aSelector: Selector!) -> Any? {
            original?.responds(to: aSelector) == true ? original : super.forwardingTarget(for: aSelector)
        }
    }

    final class Probe: UIViewController {
        let coordinator: Coordinator

        init(coordinator: Coordinator) {
            self.coordinator = coordinator
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) {
            return nil
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            // The sheet is the presented controller this one sits inside.
            var root: UIViewController = self
            while let parent = root.parent { root = parent }
            guard
                root.presentingViewController != nil,
                let sheet = root.presentationController,
                sheet.delegate !== coordinator
            else { return }
            coordinator.original = sheet.delegate
            sheet.delegate = coordinator
        }
    }
}
