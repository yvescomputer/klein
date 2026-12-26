import SwiftUI

/// One paired computer: how it is reached, and those of its settings that can
/// be changed from here.
struct ComputerView: View {
    let connection: ServerConnection
    let onPair: () -> Void
    let onForget: () -> Void

    @State private var settings: ServerSettings?
    @State private var mcp: McpStatus?
    @State private var loading: UUID?
    @State private var saving = false
    @State private var problem: String?
    @State private var needsUpdate: String?

    private var canEdit: Bool { connection.status == .connected && !saving && loading == nil }

    var body: some View {
        GroupedList(title: connection.server.name) {
            reach
            if let problem { ProblemText(message: problem) }
            if let needsUpdate, settings == nil { Text(needsUpdate).foregroundStyle(Theme.secondary) }
            if let settings {
                Section {
                    if let desktop = settings.desktop {
                        NavigationLink("Appearance") { page("Appearance") { DesktopLook(desktop: $0, appearance: connection.appearance, patch: patch) } }
                        NavigationLink("New Threads") { page("New Threads") { DesktopThreads(desktop: $0, patch: patch) } }
                        DesktopSystem(desktop: desktop, patch: patch).disabled(!canEdit)
                    } else {
                        NavigationLink("Limits") { LimitsPage(settings: self.settings ?? settings, canEdit: canEdit, patch: patch) }
                        NavigationLink {
                            HostsPage(hosts: self.settings?.attachAllowHosts ?? [], canEdit: canEdit, patch: patch)
                        } label: {
                            ValueRow(title: "Attachment Hosts", value: "\(settings.attachAllowHosts?.count ?? 0)")
                        }
                    }
                } header: {
                    Header("On \(connection.server.name)")
                }
            }
            if settings != nil || mcp != nil {
                Section {
                    if let settings {
                        let enabled = ComposerOptions.allowedModes(settings.permissionModes).count
                        NavigationLink {
                            ModesPage(enabled: self.settings?.permissionModes, canEdit: canEdit, patch: patch)
                        } label: {
                            ValueRow(title: "Permissions", value: enabled == ComposerOptions.modes.count ? "All" : "\(enabled) of \(ComposerOptions.modes.count)")
                        }
                    }
                    if let mcp {
                        NavigationLink { McpView(connection: connection, mcp: $mcp) } label: {
                            ValueRow(title: "Klein MCP", value: mcp.enabled ? "On" : "Off")
                        }
                    }
                } header: {
                    Header("Access")
                }
            }
            Section { Button("Forget This Computer", role: .destructive, action: onForget).foregroundStyle(Theme.red) }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if saving || loading != nil { ProgressView().accessibilityLabel(saving ? "Saving" : "Loading") }
            }
        }
        .refreshable { await load() }
        .task(id: connection.status == .connected) { await load() }
    }

    /// A pushed page follows what the computer says, not what it said when opened.
    @ViewBuilder
    private func page<Content: View>(_ title: String, @ViewBuilder _ content: @escaping (DesktopRemoteSettings) -> Content) -> some View {
        if let desktop = settings?.desktop {
            GroupedList(title: title) {
                if let problem { ProblemText(message: problem) }
                content(desktop).disabled(!canEdit)
            }
        }
    }

    private var reach: some View {
        Section {
            ValueRow(title: "Status", value: connection.status.label)
            ValueRow(title: "Address", value: address).textSelection(.enabled)
            ValueRow(title: "Connection", value: connection.server.isEncrypted ? "Encrypted" : "Not encrypted")
            if connection.loaded { ValueRow(title: "Open Threads", value: "\(connection.sessions.filter(\.live).count)") }
            Button("Reconnect") {
                Haptics.selection()
                connection.retryNow()
            }
            .foregroundStyle(Theme.tint)
            if needsPairing { Button("Pair Again…", action: onPair).foregroundStyle(Theme.tint) }
        }
    }

    private var needsPairing: Bool {
        switch connection.status {
        case .blocked, .revoked: return true
        default: return !connection.server.isEncrypted
        }
    }

    private var address: String {
        guard let parts = URLComponents(string: connection.server.url), let host = parts.host else { return connection.server.url }
        return parts.port.map { "\(host):\($0)" } ?? host
    }

    private func load() async {
        guard connection.status == .connected else { return loading = nil }
        guard !saving else { return }
        // A refresh or a new connection can overtake an earlier load.
        let id = UUID()
        loading = id
        defer { if loading == id { loading = nil } }
        problem = nil
        needsUpdate = nil
        async let fetchedSettings: Result<ServerSettings, Error> = {
            do { return .success(try await connection.getServerSettings()) } catch { return .failure(error) }
        }()
        async let fetchedMcp: Result<McpStatus?, Error> = {
            do { return .success(try await connection.mcpStatus()) } catch { return .failure(error) }
        }()
        let (newSettings, newMcp) = await (fetchedSettings, fetchedMcp)
        guard !Task.isCancelled, loading == id else { return }
        switch newSettings {
        case .success(let fresh): settings = fresh
        case .failure(let error as OlderServerError): needsUpdate = error.localizedDescription
        case .failure(let error): problem = error.plain
        }
        switch newMcp {
        case .success(let fresh): mcp = fresh
        case .failure(let error): if problem == nil { problem = error.plain }
        }
    }

    private func patch(_ change: ServerSettingsPatch) {
        guard canEdit else { return }
        Haptics.selection()
        problem = nil
        saving = true
        Task {
            defer { saving = false }
            do {
                settings = try await connection.updateServerSettings(change)
            } catch {
                Haptics.failure()
                problem = error.plain
            }
        }
    }
}

