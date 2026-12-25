import Foundation
import Network
import Observation

/// Root state: one supervised connection per paired server, kept alive for the
/// app's lifetime so every server is live the moment a view needs it.
@MainActor
@Observable
final class AppModel {
    private(set) var connections: [ServerConnection] = []
    var scannerPresented = false
    /// The latest successful pairing, until the home screen has confirmed it.
    var lastPairing: PairingConfirmation?
    /// Why the last pairing attempt failed; shown in the scanner sheet.
    var pairingError: String?
    /// A klein://chat link to open, until the home screen has opened it.
    var chatLink: ChatLink?
    /// The computer whose screen is open, over everything else.
    var screen: ScreenTarget?
    /// A klein://screen link to open, until the home screen has opened it.
    var screenLink: ScreenURL?

    private let store = ServerStore.shared
    private let pathMonitor = NWPathMonitor()
    @ObservationIgnored private var sawInitialPath = false

    init() {
        for server in store.servers {
            adopt(server)
        }
        // Pre-warm Foundation's Markdown/cmark parser off the main thread so the
        // very first streaming assistant token doesn't pay a 10–35ms cold init stall.
        Task.detached(priority: .utility) {
            let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
            _ = try? AttributedString(markdown: "**warm** `code`", options: options)
        }
        // Joining Wi-Fi or hopping networks: retry now instead of waiting
        // out a backoff, and immediately reset sockets invalidated by the path change.
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                guard let self else { return }
                let changed = self.sawInitialPath
                self.sawInitialPath = true
                self.wake(networkChanged: changed)
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "com.yvescomputer.klein.path"))
        // Test hook: `-openURL <link>` (repeatable) handles links as if
        // opened, for headless runs where iOS would ask before opening one.
        let arguments = CommandLine.arguments
        for (index, argument) in arguments.enumerated() where argument == "-openURL" && index + 1 < arguments.count {
            if let url = URL(string: arguments[index + 1]) { handle(url: url) }
        }
    }

    /// Called when the app enters the background so connections track away time.
    func noteBackgrounded() {
        for connection in connections {
            connection.noteBackgrounded()
        }
    }

    /// Called when the app returns to the foreground or the network changes.
    func wake(networkChanged: Bool = false) {
        for connection in connections {
            connection.wake(networkChanged: networkChanged)
        }
    }

    /// Throws when the pairing can't be stored securely (Keychain failure).
    func pair(_ pairing: Pairing) throws {
        let server = try store.add(pairing)
        // Entries the store folded into this one: same computer, older address.
        let folded = connections.filter { connection in !store.servers.contains { $0.id == connection.server.id } }
        for connection in folded {
            connection.retire(removeCache: true)
        }
        connections.removeAll { connection in folded.contains { $0 === connection } }
        if let index = connections.firstIndex(where: { $0.server.id == server.id }) {
            // Re-pairing: the old connection holds the previous token and
            // fingerprint, so replace it rather than retrying it.
            connections[index].retire(removeCache: false)
            let connection = ServerConnection(server: server, token: store.token(for: server.id))
            connections[index] = connection
            connection.start()
        } else {
            adopt(server)
        }
        lastPairing = PairingConfirmation(serverId: server.id, name: server.name)
    }

    func handle(url: URL) {
        if let link = ChatLink(url: url) {
            scannerPresented = false
            chatLink = link
            wake()
            return
        }
        if let link = ScreenURL(url: url) {
            scannerPresented = false
            screenLink = link
            wake()
            return
        }
        guard let pairing = Pairing(string: url.absoluteString) else {
            pairingError = "That link isn’t a Klein pairing link this app can read."
            scannerPresented = true
            return
        }
        do {
            try pair(pairing)
            pairingError = nil
            scannerPresented = false
        } catch {
            pairingError = error.localizedDescription
            scannerPresented = true
        }
    }

    func forget(_ connection: ServerConnection) {
        connection.retire(removeCache: true)
        MediaFiles.shared.clear()
        LinkedFiles.clear()
        store.remove(connection.server.id)
        connections.removeAll { $0.server.id == connection.server.id }
    }

    private func adopt(_ server: PairedServer) {
        let connection = ServerConnection(server: server, token: store.token(for: server.id))
        connections.append(connection)
        connection.start()
    }
}

/// "Paired with <name>": which computer to switch to and confirm. Each
/// pairing gets a fresh id, so pairing the same computer twice confirms twice.
struct PairingConfirmation: Identifiable, Equatable {
    let id = UUID()
    let serverId: UUID
    let name: String
}
