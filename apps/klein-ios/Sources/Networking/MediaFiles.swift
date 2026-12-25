import AVFoundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// The files behind what replies show, kept on the phone so a thread opens
/// with its pictures. An id always means the same file. The system may clear
/// them whenever it needs the room.
@MainActor
final class MediaFiles {
    static let shared = MediaFiles()

    /// Past this in all, the ones longest unused go.
    private nonisolated static let limit = 300 * 1024 * 1024
    private nonisolated static let folder = FileManager.default
        .urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("ReplyMedia", isDirectory: true)
    /// For addresses on the web: no cookies, and nothing of the pairing.
    private static let web = URLSession(configuration: .ephemeral)

    private var files: [String: URL] = [:]
    private var loading: [String: Task<URL, Error>] = [:]
    private var pictures: [String: Task<UIImage?, Never>] = [:]
    private let images: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 96 * 1024 * 1024
        return cache
    }()

    // MARK: - files

    /// The file, if it is here already.
    func file(_ media: ReplyMedia) -> URL? {
        if let known = files[media.id], FileManager.default.fileExists(atPath: known.path) { return known }
        let home = Self.home(of: media)
        guard let name = try? FileManager.default.contentsOfDirectory(atPath: home.path).first else { return nil }
        let file = home.appendingPathComponent(name)
        files[media.id] = file
        return file
    }

    /// The file, downloaded if need be. Rows asking at once share a download,
    /// and it finishes even if they scroll away.
    func load(_ media: ReplyMedia, from controller: SessionController) async throws -> URL {
        if let file = file(media) {
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: Self.home(of: media).path)
            return file
        }
        if let running = loading[media.id] { return try await running.value }
        let task = Task { () throws -> URL in
            let (temporary, mime): (URL, String?)
            switch media.location {
            case .computer: (temporary, mime) = try await controller.downloadMedia(id: media.id)
            case .web(let url): (temporary, mime) = try await Self.download(URLRequest(url: url, timeoutInterval: 60), using: Self.web)
            case nil: throw URLError(.badURL)
            }
            return try await Self.keep(temporary, as: media, mime: mime)
        }
        loading[media.id] = task
        defer { loading[media.id] = nil }
        let file = try await task.value
        files[media.id] = file
        return file
    }

    /// Forgets every file, when a computer is unpaired.
    func clear() {
        files = [:]
        images.removeAllObjects()
        try? FileManager.default.removeItem(at: Self.folder)
    }

    nonisolated static func download(_ request: URLRequest, using session: URLSession) async throws -> (file: URL, mime: String?) {
        let (temporary, response) = try await session.download(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            try? FileManager.default.removeItem(at: temporary)
            throw URLError(.fileDoesNotExist)
        }
        return (temporary, response.mimeType)
    }

    private nonisolated static func home(of media: ReplyMedia) -> URL {
        // `location` has made sure the id is one.
        folder.appendingPathComponent(media.id, isDirectory: true)
    }

    private nonisolated static func keep(_ temporary: URL, as media: ReplyMedia, mime: String?) async throws -> URL {
        defer { try? FileManager.default.removeItem(at: temporary) }
        let expected: UTType = media.kind == .image ? .image : media.kind == .video ? .movie : .html
        // Not every video type is one the system calls a movie.
        guard let mime, let type = UTType(mimeType: mime),
              type.conforms(to: expected) || (media.kind == .video && mime.hasPrefix("video/")) else { throw URLError(.cannotDecodeContentData) }
        let home = home(of: media)
        try? FileManager.default.removeItem(at: home)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        // The preview takes its title from the name.
        let file = home.appendingPathComponent(name(of: media)).appendingPathExtension(type.preferredFilenameExtension ?? "bin")
        try FileManager.default.moveItem(at: temporary, to: file)
        trim(folder, to: limit, keeping: home)
        return file
    }

    private nonisolated static func name(of media: ReplyMedia) -> String {
        let plain = String(media.title.map { $0 == "/" || $0 == ":" || $0.isNewline ? "-" : $0 }.prefix(60))
        let base = media.seen == true ? (plain as NSString).deletingPathExtension : plain
        let trimmed = base.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        return trimmed.isEmpty ? "Media" : trimmed
    }

    nonisolated static func trim(_ folder: URL, to limit: Int, keeping current: URL) {
        let manager = FileManager.default
        let homes = (try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let kept = homes.filter { $0.lastPathComponent != current.lastPathComponent }.map { home in
            let size = ((try? manager.contentsOfDirectory(at: home, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
                .reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
            return (home, size, (try? home.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast)
        }
        var total = 0
        for (home, size, _) in kept.sorted(by: { $0.2 > $1.2 }) {
            total += size
            if total > limit { try? manager.removeItem(at: home) }
        }
    }

    // MARK: - pictures

    /// The picture, if it has been drawn already: no flash when a row returns.
    func picture(_ media: ReplyMedia, side: CGFloat) -> UIImage? { images.object(forKey: Self.key(media, side)) }

    /// The picture, or a video's first one, no larger than it is shown.
    /// Nil when the file holds none this phone can read.
    func picture(_ media: ReplyMedia, side: CGFloat, from file: URL) async -> UIImage? {
        let key = Self.key(media, side)
        if let image = images.object(forKey: key) { return image }
        if let running = pictures[key as String] { return await running.value }
        let isVideo = media.kind == .video
        let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
            isVideo ? await Self.firstFrame(of: file, side: side) : Self.downsample(file, side: side)
        }
        pictures[key as String] = task
        let image = await task.value
        pictures[key as String] = nil
        if let image { images.setObject(image, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0)) }
        return image
    }

    private static func key(_ media: ReplyMedia, _ side: CGFloat) -> NSString { "\(media.id)|\(Int(side))" as NSString }

    private nonisolated static func downsample(_ file: URL, side: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }

    private nonisolated static func firstFrame(of file: URL, side: CGFloat) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: side, height: side)
        guard let frame = try? await generator.image(at: .zero) else { return nil }
        return UIImage(cgImage: frame.image)
    }
}