// MARK: - the desktop app's own settings

private typealias Patch = (ServerSettingsPatch) -> Void

/// A setting whose changes go to the computer, one field at a time.
private func sending<Value>(
    _ value: Value, _ field: WritableKeyPath<DesktopRemoteSettingsPatch, Value?>, _ patch: @escaping Patch
) -> Binding<Value> {
    Binding(get: { value }, set: { next in
        var change = DesktopRemoteSettingsPatch()
        change[keyPath: field] = next
        patch(ServerSettingsPatch(desktop: change))
    })
}

private struct DesktopLook: View {
    let desktop: DesktopRemoteSettings
    let appearance: AppearanceInfo?
    let patch: Patch

    var body: some View {
        let themes = appearance?.themes ?? [], pets = appearance?.pets ?? []
        Picker("Appearance", selection: sending(desktop.theme, \.theme, patch)) {
            Text("System").tag("system")
            Text("Light").tag("light")
            Text("Dark").tag("dark")
        }
        if !themes.isEmpty {
            Picker("Theme", selection: sending(desktop.colorTheme, \.colorTheme, patch)) {
                if !themes.contains(where: { $0.id == desktop.colorTheme }) { Text(desktop.colorTheme).tag(desktop.colorTheme) }
                ForEach(themes) { Text($0.name).tag($0.id) }
            }
        }
        if !pets.isEmpty || !desktop.petId.isEmpty {
            Picker("Pet", selection: sending(desktop.petId, \.petId, patch)) {
                Text("None").tag("")
                if !desktop.petId.isEmpty, !pets.contains(where: { $0.id == desktop.petId }) { Text(desktop.petId).tag(desktop.petId) }
                ForEach(pets) { Text($0.name).tag($0.id) }
            }
        }
    }
}

private struct DesktopThreads: View {
    let desktop: DesktopRemoteSettings
    let patch: Patch

    var body: some View {
        Section {
            Picker("Permissions", selection: sending(ComposerOptions.defaultMode(desktop.defaultMode), \.defaultMode, patch)) {
                ForEach(ComposerOptions.modes) { Text($0.label).tag($0.id) }
            }
            Picker("Effort", selection: Binding(
                get: { desktop.defaultEffort ?? "" },
                set: { patch(ServerSettingsPatch(desktop: DesktopRemoteSettingsPatch(defaultEffort: $0.isEmpty ? .null : .value($0)))) }
            )) {
                Text("Automatic").tag("")
                ForEach(ComposerOptions.defaultEfforts, id: \.self) { Text($0.capitalized).tag($0) }
                if let own = desktop.defaultEffort, !own.isEmpty, !ComposerOptions.defaultEfforts.contains(own) { Text(own.capitalized).tag(own) }
            }
        }
        Section {
            Toggle("Titles by the Agent", isOn: sending(desktop.generatedTitles, \.generatedTitles, patch))
            Toggle("Git Checkpoints", isOn: sending(desktop.checkpoints, \.checkpoints, patch))
            Toggle("Start in a Worktree", isOn: sending(desktop.worktreeByDefault, \.worktreeByDefault, patch))
            Toggle("Vim Keys in the Composer", isOn: sending(desktop.composerVimMode, \.composerVimMode, patch))
        }
    }
}

private struct DesktopSystem: View {
    let desktop: DesktopRemoteSettings
    let patch: Patch

