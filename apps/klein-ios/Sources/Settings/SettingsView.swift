import SwiftUI

/// The computers, how the app looks, and where to turn when something is off.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("selected-server") private var selectedServer = ""
    @State private var path: [UUID] = []
    @State private var pairs = false
    @State private var forgetting: ServerConnection?
    @State private var screenAsks = ScreenGate.asks

    var body: some View {
        NavigationStack(path: $path) {
            GroupedList(title: "Settings") {
                Section {
                    ForEach(model.connections) { connection in
                        NavigationLink(value: connection.server.id) {
                            ValueRow(title: connection.server.name, value: connection.status.label)
                        }
                        .swipeActions(allowsFullSwipe: false) {
                            Button("Forget") { forgetting = connection }.tint(.red)
                        }
                    }
                    Button("Pair a Computer…") { pairs = true }
                        .foregroundStyle(Theme.tint)
                } header: {
                    Header("Computers")
                }
                Section {
                    AppearanceRows()
                } header: {
                    Header("Appearance")
                }
                Section {
                    Toggle("Ask for \(ScreenGate.method)", isOn: Binding(get: { screenAsks }, set: setScreenAsks))
                } header: {
                    Header("Screens")
                } footer: {
                    Footer {
                        Text("Before anyone controls a computer from this phone.")
                    }
                }
                IssueSection()
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
            .navigationDestination(for: UUID.self) { id in
                if let connection = model.connections.first(where: { $0.server.id == id }) {
                    ComputerView(connection: connection, onPair: { pairs = true }, onForget: { forgetting = connection })
                }
            }
        }
        .sheet(isPresented: $pairs) {
            PairView(problem: nil) { pairing in
                try model.pair(pairing)
                path.removeAll()
                pairs = false
            }
        }
        .confirm("Forget this computer?", item: $forgetting, button: "Forget") { connection in
            "Threads keep running on \(connection.server.name). To connect again, pair it again."
        } action: { connection in
            path.removeAll { $0 == connection.server.id }
            model.forget(connection)
            if selectedServer == connection.server.id.uuidString {
                selectedServer = model.connections.first?.server.id.uuidString ?? ""
            }
        }
    }

    /// Whoever holds the phone could turn it off otherwise, and then open the computer.
    private func setScreenAsks(_ on: Bool) {
        screenAsks = on
        guard !on else { return ScreenGate.asks = true }
        Task {
            if await ScreenGate.ask("Stop asking before you control a computer from this phone.") {
                ScreenGate.asks = false
            } else {
                screenAsks = true
            }
        }
    }
}

private struct AppearanceRows: View {
    var body: some View {
        let backdrop = BackdropStore.shared
        NavigationLink { ThemePicker() } label: { ValueRow(title: "Theme", value: ThemeStore.shared.palette.name) }
        NavigationLink { PetPicker() } label: { ValueRow(title: "Pet", value: PetStore.shared.selected?.name ?? "None") }
        NavigationLink { BackdropPicker() } label: {
            ValueRow(title: "Background", value: backdrop.currentId == nil ? "None" : backdrop.style.label)
        }
    }
}

private struct IssueSection: View {
    @Environment(\.openURL) private var openURL
    @State private var failed = false
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

    var body: some View {
        Section {
            Button("Report an Issue…") {
                guard let url = IssueReport.draftURL(version: version) else { return failed = true }
                openURL(url) { failed = !$0 }
            }
            .foregroundStyle(Theme.tint)
            .accessibilityHint("Opens a draft on GitHub")
            if failed { CopyButton(title: "Copy Support Address", value: IssueReport.supportEmail, look: .row) }
        } footer: {
            Footer {
                VStack(alignment: .leading, spacing: 12) {
                    Text(note).tint(Theme.tint)
                    Text("Klein \(version ?? "?") (\(build ?? "?"))")
                }
            }
        }
    }

    private var note: AttributedString {
        var address = AttributedString(IssueReport.supportEmail)
        address.link = URL(string: "mailto:\(IssueReport.supportEmail)")
        return AttributedString(failed ? "GitHub didn’t open. Write to " : "It opens a draft on GitHub. For something private, write to ") + address + AttributedString(".")
    }
}
