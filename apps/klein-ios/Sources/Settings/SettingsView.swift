import SwiftUI

/// The computers, how the app looks, and where to turn when something is off:
/// what belongs to this phone, on one page that needs no scrolling.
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
                            // One that works needs no word for it.
                            ValueRow(title: connection.server.name, value: connection.status == .connected ? "" : connection.status.label)
                        }
                        .swipeActions(allowsFullSwipe: false) {
                            Button("Forget") { forgetting = connection }.tint(.red)
                        }
                    }
                    Button("Pair a Computer…") { pairs = true }
                        .foregroundStyle(Theme.tint)
                }
                Section {
                    NavigationLink { AppearanceView() } label: { ValueRow(title: "Appearance", value: ThemeStore.shared.palette.name) }
                    Toggle("\(ScreenGate.method) for Screens", isOn: Binding(get: { screenAsks }, set: setScreenAsks))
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

private struct IssueSection: View {
    @Environment(\.openURL) private var openURL
    @State private var asks = false
    @State private var failed = false
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

    var body: some View {
        Section {
            Button("Report an Issue…") { asks = true }
                .foregroundStyle(Theme.tint)
                .confirmationDialog("Report an Issue", isPresented: $asks, titleVisibility: .visible) {
                    Button("Open a Draft on GitHub") { open(IssueReport.draftURL(version: version)) }
                    Button("Write an Email") { open(URL(string: "mailto:\(IssueReport.supportEmail)")) }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("Anyone can read what is on GitHub. For something private, write to \(IssueReport.supportEmail).")
                }
                // The list's grey tint would make the two choices look disabled.
                .tint(Theme.label)
            // Nothing on this phone opens it.
            if failed { CopyButton(title: "Copy Support Address", value: IssueReport.supportEmail, look: .row) }
        } footer: {
            Footer { Text("Klein \(version ?? "?") (\(build ?? "?"))") }
        }
    }

    private func open(_ url: URL?) {
        guard let url else { return failed = true }
        openURL(url) { failed = !$0 }
    }
}