    var body: some View {
        if let style = desktop.notificationStyle, style == "island" || style == "system" {
            Picker("Notifications", selection: Binding(
                get: { desktop.notifications ? style : "off" },
                // Off keeps the style for when they are turned on again.
                set: { patch(ServerSettingsPatch(desktop: DesktopRemoteSettingsPatch(notifications: $0 != "off", notificationStyle: $0 == "off" ? nil : $0))) }
            )) {
                Text("Off").tag("off")
                Text("Island").tag("island")
                Text("System").tag("system")
            }
        } else {
            Toggle("Notifications", isOn: sending(desktop.notifications, \.notifications, patch))
        }
        Toggle("Klein Computer", isOn: sending(desktop.computerEnabled, \.computerEnabled, patch))
    }
}

// MARK: - access and limits

private struct ModesPage: View {
    let enabled: [String]?
    let canEdit: Bool
    let patch: Patch

    var body: some View {
        let on = Set(ComposerOptions.allowedModes(enabled).map(\.id))
        GroupedList(title: "Permissions") {
            Section {
                ForEach(ComposerOptions.modes) { mode in
                    Toggle(mode.label, isOn: Binding(
                        get: { on.contains(mode.id) },
                        set: { next in ComposerOptions.permissionPatch(for: mode.id, isOn: next, enabled: on).map(patch) }
                    ))
                    // One has to stay.
                    .disabled(!canEdit || on == [mode.id])
                }
            } footer: {
                Footer {
                    Text("What phones and other devices may let an agent do on this computer.")
                }
            }
        }
    }
}

private struct LimitsPage: View {
    let settings: ServerSettings
    let canEdit: Bool
    let patch: Patch

    private static let minute = 60_000.0
    private static let ends = [0, 15, 30, 60, 120, 360, 1440].map { $0 * minute }
    private static let keeps = [5, 15, 30, 60, 360, 1440].map { $0 * minute }
    private static let uploads = [10, 25, 50, 100, 250, 500].map { $0 * 1024 * 1024 }

    var body: some View {
        GroupedList(title: "Limits") {
            Section {
                time("End Unused Threads", settings.idleSessionTimeoutMs ?? 30 * Self.minute, Self.ends) { ServerSettingsPatch(idleSessionTimeoutMs: $0) }
            } footer: {
                Footer {
                    Text("After this long with nobody connected.")
                }
            }
            Section {
                time("Keep Ended Threads", settings.retainClosedMs ?? 5 * Self.minute, Self.keeps) { ServerSettingsPatch(retainClosedMs: $0) }
                let upload = settings.maxUploadBytes ?? Wire.defaultUploadLimit
                Picker("Largest Attachment", selection: Binding(get: { upload }, set: { patch(ServerSettingsPatch(maxUploadBytes: $0)) })) {
                    ForEach(Self.with(upload, in: Self.uploads), id: \.self) {
                        Text(ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .memory)).tag($0)
                    }
                }
            }
        }
        .disabled(!canEdit)
    }

    private func time(_ title: String, _ value: Double, _ choices: [Double], _ change: @escaping (Double) -> ServerSettingsPatch) -> some View {
        Picker(title, selection: Binding(get: { value }, set: { patch(change($0)) })) {
            ForEach(Self.with(value, in: choices), id: \.self) { Text($0 <= 0 ? "Never" : elapsedLabel($0 / 1000)).tag($0) }
        }
    }

    /// What the computer has set stands in the list too.
    private static func with<Value: Comparable>(_ value: Value, in choices: [Value]) -> [Value] {
        choices.contains(value) ? choices : (choices + [value]).sorted()
    }
}

private struct HostsPage: View {
    let hosts: [String]
    let canEdit: Bool
    let patch: Patch
    @State private var asks = false
    @State private var host = ""

    var body: some View {
        GroupedList(title: "Attachment Hosts") {
            Section {
                ForEach(hosts, id: \.self) { host in
                    Text(host).swipeActions {
                        Button("Remove") { patch(ServerSettingsPatch(attachAllowHosts: hosts.filter { $0 != host })) }.tint(.red)
                    }
                }
                Button("Add a Host…") {
                    host = ""
                    asks = true
                }
                .foregroundStyle(Theme.tint)
            } footer: {
                Footer {
                    Text(hosts.isEmpty ? "MCP clients can’t attach files from the web until a host is allowed." : "Where MCP clients may attach files from, over HTTPS.")
                }
            }
            .disabled(!canEdit)
        }
        .alert("Add a Host", isPresented: $asks) {
            TextField("*.example.com", text: $host).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            Button("Add") {
                let name = host.trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty, !hosts.contains(name) { patch(ServerSettingsPatch(attachAllowHosts: hosts + [name])) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("*.example.com allows its subdomains, * any host.")
        }
    }
}
