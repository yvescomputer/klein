import Observation
import SwiftUI

/// A thread and the computer it runs on.
struct ThreadRef: Identifiable {
    let info: SessionInfo
    let connection: ServerConnection
    var id: String { info.sessionId }
}

/// Where the app is, and what can be done to a thread from any list of them.
@MainActor
@Observable
final class Navigator {
    /// The thread on screen.
    var chat: SessionController?
    var newThread: NewThreadRequest?
    /// The thread being opened, so its row can say so.
    private(set) var opening: String?
    var failure: Failure?

    var renaming: ThreadRef?
    var ending: ThreadRef?
    var deleting: ThreadRef?

    @ObservationIgnored private var openTask: Task<Void, Never>?

    struct NewThreadRequest: Identifiable {
        let id = UUID()
        let connection: ServerConnection
        /// The project to start in; empty for the sheet's own choice.
        var path = ""
    }

    func startThread(on connection: ServerConnection, in path: String = "") {
        Haptics.selection()
        newThread = NewThreadRequest(connection: connection, path: path)
    }

    func open(_ info: SessionInfo, on connection: ServerConnection) {
        let id = info.sessionId
        guard opening != id else { return }
        openTask?.cancel()
        opening = id
        openTask = Task {
            defer { if opening == id { opening = nil } }
            do {
                let controller = try await connection.openSession(info)
                guard !Task.isCancelled, opening == id else { return }
                chat = controller
            } catch let error as WireError where error.code == "NOT_FOUND" {
                await connection.refreshSessions()
            } catch {
                guard !Task.isCancelled, opening == id else { return }
                failure = Failure(title: "Couldn’t open the thread", message: error.plain)
                await connection.refreshSessions()
            }
        }
    }

    func cancelOpen() {
        openTask?.cancel()
        openTask = nil
        opening = nil
    }

    private func closeIfOpen(_ sessionId: String) {
        if opening == sessionId { cancelOpen() }
        if chat?.sessionId == sessionId { chat = nil }
    }

    // MARK: - to a thread

    private func perform(_ title: String, _ action: @escaping () async throws -> Void) {
        Task {
            do {
                try await action()
            } catch {
                Haptics.failure()
                failure = Failure(title: title, message: error.plain)
            }
        }
    }

    func setPinned(_ pinned: Bool, _ ref: ThreadRef) {
        Haptics.selection()
        perform(pinned ? "Couldn’t pin the thread" : "Couldn’t unpin the thread") {
            try await ref.connection.updateSession(ref.id, pinned: pinned)
        }
    }

    func setArchived(_ archived: Bool, _ ref: ThreadRef) {
        Haptics.impact()
        perform(archived ? "Couldn’t archive the thread" : "Couldn’t unarchive the thread") {
            try await ref.connection.updateSession(ref.id, archived: archived)
            // Put away: the reader is done with it here.
            if archived { self.closeIfOpen(ref.id) }
        }
    }

    func rename(_ ref: ThreadRef, to title: String) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title != ref.info.title else { return }
        perform("Couldn’t rename the thread") { try await ref.connection.updateSession(ref.id, title: title) }
    }

    func fork(_ ref: ThreadRef) {
        Haptics.selection()
        perform("Couldn’t fork the thread") {
            let forked = try await ref.connection.forkSession(ref.id)
            self.open(forked, on: ref.connection)
        }
    }

    func end(_ ref: ThreadRef) {
        perform("Couldn’t end the session") { try await ref.connection.endSession(ref.id) }
    }

    func delete(_ ref: ThreadRef) {
        perform("Couldn’t delete the thread") {
            try await ref.connection.deleteSession(ref.id)
            self.closeIfOpen(ref.id)
        }
    }
}

/// The questions that go with those: one set, wherever a thread is listed.
struct ThreadQuestions: ViewModifier {
    @Bindable var navigator: Navigator
    @State private var title = ""

    func body(content: Content) -> some View {
        content
            .failureAlert($navigator.failure)
            .confirm("End this session?", item: $navigator.ending, button: "End Session for Everyone") { ref in
                "The agent stops and the thread closes on every device, including \(ref.connection.server.name)."
            } action: { navigator.end($0) }
            .confirm("Delete this thread?", item: $navigator.deleting, button: "Delete Thread") { ref in
                "It’s deleted on \(ref.connection.server.name) too, with its whole conversation. This can’t be undone."
            } action: { navigator.delete($0) }
            .alert(
                "Rename Thread",
                isPresented: Binding(get: { navigator.renaming != nil }, set: { if !$0 { navigator.renaming = nil } }),
                presenting: navigator.renaming
            ) { ref in
                TextField("Title", text: $title)
                Button("Rename") { navigator.rename(ref, to: title) }
                Button("Cancel", role: .cancel) {}
            }
            .onChange(of: navigator.renaming?.id) { title = navigator.renaming?.info.displayTitle ?? "" }
    }
}

/// Everything that can be done to a thread: a row's long press and the open
/// thread's menu say the same, in the same order.
struct ThreadActions: View {
    let ref: ThreadRef
    let navigator: Navigator

    var body: some View {
        let info = ref.info, connection = ref.connection
        Section {
            if connection.offers(.pin) && !info.isArchived {
                Button(info.isPinned ? "Unpin" : "Pin", systemImage: info.isPinned ? "pin.slash" : "pin") {
                    navigator.setPinned(!info.isPinned, ref)
                }
            }
            if connection.offers(.rename) {
                Button("Rename…", systemImage: "pencil") { navigator.renaming = ref }
            }
            if connection.offers(.fork) {
                Button("Fork", systemImage: "arrow.branch") { navigator.fork(ref) }
            }
            if connection.status == .connected, let cwd = info.cwd, let project = connection.projectLabel(of: info) {
                Button("New Thread in \(project)", systemImage: "square.and.pencil") { navigator.startThread(on: connection, in: cwd) }
            }
        }
        Section {
            if connection.offers(.archive) {
                Button(info.isArchived ? "Unarchive" : "Archive", systemImage: info.isArchived ? "tray.and.arrow.up" : "archivebox") {
                    navigator.setArchived(!info.isArchived, ref)
                }
            }
            if info.live && connection.status == .connected {
                Button("End Session…", systemImage: "stop.circle", role: .destructive) { navigator.ending = ref }
            }
            if connection.offers(.delete) {
                Button("Delete…", systemImage: "trash", role: .destructive) { navigator.deleting = ref }
            }
        }
    }
}
