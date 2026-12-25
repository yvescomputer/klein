import CryptoKit
import Foundation

/// Files on the computer that replies link to. Each opening fetches the file
/// as it is now; the copy stays for when the computer can't be reached.
enum LinkedFiles {
    private static let folder = FileManager.default
        .urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("LinkedFiles", isDirectory: true)
    private static let limit = 200 * 1024 * 1024

    /// The computer's own words for why there is no file.
    struct Refusal: LocalizedError {
        let errorDescription: String?
    }

    @MainActor
    static func load(_ link: FileLink, from controller: SessionController) async throws -> URL {
        let owner = "\(controller.ownerConnection?.server.id.uuidString ?? "")|\(controller.sessionId)|\(link.path)"
        let key = SHA256.hash(data: Data(owner.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        let home = folder.appendingPathComponent(key, isDirectory: true)
        // Its own name: what is shared from here is called what it is called there.
        let file = home.appendingPathComponent(link.name)
        do {
            guard controller.connectionStatus == .connected else { throw URLError(.notConnectedToInternet) }
            let fresh = try await controller.downloadLinked(link.link)
            return try await Task.detached { try keep(fresh, in: home, as: file) }.value
        } catch let error where !(error is Refusal) && !Task.isCancelled {
            if FileManager.default.fileExists(atPath: file.path) { return file }
            throw Refusal(errorDescription: "\(controller.serverName) can’t be reached right now.")
        }
    }

    static func clear() { try? FileManager.default.removeItem(at: folder) }

    private static func keep(_ fresh: URL, in home: URL, as file: URL) throws -> URL {
        defer { try? FileManager.default.removeItem(at: fresh) }
        try? FileManager.default.removeItem(at: home)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: fresh, to: file)
        MediaFiles.trim(folder, to: limit, keeping: home)
        return file
    }
}
