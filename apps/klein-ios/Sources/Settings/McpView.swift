import SwiftUI

/// The address other agents reach this computer at, and the keys that let them.
struct McpView: View {
    let connection: ServerConnection
    @Binding var mcp: McpStatus?
    @State private var saving = false
    @State private var problem: String?
    @State private var editsAddress = false
    @State private var address = ""
    @State private var createsKey = false
    @State private var revoking: McpKeyInfo?

    private var canEdit: Bool { connection.status == .connected && !saving }

    var body: some View {
        GroupedList(title: "Klein MCP") {
            if connection.status != .connected { Text(connection.status.label).foregroundStyle(Theme.secondary) }
            if let problem { ProblemText(message: problem) }
            if let mcp {
                Section {
                    Toggle("Klein MCP", isOn: Binding(get: { mcp.enabled }, set: { on in run { try await connection.configureMcp(enabled: on) } }))
                    CopyRow(title: "Address", value: mcp.publicUrl ?? mcp.url)
                    Button {
                        address = mcp.publicUrl ?? ""
                        editsAddress = true
                    } label: {
                        ValueRow(title: "Public Address", value: mcp.publicUrl ?? "None")
                    }
                } footer: {
                    Footer {
                        Text("Lets other agents and apps start and steer threads on \(connection.server.name).")
                    }
                }
                .disabled(!canEdit)
                Section {
                    ForEach(mcp.keys) { key in
                        KeyRow(key: key)
                            .swipeActions(allowsFullSwipe: false) { Button("Revoke") { revoking = key }.tint(.red).disabled(!canEdit) }
                            .contextMenu { Button("Revoke…", systemImage: "trash", role: .destructive) { revoking = key }.disabled(!canEdit) }
                    }
                    Button("New Key…") { createsKey = true }.foregroundStyle(Theme.tint).disabled(!canEdit)
                } header: {
                    Header("Keys")
                }
            } else {
                Text("This computer no longer offers it.").foregroundStyle(Theme.secondary)
            }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if saving { ProgressView() } } }
        .refreshable { await refresh() }
        .onChange(of: connection.status) { if connection.status == .connected { Task { await refresh() } } }
        .alert("Public Address", isPresented: $editsAddress) {
            TextField("https://klein.example.com/mcp", text: $address).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            Button("Save") {
                let url = address.trimmingCharacters(in: .whitespacesAndNewlines)
                run { try await connection.configureMcp(publicUrl: url.isEmpty ? .null : .value(url)) }
            }
            if mcp?.publicUrl != nil {
                Button("Clear", role: .destructive) { run { try await connection.configureMcp(publicUrl: .null) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Where it is reached from outside, behind a proxy for example. New keys are set up with it.")
        }
        .sheet(isPresented: $createsKey) {
            NewKeyView(connection: connection, address: mcp?.publicUrl ?? mcp?.url ?? "") { mcp = $0 }
        }
        .confirm("Revoke this key?", item: $revoking, button: "Revoke") { key in
            "Whatever uses “\(key.name)” stops working at once."
        } action: { key in
            run { try await connection.revokeMcpKey(keyId: key.id) }
        }
    }

    private func refresh() async {
        guard canEdit else { return }
        do {
            mcp = try await connection.mcpStatus()
            problem = nil
        } catch {
            problem = error.plain
        }
    }

    private func run(_ work: @escaping () async throws -> McpStatus) {
        guard canEdit else { return }
        problem = nil
        saving = true
        Task {
            defer { saving = false }
            do {
                mcp = try await work()
                Haptics.selection()
            } catch {
                Haptics.failure()
                problem = error.plain
            }
        }
    }
}

/// A value a tap copies.
private struct CopyRow: View {
    let title: String
    let value: String

    var body: some View {
        HStack(spacing: 0) {
            ValueRow(title: title, value: value)
            CopyButton(title: "Copy \(title)", value: value).padding(.trailing, -12)
        }
    }
}

private struct KeyRow: View {
    let key: McpKeyInfo

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            LabeledContent {
                Text(key.lastUsedAt.map { listDate(Date(timeIntervalSince1970: $0 / 1000)) } ?? "Unused").foregroundStyle(Theme.secondary)
            } label: {
                Text(key.name).foregroundStyle(Theme.label)
            }
            Text("\(ComposerOptions.modeLabel(key.maxMode)), starts with \(key.prefix)").font(.klein(.footnote)).foregroundStyle(Theme.secondary)
        }
    }
}

/// Makes a key, and shows it the one time it can be seen.
private struct NewKeyView: View {
    let connection: ServerConnection
    let address: String
    let onCreated: (McpStatus) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var mode = "accept-edits"
    @State private var creating = false
    @State private var problem: String?
    @State private var created: McpKeyCreated?

    var body: some View {
        NavigationStack {
            GroupedList(title: created?.key.name ?? "New Key") {
                if let created { reveal(created.secret) } else { form }
            }
            .toolbar {
                if created != nil {
                    ToolbarItem(placement: .topBarTrailing) { DoneButton() }
                } else {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly).disabled(creating)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Create", systemImage: "checkmark", action: create).labelStyle(.iconOnly).disabled(!canCreate)
                    }
                }
            }
        }
        .interactiveDismissDisabled(creating)
        .onAppear { mode = ComposerOptions.clampedMode(mode, allowed: connection.permissionModes) }
    }

    @ViewBuilder
    private var form: some View {
        Section {
            TextField("Name", text: $name)
            if !connection.allowedPermissionModes.isEmpty {
                Picker("May at Most", selection: $mode) { ForEach(connection.allowedPermissionModes) { Text($0.label).tag($0.id) } }
            } else {
                Text("Key creation is restricted on this computer.")
            }
        } footer: {
            Footer {
                Text("Name it after what will use it.")
            }
        }
        if let problem { ProblemText(message: problem) }
    }

    @ViewBuilder
    private func reveal(_ secret: String) -> some View {
        Section {
            Text(secret).font(.kleinCode(.footnote)).textSelection(.enabled).privacySensitive()
            CopyButton(title: "Copy Key", value: secret, look: .row)
        } footer: {
            Footer {
                Text("Copy it now. It isn’t shown again.")
            }
        }
        Section {
            CopyButton(
                title: "Copy Claude Code Command",
                value: "claude mcp add --transport http klein \(address) --header \"Authorization: Bearer \(secret)\"", look: .row
            )
            CopyButton(title: "Copy JSON", value: """
            {
              "mcpServers": {
                "klein": {
                  "type": "http",
                  "url": "\(address)",
                  "headers": {
                    "Authorization": "Bearer \(secret)"
                  }
                }
              }
            }
            """, look: .row)
        } header: {
            Header("Set Up")
        }
    }

    private var canCreate: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !creating && connection.status == .connected
            && connection.allowedPermissionModes.contains { $0.id == mode }
    }

    private func create() {
        guard canCreate else { return }
        creating = true
        problem = nil
        Task {
            defer { creating = false }
            do {
                let result = try await connection.createMcpKey(name: name.trimmingCharacters(in: .whitespacesAndNewlines), maxMode: mode)
                created = result
                onCreated(result.status)
                Haptics.success()
            } catch {
                Haptics.failure()
                problem = error.plain
            }
        }
    }
}
