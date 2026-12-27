import SwiftUI

/// One paired computer: how it is reached, and what phones may let an agent do
/// there. The rest is set in Klein on that computer; only a server without an
/// app of its own has all its settings here.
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
                    let enabled = ComposerOptions.allowedModes(settings.permissionModes).count
                    NavigationLink {
                        ModesPage(enabled: self.settings?.permissionModes, canEdit: canEdit, patch: patch)
                    } label: {
                        ValueRow(title: "Permissions", value: enabled == ComposerOptions.modes.count ? "All" : "\(enabled) of \(ComposerOptions.modes.count)")
                    }
                    if !settings.isDesktop {
                        if let mcp {
                            NavigationLink { McpView(connection: connection, mcp: $mcp) } label: {
                                ValueRow(title: "Klein MCP", value: mcp.enabled ? "On" : "Off")
                            }
                        }
                        NavigationLink("Limits") { LimitsPage(settings: self.settings ?? settings, canEdit: canEdit, patch: patch) }
                        NavigationLink {
                            HostsPage(hosts: self.settings?.attachAllowHosts ?? [], canEdit: canEdit, patch: patch)
                        } label: {
                            ValueRow(title: "Attachment Hosts", value: "\(settings.attachAllowHosts?.count ?? 0)")
                        }
                    }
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

    private var reach: some View {
        Section {
            ValueRow(title: "Address", value: address).textSelection(.enabled)
            // Only what isn't as it should be.
            if !connection.server.isEncrypted { ValueRow(title: "Connection", value: "Not encrypted") }
            if connection.status != .connected {
                ValueRow(title: "Status", value: connection.status.label)
                Button("Reconnect") {
                    Haptics.selection()
                    connection.retryNow()
                }
                .foregroundStyle(Theme.tint)
            }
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
        do {
            let fresh = try await connection.getServerSettings()
            guard !Task.isCancelled, loading == id else { return }
            settings = fresh
            guard !fresh.isDesktop else { return mcp = nil }
            let status = try await connection.mcpStatus()
            guard !Task.isCancelled, loading == id else { return }
            mcp = status
        } catch {
            guard !Task.isCancelled, loading == id else { return }
            if error is OlderServerError { needsUpdate = error.localizedDescription } else { problem = error.plain }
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

// MARK: - access and limits

private typealias Patch = (ServerSettingsPatch) -> Void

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
